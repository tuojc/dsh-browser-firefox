/**
 * Host approval ownership: claim the host `approval/request` waterfall for
 * extension-owned sessions, push the decision request to the connected
 * extension, and settle the waterfall with the sidebar's choice.
 *
 * Settlement paths (first wins, later ones no-op):
 *  - the sidebar decides → the waterfall resolves with that outcome;
 *  - the host aborts `request.signal` (turn cancelled, session disposed) →
 *    the extension is sent `approval.resolved` and the waterfall resolves
 *    with `'cancelled'` (the host vocabulary has no rejection channel here);
 *  - nobody decides inside {@link answerTimeoutMs} → the extension is sent
 *    `approval.resolved` and the waterfall resolves `'cancelled'`, the
 *    fail-closed outcome for an abandoned card;
 *  - the bridge connection drops ({@link delegateAll}) → the waterfall is
 *    delegated to `next()` so another answerer (dsh web) can still decide;
 *  - plugin unload ({@link dispose}) → `'unavailable'`, the fail-closed
 *    outcome of the host's closed outcome set.
 *
 * @module
 */

import { randomUUID } from 'node:crypto'
import type { ServerFrame } from './protocol.ts'
import { PendingWaterfalls } from './waterfall.ts'

/** The host's closed approval outcome vocabulary. */
export type ApprovalOutcome = 'allowed-once' | 'rejected' | 'cancelled' | 'unavailable'

/** One approval prompt as it crosses the bridge. */
export interface ApprovalPrompt {
  toolName: string
  callId?: string
  reason?: string
}

/** Decision the sidebar sends back over `bridge/approvalDecision`. */
export type ApprovalDecision = 'allowed-once' | 'rejected'

/** Receipt answered to the extension's `bridge/approvalDecision` rpc. */
export type ApprovalReceipt =
  | { accepted: true }
  | { accepted: false; reason: 'not-pending' | 'bad-decision' }

/** Args of the plugin-local `bridge/approvalDecision` rpc method (decision already narrowed by the parser). */
export interface ApprovalDecisionArgs {
  approvalId: string
  sessionId: string
  decision: ApprovalDecision
}

type PendingOutcome =
  | { kind: 'decide'; outcome: ApprovalOutcome }
  | { kind: 'delegate' }

/** Domain state kept for one pending card so a replacement socket can re-push it. */
interface ApprovalPayload {
  sessionId: string
  prompt: ApprovalPrompt
}

/** Parse the extension's `bridge/approvalDecision` rpc args (ids + closed decision). */
export function asApprovalDecisionArgs(value: unknown): ApprovalDecisionArgs | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined
  const args = value as Record<string, unknown>
  if (typeof args.approvalId !== 'string' || typeof args.sessionId !== 'string') return undefined
  const decision = args.decision
  if (decision !== 'allowed-once' && decision !== 'rejected') return undefined
  return { approvalId: args.approvalId, sessionId: args.sessionId, decision }
}

/** Owns the host approval waterfall for extension-driven sessions. */
export class ApprovalBridge {
  private readonly waterfalls = new PendingWaterfalls<PendingOutcome, ApprovalPayload>()

  constructor(private readonly deps: {
    /** Push one server frame to the connected extension (must tolerate a dead socket). */
    push: (frame: ServerFrame) => void
    /** How long a card may sit undecided before it settles as cancelled; 0/undefined disables the budget. */
    answerTimeoutMs?: number
  }) {}

  /**
   * Own one host waterfall request: push `approval.requested` to the
   * extension and suspend until one of the settlement paths wins.
   *
   * @param routingSessionId - extension-visible session id (the owned session the card is filed under).
   * @param prompt - tool name, optional call id and human-readable reason.
   * @param next - waterfall delegation, used when the bridge connection drops.
   * @param signal - host cancellation lifetime for this request.
   * @returns the host approval outcome.
   */
  ask(
    routingSessionId: string,
    prompt: ApprovalPrompt,
    next: () => Promise<ApprovalOutcome>,
    signal?: AbortSignal,
  ): Promise<ApprovalOutcome> {
    if (signal?.aborted) return Promise.resolve<ApprovalOutcome>('cancelled')
    const approvalId = randomUUID()
    return new Promise<ApprovalOutcome>((resolve, reject) => {
      let timer: NodeJS.Timeout | undefined
      this.waterfalls.register({
        id: approvalId,
        sessionId: routingSessionId,
        signal,
        payload: { sessionId: routingSessionId, prompt },
        complete: (outcome) => {
          if (timer !== undefined) {
            clearTimeout(timer)
            timer = undefined
          }
          if (outcome.kind === 'decide') resolve(outcome.outcome)
          // `next()` may throw synchronously; keep that inside the rejection
          // instead of letting it escape a socket close listener.
          else Promise.resolve().then(next).then(resolve, reject)
        },
        fail: (error) => {
          if (timer !== undefined) {
            clearTimeout(timer)
            timer = undefined
          }
          reject(error instanceof Error ? error : new Error(String(error)))
        },
        onAbort: () => {
          // Withdraw the card before settling so a late click can never be
          // reported as accepted for a dead request.
          this.deps.push({ t: 'approval.resolved', id: approvalId, sessionId: routingSessionId })
          this.waterfalls.settle(approvalId, { kind: 'decide', outcome: 'cancelled' })
        },
      })
      const budget = this.deps.answerTimeoutMs
      if (budget !== undefined && budget > 0) {
        timer = setTimeout(() => {
          // An abandoned approval fails closed: 'cancelled' is the host's own
          // vocabulary for "the user never decided", so the tool call reports a
          // refusal rather than hanging the turn.
          this.deps.push({ t: 'approval.resolved', id: approvalId, sessionId: routingSessionId })
          this.waterfalls.settle(approvalId, { kind: 'decide', outcome: 'cancelled' })
        }, budget)
        timer.unref?.()
      }
      this.deps.push({
        t: 'approval.requested',
        id: approvalId,
        sessionId: routingSessionId,
        toolName: prompt.toolName,
        ...(prompt.callId === undefined ? {} : { callId: prompt.callId }),
        ...(prompt.reason === undefined ? {} : { reason: prompt.reason }),
      })
    })
  }

  /**
   * Settle one pending approval from the extension's `bridge/approvalDecision`
   * rpc. The server replies with this receipt.
   */
  decide(args: ApprovalDecisionArgs): ApprovalReceipt {
    if (!this.waterfalls.matches(args.approvalId, args.sessionId)) {
      return { accepted: false, reason: 'not-pending' }
    }
    // Keep the closed-set check at this boundary too: a direct caller (or a
    // future parser change) must never settle an approval with an unknown
    // outcome, since `outcome` is typed as a closed union.
    if (args.decision !== 'allowed-once' && args.decision !== 'rejected') {
      return { accepted: false, reason: 'bad-decision' }
    }
    this.waterfalls.settle(args.approvalId, { kind: 'decide', outcome: args.decision })
    return { accepted: true }
  }

  /** Bridge connection replaced/closed: delegate every unsettled approval. */
  delegateAll(): void {
    for (const id of this.waterfalls.ids()) {
      // Withdraw the card first so the extension's replay cache cannot keep a
      // card that can only answer `not-pending`.
      const sessionId = this.waterfalls.sessionOf(id)
      if (sessionId !== undefined) this.deps.push({ t: 'approval.resolved', id, sessionId })
      this.waterfalls.settle(id, { kind: 'delegate' })
    }
  }

  /** A new connection took over: re-push pending approvals to the fresh panel. */
  replay(): void {
    for (const id of this.waterfalls.ids()) {
      const entry = this.waterfalls.payloadOf(id)
      if (entry === undefined) continue
      this.deps.push({
        t: 'approval.requested',
        id,
        sessionId: entry.sessionId,
        toolName: entry.prompt.toolName,
        ...(entry.prompt.callId === undefined ? {} : { callId: entry.prompt.callId }),
        ...(entry.prompt.reason === undefined ? {} : { reason: entry.prompt.reason }),
      })
    }
  }

  /** Plugin unload: answer everything fail-closed so no tool call outlives the plugin. */
  dispose(): void {
    for (const id of this.waterfalls.ids()) {
      this.waterfalls.settle(id, { kind: 'decide', outcome: 'unavailable' })
    }
  }
}
