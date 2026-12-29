/**
 * Structured page snapshot: the page as addressable text.
 *
 * The snapshot is what the model *addresses* — URL/title, main content, a
 * numbered interactive inventory, and form fields (sensitive values masked) —
 * rendered under a hard character budget. `delta` mode returns only what
 * changed since the last snapshot, and stable element ids keep the model's
 * addressing valid across snapshots.
 *
 * It is not the only view: `browser_screenshot` returns the rendered page as a
 * native image block, which is cheaper and more accurate for canvas surfaces,
 * charts, icon-only shells, and desktop-style layouts. Text remains the better
 * choice when exact strings or precise element targets matter.
 *
 * @module
 */

import { collectInteractiveWithStats, mainText, pageText, truncate } from './extract.ts'
import { contextOf } from './context.ts'
import { queryAllDeep } from './dom.ts'
import { ElementIds } from './ids.ts'
import { isSensitiveField, maskValue } from './privacy.ts'

/** Role label per element kind (model-facing vocabulary). */
function roleOf(el: Element): string {
  const role = el.getAttribute('role')
  if (role !== null && role !== '') return role
  if (el instanceof HTMLAnchorElement) return 'link'
  if (el instanceof HTMLButtonElement) return 'button'
  if (el instanceof HTMLInputElement) {
    switch (el.type) {
      case 'checkbox': return 'checkbox'
      case 'radio': return 'radio'
      default: return 'input'
    }
  }
  if (el instanceof HTMLSelectElement) return 'select'
  if (el instanceof HTMLTextAreaElement) return 'textarea'
  if (el instanceof HTMLElement && el.isContentEditable) return 'contenteditable'
  return el.tagName.toLowerCase()
}

/** One numbered interactive element. */
interface InventoryItem {
  index: number
  role: string
  name: string
  /**
   * 拥有这个控件的「记录容器」标题（卡片/列表行）。卡片网格里一堆同名按钮
   * 靠它区分归属：`button "更新" ← 卡片"轻阅读"`。
   */
  context?: string
  disabled?: boolean
  checked?: boolean
  selected?: boolean
  href?: string
  inViewport: boolean
}

/** One numbered form field with its (masked) value. */
interface FormFieldView {
  index: number
  label: string
  kind: string
  value: string
  /** 原始值非空。与 `masked` 独立：掩码是「不许看」，不是「有值」。 */
  filled: boolean
  /** 敏感字段：值永不回显。 */
  masked: boolean
  /** 占位提示：空的输入框也会显示它，必须与真实值分开，否则会把提示当成已填。 */
  placeholder?: string
  required?: boolean
}

/** One page snapshot. */
export interface SnapshotView {
  version: number
  url: string
  title: string
  ready: 'complete' | 'loading'
  main: string
  items: InventoryItem[]
  forms: FormFieldView[]
  /** ids that changed since the last snapshot (delta mode). */
  changed: number[]
  /** ids that disappeared since the last snapshot (delta mode). */
  removed: number[]
  /** 旧编号大量失效（不是「页面变了」—— 存活元素的编号从不改变）。 */
  reindexed: boolean
  /** 本快照使用的编号范围（重排提示与报错文案用）。 */
  liveRange?: { min: number; max: number }
  /** Budget accounting: characters cut from main text and items/forms dropped by count caps. */
  truncated: {
    mainChars: number
    itemsDropped: number
    formsDropped: number
    /** 无名容器被剪掉的数量（否则飞牛这类桌面页大半条目是 `div "div"`）。 */
    unnamedDropped: number
    /** 只承载大段文本的布局容器被剪掉的数量。 */
    containerDropped: number
  }
  /** 总预算（渲染封顶用）。 */
  budgetChars: number
  /** The exact element behind a scoped selector; a replacement starts a new baseline. */
  region?: { selector: string; element: Element }
}

/** Snapshot budgets: negotiated with the plugin via hello caps. */
export interface SnapshotBudget {
  maxItems: number
  maxForms: number
  maxChars: number
}

/** Options for one snapshot build. */
export interface SnapshotOptions {
  delta?: boolean
  region?: string
  budget: SnapshotBudget
}

export class SnapshotRegionError extends Error {
  constructor(readonly code: 'bad-args' | 'action-failed', message: string) {
    super(message)
  }
}

function resolveRegion(selector: string): Element {
  if (selector.split('>>>').some((part) => part.trim() === '')) {
    throw new SnapshotRegionError('bad-args', 'region 需要非空的 CSS 选择器。')
  }
  let region: Element | undefined
  try {
    region = queryAllDeep(selector)[0]
  } catch {
    throw new SnapshotRegionError('bad-args', `区域选择器语法无效：${selector}`)
  }
  if (region === undefined) throw new SnapshotRegionError('action-failed', `未找到指定区域：${selector}`)
  return region
}

/** Headline for a link: same-origin relative path, else host + path. */
function hrefHeadline(href: string): string {
  try {
    const url = new URL(href, document.baseURI)
    return url.origin === location.origin ? `${url.pathname}${url.search}` : `${url.host}${url.pathname}`
  } catch {
    return href
  }
}

/**
 * Build a snapshot of the current page.
 *
 * Reconciles the stable id registry, collects the inventory (viewport-first,
 * capped), extracts main content (budgeted), and — in delta mode — diffs
 * against the previous snapshot.
 *
 * @param ids - the stable id registry (one per content-script lifetime).
 * @param options - delta flag, region selector, and negotiated budgets.
 * @param last - previous snapshot view, or null for the first snapshot.
 * @returns the snapshot view.
 */
export function buildSnapshot(ids: ElementIds, options: SnapshotOptions, last: SnapshotView | null): SnapshotView {
  const selector = options.region?.trim()
  const region = selector === undefined ? undefined : resolveRegion(selector)
  const scan = collectInteractiveWithStats(region ?? document)
  const elements = scan.elements
  const { removed } = ids.assign(elements, region)
  // 「编号重排」只该在**旧编号真的失效了一大片**时提示：元素存活期间 id 不变，
  // 所以页面大改（新增很多元素）不影响模型手上的编号，旧判据 added+removed
  // 让它每次都白喊一轮「请以最新快照编号为准」。
  const previousCount = last === null ? 0 : last.items.length + last.forms.length
  const reindexed = last !== null && previousCount > 0 && removed > previousCount * 0.5
  // Stable viewport-first partition. Reuse the inventory's layout reads for
  // both order and form visibility, even inside open shadow roots.
  const ordered: Element[] = []
  const offscreen: Element[] = []
  const formElements: (HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement)[] = []
  let min = Infinity
  let max = -Infinity
  for (const el of elements) {
    const bucket = scan.inViewport.has(el) ? ordered : offscreen
    if (bucket.length < options.budget.maxItems) bucket.push(el)
    if ((el instanceof HTMLInputElement && el.type !== 'hidden') || el instanceof HTMLSelectElement || el instanceof HTMLTextAreaElement) {
      formElements.push(el)
    }
    const id = ids.indexOf(el)!
    if (id < min) min = id
    if (id > max) max = id
  }
  const live = elements.length === 0 ? undefined : { min, max }
  for (const el of offscreen) {
    if (ordered.length >= options.budget.maxItems) break
    ordered.push(el)
  }

  const items: InventoryItem[] = []
  for (const el of ordered) {
    const index = ids.indexOf(el)
    if (index === undefined) continue
    const item: InventoryItem = {
      index,
      role: roleOf(el),
      name: scan.nameOf(el),
      inViewport: scan.inViewport.has(el),
    }
    const context = contextOf(el, region)
    if (context !== undefined) item.context = context
    if (el instanceof HTMLButtonElement && el.disabled) item.disabled = true
    if (el instanceof HTMLInputElement) {
      if (el.disabled) item.disabled = true
      if (el.type === 'checkbox' || el.type === 'radio') item.checked = el.checked
    }
    if (el instanceof HTMLOptionElement && el.selected) item.selected = true
    if (el instanceof HTMLAnchorElement && el.href !== '') item.href = hrefHeadline(el.href)
    items.push(item)
  }

  const forms: FormFieldView[] = []
  for (const el of formElements) {
    if (forms.length >= options.budget.maxForms) break
    const index = ids.indexOf(el)
    if (index === undefined) continue
    const masked = isSensitiveField(el)
    const value = el instanceof HTMLSelectElement ? selectedText(el) : el.value
    const placeholder = placeholderOf(el)
    forms.push({
      index,
      label: scan.nameOf(el),
      kind: el instanceof HTMLInputElement ? el.type : el.tagName.toLowerCase(),
      value: masked ? maskValue(value) : value.slice(0, 120),
      filled: value !== '',
      masked,
      ...placeholder === undefined ? {} : { placeholder },
      ...el instanceof HTMLInputElement && el.required ? { required: true } : {},
    })
  }

  const mainSource = region === undefined ? mainText(document) : pageText(region)
  const mainBudget = Math.floor(options.budget.maxChars * 0.5)
  const main = truncate(mainSource, mainBudget)

  const changed = new Set<number>()
  const removedIds: number[] = []
  if (options.delta === true && last !== null) {
    const lastItems = new Map(last.items.map((item) => [item.index, item]))
    const lastForms = new Map(last.forms.map((form) => [form.index, form]))
    const currentIndexes = new Set([...items, ...forms].map((item) => item.index))
    if (last.main !== main.text || last.url !== location.href || last.title !== document.title) {
      changed.add(-1) // -1 = 正文/标题/URL 变化（渲染时说明）
    }
    for (const item of items) {
      const before = lastItems.get(item.index)
      if (before === undefined || !sameItem(before, item)) changed.add(item.index)
    }
    for (const index of new Set([...lastItems.keys(), ...lastForms.keys()])) {
      if (!currentIndexes.has(index)) removedIds.push(index)
    }
    for (const form of forms) {
      const before = lastForms.get(form.index)
      if (before === undefined || !sameForm(before, form)) changed.add(form.index)
    }
  }

  return {
    version: (last?.version ?? 0) + 1,
    url: location.href,
    title: document.title,
    ready: document.readyState === 'complete' ? 'complete' : 'loading',
    main: main.text,
    items,
    forms,
    changed: [...changed],
    removed: options.delta === true ? removedIds : [],
    reindexed,
    ...live === undefined ? {} : { liveRange: live },
    truncated: {
      mainChars: main.truncated,
      itemsDropped: Math.max(0, elements.length - options.budget.maxItems),
      formsDropped: Math.max(0, formElements.length - options.budget.maxForms),
      unnamedDropped: scan.droppedUnnamed,
      containerDropped: scan.droppedContainers,
    },
    budgetChars: options.budget.maxChars,
    ...selector === undefined ? {} : { region: { selector, element: region! } },
  }
}

function selectedText(select: HTMLSelectElement): string {
  return [...select.selectedOptions].map((option) => option.textContent ?? '').join(', ')
}

/**
 * The placeholder an input advertises.
 *
 * A password field's placeholder ("密码") is what the user sees while the field
 * is empty, so reporting it separately is the only way the model can tell
 * "nothing typed yet" from "filled in".
 * @param el - form element.
 * @returns the trimmed placeholder, or undefined when there is none.
 */
function placeholderOf(el: Element): string | undefined {
  if (!(el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement)) return undefined
  const text = el.placeholder.trim()
  return text === '' ? undefined : text.slice(0, 60)
}

/**
 * Render one form field's value honestly.
 *
 * The previous renderer wrote `••••` whenever the field was *sensitive*, which
 * made an empty password box look filled — and sent the model down the wrong
 * branch (click "log in" without typing anything). Sensitivity and emptiness
 * are different facts and are now stated separately.
 * @param form - the field view.
 * @returns the `值=` fragment, without the leading space.
 */
function renderFieldValue(form: FormFieldView): string {
  if (!form.masked) return `值="${form.value}"`
  return form.filled ? '值="(已填写，已隐藏)"' : '值=""'
}

function sameItem(a: InventoryItem, b: InventoryItem): boolean {
  return a.role === b.role && a.name === b.name && a.href === b.href
    && a.context === b.context && a.selected === b.selected
    && a.disabled === b.disabled && a.checked === b.checked && a.inViewport === b.inViewport
}

function sameForm(a: FormFieldView, b: FormFieldView): boolean {
  return a.label === b.label && a.kind === b.kind && a.value === b.value && a.masked === b.masked
    && a.filled === b.filled && a.placeholder === b.placeholder && a.required === b.required
}

/**
 * Render a snapshot as the model-facing text (the whole snapshot is one text
 * block; no images anywhere).
 * @param view - snapshot to render.
 * @param delta - whether this is a delta render (changes only).
 * @returns the text payload.
 */
/** 编号范围的人读形式；没有存活元素时说明为空。 */
function rangeText(view: SnapshotView): string {
  const live = view.liveRange
  if (live === undefined) return '(无可操作元素)'
  return live.min === live.max ? `${live.min}` : `${live.min}–${live.max}`
}

/** 渲染结果的整体预算：主文/清单之外的部分（标题、URL、包装行）也计入。 */
function capRendered(text: string, budgetChars: number): string {
  if (text.length <= budgetChars) return text
  return `${text.slice(0, budgetChars)}…(已按预算截断)`
}

export function renderSnapshot(view: SnapshotView, delta: boolean): string {
  const lines: string[] = []
  if (delta) {
    lines.push(`页面变化 v${view.version} (${view.url})`)
    if (view.reindexed) lines.push(`（页面元素大量消失，部分旧编号已失效；当前有效编号 ${rangeText(view)}）`)
    if (view.changed.includes(-1)) lines.push('正文/标题/URL 发生变化')
    const elementChanges = view.changed.filter((id) => id !== -1)
    if (elementChanges.length > 0) {
      // 带上名称/角色：只列编号的话模型还得再花一轮快照才知道变了什么。
      const items = new Map(view.items.map((item) => [item.index, item]))
      const forms = new Map(view.forms.map((form) => [form.index, form]))
      lines.push('变化的元素:')
      for (const id of elementChanges) {
        const item = items.get(id)
        const form = forms.get(id)
        if (item !== undefined) {
          const nameText = item.name === '' ? '(未命名)' : `"${item.name}"`
          const contextText = item.context === undefined ? '' : ` ← ${item.context}`
          lines.push(`  [${id}] ${item.role} ${nameText}${item.href !== undefined ? ` → ${item.href}` : ''}${contextText}${form?.masked ? ` ${renderFieldValue(form)}` : ''}`)
          continue
        }
        if (form !== undefined) {
          lines.push(`  [${id}] 表单 ${form.label} (${form.kind}) ${renderFieldValue(form)}`)
          continue
        }
        lines.push(`  [${id}]`)
      }
    }
    if (view.removed.length > 0) lines.push(`消失的元素: ${view.removed.join(', ')}`)
    if (view.changed.length === 0 && view.removed.length === 0) lines.push('(无可见变化)')
    lines.push('如需完整快照，请不带 delta 重新调用 browser_snapshot。')
    return capRendered(lines.join('\n'), view.budgetChars)
  }
  lines.push(`标题: ${view.title || '(无标题)'}`)
  lines.push(`URL: ${view.url}`)
  lines.push(`状态: ${view.ready}${view.reindexed ? `（页面元素大量消失，部分旧编号已失效；当前有效编号 ${rangeText(view)}）` : ''}`)
  if (view.main.length > 0) {
    lines.push('')
    lines.push('正文:')
    lines.push(view.main)
  }
  if (view.items.length > 0) {
    lines.push('')
    lines.push('交互元素:')
    for (const item of view.items) {
      const state = [
        item.disabled === true ? '禁用' : undefined,
        item.checked === true ? '已勾选' : undefined,
        item.inViewport ? undefined : '视口外',
      ].filter((x) => x !== undefined).join('/')
      const stateText = state === '' ? '' : ` [${state}]`
      const hrefText = item.href !== undefined ? ` → ${item.href}` : ''
      // 无名控件仍保留编号（可以点），但明说没有名字，模型才不会以为名字丢了。
      const nameText = item.name === '' ? '(未命名)' : `"${item.name}"`
      // ← 附上所属卡片：卡片网格里一堆同名按钮，没有这条就无法判断归属。
      const contextText = item.context === undefined ? '' : ` ← ${item.context}`
      lines.push(`  [${item.index}] ${item.role} ${nameText}${stateText}${hrefText}${contextText}`)
    }
  }
  if (view.forms.length > 0) {
    lines.push('')
    lines.push('表单字段:')
    for (const form of view.forms) {
      const placeholder = form.placeholder === undefined ? '' : ` 占位="${form.placeholder}"`
      lines.push(`  [${form.index}] ${form.label} (${form.kind}) ${renderFieldValue(form)}${placeholder}${form.required === true ? ' 必填' : ''}`)
    }
  }
  const notes: string[] = []
  if (view.truncated.mainChars > 0) notes.push(`正文截断 ${view.truncated.mainChars} 字符`)
  if (view.truncated.itemsDropped > 0) notes.push(`另有 ${view.truncated.itemsDropped} 个元素未列出`)
  if (view.truncated.formsDropped > 0) notes.push(`另有 ${view.truncated.formsDropped} 个表单字段未列出`)
  if (view.truncated.unnamedDropped > 0) notes.push(`已忽略 ${view.truncated.unnamedDropped} 个没有名字的容器`)
  if (view.truncated.containerDropped > 0) notes.push(`已忽略 ${view.truncated.containerDropped} 个纯文本布局容器`)
  if (notes.length > 0) lines.push(`\n(${notes.join('；')}。需要更多内容请用 browser_get_text 或指定 region。)`)
  return capRendered(lines.join('\n'), view.budgetChars)
}
