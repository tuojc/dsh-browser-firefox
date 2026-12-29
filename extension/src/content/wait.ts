import { queryAllDeep } from './dom.ts'
import { isVisible } from './extract.ts'

/** Action failures cross the content/background boundary with a stable code. */
export class ActionError extends Error {
  constructor(
    readonly code: 'action-failed' | 'bad-args' | 'occluded',
    message: string,
  ) {
    super(message)
    this.name = 'ActionError'
  }
}

export interface WaitContext {
  signal?: AbortSignal
  /** Absolute bridge deadline (epoch milliseconds). */
  expiresAt?: number
}

interface Condition {
  selector: string
  state: 'visible' | 'present' | 'hidden' | 'detached'
  timeoutMs: number
  quietMs: number
}

const POLL_MS = 200 // CSS/layout changes and open shadow trees outside the observer.
const REPLY_MARGIN_MS = 100

function deadline(ctx: WaitContext): number {
  return (ctx.expiresAt ?? Infinity) - REPLY_MARGIN_MS
}

export function ensureCanDispatch(ctx: WaitContext): void {
  if (ctx.signal?.aborted || Date.now() >= deadline(ctx)) {
    throw new ActionError('action-failed', '调用已取消或剩余时间不足，未派发操作。')
  }
}

function milliseconds(value: unknown, fallback: number, minimum: number, name: string): number {
  if (value === undefined) return fallback
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < minimum) {
    throw new ActionError('bad-args', `${name} 必须是大于等于 ${minimum} 的整数`)
  }
  return value
}

function conditionOf(args: Record<string, unknown>): Condition {
  const selector = typeof args.selector === 'string' ? args.selector.trim() : ''
  if (!selector) throw new ActionError('bad-args', 'selector 不能为空')
  // Validate even unreachable shadow levels before dispatching a write. A normal
  // query stops at the first missing host and would let an invalid suffix pass.
  const fragment = document.createDocumentFragment()
  try {
    for (const part of selector.split('>>>')) fragment.querySelector(part.trim())
  } catch {
    throw new ActionError('bad-args', `selector 无效：${selector}`)
  }
  const state = args.state === undefined ? 'visible' : args.state
  if (state !== 'visible' && state !== 'present' && state !== 'hidden' && state !== 'detached') {
    throw new ActionError('bad-args', 'state 只支持 visible/present/hidden/detached')
  }
  const timeoutMs = milliseconds(args.timeoutMs, 10_000, 1, 'timeoutMs')
  const quietMs = milliseconds(args.quietMs, 0, 0, 'quietMs')
  if (quietMs > timeoutMs) throw new ActionError('bad-args', 'quietMs 不能超过 timeoutMs')
  return { selector, state, timeoutMs, quietMs }
}

export function verificationOf(args: Record<string, unknown>): Condition | undefined {
  const raw = args.waitFor
  if (raw === undefined) return undefined
  if (args.expectNewTab === true) throw new ActionError('bad-args', 'waitFor 不能和 expectNewTab 同时使用，未派发操作。')
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)
    || Object.keys(raw).some(key => !['selector', 'state', 'timeoutMs', 'quietMs'].includes(key))) {
    throw new ActionError('bad-args', 'waitFor 仅接受 selector、state、timeoutMs、quietMs，未派发操作。')
  }
  return conditionOf(raw as Record<string, unknown>)
}

/** Check once per observer batch, with one timer for the next sample/deadline.
 * Returning undefined finishes the wait. No animation frames: tabs can be hidden. */
function watch(ctx: WaitContext, check: (now: number, changed: boolean) => number | undefined, observe = true): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    let timer: ReturnType<typeof setTimeout> | undefined
    let observer: MutationObserver | undefined
    const cancel = () => finish(new ActionError('action-failed', '等待已取消或原文档已离开。'))
    const changed = () => tick(true)
    function finish(error?: unknown): void {
      clearTimeout(timer)
      observer?.disconnect()
      document.removeEventListener('readystatechange', changed)
      window.removeEventListener('pagehide', cancel)
      ctx.signal?.removeEventListener('abort', cancel)
      if (error === undefined) resolve()
      else reject(error)
    }
    function tick(mutated: boolean): void {
      clearTimeout(timer)
      try {
        const now = Date.now()
        if (ctx.signal?.aborted) return cancel()
        if (now >= deadline(ctx)) throw new ActionError('action-failed', '工具剩余等待时间已用完（超时）。')
        const delay = check(now, mutated)
        if (delay === undefined) return finish()
        timer = setTimeout(() => tick(false), Math.min(delay, deadline(ctx) - now, 2_147_483_647))
      } catch (error) { finish(error) }
    }
    if (observe && typeof MutationObserver === 'function') {
      observer = new MutationObserver(changed)
      observer.observe(document, { childList: true, subtree: true, attributes: true, characterData: true })
      document.addEventListener('readystatechange', changed)
    }
    ctx.signal?.addEventListener('abort', cancel, { once: true })
    window.addEventListener('pagehide', cancel, { once: true })
    tick(false)
  })
}

export function sleep(ms: number, ctx: WaitContext): Promise<void> {
  const until = Date.now() + ms
  return watch(ctx, now => now >= until ? undefined : until - now, false)
}

/** Short post-action quiet window, not a guarantee of application readiness.
 * Explicit browser_wait keeps its longer stability check. */
export function settle(ctx: WaitContext, position?: () => string, explicit = false): Promise<void> {
  const loadLimit = Date.now() + 5_000
  const quietMs = explicit ? 250 : 50
  let readyAt: number | undefined
  let lastChange = Date.now()
  let previous = position?.()
  return watch(ctx, (now, changed) => {
    if (document.readyState !== 'complete') {
      if (now < loadLimit) return Math.min(POLL_MS, loadLimit - now)
      if (explicit) throw new ActionError('action-failed', '等待页面加载完成超时。')
      return
    }
    const current = position?.()
    if (readyAt === undefined || changed || previous !== current) lastChange = now
    readyAt ??= now
    previous = current
    if (now - lastChange >= quietMs) return
    const limit = explicit ? loadLimit : readyAt + 250
    if (now >= limit) {
      if (explicit) throw new ActionError('action-failed', '等待页面稳定超时，页面仍在变化。')
      return
    }
    return Math.min(limit - now, lastChange + quietMs - now)
  })
}

async function waitForCondition({ selector, state, timeoutMs, quietMs }: Condition, ctx: WaitContext): Promise<string> {
  const started = Date.now()
  let since: number | undefined
  await watch(ctx, now => {
    const el = queryAllDeep(selector)[0]
    const satisfied = state === 'present' ? el !== undefined : state === 'detached' ? el === undefined
      : state === 'visible' ? el !== undefined && isVisible(el) : el === undefined || !isVisible(el)
    if (!satisfied) since = undefined
    else since ??= now
    const remaining = started + timeoutMs - now
    if (since !== undefined && now - since >= quietMs && remaining >= 0) return
    if (remaining <= 0) {
      const reason = satisfied ? '状态未持续足够时间' : el ? '存在但状态不符' : '不存在'
      throw new ActionError('action-failed', `等待 ${selector} 变为 ${state} 超时（${timeoutMs}ms）：该元素当前${reason}。`)
    }
    return Math.min(POLL_MS, remaining, since === undefined ? Infinity : since + quietMs - now)
  })
  return `已等到 ${selector} 变为 ${state}（${Date.now() - started}ms）。`
}

/** Never turn a post-dispatch timeout into a request to replay the write. */
export async function verifyAction(condition: Condition, ctx: WaitContext): Promise<string> {
  try {
    const result = await waitForCondition(condition, ctx)
    return `已派发，条件已满足：${result}`
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    return `已派发但未验证：${reason}请核对页面，不要重复操作。`
  }
}

export async function waitAction(args: Record<string, unknown>, ctx: WaitContext): Promise<{ text: string }> {
  const ms = milliseconds(args.ms, 0, 0, 'ms')
  let text: string
  if (args.selector === undefined) {
    await settle(ctx, undefined, true)
    text = '页面已稳定'
  } else {
    text = await waitForCondition(conditionOf(args), ctx)
  }
  if (ms > 0) await sleep(ms, ctx)
  return { text: text + (ms > 0 ? `（额外等待 ${ms}ms）` : '') }
}
