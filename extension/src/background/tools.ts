/**
 * Deliver an action to the working tab and frame. Only fall back to the
 * active tab when the session has not selected a working tab.
 *
 * @module
 */

import type { ToolError } from 'dsh-browser-firefox/src/protocol.ts'
import { describeFrames, resolveFrame, type FrameInfo } from './frames.ts'
import { waitForTabComplete } from './tab-utils.ts'

/** A tool call from the bridge. */
export interface ToolCall {
  id: string
  name: string
  args: Record<string, unknown>
  /** Local lifetime only; AbortSignal cannot cross tabs.sendMessage. */
  signal?: AbortSignal
  expiresAt?: number
}

/** The wire answer for one tool call. */
export interface ToolAnswer {
  ok: boolean
  result?: unknown
  error?: ToolError
}

/** Snapshot limits negotiated with the bridge and forwarded after lazy injection. */
export interface ContentBudget {
  maxItems: number
  maxChars: number
}

const CONTENT_SCRIPT_FILE = 'content.js'
const pendingInjections = new Map<string, Promise<void>>()

function isToolAnswer(value: unknown): value is ToolAnswer {
  return typeof value === 'object'
    && value !== null
    && typeof (value as { ok?: unknown }).ok === 'boolean'
}

function isInjectablePage(url: string | undefined): boolean {
  return url !== undefined && /^https?:\/\//i.test(url)
}

/** Inject the packaged content script once per tab/frame, coalescing concurrent recovery attempts. */
async function injectContentScript(tabId: number, frameId = 0): Promise<void> {
  const key = `${tabId}:${frameId}`
  let pending = pendingInjections.get(key)
  if (pending === undefined) {
    pending = browser.scripting.executeScript({
      target: frameId === 0 ? { tabId } : { tabId, frameIds: [frameId] },
      files: [CONTENT_SCRIPT_FILE],
    }).then(() => undefined)
    pendingInjections.set(key, pending)
  }
  try {
    await pending
  } finally {
    if (pendingInjections.get(key) === pending) pendingInjections.delete(key)
  }
}

type ContentMode = 'DSH_ACTION' | 'DSH_RESOLVE_ELEMENT' | 'DSH_VIEWPORT' | 'DSH_SCREENSHOT_CLICK' | 'DSH_REGION'

async function sendAction(tabId: number, call: ToolCall, frameId: number, mode: ContentMode): Promise<unknown> {
  if (call.signal?.aborted || (call.expiresAt !== undefined && call.expiresAt <= Date.now())) {
    return { ok: false, error: { code: 'timeout', message: '调用已取消或过期，未派发。' } }
  }
  const cancellable = mode === 'DSH_SCREENSHOT_CLICK' || (mode === 'DSH_ACTION'
    && call.name !== 'browser_snapshot' && call.name !== 'browser_get_text')
  const cancel = () => {
    void browser.tabs.sendMessage(tabId, { type: 'DSH_CANCEL', id: call.id }, { frameId }).catch(() => {})
  }
  if (cancellable) call.signal?.addEventListener('abort', cancel, { once: true })
  try {
    return await browser.tabs.sendMessage(tabId, {
      type: mode, action: call.name, args: call.args,
      ...(cancellable ? { id: call.id, expiresAt: call.expiresAt } : {}),
    }, { frameId })
  } finally {
    if (cancellable) call.signal?.removeEventListener('abort', cancel)
  }
}

/** Send directly to the captured document: no reload, lazy injection or retry. */
export async function sendBoundScreenshotClick(tabId: number, call: ToolCall): Promise<ToolAnswer> {
  try {
    const response = await sendAction(tabId, call, 0, 'DSH_SCREENSHOT_CLICK')
    if (isToolAnswer(response)) return response
  } catch {
    // A click might already have navigated and torn down the reply port.
  }
  return unavailable('截图对应页面已不可用，点击派发状态未知，未重试。请重新截图核对。')
}

/**
 * Resolve a `frame` argument to a live frame id for one tab.
 *
 * On failure the answer already carries the tab's current frame list, so the
 * caller can retry without spending a snapshot round to rediscover ids that
 * Firefox just replaced.
 *
 * @param tabId - the tab whose frames are searched.
 * @param frame - the raw argument (`0`, an id, or a URL substring).
 * @returns a frame id, or the error answer to send back.
 */
async function resolveFrameId(tabId: number, frame: unknown): Promise<number | ToolAnswer> {
  // 主帧不需要枚举：绝大多数调用都是主帧，省掉一次 webNavigation 往返。
  const isMain = frame === undefined || frame === null || frame === 0 || frame === ''
  const frames: FrameInfo[] = isMain ? [{ frameId: 0 }] : await listFrames(tabId)
  const resolution = resolveFrame(frame, frames)
  if (resolution.kind === 'resolved') return resolution.frameId
  return {
    ok: false,
    error: {
      code: resolution.kind === 'bad-args' ? 'bad-args' : 'action-failed',
      message: `${resolution.reason}；${describeFrames(resolution.available)}。请重新 browser_snapshot 或用 iframe 的 URL 片段定位。`,
    },
  }
}

/**
 * The tab's frames, with the main frame always present.
 * @param tabId - tab to enumerate.
 * @returns frame descriptors; a failed lookup degrades to the main frame only.
 */
async function listFrames(tabId: number): Promise<FrameInfo[]> {
  // webNavigation 在精简环境（测试桩、旧宿主）里可能缺席：退化成只有主帧，
  // 于是编号定位会以「not-found + 当前没有 iframe」回答，而不是崩掉。
  const navigation = (browser as { webNavigation?: typeof browser.webNavigation }).webNavigation
  if (navigation === undefined) return [{ frameId: 0 }]
  const frames = await navigation.getAllFrames({ tabId }).catch(() => null)
  if (frames === null || frames.length === 0) return [{ frameId: 0 }]
  return frames.map((entry) => ({ frameId: entry.frameId, ...(entry.url === undefined ? {} : { url: entry.url }) }))
}

function unavailable(message: string): ToolAnswer {
  return { ok: false, error: { code: 'content-unavailable', message } }
}

/** 导航后自动附的快照渲染上限：建立 delta 基线是主要目的，文本压缩到够用即可。 */
const AUTO_SNAPSHOT_MAX_CHARS = 2_000

/** iframe 聚合：主帧占 80% 预算，子帧合计 20%。 */
const MAIN_FRAME_SHARE = 0.8
/** 一次快照最多聚合的子帧数（防嵌套页面爆炸）。 */
const MAX_AGGREGATED_FRAMES = 4
/** 单个子帧的最小字符预算（太小没有信息量）。 */
const MIN_FRAME_CHARS = 400

/**
 * 导航类动作后自动抓一份目标 tab 的快照文本（同时在该 tab 建立 delta 基线，
 * 之后同 tab 的动作就能附增量）。页面不支持注入时静默跳过。
 * @param tabId - 目标 tab。
 * @param budget - 协商的快照预算（注入恢复时用）。
 * @returns 快照文本（超长截断），失败为 undefined。
 */
export async function snapshotTabAfterNavigation(
  tabId: number,
  budget?: ContentBudget,
): Promise<string | undefined> {
  const answer = await dispatchToolCall(
    { id: 'auto-snapshot', name: 'browser_snapshot', args: {} },
    budget,
    tabId,
  )
  if (!answer.ok) return undefined
  const text = (answer.result as { text?: unknown } | undefined)?.text
  if (typeof text !== 'string') return undefined
  return text.length <= AUTO_SNAPSHOT_MAX_CHARS
    ? text
    : `${text.slice(0, AUTO_SNAPSHOT_MAX_CHARS)}…(自动快照已截断，完整版请调用 browser_snapshot)`
}

/**
 * browser_snapshot 的 iframe 聚合版：主帧快照占 80% 预算，每个子帧（按需注入
 * content script）分到剩余预算的等份，渲染成独立小节附在后面。子帧内元素的
 * 编号只在对应 frame 内有效，模型操作用 `frame` 参数定位。
 *
 * @param call - browser_snapshot 调用（args 原样透传给各帧）。
 * @param budget - 协商的总预算（主帧/子帧按比例切分）。
 * @param tabId - 目标 tab。
 * @returns 聚合后的快照文本。
 */
export async function dispatchAggregatedSnapshot(
  call: ToolCall,
  budget: ContentBudget | undefined,
  tabId: number | undefined,
): Promise<ToolAnswer> {
  // A scoped snapshot is not an aggregate: neither inherit other frames'
  // inventories nor spend 20% of its budget on unrelated documents.
  if (call.args.region !== undefined || call.args.frame !== undefined) {
    const scoped = budget === undefined ? call : {
      ...call, args: { ...call.args, budget: { ...budget, maxForms: 30 } },
    }
    return dispatchToolCall(scoped, budget, tabId, call.args.frame)
  }
  const resolvedTab = tabId ?? (await browser.tabs.query({ active: true, lastFocusedWindow: true }))[0]?.id
  if (resolvedTab === undefined) return { ok: false, error: { code: 'no-active-tab', message: '没有可操作的标签页' } }
  const mainBudget = budget === undefined ? undefined : {
    maxItems: Math.max(10, Math.floor(budget.maxItems * MAIN_FRAME_SHARE)),
    maxChars: Math.max(MIN_FRAME_CHARS, Math.floor(budget.maxChars * MAIN_FRAME_SHARE)),
  }
  const mainCall: ToolCall = mainBudget === undefined
    ? call
    : { ...call, args: { ...call.args, budget: { ...mainBudget, maxForms: 30 } } }
  const main = await dispatchToolCall(mainCall, mainBudget, resolvedTab, 0)
  if (!main.ok) return main
  const children = (await listFrames(resolvedTab))
    .filter((frame) => frame.frameId !== 0 && isInjectablePage(frame.url))
    .slice(0, MAX_AGGREGATED_FRAMES)
  if (children.length === 0) return main
  const frameShare = (1 - MAIN_FRAME_SHARE) / children.length
  const frameBudget = budget === undefined ? undefined : {
    maxItems: Math.max(5, Math.floor(budget.maxItems * frameShare)),
    maxChars: Math.max(MIN_FRAME_CHARS, Math.floor(budget.maxChars * frameShare)),
  }
  const childCall = frameBudget === undefined ? call : {
    ...call, args: { ...call.args, budget: { ...frameBudget, maxForms: 10 } },
  }
  // Warm frames retain their ids and delta history. Use the enumerated ids
  // directly, and assemble in discovery order regardless of completion order.
  const sections: string[] = []
  let cursor = 0
  async function worker(target: number): Promise<void> {
    while (cursor < children.length && !call.signal?.aborted) {
      const i = cursor++
      const frame = children[i]!
      const answer = await deliver(target, frame.url, childCall, frame.frameId, 'DSH_ACTION', frameBudget)
      const text = (answer.result as { text?: unknown } | undefined)?.text
      if (answer.ok && typeof text === 'string' && text !== '') {
        sections[i] = `\n\n--- iframe #${frame.frameId} (${frame.url}) ---\n${text}\n（该 iframe 内元素的编号仅在本 iframe 内有效；操作它们时给工具传 frame: ${frame.frameId}）`
      }
    }
  }
  await Promise.all([worker(resolvedTab), worker(resolvedTab)])
  const mainText = (main.result as { text?: unknown } | undefined)?.text
  return { ok: true, result: { text: `${typeof mainText === 'string' ? mainText : ''}${sections.join('')}` } }
}

/**
 * Dispatch one tool call to the active tab's content script.
 * @param call - the tool call to execute.
 * @param budget - snapshot limits to restore after on-demand content-script injection.
 * @returns the content script's answer, or a stable error when no tab or
 *   content script is available.
 */
export async function dispatchToolCall(
  call: ToolCall,
  budget?: ContentBudget,
  tabId?: number,
  frame: unknown = 0,
  mode: Exclude<ContentMode, 'DSH_SCREENSHOT_CLICK'> = 'DSH_ACTION',
): Promise<ToolAnswer> {
  // 优先用「工作 tab」（navigate/点击链接新建的 tab，静默操作）；
  // 若工作 tab 已关闭（失效），回退到当前活动 tab。
  let tab: chrome.tabs.Tab | undefined
  if (tabId !== undefined) {
    tab = await browser.tabs.get(tabId).catch(() => undefined)
    if (tab === undefined) {
      // The working tab was closed. Element indices belong to that tab's
      // content-script instance and are meaningless in another tab, so a
      // silent fallback to the active tab could act on the WRONG page.
      return { ok: false, error: { code: 'no-active-tab', message: '工作标签页已关闭，请重新 browser_snapshot 获取新的元素编号' } }
    }
  }
  if (tab === undefined) {
    tab = (await browser.tabs.query({ active: true, lastFocusedWindow: true }))[0]
  }
  if (tab?.id === undefined) {
    return { ok: false, error: { code: 'no-active-tab', message: '没有可操作的标签页' } }
  }
  // 后台标签页可能被 Firefox 卸载（discarded）或仍在加载：注入内容脚本前先确保页面就绪。
  if (tab.discarded === true) {
    await browser.tabs.reload(tab.id).catch(() => {})
    await waitForTabComplete(tab.id)
  } else if (tab.status === 'loading') {
    await waitForTabComplete(tab.id)
  }
  // frame 可以是编号，也可以是 URL 片段——编号会随导航失效，URL 不会。
  const frameId = await resolveFrameId(tab.id, frame)
  if (typeof frameId !== 'number') return frameId
  return deliver(tab.id, tab.url, call, frameId, mode, budget)
}

/** A missing receiver is safe to inject. A lost reply may mean a click
 * already navigated away: never replay a potentially delivered action. */
async function deliver(tabId: number, url: string | undefined, call: ToolCall, frameId: number,
  mode: ContentMode, budget?: ContentBudget): Promise<ToolAnswer> {
  const unknownDispatch = () => unavailable('页面回执丢失，操作派发状态未知，未自动重试。请先核对页面状态。')
  const action = mode === 'DSH_ACTION' && !['browser_snapshot', 'browser_get_text', 'browser_wait'].includes(call.name)
  try {
    const response = await sendAction(tabId, call, frameId, mode)
    if (isToolAnswer(response)) return response
    return action ? unknownDispatch() : unavailable('页面内容脚本返回了无效响应')
  } catch (cause) {
    const reason = cause instanceof Error ? cause.message : String(cause)
    if (!/receiving end does not exist|no receiver/i.test(reason)) {
      return action ? unknownDispatch() : unavailable('页面通信中断，请核对页面状态。')
    }
    // Manifest content scripts do not run retroactively in tabs that were
    // already open when an unpacked extension was installed or reloaded.
    // Recover in place so the user never has to refresh and lose page state.
    if (!isInjectablePage(url)) {
      return unavailable('当前页面不支持浏览器操作；请切换到普通的 http/https 页面')
    }
    try {
      await injectContentScript(tabId, frameId)
      if (budget !== undefined) {
        await browser.tabs.sendMessage(tabId, { type: 'DSH_BUDGET', budget }, { frameId })
      }
    } catch (cause) {
      console.error('[dsh-browser] content script injection failed:', cause)
      const reason = cause instanceof Error ? cause.message : String(cause)
      return unavailable(`无法在当前页面加载内容脚本（${reason}）。页面可能刚被浏览器卸载或仍在加载，请稍后重试。`)
    }
    const response = await sendAction(tabId, call, frameId, mode).catch(() => undefined)
    if (isToolAnswer(response)) return response
    return action ? unknownDispatch() : unavailable('页面内容脚本未返回有效响应')
  }
}
