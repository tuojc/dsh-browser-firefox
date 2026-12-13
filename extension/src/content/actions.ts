/**
 * Page actions: click/hover/drag/type/press/scroll/navigate/get_text/wait,
 * executed in the content script against the real page (preserving login
 * state), each returning a short text status.
 *
 * Interaction is dispatched as a synthetic pointer sequence rather than a bare
 * `click()`. Desktop-style web apps (window shells, icon docks) listen on
 * `pointerdown`/`mousedown` through a drag-handling layer and ignore a
 * synthetic click — which is exactly the "the click did nothing" symptom.
 * Clicks also hit-test first, so a target hidden behind another window is
 * reported instead of silently landing on the wrong layer.
 *
 * @module
 */

import {
  canHitTest,
  centerOf,
  composedParent,
  deepActiveElement,
  deepElementFromPoint,
  describeElement,
  dispatchDrag,
  dispatchPointerSequence,
  isScrollContainer,
  occlusionOf,
  pageScroller,
  queryAllDeep,
  scrollableAncestor,
} from './dom.ts'
import { contextOf } from './context.ts'
import { accessibleName, isVisible, pageText, truncate } from './extract.ts'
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
    // 说清是哪种失败：编号对应的元素已被移除，还是这个编号超出了本次清单
    // （快照预算截断）。两种情况的下一步动作不同。
    const live = ids.liveRange()
    const scope = live === undefined
      ? '当前页面还没有可取快照的元素'
      : `当前有效编号 ${live.min === live.max ? live.min : `${live.min}–${live.max}`}`
    throw new ActionError(
      'action-failed',
      `编号 ${index} 不存在（${scope}）：该元素可能已被移除，或它从未进入本次快照的清单（受预算上限约束）。请重新 browser_snapshot。`,
    )
  }
  return el
}

/** Error carrying a stable wire code. */
export class ActionError extends Error {
  constructor(
    readonly code: 'action-failed' | 'bad-args' | 'occluded',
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
    case 'browser_hover':
      return hoverAction(args, ctx)
    case 'browser_drag':
      return dragAction(args, ctx)
    case 'browser_type':
      return typeAction(args, ctx)
    case 'browser_press':
      return pressAction(args, ctx)
    case 'browser_scroll':
      return scrollAction(args, ctx)
    case 'browser_scroll_into_view':
      return scrollIntoViewAction(args, ctx)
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

/** 只有正文变化时附带的正文摘录长度。 */
const AUTO_DELTA_EXCERPT_CHARS = 300

/** 悬停保持时长：足以让 tooltip / 下拉菜单渲染出来。 */
const HOVER_HOLD_MS = 150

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
    // 只有「正文/标题/URL 变了」而没有元素变化时（打开一个窗口就是这么
    // 表现的），光说「正文发生变化」等于什么都没说：附一段正文摘录，
    // 模型才能判断窗口到底开没开。
    const onlyMain = view.changed.length === 1 && view.changed[0] === -1 && view.removed.length === 0
    const excerpt = onlyMain && view.main !== ''
      ? `\n正文摘录: ${view.main.slice(0, AUTO_DELTA_EXCERPT_CHARS)}${view.main.length > AUTO_DELTA_EXCERPT_CHARS ? '…' : ''}`
      : ''
    const combined = `${rendered}${excerpt}`
    const capped = combined.length <= AUTO_DELTA_MAX_CHARS
      ? combined
      : `${combined.slice(0, AUTO_DELTA_MAX_CHARS)}…(自动 delta 已截断)`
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

/**
 * The scrollable element covering the most area.
 *
 * Window-in-window desktops (fnOS, AstroCollab) stack several overflowing
 * boxes; `auto` relies on knowing where the pointer is, which the model does
 * not. Picking the biggest one is the useful default when several compete.
 *
 * @returns the largest scrollable element, or null when nothing overflows.
 */
function largestScrollable(): Element | null {
  let best: Element | null = null
  let bestArea = 0
  for (const el of document.querySelectorAll('*')) {
    if (!isScrollContainer(el)) continue
    // 用「可视高度 × 可滚动高度」估算可滚面积，而不是 clientWidth × clientHeight：
    // 细长的侧栏比一个小方框有用得多。
    const area = el.clientHeight * el.scrollHeight
    if (area > bestArea) {
      bestArea = area
      best = el
    }
  }
  return best
}

/** 会被当作「一行」的块级标签（去噪分行用）。 */
const BLOCK_TAGS = new Set([
  'p', 'div', 'li', 'tr', 'section', 'article', 'header', 'footer', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'blockquote', 'pre',
])

/** `querySelectorAll` 一次最多列出多少条。 */
const QUERY_LIST_LIMIT = 50

/** 修饰键解析：只接受已知名字，未知值直接报错而不是静默忽略。 */
function modifiersArg(args: Record<string, unknown>): ('Ctrl' | 'Shift' | 'Alt' | 'Meta')[] {
  const raw = args.modifiers
  if (raw === undefined) return []
  if (!Array.isArray(raw)) throw new ActionError('bad-args', 'modifiers 必须是数组')
  const allowed = new Set(['Ctrl', 'Shift', 'Alt', 'Meta'])
  const result: ('Ctrl' | 'Shift' | 'Alt' | 'Meta')[] = []
  for (const item of raw) {
    if (typeof item !== 'string' || !allowed.has(item)) {
      throw new ActionError('bad-args', `modifiers 只支持 Ctrl/Shift/Alt/Meta，收到 ${String(item)}`)
    }
    result.push(item as 'Ctrl' | 'Shift' | 'Alt' | 'Meta')
  }
  return result
}

/** 鼠标键解析。 */
function buttonArg(args: Record<string, unknown>): 'left' | 'right' | 'middle' {
  const raw = args.button
  if (raw === undefined) return 'left'
  if (raw === 'left' || raw === 'right' || raw === 'middle') return raw
  throw new ActionError('bad-args', `button 只支持 left/right/middle，收到 ${String(raw)}`)
}

/** 点击次数解析。 */
function clickCountArg(args: Record<string, unknown>): 1 | 2 {
  const raw = args.clickCount
  if (raw === undefined) return 1
  if (raw === 1 || raw === 2) return raw
  throw new ActionError('bad-args', `clickCount 只支持 1 或 2，收到 ${String(raw)}`)
}

/** 视口坐标解析：x/y 必须成对出现。 */
function pointArg(args: Record<string, unknown>): { x: number; y: number } | undefined {
  const { x, y } = args
  if (x === undefined && y === undefined) return undefined
  if (typeof x !== 'number' || typeof y !== 'number' || !Number.isFinite(x) || !Number.isFinite(y)) {
    throw new ActionError('bad-args', 'x 与 y 必须同时是有限数字')
  }
  return { x, y }
}

/** 定位结果：元素 + 人读描述（状态行用）。 */
interface Target {
  el: Element
  locator: string
}

function targetDescription(el: Element): string {
  const label = labelOf(el)
  const context = contextOf(el)
  const name = label === '' ? '(未命名)' : JSON.stringify(label)
  return `<${el.localName}> ${name}${context === undefined ? '' : ` ← ${context}`}`
}

/**
 * Resolve an interaction target from `index`, `selector`, or `x`/`y`.
 *
 * Coordinate targeting goes through a shadow-aware hit test, so a point over a
 * Web-Component window resolves to the control inside it rather than the host.
 *
 * @param args - tool args.
 * @param ctx - action context (element ids).
 * @param action - action name, for error text.
 * @returns the resolved target.
 */
function resolveTarget(args: Record<string, unknown>, ctx: ActionContext, action: string): Target {
  const point = pointArg(args)
  if (point !== undefined) {
    if (args.selector !== undefined || args.index !== undefined) {
      throw new ActionError('bad-args', `${action} 不能同时使用 x/y 与 selector 或 index`)
    }
    const el = deepElementFromPoint(point.x, point.y)
    if (el === null) {
      throw new ActionError('action-failed', `(${point.x}, ${point.y}) 处没有元素（页面可能已滚动，或该点超出视口）`)
    }
    return { el, locator: `(${point.x}, ${point.y})` }
  }
  const selector = args.selector
  if (selector !== undefined) {
    if (typeof selector !== 'string' || selector.trim() === '') {
      throw new ActionError('bad-args', 'selector 必须是非空字符串')
    }
    const selIndex = args.index === undefined ? 0 : numberArg(args, 'index')
    const el = queryAllDeep(selector)[selIndex]
    if (el === undefined) throw new ActionError('action-failed', `未找到匹配元素 ${selector}[${selIndex}]`)
    return { el, locator: `${selector}[${selIndex}]` }
  }
  if (typeof args.index !== 'number') {
    throw new ActionError('bad-args', `${action} 需要 index、selector 或 x/y 之一`)
  }
  const index = numberArg(args, 'index')
  const el = elementOrThrow(ctx.ids, index)
  return { el, locator: `[${index}]` }
}

type Point = { x: number; y: number }

function scrollToCenter(el: Element): Point {
  el.scrollIntoView?.({ block: 'center', behavior: 'instant' })
  return centerOf(el)
}

function normalizeTarget(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}

function expectedTargetArg(raw: unknown): string | undefined {
  if (raw === undefined) return undefined
  if (typeof raw !== 'string' || normalizeTarget(raw) === '') {
    throw new ActionError('bad-args', 'expectedTarget 必须是非空字符串')
  }
  return normalizeTarget(raw)
}

function checkTarget(target: Target, expectedTarget: string | undefined): void {
  const { el, locator } = target
  if (!el.isConnected) {
    throw new ActionError('action-failed', `${locator} 已离开页面，请重新 browser_snapshot。`)
  }
  if (el.matches(':disabled')) {
    throw new ActionError('action-failed', `${locator} ${targetDescription(el)} 处于禁用状态。`)
  }
  const label = normalizeTarget(labelOf(el))
  const context = normalizeTarget(contextOf(el) ?? '')
  if (expectedTarget !== undefined && expectedTarget !== label && expectedTarget !== context) {
    throw new ActionError(
      'action-failed',
      `expectedTarget ${JSON.stringify(expectedTarget)} 不匹配 ${locator} ${targetDescription(el)}；未派发点击。`,
    )
  }
}

function checkedHit(target: Target, point: Point, expectedTarget?: string, screenshotBound = false, pointHit?: Element): Element {
  checkTarget(target, expectedTarget)
  const { x, y } = point
  const { cover, hit } = pointHit === undefined ? occlusionOf(target.el, x, y) : { cover: undefined, hit: pointHit }
  const label = `${target.locator} ${targetDescription(target.el)}`
  if (cover !== undefined) {
    throw new ActionError(
      'occluded',
      `${label} 未命中：(${x}, ${y}) 处是 ${targetDescription(cover)}。`
        + '请先处理遮挡，或改用 x/y 指定可见坐标。',
    )
  }
  if (hit === undefined || !hit.isConnected) {
    throw new ActionError('action-failed', `${label} 未命中：(${x}, ${y}) 处没有可验证的元素。`)
  }
  if (screenshotBound && (hit instanceof HTMLIFrameElement || hit instanceof HTMLFrameElement)) {
    throw new ActionError('action-failed', `${label} 命中 iframe；请用 browser_snapshot 获取子帧内编号，并指定 frame 点击。`)
  }
  // A selector may pinpoint a child of a disabled control, or a larger element
  // whose actual hit is in one. Reject native-disabled elements on the event path.
  for (let el: Element | null = hit; el !== null; el = composedParent(el)) {
    if (el.matches('button:disabled, input:disabled, select:disabled, textarea:disabled, option:disabled')) {
      throw new ActionError('action-failed', `${label} 命中禁用元素 ${targetDescription(el)}。`)
    }
  }
  return hit
}

function prepareClick(args: Record<string, unknown>, ctx: ActionContext, action: string) {
  const expectedTarget = expectedTargetArg(args.expectedTarget)
  const target = resolveTarget(args, ctx, action)
  const coordinatePoint = pointArg(args)
  checkTarget(target, expectedTarget)
  const point = coordinatePoint ?? scrollToCenter(target.el)
  const screenshotBound = args.screenshotBound === true
  const hit = checkedHit(target, point, expectedTarget, screenshotBound, coordinatePoint === undefined ? undefined : target.el)
  const label = `${target.locator} ${targetDescription(target.el)}`
    + (hit === target.el ? '' : `（命中 ${targetDescription(hit)}）`)
  return { target, point, hit, label, expectedTarget, screenshotBound }
}

function anchorAt(hit: Element): HTMLAnchorElement | undefined {
  for (let el: Element | null = hit; el !== null; el = composedParent(el)) {
    if (el instanceof HTMLAnchorElement && el.hasAttribute('href')) return el
  }
  return undefined
}

/** Return a checked HTTP(S) link for background-tab opening, without clicking. */
export function resolveClickLink(args: Record<string, unknown>, ctx: ActionContext): ActionResult & { href?: string } {
  if (buttonArg(args) !== 'left' || clickCountArg(args) !== 1 || modifiersArg(args).length !== 0) return { text: '' }
  const { hit, label } = prepareClick(args, ctx, 'browser_click')
  const anchor = anchorAt(hit)
  const href = anchor?.href
  if (anchor === undefined || href === undefined || !/^https?:\/\//.test(href)) return { text: label }
  // A fragment control or a link used as a button should reach the page's handler.
  const rawHref = anchor.getAttribute('href')?.trim() ?? ''
  if (rawHref === '' || rawHref.startsWith('#') || anchor.getAttribute('role') === 'button') return { text: label }
  return { text: `${label} → 链接 ${targetDescription(anchor)}`, href }
}

async function performClick(args: Record<string, unknown>, ctx: ActionContext, action: string): Promise<ActionResult> {
  const button = buttonArg(args)
  const clickCount = clickCountArg(args)
  const modifiers = modifiersArg(args)
  const { target, point, hit, label, expectedTarget, screenshotBound } = prepareClick(args, ctx, action)
  const anchor = anchorAt(hit)
  dispatchPointerSequence(hit, { ...point, button, modifiers })
  if (clickCount === 2) {
    // Let microtask-driven UI changes from the first click take effect before
    // pressing again, without moving or re-resolving the original locator.
    await Promise.resolve()
    try {
      const secondHit = checkedHit(target, point, expectedTarget, screenshotBound)
      if (secondHit !== hit) {
        throw new ActionError('action-failed', `原命中元素已变化，当前命中 ${targetDescription(secondHit)}。`)
      }
    } catch (error) {
      if (!(error instanceof ActionError)) throw error
      return { text: `仅派发第一次合成点击 ${label}；已取消第二次点击。${error.message}${autoDelta(ctx)}` }
    }
    dispatchPointerSequence(hit, { ...point, button, modifiers, detail: 2 })
  }
  // Link default activation may unload the content script; reply without a
  // settle delay in that case. The event is still dispatched in place.
  if (anchor === undefined || button !== 'left') await settle()
  const what = button === 'right'
    ? `已派发${clickCount === 2 ? '两次' : ''}合成右键菜单事件`
    : clickCount === 2
      ? button === 'left' && hit.isConnected ? '已双击（合成事件）' : '已派发两次合成点击'
      : '已点击（合成事件）'
  return { text: `${what} ${label}。${autoDelta(ctx)}` }
}

function clickAction(args: Record<string, unknown>, ctx: ActionContext): Promise<ActionResult> {
  return performClick(args, ctx, 'browser_click')
}

async function hoverAction(args: Record<string, unknown>, ctx: ActionContext): Promise<ActionResult> {
  const target = resolveTarget(args, ctx, 'browser_hover')
  const label = `${target.locator} ${targetDescription(target.el)}`
  const point = pointArg(args) ?? scrollToCenter(target.el)
  const occlusion = canHitTest() ? occlusionOf(target.el, point.x, point.y) : undefined
  if (occlusion?.occluded === true) {
    throw new ActionError('occluded', `${label} 被 ${occlusion.description ?? '其他元素'} 遮挡。`)
  }
  // press:false 只发 over/enter/move —— hover 不该按下鼠标。
  dispatchPointerSequence(occlusion?.hit ?? target.el, { ...point, press: false })
  // 悬停是状态而非动作：给页面一点时间渲染 tooltip / 展开菜单。
  await sleep(HOVER_HOLD_MS)
  return { text: `已悬停 ${label}（保持 ${HOVER_HOLD_MS}ms）。${autoDelta(ctx)}` }
}

/** 拖拽端点解析：元素定位或坐标。 */
function dragEndpoints(args: Record<string, unknown>, ctx: ActionContext): {
  target: Element
  from: { x: number; y: number }
  to: { x: number; y: number }
  description: string
} {
  const from = args.from
  const to = args.to
  if (typeof from !== 'object' || from === null || typeof to !== 'object' || to === null) {
    throw new ActionError('bad-args', 'browser_drag 需要 from 与 to 两个端点')
  }
  const resolve = (raw: Record<string, unknown>, role: string): { el: Element; point: { x: number; y: number }; label: string } => {
    const target = resolveTarget(raw, ctx, `browser_drag ${role}`)
    const point = pointArg(raw) ?? centerOf(target.el)
    return { el: target.el, point, label: `${target.locator} ${targetDescription(target.el)}` }
  }
  const start = resolve(from as Record<string, unknown>, 'from')
  const end = resolve(to as Record<string, unknown>, 'to')
  return {
    target: start.el,
    from: start.point,
    to: end.point,
    description: `${start.label} → ${end.label}`,
  }
}

async function dragAction(args: Record<string, unknown>, ctx: ActionContext): Promise<ActionResult> {
  const { target, from, to, description } = dragEndpoints(args, ctx)
  const steps = typeof args.steps === 'number' && Number.isFinite(args.steps) ? Math.floor(args.steps) : 8
  const modifiers = modifiersArg(args)
  const moves = dispatchDrag(target, from, to, steps, modifiers)
  await settle()
  return {
    text: `已拖拽 ${description}（${moves} 个移动事件）。`
      + '注意：这只会触发 pointer/mouse 手势，页面若用 HTML5 原生拖放（dragstart/drop），浏览器不会信任合成事件。'
      + autoDelta(ctx),
  }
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
  const modifiers = modifiersArg(args)
  const modifierInit = {
    ctrlKey: modifiers.includes('Ctrl'),
    shiftKey: modifiers.includes('Shift'),
    altKey: modifiers.includes('Alt'),
    metaKey: modifiers.includes('Meta'),
  }
  // 焦点在 Web Component 里时 document.activeElement 只报到 host，
  // 按键会落在错误的层（桌面式外壳常见）。
  const focused = deepActiveElement()
  const target = focused instanceof HTMLElement ? focused : document.body
  // composed: true 才能穿过 shadow 边界。
  const init: KeyboardEventInit = { key, bubbles: true, cancelable: true, composed: true, ...modifierInit }
  target.dispatchEvent(new KeyboardEvent('keydown', init))
  target.dispatchEvent(new KeyboardEvent('keyup', init))
  if (key === 'Enter' && target instanceof HTMLInputElement && target.form !== null) {
    target.form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
  }
  const combo = modifiers.length > 0 ? `${modifiers.join('+')}+${key}` : key
  await settle()
  return { text: `已发送按键 ${combo}（目标 ${describeElement(target)}）。${autoDelta(ctx)}` }
}

async function scrollAction(args: Record<string, unknown>, ctx: ActionContext): Promise<ActionResult> {
  const direction = typeof args.direction === 'string' ? args.direction : ''
  const amount = typeof args.amount === 'number' ? args.amount : Math.floor(window.innerHeight * 0.8)
  if (direction !== 'up' && direction !== 'down' && direction !== 'top' && direction !== 'bottom') {
    throw new ActionError('bad-args', `direction 必须是 up/down/top/bottom，收到 "${direction}"`)
  }
  // 桌面式网页的列表在自己的 overflow 容器里滚动，滚 window 一点反应都没有。
  const container = scrollContainerArg(args)
  if (container === null) {
    throw new ActionError(
      'action-failed',
      '没有可滚动的区域：页面和命中的容器都没有溢出内容（可能已经到头，或需要先点开一个窗口）。',
    )
  }
  const before = container.scrollTop
  const delta = direction === 'up' ? -amount : direction === 'down' ? amount : 0
  if (direction === 'top') {
    container.scrollTo({ top: 0, behavior: 'instant' })
  } else if (direction === 'bottom') {
    container.scrollTo({ top: container.scrollHeight, behavior: 'instant' })
  } else {
    container.scrollBy({ top: delta, behavior: 'instant' })
  }
  const after = container.scrollTop
  await settle()
  const scope = container === pageScroller()
    ? '整页'
    : `${container.tagName.toLowerCase()} ${describeElement(container)}`
  const moved = Math.round(after - before)
  const exhausted = moved === 0
    ? '（未移动：该容器已到端点）'
    : ''
  return {
    text: `已滚动 ${scope}（${direction}，位移 ${moved}px，位置 ${Math.round(after)}/${container.scrollHeight}）${exhausted}。${autoDelta(ctx)}`,
  }
}

/** Scroll an arbitrary laid-out element into view without requiring it to be a scroll container. */
async function scrollIntoViewAction(args: Record<string, unknown>, ctx: ActionContext): Promise<ActionResult> {
  const selector = typeof args.selector === 'string' && args.selector.trim() !== '' ? args.selector.trim() : undefined
  if (selector === undefined) throw new ActionError('bad-args', 'selector 不能为空')
  const index = args.index === undefined ? 0 : args.index
  if (typeof index !== 'number' || !Number.isInteger(index) || index < 0) {
    throw new ActionError('bad-args', `index 必须是非负整数，收到 ${String(index)}`)
  }
  const block = args.block === undefined ? 'center' : args.block
  if (block !== 'start' && block !== 'center' && block !== 'end' && block !== 'nearest') {
    throw new ActionError('bad-args', `block 只支持 start/center/end/nearest，收到 ${String(block)}`)
  }

  let matches: Element[]
  try {
    matches = queryAllDeep(selector)
  } catch (cause) {
    throw new ActionError('bad-args', `selector 无效：${cause instanceof Error ? cause.message : String(cause)}`)
  }
  const el = matches[index]
  if (el === undefined) {
    throw new ActionError('action-failed', `选择器 ${selector} 共匹配 ${matches.length} 个元素，没有序号 ${index}。请调整选择器或 index。`)
  }
  const before = el.getBoundingClientRect()
  if (before.width <= 0 || before.height <= 0) {
    throw new ActionError('action-failed', `${selector} 的目标当前没有布局尺寸（可能隐藏或尚未加载）。请先 browser_wait 等它可见后再滚动。`)
  }

  el.scrollIntoView({ block, inline: 'nearest', behavior: 'instant' })
  await settle()
  const rect = el.getBoundingClientRect()
  const visibleWidth = Math.max(0, Math.min(rect.right, window.innerWidth) - Math.max(rect.left, 0))
  const visibleHeight = Math.max(0, Math.min(rect.bottom, window.innerHeight) - Math.max(rect.top, 0))
  const viewportRatio = rect.width > 0 && rect.height > 0
    ? Math.min(1, (visibleWidth * visibleHeight) / (rect.width * rect.height))
    : 0
  const geometry = [rect.left, rect.top, rect.width, rect.height].map(value => Math.round(value)).join(', ')
  const intersection = viewportRatio > 0
    ? `与视口几何相交约 ${Math.round(viewportRatio * 100)}%`
    : '当前与视口没有几何相交'
  return {
    text: `已按 ${block} 滚动到 ${selector} 的第 ${index + 1} 个匹配（共 ${matches.length} 个）：${describeElement(el)}。`
      + `${intersection}；矩形 [left, top, width, height] = [${geometry}]。`
      + `这里只报告几何位置，图片解码、祖先裁剪和遮挡仍需截图确认。${autoDelta(ctx)}`,
  }
}

/**
 * Pick what to scroll.
 *
 * `container: 'page'` forces the document; `'element'` requires `selector`;
 * the default (`'auto'`) hit-tests the viewport center and walks up to the
 * nearest overflowing box, which is what a user's wheel over a desktop window
 * does.
 *
 * @param args - tool args (`selector`, `container`).
 * @param ctx - action context.
 * @returns the scrollable element, or null when nothing can scroll.
 */
function scrollContainerArg(args: Record<string, unknown>): Element | null {
  const mode = args.container === undefined ? 'auto' : args.container
  if (mode !== 'auto' && mode !== 'page' && mode !== 'element' && mode !== 'largest') {
    throw new ActionError('bad-args', `container 只支持 auto/page/element/largest，收到 ${String(mode)}`)
  }
  if (mode === 'largest') return largestScrollable()
  const selector = typeof args.selector === 'string' && args.selector !== '' ? args.selector : undefined
  if (mode === 'page') return pageScroller()
  if (mode === 'element') {
    if (selector === undefined) throw new ActionError('bad-args', 'container=element 需要 selector')
    const el = queryAllDeep(selector)[0]
    if (el === undefined) throw new ActionError('action-failed', `未找到元素 ${selector}`)
    if (!isScrollContainer(el)) {
      throw new ActionError('action-failed', `${selector} 本身不是可滚动容器（没有溢出内容）`)
    }
    return el
  }
  if (selector !== undefined) {
    const el = queryAllDeep(selector)[0]
    if (el === undefined) throw new ActionError('action-failed', `未找到元素 ${selector}`)
    return scrollableAncestor(el)
  }
  // auto：从视口中心向上找最近的溢出容器（就是鼠标滚轮的行为）。
  const hit = deepElementFromPoint(window.innerWidth / 2, window.innerHeight / 2)
  const candidate = scrollableAncestor(hit)
  if (candidate !== null && isScrollContainer(candidate)) return candidate
  return pageScroller()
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

/**
 * Split a selector list on its **top-level** commas.
 *
 * `a, b:is(c, d)` has three selector levels' worth of commas but only one
 * top-level separator; splitting naively would invent bogus selectors.
 * @param selector - a CSS selector list.
 * @returns the individual selectors, trimmed and non-empty.
 */
function splitSelectorList(selector: string): string[] {
  const parts: string[] = []
  let depth = 0
  let current = ''
  for (const ch of selector) {
    if (ch === '(' || ch === '[') depth += 1
    else if (ch === ')' || ch === ']') depth = Math.max(0, depth - 1)
    if (ch === ',' && depth === 0) {
      parts.push(current)
      current = ''
      continue
    }
    current += ch
  }
  parts.push(current)
  return parts.map((part) => part.trim()).filter((part) => part !== '')
}

async function getTextAction(args: Record<string, unknown>): Promise<ActionResult> {
  const selector = typeof args.selector === 'string' && args.selector !== '' ? args.selector : undefined
  const dedupe = args.dedupe === true
  if (selector === undefined) {
    const truncated = truncate(dedupeText(pageText()), 8_000)
    return { text: truncated.text + (truncated.truncated > 0 ? `\n(截断 ${truncated.truncated} 字符)` : '') }
  }
  // 逐个选择器试命中并回报：只说「未找到元素」无法区分「选择器写错了」
  // 和「这几种写法都不在页面上」。
  const parts = splitSelectorList(selector)
  const counts: string[] = []
  let source: Element | null = null
  for (const part of parts) {
    let matches: Element[]
    try {
      matches = [...queryAllDeep(part)]
    } catch {
      counts.push(`${part} → 语法无效`)
      continue
    }
    counts.push(`${part} → ${matches.length}`)
    source ??= matches[0] ?? null
  }
  if (source === null) {
    return { text: `未找到元素。逐段命中：${counts.join('; ')}` }
  }
  // 保留换行的提取：pageText 会把整页压成一行，那让「相邻重复」无从判断，
  // 而广告拦截占位符恰恰是一段一段重复的。
  const raw = dedupe ? linePreservingText(source) : pageText(source)
  const truncated = truncate(dedupe ? dedupeText(raw) : raw, 8_000)
  return { text: truncated.text + (truncated.truncated > 0 ? `\n(截断 ${truncated.truncated} 字符)` : '') }
}

/**
 * Text of an element with its line structure intact.
 *
 * `innerText` already carries block boundaries; only intra-line runs are
 * collapsed. Falls back to `textContent` where `innerText` is unavailable.
 * @param root - element to read.
 * @returns newline-separated text.
 */
function linePreservingText(root: Element): string {
  const normalize = (text: string): string => text.replace(/[ \t\u00a0]+/g, ' ').trim()
  // jsdom（以及部分无布局环境）的 innerText 不插块级换行，只按 \n 拆会把整页
  // 压成一行。所以先看块级子元素：每块一行，块内再退回 innerText。
  const blocks = [...root.children].filter((child) => BLOCK_TAGS.has(child.tagName.toLowerCase()))
  if (blocks.length > 0) {
    const lines: string[] = []
    for (const block of blocks) {
      const text = normalize(block instanceof HTMLElement && typeof block.innerText === 'string' && block.innerText.includes('\n')
        ? block.innerText
        : block.textContent ?? '')
      if (text !== '') lines.push(...text.split('\n').map(normalize).filter((line) => line !== ''))
    }
    const own = normalize((root as HTMLElement).innerText ?? '')
    if (lines.length > 0) return lines.join('\n')
    void own
  }
  const source = root instanceof HTMLElement && typeof root.innerText === 'string'
    ? root.innerText
    : root.textContent ?? ''
  return source
    .split('\n')
    .map(normalize)
    .filter((line) => line !== '')
    .join('\n')
}

/**
 * Collapse adjacent duplicate lines (ad-block placeholders, repeated banners).
 *
 * Only *adjacent* runs collapse, so reading order survives: a page that says
 * the same thing in three separate sections still reads as three sections.
 * @param text - raw page text.
 * @returns text with runs folded to `line（×N）`.
 */
function dedupeText(text: string): string {
  const lines = text.split('\n')
  const out: string[] = []
  let previous: string | null = null
  let run = 0
  const flush = (): void => {
    if (previous === null) return
    out.push(run > 1 ? `${previous}（×${run}）` : previous)
  }
  for (const line of lines) {
    const key = line.trim()
    if (key !== '' && key === previous) {
      run += 1
      continue
    }
    flush()
    previous = key === '' ? null : key
    run = 1
  }
  flush()
  return out.join('\n')
}

/** 条件等待的默认上限（工具超时是 60s，留出余量）。 */
const DEFAULT_WAIT_TIMEOUT_MS = 10_000

/** 条件等待的轮询间隔：MutationObserver 之外的第二道保险（尺寸/样式变化）。 */
const WAIT_POLL_MS = 100

/** `state` 取值。 */
type WaitState = 'visible' | 'present' | 'hidden' | 'detached'

/**
 * Whether an element satisfies the requested wait state.
 * @param el - current match, if any.
 * @param state - required state.
 * @returns true when satisfied.
 */
function stateSatisfied(el: Element | undefined, state: WaitState): boolean {
  switch (state) {
    case 'present':
      return el !== undefined
    case 'visible':
      return el !== undefined && isVisible(el)
    case 'hidden':
      return el === undefined || !isVisible(el)
    case 'detached':
      return el === undefined
    default:
      return false
  }
}

async function waitAction(args: Record<string, unknown>): Promise<ActionResult> {
  const ms = typeof args.ms === 'number' && args.ms > 0 ? args.ms : 0
  const selector = typeof args.selector === 'string' && args.selector !== '' ? args.selector : undefined
  if (selector === undefined) {
    await settle()
    if (ms > 0) await sleep(ms)
    return { text: `页面已稳定${ms > 0 ? `（额外等待 ${ms}ms）` : ''}。` }
  }

  const rawState = args.state === undefined ? 'visible' : args.state
  if (rawState !== 'visible' && rawState !== 'present' && rawState !== 'hidden' && rawState !== 'detached') {
    throw new ActionError('bad-args', `state 只支持 visible/present/hidden/detached，收到 ${String(rawState)}`)
  }
  const state: WaitState = rawState
  const timeoutMs = typeof args.timeoutMs === 'number' && args.timeoutMs > 0
    ? Math.floor(args.timeoutMs)
    : DEFAULT_WAIT_TIMEOUT_MS
  const quietMs = typeof args.quietMs === 'number' && args.quietMs >= 0
    ? Math.floor(args.quietMs)
    : 0

  const match = (): Element | undefined => queryAllDeep(selector)[0]
  const started = Date.now()
  // MutationObserver 立刻感知 DOM 变化，轮询再兜住「尺寸/样式变化」这类
  // 不产生 mutation 的状态切换（桌面窗口的展开动画就是这样）。
  let pending: MutationObserver | null = null
  try {
    if (typeof MutationObserver === 'function') {
      pending = new MutationObserver(() => {})
      pending.observe(document.documentElement, {
        childList: true,
        subtree: true,
        attributes: true,
        characterData: true,
      })
    }
    for (;;) {
      if (stateSatisfied(match(), state)) {
        const waited = Date.now() - started
        // quietMs 是「等到之后还要静止多久」的可选项，默认 0 不拖慢常见路径。
        if (quietMs > 0) await sleep(quietMs)
        return { text: `已等到 ${selector} 变为 ${state}（${waited}ms）。` }
      }
      if (Date.now() - started >= timeoutMs) {
        const present = match() !== undefined
        throw new ActionError(
          'action-failed',
          `等待 ${selector} 变为 ${state} 超时（${timeoutMs}ms）：该元素当前${present ? '存在但状态不符' : '不存在'}。`,
        )
      }
      await sleep(WAIT_POLL_MS)
    }
  } finally {
    pending?.disconnect()
  }
}

/** 受限 DOM 操作：Firefox MV3 禁止 eval，用预编译操作代替任意 JS。 */
async function evaluateAction(args: Record<string, unknown>, ctx: ActionContext): Promise<ActionResult> {
  const action = typeof args.action === 'string' ? args.action : ''
  const selector = typeof args.selector === 'string' && args.selector !== '' ? args.selector : ''
  const index = args.index === undefined ? 0 : numberArg(args, 'index')

  switch (action) {
    case 'count':
      if (selector === '') throw new ActionError('bad-args', 'selector 不能为空')
      return { text: String(queryAllDeep(selector).length) }
    case 'getText': {
      if (selector === '') throw new ActionError('bad-args', 'selector 不能为空')
      const el = queryAllDeep(selector)[index]
      return { text: el?.textContent?.trim() ?? '未找到元素' }
    }
    case 'click': {
      if (selector === '') throw new ActionError('bad-args', 'selector 不能为空')
      return performClick({ selector, index, expectedTarget: args.expectedTarget }, ctx, 'browser_evaluate click')
    }
    case 'setValue': {
      if (selector === '') throw new ActionError('bad-args', 'selector 不能为空')
      const value = typeof args.value === 'string' ? args.value : ''
      const el = queryAllDeep(selector)[index]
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
      return { text: `已设置 ${selector}[${index}] ${targetDescription(el)} 的值${autoDelta(ctx)}` }
    }
    case 'querySelectorAll': {
      if (selector === '') throw new ActionError('bad-args', 'selector 不能为空')
      const all = queryAllDeep(selector)
      if (all.length === 0) return { text: '(无匹配元素)' }
      const shown = all.slice(0, QUERY_LIST_LIMIT)
      const items = shown.map((el, i) => {
        const href = el instanceof HTMLAnchorElement ? el.href : undefined
        return `[${i}] ${targetDescription(el)}${href === undefined ? '' : ` → ${href}`}`
      })
      // 静默截断会让模型以为「就这么多」：B 站每周必看有一百多个卡片，
      // 只看到 50 个却没提示，结论必然错。
      const header = all.length > shown.length
        ? `共 ${all.length} 个匹配，显示前 ${shown.length} 个（用 index 或更具体的选择器缩小范围）`
        : `共 ${all.length} 个匹配`
      return { text: `${header}\n${items.join('\n')}` }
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
