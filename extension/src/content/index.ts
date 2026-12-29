/**
 * Content script entry: listens for DSH_ACTION messages from the background
 * service worker, runs the action against the real page, and answers with a
 * text result. Errors carry a stable wire code so the model can distinguish a
 * missing element from an occluded one.
 *
 * The content script is the only part that touches the page; the bridge and
 * the model never see page internals beyond snapshots and captures.
 *
 * @module
 */

import { runAction, ActionError, resetDeltaState, resolveClickLink } from './actions.ts'
import { ElementIds } from './ids.ts'
import type { SnapshotBudget } from './snapshot.ts'
import { isScreenshotViewport, readRegion, sameScreenshotViewport, screenshotCssPoint, trackScreenshotViewport, type ScreenshotViewport, type RegionMeasurement } from './screenshot-viewport.ts'

/** Negotiated snapshot budgets, patched in from the background via message. */
let budget: SnapshotBudget = { maxItems: 60, maxForms: 30, maxChars: 12_000 }

const ids = new ElementIds()

/** 页面卸载后，响应端口已断开，不再 sendResponse（避免 Firefox 的 postMessage on disconnected port）。 */
let pageUnloading = false
const actions = new Map<string, AbortController>()
function onHide(): void {
  pageUnloading = true
  for (const action of actions.values()) action.abort()
  actions.clear()
}
window.addEventListener('pagehide', onHide)
// bfcache 恢复：同一个 document 会被重新激活，pagehide 的闩锁必须复位，
// 否则后续所有工具调用都静默丢失响应（content script 仍收消息却不回包）。
function onShow(): void {
  pageUnloading = false
  resetDeltaState()
}
window.addEventListener('pageshow', onShow)

/** 安全发送响应：页面卸载或端口断开时静默跳过。 */
function safeSend(sendResponse: (response: ToolResult) => void, response: ToolResult): void {
  if (pageUnloading) return
  try { sendResponse(response) } catch { /* 端口已断开 */ }
}

const CONTENT_SCRIPT_LISTENER = '__dshBrowserContentScriptListener__'
type ContentListener = typeof onMessage

/** A tool-call result for the bridge. */
export interface ToolResult {
  ok: boolean
  result?: { text: string; href?: string; viewport?: ScreenshotViewport; measurement?: RegionMeasurement }
  error?: { code: string; message: string }
}

function failure(error: unknown): ToolResult {
  const code = error instanceof ActionError ? error.code : 'action-failed'
  const message = error instanceof Error ? error.message : String(error)
  return { ok: false, error: { code, message } }
}

function onMessage(message: unknown, _sender: chrome.runtime.MessageSender, sendResponse: (response: ToolResult) => void): true | undefined {
  if (typeof message !== 'object' || message === null) return
  const msg = message as { type?: string; id?: string; expiresAt?: number }
  if (msg.type === 'DSH_CANCEL') {
    if (typeof msg.id === 'string') actions.get(msg.id)?.abort()
    safeSend(sendResponse, { ok: true, result: { text: '' } })
    return
  }
  if (pageUnloading) return
  if (msg.type === 'DSH_BUDGET') {
    const incoming = (message as { budget?: Partial<SnapshotBudget> }).budget
    if (incoming !== undefined) {
      budget = { ...budget, ...incoming }
      safeSend(sendResponse, { ok: true, result: { text: `快照预算已更新: ${JSON.stringify(budget)}` } })
    }
    return
  }
  if (msg.type === 'DSH_RESOLVE_ELEMENT') {
    const args = (message as { args?: Record<string, unknown> }).args ?? {}
    try {
      safeSend(sendResponse, { ok: true, result: resolveClickLink(args, { ids, budget }) })
    } catch (error) {
      safeSend(sendResponse, failure(error))
    }
    return
  }
  if (msg.type === 'DSH_VIEWPORT') {
    safeSend(sendResponse, { ok: true, result: { text: '', viewport: screenshotViewport.read() } })
    return
  }
  if (msg.type === 'DSH_REGION') {
    const selector = (message as { args?: Record<string, unknown> }).args?.region
    try {
      if (typeof selector !== 'string' || !selector.trim()) throw new ActionError('bad-args', 'region 不能为空。')
      const measurement = readRegion(screenshotViewport.read(), selector)
      safeSend(sendResponse, { ok: true, result: { text: '', measurement } })
    } catch (error) {
      safeSend(sendResponse, failure(error))
    }
    return
  }
  if (msg.type !== 'DSH_ACTION' && msg.type !== 'DSH_SCREENSHOT_CLICK') return
  const actionMsg = message as { action?: string; args?: Record<string, unknown> }
  const action = actionMsg.action ?? ''
  let args = actionMsg.args ?? {}
  if (msg.type === 'DSH_SCREENSHOT_CLICK') {
    const viewport = screenshotViewport.read()
    const point = args.screenshotPoint as { x?: unknown; y?: unknown } | undefined
    const css = screenshotCssPoint(viewport, point?.x, point?.y)
    if (action !== 'browser_click' || !isScreenshotViewport(args.viewport)
      || !sameScreenshotViewport(viewport, args.viewport) || css === undefined) {
      safeSend(sendResponse, { ok: false, error: { code: 'action-failed', message: '页面、滚动位置或缩放已变化，未执行点击。请重新截图。' } })
      return
    }
    args = { ...css, screenshotBound: true, button: args.button, clickCount: args.clickCount,
      modifiers: args.modifiers, expectedTarget: args.expectedTarget, waitFor: args.waitFor }
  }
  const id = msg.id
  const controller = id === undefined ? undefined : new AbortController()
  if (id !== undefined && controller !== undefined) actions.set(id, controller)
  void runAction(action, args, { ids, budget, signal: controller?.signal, expiresAt: msg.expiresAt }).then(
    (result) => { safeSend(sendResponse, { ok: true, result }) },
    (error: unknown) => { safeSend(sendResponse, failure(error)) },
  ).finally(() => {
    if (id !== undefined && actions.get(id) === controller) actions.delete(id)
  })
  return true // async response
}

// executeScript is used to recover tabs opened before extension install/reload.
// Replace any stale listener left in the isolated world so a reload always
// installs a listener belonging to the current extension context.
const contentGlobal = globalThis as typeof globalThis & {
  [CONTENT_SCRIPT_LISTENER]?: ContentListener
  __dshScreenshotViewportDispose__?: () => void
}
contentGlobal.__dshScreenshotViewportDispose__?.()
const screenshotViewport = trackScreenshotViewport(window)
contentGlobal.__dshScreenshotViewportDispose__ = () => {
  onHide()
  window.removeEventListener('pageshow', onShow)
  window.removeEventListener('pagehide', onHide)
  screenshotViewport.dispose()
}
const previousListener = contentGlobal[CONTENT_SCRIPT_LISTENER]
if (previousListener !== undefined) {
  try { browser.runtime.onMessage.removeListener(previousListener) } catch { /* stale extension context */ }
}
contentGlobal[CONTENT_SCRIPT_LISTENER] = onMessage
browser.runtime.onMessage.addListener(onMessage)
