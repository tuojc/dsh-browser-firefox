/**
 * Page actions: click/type/press/scroll/navigate/get_text/wait, executed in
 * the content script against the real page (preserving login state), each
 * returning a short text status. Navigations return a fresh full snapshot
 * because the document — and the id registry — reset.
 *
 * All action results are pure text (DeepSeek models have no vision), so a
 * status line tells the model what happened and what state remains.
 *
 * @module
 */

import { accessibleName, pageText, truncate } from './extract.ts'
import type { ElementIds } from './ids.ts'
import type { SnapshotBudget } from './snapshot.ts'
import { buildSnapshot, renderSnapshot } from './snapshot.ts'

/** A settled action result. */
export interface ActionResult {
  text: string
}

/** Cooperative settle wait: readyState complete plus a short quiet window. */
async function settle(timeoutMs = 5_000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (document.readyState === 'complete') {
      await sleep(250)
      return true
    }
    await sleep(100)
  }
  return false
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => { setTimeout(resolve, ms) })
}

function elementOrThrow(ids: ElementIds, index: number): Element {
  const el = ids.elementByIndex(index)
  if (el === undefined) {
    throw new ActionError('action-failed', `编号 ${index} 不存在：页面可能已变化，请重新 browser_snapshot 获取最新编号`)
  }
  return el
}

/** Error carrying a stable wire code. */
export class ActionError extends Error {
  constructor(
    readonly code: 'action-failed' | 'bad-args',
    message: string,
  ) {
    super(message)
    this.name = 'ActionError'
  }
}

/** Text of an element's own label, for status lines. */
function labelOf(el: Element): string {
  return accessibleName(el)
}

/** React-compatible value write: native setter + input/change events. */
function setNativeValue(input: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  const prototype = input instanceof HTMLTextAreaElement
    ? HTMLTextAreaElement.prototype
    : HTMLInputElement.prototype
  const setter = Object.getOwnPropertyDescriptor(prototype, 'value')?.set
  if (setter === undefined) {
    input.value = value
  } else {
    setter.call(input, value)
  }
  input.dispatchEvent(new Event('input', { bubbles: true }))
  input.dispatchEvent(new Event('change', { bubbles: true }))
}

/** Action implementations; each returns a text result. */
export interface ActionContext {
  ids: ElementIds
  budget: SnapshotBudget
}

/** Run one named action with its args. */
export async function runAction(action: string, args: Record<string, unknown>, ctx: ActionContext): Promise<ActionResult> {
  switch (action) {
    case 'browser_snapshot':
      return snapshotAction(args, ctx)
    case 'browser_click':
      return clickAction(args, ctx)
    case 'browser_type':
      return typeAction(args, ctx)
    case 'browser_press':
      return pressAction(args, ctx)
    case 'browser_scroll':
      return scrollAction(args, ctx)
    case 'browser_navigate':
      return navigateAction(args)
    case 'browser_back':
      return historyAction(-1)
    case 'browser_forward':
      return historyAction(1)
    case 'browser_reload':
      // 先响应再 reload：reload 会卸载当前 content script 并销毁响应端口。
      setTimeout(() => { location.reload() }, 0)
      return { text: '页面正在重新加载…' }
    case 'browser_get_text':
      return getTextAction(args)
    case 'browser_wait':
      return waitAction(args)
    case 'browser_evaluate':
      return evaluateAction(args, ctx)
    default:
      throw new ActionError('bad-args', `未知动作: ${action}`)
  }
}

/** 单次快照的预算覆盖（iframe 聚合时 background 给每个 frame 分配子预算）。 */
function budgetOverride(args: Record<string, unknown>): SnapshotBudget | undefined {
  const raw = args.budget
  if (typeof raw !== 'object' || raw === null) return undefined
  const b = raw as Record<string, unknown>
  const positive = (v: unknown): number | undefined => typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.floor(v) : undefined
  const maxItems = positive(b.maxItems)
  const maxForms = positive(b.maxForms)
  const maxChars = positive(b.maxChars)
  if (maxItems === undefined || maxForms === undefined || maxChars === undefined) return undefined
  return { maxItems, maxForms, maxChars }
}

function snapshotAction(args: Record<string, unknown>, ctx: ActionContext): ActionResult {
  const delta = args.delta === true
  const region = typeof args.region === 'string' && args.region !== '' ? args.region : undefined
  const budget = budgetOverride(args) ?? ctx.budget
  // 基线在每次快照后都更新：delta 调用才能相对上一次（无论是否 delta）比较。
  // 预算也随基线记住：autoDelta 必须用同一预算，否则 capped 清单不一致误报 removed。
  const view = buildSnapshot(ctx.ids, { delta, region, budget }, lastSnapshot)
  lastSnapshot = view
  lastSnapshotBudget = budget
  return { text: renderSnapshot(view, delta) }
}

/** Module-level last snapshot state for delta mode (content-script lifetime). */
let lastSnapshot: ReturnType<typeof buildSnapshot> | null = null
/** 基线快照使用的预算（autoDelta 与之保持一致）。 */
let lastSnapshotBudget: SnapshotBudget | null = null

/** 自动 delta 渲染预算：delta 只列变化项，正文极小；封顶只是兜底。 */
const AUTO_DELTA_MAX_CHARS = 2_000

/**
 * 动作后自动附 DOM delta：模型不必再花一轮 browser_snapshot 确认结果。
 * 无基线（本 tab 还没拍过快照）或无可见变化时不附加；快照失败不影响动作结果。
 */
function autoDelta(ctx: ActionContext): string {
  if (lastSnapshot === null) return ''
  try {
    const budget = lastSnapshotBudget ?? ctx.budget
    const view = buildSnapshot(ctx.ids, { delta: true, budget }, lastSnapshot)
    lastSnapshot = view
    if (!view.reindexed && view.changed.length === 0 && view.removed.length === 0) return ''
    const rendered = renderSnapshot(view, true)
    const capped = rendered.length <= AUTO_DELTA_MAX_CHARS
      ? rendered
      : `${rendered.slice(0, AUTO_DELTA_MAX_CHARS)}…(自动 delta 已截断)`
    return `\n\n${capped}`
  } catch {
    return ''
  }
}

/** Invalidate delta state after navigation (new document) or bfcache restore. */
export function resetDeltaState(): void {
  lastSnapshot = null
  lastSnapshotBudget = null
}

async function clickAction(args: Record<string, unknown>, ctx: ActionContext): Promise<ActionResult> {
  // 提供 selector 时用 CSS 选择器定位（绕过编号无法区分的场景）
  const selector = typeof args.selector === 'string' && args.selector !== '' ? args.selector : undefined
  if (selector !== undefined) {
    const selIndex = typeof args.index === 'number' && Number.isInteger(args.index) && args.index >= 0 ? args.index : 0
    const el = document.querySelectorAll(selector)[selIndex]
    if (el === undefined) throw new ActionError('action-failed', `未找到匹配元素 ${selector}[${selIndex}]`)
    ;(el as HTMLElement).click()
    await settle()
    return { text: `已点击 ${selector}[${selIndex}]${autoDelta(ctx)}` }
  }
  const index = numberArg(args, 'index')
  const el = elementOrThrow(ctx.ids, index)
  el.scrollIntoView({ block: 'center', behavior: 'instant' })
  const name = labelOf(el)
  if (el instanceof HTMLAnchorElement) {
    const href = el.href
    if (href.startsWith('http://') || href.startsWith('https://')) {
      // 跨文档导航：先响应再导航，避免导航卸载 content script 后销毁响应端口。
      setTimeout(() => { el.click() }, 0)
      return { text: `已点击链接 [${index}] "${name}"，页面正在跳转… 加载后请重新 browser_snapshot。` }
    }
    el.click()
    await settle()
    return { text: `已点击 [${index}] "${name}"。${autoDelta(ctx)}` }
  }
  if (el instanceof HTMLButtonElement && el.disabled) {
    throw new ActionError('action-failed', `按钮 [${index}] "${name}" 处于禁用状态`)
  }
  ;(el as HTMLElement).click()
  await settle()
  return { text: `已点击 [${index}] "${name}"。${autoDelta(ctx)}` }
}

async function typeAction(args: Record<string, unknown>, ctx: ActionContext): Promise<ActionResult> {
  const index = numberArg(args, 'index')
  const text = typeof args.text === 'string' ? args.text : ''
  if (text === '') throw new ActionError('bad-args', 'text 不能为空')
  const replace = args.replace === true
  const el = elementOrThrow(ctx.ids, index)
  const contentEditable = el instanceof HTMLElement && el.isContentEditable
  if (!(el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || contentEditable)) {
    throw new ActionError('action-failed', `编号 ${index} 不是可输入元素（${el.tagName.toLowerCase()}）`)
  }
  const name = labelOf(el)
  if (contentEditable) {
    if (replace) el.textContent = ''
    el.textContent = `${el.textContent ?? ''}${text}`
    el.dispatchEvent(new Event('input', { bubbles: true }))
  } else if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
    if (replace) setNativeValue(el, '')
    setNativeValue(el, `${el.value}${text}`)
  }
  await settle()
  return { text: `已向 [${index}] "${name}" 输入 ${text.length} 字符。${autoDelta(ctx)}` }
}

async function pressAction(args: Record<string, unknown>, ctx: ActionContext): Promise<ActionResult> {
  const key = typeof args.key === 'string' && args.key !== '' ? args.key : ''
  if (key === '') throw new ActionError('bad-args', 'key 不能为空')
  const target = document.activeElement instanceof HTMLElement ? document.activeElement : document.body
  target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
  target.dispatchEvent(new KeyboardEvent('keyup', { key, bubbles: true, cancelable: true }))
  if (key === 'Enter' && target instanceof HTMLInputElement && target.form !== null) {
    target.form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
  }
  await settle()
  return { text: `已发送按键 ${key}。${autoDelta(ctx)}` }
}

async function scrollAction(args: Record<string, unknown>, ctx: ActionContext): Promise<ActionResult> {
  const direction = typeof args.direction === 'string' ? args.direction : ''
  const amount = typeof args.amount === 'number' ? args.amount : Math.floor(window.innerHeight * 0.8)
  switch (direction) {
    case 'top':
      window.scrollTo({ top: 0, behavior: 'instant' })
      break
    case 'bottom':
      window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'instant' })
      break
    case 'up':
      window.scrollBy({ top: -amount, behavior: 'instant' })
      break
    case 'down':
      window.scrollBy({ top: amount, behavior: 'instant' })
      break
    default:
      throw new ActionError('bad-args', `direction 必须是 up/down/top/bottom，收到 "${direction}"`)
  }
  await settle()
  return { text: `已滚动（${direction}）。${autoDelta(ctx)}` }
}

async function navigateAction(args: Record<string, unknown>): Promise<ActionResult> {
  const url = typeof args.url === 'string' && args.url !== '' ? args.url : ''
  if (url === '') throw new ActionError('bad-args', 'url 不能为空')
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    throw new ActionError('bad-args', `url 不是合法地址: ${url}`)
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new ActionError('bad-args', `仅支持 http/https 地址，收到 ${parsed.protocol}`)
  }
  resetDeltaState()
  // Cross-document navigation unloads this content script and destroys the
  // tabs.sendMessage response port before any await settles — so answer
  // FIRST, then navigate in a fresh task. The model re-snapshots after load.
  setTimeout(() => { location.href = parsed.href }, 0)
  return { text: `正在导航到 ${parsed.href}… 页面加载后请重新 browser_snapshot。` }
}

async function historyAction(delta: 1 | -1): Promise<ActionResult> {
  resetDeltaState()
  // 同 navigate：先响应再导航（文档卸载会销毁响应端口）。
  setTimeout(() => { if (delta === -1) history.back(); else history.forward() }, 0)
  return { text: '正在导航… 页面加载后请重新 browser_snapshot。' }
}

async function getTextAction(args: Record<string, unknown>): Promise<ActionResult> {
  const selector = typeof args.selector === 'string' && args.selector !== '' ? args.selector : undefined
  const source = selector !== undefined ? document.querySelector(selector) : null
  const text = source !== null ? pageText(source) : selector !== undefined ? `未找到元素: ${selector}` : pageText()
  const truncated = truncate(text, 8_000)
  return { text: truncated.text + (truncated.truncated > 0 ? `\n(截断 ${truncated.truncated} 字符)` : '') }
}

async function waitAction(args: Record<string, unknown>): Promise<ActionResult> {
  const ms = typeof args.ms === 'number' && args.ms > 0 ? args.ms : 0
  await settle()
  if (ms > 0) await sleep(ms)
  return { text: `页面已稳定${ms > 0 ? `（额外等待 ${ms}ms）` : ''}。` }
}

/** 在页面上下文执行任意 JS（支持 async/await），返回 JSON 序列化结果。 */
/** 受限 DOM 操作：Firefox MV3 禁止 eval，用预编译操作代替任意 JS。 */
async function evaluateAction(args: Record<string, unknown>, ctx: ActionContext): Promise<ActionResult> {
  const action = typeof args.action === 'string' ? args.action : ''
  const selector = typeof args.selector === 'string' && args.selector !== '' ? args.selector : ''
  const index = typeof args.index === 'number' && Number.isInteger(args.index) && args.index >= 0 ? args.index : 0

  switch (action) {
    case 'count':
      if (selector === '') throw new ActionError('bad-args', 'selector 不能为空')
      return { text: String(document.querySelectorAll(selector).length) }
    case 'getText': {
      if (selector === '') throw new ActionError('bad-args', 'selector 不能为空')
      const el = document.querySelector(selector)
      return { text: el?.textContent?.trim() ?? '未找到元素' }
    }
    case 'click': {
      if (selector === '') throw new ActionError('bad-args', 'selector 不能为空')
      const el = document.querySelectorAll(selector)[index]
      if (el === undefined) throw new ActionError('action-failed', `未找到匹配元素 ${selector}[${index}]`)
      ;(el as HTMLElement).click()
      await settle()
      return { text: `已点击 ${selector}[${index}]${autoDelta(ctx)}` }
    }
    case 'setValue': {
      if (selector === '') throw new ActionError('bad-args', 'selector 不能为空')
      const value = typeof args.value === 'string' ? args.value : ''
      const el = document.querySelectorAll(selector)[index]
      if (el === undefined) throw new ActionError('action-failed', `未找到匹配元素 ${selector}[${index}]`)
      if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
        el.value = value
        el.dispatchEvent(new Event('input', { bubbles: true }))
        el.dispatchEvent(new Event('change', { bubbles: true }))
      } else if (el instanceof HTMLElement && el.isContentEditable) {
        el.textContent = value
        el.dispatchEvent(new Event('input', { bubbles: true }))
      } else {
        throw new ActionError('action-failed', `元素 ${selector}[${index}] 不是可输入元素`)
      }
      await settle()
      return { text: `已设置 ${selector}[${index}] 的值${autoDelta(ctx)}` }
    }
    case 'querySelectorAll': {
      if (selector === '') throw new ActionError('bad-args', 'selector 不能为空')
      const els = [...document.querySelectorAll(selector)].slice(0, 50)
      const items = els.map((el, i) => {
        const tag = el.tagName.toLowerCase()
        const text = (el.textContent ?? '').trim().slice(0, 80)
        const href = el instanceof HTMLAnchorElement ? el.href : undefined
        return href !== undefined ? `[${i}] <${tag}> "${text}" → ${href}` : `[${i}] <${tag}> "${text}"`
      })
      return { text: items.length > 0 ? items.join('\n') : '(无匹配元素)' }
    }
    default:
      throw new ActionError('bad-args', `未知 action: ${action}（支持 count/getText/click/setValue/querySelectorAll）`)
  }
}

function numberArg(args: Record<string, unknown>, name: string): number {
  const value = args[name]
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    throw new ActionError('bad-args', `${name} 必须是非负整数，收到 ${String(value)}`)
  }
  return value
}
