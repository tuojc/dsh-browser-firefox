/**
 * ask_user_question ownership: claim the host `user-questions/request`
 * waterfall for extension-owned sessions, push the question to the connected
 * extension, and settle the waterfall with the sidebar's answer.
 *
 * Settlement races (first wins, later ones see `settled` and no-op):
 *  - the extension answers ({@link answer}) → waterfall resolves;
 *  - the extension declines → waterfall rejects (the tool call fails, the
 *    model is told the user refused);
 *  - the host aborts `request.signal` (turn cancelled, session disposed) →
 *    the extension is sent `question.resolved` and the waterfall rejects;
 *  - nobody answers inside the configured budget ({@link answerTimeoutMs}) →
 *    the extension is sent `question.resolved` and the waterfall rejects with
 *    the host's `ASK_TIMED_OUT` code, so a forgotten card can never hold a
 *    turn forever;
 *  - the bridge connection drops ({@link delegateAll}) → the waterfall is
 *    delegated to `next()` so another answerer (dsh web) can still serve it;
 *  - plugin unload ({@link dispose}) → everything rejects promptly.
 *
 * A **timed** ask (`request.wait`) additionally holds the host's foreground
 * wait through `userQuestions/attachWait` for as long as the card lives: the
 * host only pauses its own countdown while some answer UI claims the wait, so
 * without the claim the sidebar's card would be withdrawn mid-typing.
 *
 * @module
 */

import { randomUUID } from 'node:crypto'
import type { QuestionItem, ServerFrame } from './protocol.ts'
import { PendingWaterfalls } from './waterfall.ts'

/** One answer item, mirroring the host AskUserQuestionAnswerItem wire form. */
export interface QuestionAnswerItem {
  id: string
  selected: string[]
  custom?: string
}

/** The extension's answer payload, mirroring the host AskUserQuestionAnswer. */
export interface QuestionAnswerPayload {
  answers: QuestionAnswerItem[]
}

/** Receipt answered to the extension's `bridge/questionAnswer` rpc. */
export type QuestionAnswerReceipt =
  | { accepted: true }
  | { accepted: false; reason: 'not-pending' | 'bad-answer' }

/** Args of the plugin-local `bridge/questionAnswer` rpc method. */
export interface QuestionAnswerArgs {
  questionId: string
  sessionId: string
  answer?: unknown
  decline?: boolean
}

type PendingOutcome =
  | { kind: 'answer'; answer: QuestionAnswerPayload }
  | { kind: 'reject'; error: Error }
  | { kind: 'delegate' }

/**
 * Build an error the host's `restoreUserQuestionError` recognises (it
 * duck-types on `name` + `code`, so no runtime import of the service package is
 * needed). Without the name the host would fold our rejection into a generic
 * `PROVIDER_ERROR`, and the model would read "the answerer failed" instead of
 * what the user actually did.
 */
function questionError(message: string, code: string): Error {
  const error = new Error(message)
  error.name = 'UserQuestionError'
  ;(error as Error & { code?: string }).code = code
  return error
}

/** Error matching the host's ASK_ABORTED semantics (the service remaps it). */
function abortedError(): Error {
  return questionError('ask_user_question was aborted before the user answered', 'ASK_ABORTED')
}

function declinedError(): Error {
  return questionError('ask_user_question was declined by the user in the browser sidebar', 'ASK_DECLINED')
}

/** The user never answered inside the bridge's budget (the host maps this to a pending result). */
function timedOutError(): Error {
  return questionError('ask_user_question timed out before the user answered', 'ASK_TIMED_OUT')
}

/**
 * Structural validation of the extension's answer payload. The host promises
 * one item per question, so a partial or duplicated batch is refused here
 * rather than handed to the model as a half answer.
 */
export function asAnswerPayload(value: unknown, questionIds: ReadonlySet<string>): QuestionAnswerPayload | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined
  const answers = (value as { answers?: unknown }).answers
  if (!Array.isArray(answers)) return undefined
  const items: QuestionAnswerItem[] = []
  const seen = new Set<string>()
  for (const entry of answers) {
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) return undefined
    const item = entry as Record<string, unknown>
    if (typeof item.id !== 'string' || !questionIds.has(item.id)) return undefined
    if (seen.has(item.id)) return undefined
    seen.add(item.id)
    if (!Array.isArray(item.selected) || item.selected.some(option => typeof option !== 'string')) return undefined
    if (item.custom !== undefined && typeof item.custom !== 'string') return undefined
    items.push({
      id: item.id,
      selected: item.selected as string[],
      ...(typeof item.custom === 'string' ? { custom: item.custom } : {}),
    })
  }
  if (items.length !== questionIds.size) return undefined
  return { answers: items }
}

/** Parse the extension's `bridge/questionAnswer` rpc args (light: ids only). */
export function asQuestionAnswerArgs(value: unknown): QuestionAnswerArgs | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined
  const args = value as Record<string, unknown>
  return typeof args.questionId === 'string' && typeof args.sessionId === 'string'
    ? value as QuestionAnswerArgs
    : undefined
}

/** Owns the user-questions waterfall for extension-driven sessions. */
export class QuestionBridge {
  private readonly waterfalls = new PendingWaterfalls<PendingOutcome, { questionIds: ReadonlySet<string>; questions: QuestionItem[] }>()

  constructor(private readonly deps: {
    /** Push one server frame to the connected extension (must tolerate a dead socket). */
    push: (frame: ServerFrame) => void
    /**
     * Hold the host's foreground wait for one timed ask while the sidebar owns
     * the card. Returns the release function, or undefined when the host offers
     * no such stream. The bridge never throws when this fails: losing the claim
     * only means the host's own countdown keeps running.
     */
    attachWait?: (agentId: string, callId: string, signal: AbortSignal) => (() => void) | undefined
    /** How long a card may sit unanswered before it settles as timed out; 0/undefined disables the budget. */
    answerTimeoutMs?: number
  }) {}

  /**
   * Own one host waterfall request: push `question.requested` to the
   * extension and suspend until one of the settlement races wins.
   *
   * @param sessionId - asking session (already ownership-checked by the caller).
   * @param questions - host question items (forwarded verbatim).
   * @param next - waterfall delegation, used when the bridge connection drops.
   * @param signal - host cancellation lifetime for this request.
   * @param options - timed-ask bookkeeping (`request.wait`) and the asking agent.
   * @returns the user's answer.
   */
  ask(
    sessionId: string,
    questions: QuestionItem[],
    next: () => Promise<QuestionAnswerPayload>,
    signal?: AbortSignal,
    options?: { agentId?: string | undefined; wait?: { callId: string; timed?: boolean } },
  ): Promise<QuestionAnswerPayload> {
    if (signal?.aborted) return Promise.reject(abortedError())
    const questionId = randomUUID()
    const questionIds = new Set(questions.map(question => question.id))
    const payload = { questionIds, questions }
    return new Promise<QuestionAnswerPayload>((resolve, reject) => {
      let timer: NodeJS.Timeout | undefined
      let releaseWait: (() => void) | undefined
      const cleanup = (): void => {
        if (timer !== undefined) {
          clearTimeout(timer)
          timer = undefined
        }
        if (releaseWait !== undefined) {
          const release = releaseWait
          releaseWait = undefined
          try { release() } catch { /* the host stream is already gone */ }
        }
      }
      const settle = (outcome: PendingOutcome): void => {
        this.waterfalls.settle(questionId, outcome)
      }
      this.waterfalls.register({
        id: questionId,
        sessionId,
        signal,
        payload,
        complete: (outcome) => {
          cleanup()
          if (outcome.kind === 'answer') resolve(outcome.answer)
          else if (outcome.kind === 'reject') reject(outcome.error)
          // `next()` may throw synchronously (a mis-scoped listener does); the
          // promise chain keeps that inside the caller's rejection instead of
          // letting it escape into the socket's close listener.
          else Promise.resolve().then(next).then(resolve, reject)
        },
        fail: (error) => {
          cleanup()
          reject(error instanceof Error ? error : new Error(String(error)))
        },
        onAbort: () => {
          // Tell the extension to drop the card before settling so a late
          // answer can never report acceptance for a dead request.
          this.deps.push({ t: 'question.resolved', id: questionId, sessionId })
          settle({ kind: 'reject', error: abortedError() })
        },
      })
      // Hold the host's timed foreground wait: while a claim exists the host
      // pauses its countdown, so the card survives however long the user takes.
      const wait = options?.wait
      const agentId = options?.agentId
      if (wait !== undefined && agentId !== undefined && this.deps.attachWait !== undefined) {
        const claim = new AbortController()
        try {
          releaseWait = this.deps.attachWait(agentId, wait.callId, claim.signal)
        } catch {
          releaseWait = undefined
        }
        if (releaseWait !== undefined) {
          const release = releaseWait
          releaseWait = () => {
            claim.abort()
            release()
          }
        }
      }
      const budget = this.deps.answerTimeoutMs
      if (budget !== undefined && budget > 0) {
        timer = setTimeout(() => {
          // A card nobody answers must not hold the turn: withdraw it and let
          // the host settle the tool call (a timed ask becomes a pending
          // result, a blocking ask fails with the same code).
          this.deps.push({ t: 'question.resolved', id: questionId, sessionId })
          settle({ kind: 'reject', error: timedOutError() })
        }, budget)
        timer.unref?.()
      }
      this.deps.push({ t: 'question.requested', id: questionId, sessionId, questions })
    })
  }

  /**
   * Settle one pending question from the extension's `bridge/questionAnswer`
   * rpc. The server replies with this receipt.
   */
  answer(args: QuestionAnswerArgs): QuestionAnswerReceipt {
    if (!this.waterfalls.matches(args.questionId, args.sessionId)) {
      return { accepted: false, reason: 'not-pending' }
    }
    if (args.decline === true) {
      this.waterfalls.settle(args.questionId, { kind: 'reject', error: declinedError() })
      return { accepted: true }
    }
    const answer = asAnswerPayload(args.answer, this.waterfalls.payloadOf(args.questionId)?.questionIds ?? new Set())
    if (answer === undefined) return { accepted: false, reason: 'bad-answer' }
    this.waterfalls.settle(args.questionId, { kind: 'answer', answer })
    return { accepted: true }
  }

  /** Bridge connection replaced/closed: delegate every unsettled question. */
  delegateAll(): void {
    for (const id of this.waterfalls.ids()) {
      // Withdraw the card first: the extension's replay cache keeps a push
      // until it sees the matching resolution, so delegating silently would
      // leave a card that can only answer `not-pending`.
      const sessionId = this.waterfalls.sessionOf(id)
      if (sessionId !== undefined) this.deps.push({ t: 'question.resolved', id, sessionId })
      this.waterfalls.settle(id, { kind: 'delegate' })
    }
  }

  /**
   * A new authenticated connection is taking over: re-push every still-pending
   * card so the fresh panel can answer it. The extension clears its replay
   * cache on `connecting`, so without this the card would simply vanish.
   */
  replay(): void {
    for (const id of this.waterfalls.ids()) {
      const entry = this.waterfalls.payloadOf(id)
      const sessionId = this.waterfalls.sessionOf(id)
      if (entry === undefined || sessionId === undefined) continue
      this.deps.push({ t: 'question.requested', id, sessionId, questions: entry.questions })
    }
  }

  /** Plugin unload: reject everything so no tool call outlives the plugin. */
  dispose(): void {
    for (const id of this.waterfalls.ids()) {
      this.waterfalls.settle(id, { kind: 'reject', error: new Error('browser bridge plugin was unloaded') })
    }
  }
}
