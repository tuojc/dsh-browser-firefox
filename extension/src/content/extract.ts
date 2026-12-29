/**
 * Text extraction primitives for the page snapshot: visibility, accessible
 * names, interactive inventory, main-content heuristic, and truncation helpers.
 *
 * A page is not always a document of links and buttons. Desktop-style web apps
 * (fnOS, AstroCollab, and any "browser desktop" shell) render windows and docks
 * out of `div`s with `cursor: pointer`, wrap controls in Web Components, and
 * use icon-only buttons. Collecting them naively produces an inventory where
 * most entries are anonymous `div`s, which wastes the snapshot budget and gives
 * the model nothing to address. The rules here are therefore:
 *
 * - semantic controls (a/button/input/role/tabindex/onclick) always count;
 * - a generic container counts only when it has a usable name and does not
 *   merely wrap an already-inventoried control;
 * - a generic container that only holds a paragraph's worth of text is a
 *   layout box, not a target — its children are inventoried instead;
 * - open shadow roots are searched too, because a Web Component's controls live
 *   behind a boundary that `document.querySelectorAll` does not cross.
 *
 * @module
 */

import { openShadowRoot } from './dom.ts'

/** Every element type the model may be asked to operate on. */
const INTERACTIVE_SELECTOR = [
  'a',
  'button',
  'input:not([type="hidden"])',
  'select',
  'textarea',
  '[role="button"]',
  '[role="link"]',
  '[role="checkbox"]',
  '[role="radio"]',
  '[role="tab"]',
  '[role="menuitem"]',
  '[role="option"]',
  '[role="switch"]',
  'summary',
  '[contenteditable="true"]',
  '[contenteditable=""]',
  '[onclick]',
  '[tabindex]:not([tabindex="-1"])',
  'label',
].join(', ')

/**
 * Containers that only become targets through a `cursor: pointer` heuristic.
 * A desktop shell is built almost entirely from these, which is why they need
 * the name/child filters below rather than blanket inclusion.
 */
const GENERIC_TAGS = new Set(['div', 'span', 'li', 'p', 'em', 'i', 'b', 'strong'])

/** Tags scanned for the pointer heuristic (a subset of {@link GENERIC_TAGS}). */
const POINTER_SELECTOR = 'div, span, li, p, em, i, b, strong'

/** A generic element carrying more text than this is a layout box, not a target. */
const MAX_GENERIC_TEXT_CHARS = 240

/** Default cap on one item's rendered name/state text. */
const MAX_ITEM_NAME_CHARS = 80

/** How deep open shadow roots are followed (guards hostile nesting). */
const MAX_SHADOW_DEPTH = 6

/**
 * Whether an element is visible to the user: not display/visibility/opacity
 * hidden and occupying layout space.
 * @param el - candidate element.
 * @returns true when the element renders.
 */
export function isVisible(el: Element, rect = el.getBoundingClientRect()): boolean {
  if (!(el instanceof HTMLElement)) return false
  // display:none 元素的 rect 全零，先查 rect 可以省掉一次 getComputedStyle。
  if (rect.width <= 0 || rect.height <= 0) return false
  const style = getComputedStyle(el)
  if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') return false
  return true
}

/**
 * Whether the element is excluded from the accessibility tree.
 *
 * A desktop shell keeps hidden panels in the DOM behind `aria-hidden`/`inert`;
 * listing them hands the model targets that cannot be clicked.
 *
 * @param el - candidate element.
 * @returns true when the element or an ancestor marks it as not rendered for users.
 */
export function isA11yHidden(el: Element): boolean {
  let current: Element | null = el
  while (current !== null) {
    if (current.getAttribute('aria-hidden') === 'true') return true
    if (current.hasAttribute('inert')) return true
    if (current instanceof HTMLElement && current.hidden) return true
    current = current.parentElement
  }
  return false
}

/**
 * Whether the element is inside the current viewport (used to order the
 * inventory: what the user sees comes first).
 * @param el - element.
 * @returns true when any part is within the viewport.
 */
export function isInViewport(el: Element, rect = el.getBoundingClientRect()): boolean {
  return rect.bottom >= 0 && rect.top <= window.innerHeight && rect.right >= 0 && rect.left <= window.innerWidth
}

/** Normalize whitespace and trim. */
function clean(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}

/**
 * Text of an element: innerText when available (browsers), textContent
 * otherwise (jsdom/edge cases).
 * @param el - element.
 * @returns the element's text.
 */
function elementText(el: Element): string {
  return (el instanceof HTMLElement ? el.innerText : undefined) ?? el.textContent ?? ''
}

/**
 * Truncate text at a character budget, marking the cut.
 * @param text - source text.
 * @param max - maximum characters.
 * @returns `{ text, truncated }` with `truncated` counting removed characters.
 */
export function truncate(text: string, max: number): { text: string; truncated: number } {
  if (text.length <= max) return { text, truncated: 0 }
  return { text: `${text.slice(0, max)}…`, truncated: text.length - max }
}

/**
 * Whether a text is a placeholder rather than a name.
 *
 * One or two ASCII characters is what sloppy markup leaves behind
 * (`<a href="/video/BV…">a</a>`); real labels in that range are rare enough
 * that falling through to a better source is the right trade.
 * @param text - already-normalized element text.
 * @returns true when the text carries no identity.
 */
function isPlaceholderText(text: string): boolean {
  return text.length <= 2 && /^[\x20-\x7e]+$/.test(text) && !/[0-9]/.test(text)
}

/**
 * The last meaningful path segment of an href.
 *
 * Used only as a link's last-resort name, so it must skip the noise that makes
 * a URL useless as a label: an empty path, a bare `/`, and a query string.
 * @param href - the anchor's href attribute (may be relative).
 * @returns a short identifier such as `BV1pB15zkET9`, or '' when none.
 */
function hrefTail(href: string): string {
  const withoutQuery = href.split(/[?#]/)[0] ?? ''
  const segments = withoutQuery.split('/').filter((part) => part !== '')
  return clean(segments[segments.length - 1] ?? '')
}

/** CSS.escape with a fallback for environments that lack it (jsdom). */
function cssEscape(value: string): string {
  if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') return CSS.escape(value)
  return value.replace(/[^a-zA-Z0-9_-]/g, (ch) => `\\${ch}`)
}

/**
 * A name found on a descendant: an icon-only container carries its label on a
 * nested `svg > title`, `img[alt]`, or `[aria-label]`, which is how desktop
 * shells annotate dock icons.
 * @param el - container to scan.
 * @returns a trimmed name, or '' when the subtree offers none.
 */
function descendantName(el: Element): string {
  for (const child of el.querySelectorAll('[aria-label], [title], img[alt], svg title')) {
    const candidate = child.getAttribute('aria-label')
      ?? child.getAttribute('title')
      ?? (child instanceof HTMLImageElement ? child.alt : null)
      ?? child.textContent
    const text = candidate === null ? '' : clean(candidate)
    if (text !== '') return truncate(text, MAX_ITEM_NAME_CHARS).text
  }
  return ''
}

/**
 * The accessible name of an element, following the ARIA precedence chain
 * (aria-label → aria-labelledby → label[for] → own text → descendant label →
 * title → placeholder/alt).
 *
 * An element with no name at all returns `''` rather than its tag name: a
 * snapshot entry reading `div "div"` told the model nothing and still consumed
 * a slot in the inventory.
 *
 * @param el - element.
 * @returns a ≤80-char name, or '' when the element has none.
 */
export function accessibleName(el: Element, boundary?: Element): string {
  const ariaLabel = el.getAttribute('aria-label')
  if (ariaLabel !== null && ariaLabel.trim() !== '') return truncate(clean(ariaLabel), MAX_ITEM_NAME_CHARS).text

  const labelledBy = el.getAttribute('aria-labelledby')
  if (labelledBy !== null) {
    const tree = el.getRootNode()
    const root = tree instanceof ShadowRoot ? tree : document
    const ref = root.getElementById(labelledBy.split(/\s+/)[0] ?? '')
    const refText = ref !== null && (boundary === undefined || boundary.getRootNode() !== tree || boundary.contains(ref))
      ? ref.textContent ?? '' : ''
    if (refText !== undefined && refText.trim() !== '') return truncate(clean(refText), MAX_ITEM_NAME_CHARS).text
  }

  if (el instanceof HTMLInputElement && el.id !== '') {
    const tree = el.getRootNode()
    const root = boundary !== undefined && boundary.getRootNode() === tree
      ? boundary : tree instanceof ShadowRoot ? tree : document
    const label = root.querySelector<HTMLLabelElement>(`label[for="${cssEscape(el.id)}"]`)
    const labelText = label?.textContent
    if (labelText !== undefined && labelText.trim() !== '') return truncate(clean(labelText), MAX_ITEM_NAME_CHARS).text
  }

  const ownText = el instanceof HTMLInputElement ? '' : el.textContent
  const own = ownText === undefined ? '' : clean(ownText)
  // 「无意义占位文本」不算名字：B 站的视频链接正文就是一个字面量 "a"，把它
  // 当名字得到 `link "a"`，比退到 href 末段（BV 号）还没信息量。
  if (own !== '' && !isPlaceholderText(own)) return truncate(own, MAX_ITEM_NAME_CHARS).text

  // label 自身为空时，选项文本常在 label 后的兄弟元素（如 icourse163：空 label 包隐藏 input + 兄弟 span 文本）
  if (el instanceof HTMLLabelElement && el !== boundary) {
    const sibText = el.nextElementSibling?.textContent?.trim()
    if (sibText !== undefined && sibText !== '') return truncate(clean(sibText), MAX_ITEM_NAME_CHARS).text
  }

  // 图标容器与纯图标链接：名字在 svg > title / img[alt] / 子元素 aria-label 上。
  // 不再限定泛型标签——B 站的视频链接内部只有一张封面图，越限越漏。
  const inner = descendantName(el)
  if (inner !== '') return inner

  const title = el.getAttribute('title')
  if (title !== null && title.trim() !== '') return truncate(clean(title), MAX_ITEM_NAME_CHARS).text

  if (el instanceof HTMLInputElement) {
    // Button-like inputs carry their label in `value`; other inputs never use
    // the current value as a name (it is data, not identity — and for
    // password/credit fields it would leak the secret into the snapshot).
    const buttonLike = el.type === 'submit' || el.type === 'button' || el.type === 'reset'
    if (buttonLike && el.value !== '') return truncate(clean(el.value), MAX_ITEM_NAME_CHARS).text
    if (el.placeholder !== '') return truncate(clean(el.placeholder), MAX_ITEM_NAME_CHARS).text
    if (el.alt !== '') return truncate(clean(el.alt), MAX_ITEM_NAME_CHARS).text
    return truncate(clean(el.type), MAX_ITEM_NAME_CHARS).text
  }

  // 链接的最后一道回退：href 末段。视频页的 `/video/BV1pB15zkET9` 至少给出
  // 一个可区分、可复述的标识，比 `link "a"` 有用得多。
  if (el instanceof HTMLAnchorElement) {
    const tail = hrefTail(el.getAttribute('href') ?? '')
    if (tail !== '') return truncate(tail, MAX_ITEM_NAME_CHARS).text
  }

  return ''
}

/** Inventory plus the reasons items were left out (reported to the model). */
export interface InteractiveScan {
  /** Addressable elements in document order. */
  elements: Element[]
  /** Per-scan layout and label reads; never reused across snapshots. */
  inViewport: Set<Element>
  nameOf: (el: Element) => string
  /** Generic containers dropped because they had no usable name. */
  droppedUnnamed: number
  /** Generic containers dropped because they only held a block of text. */
  droppedContainers: number
}

/**
 * Collect the page's interactive elements, including those inside open shadow
 * roots, deduplicated and visibility/name filtered.
 *
 * @param root - document or element to scan.
 * @returns the inventory and drop reasons.
 */
export function collectInteractiveWithStats(root: Document | Element): InteractiveScan {
  const seen = new Set<Element>()
  const elements: Element[] = []
  const inViewport = new Set<Element>()
  const names = new Map<Element, string>()
  const nameOf = (el: Element): string => {
    let name = names.get(el)
    if (name === undefined) {
      name = accessibleName(el, root instanceof Element ? root : undefined)
      names.set(el, name)
    }
    return name
  }
  let droppedUnnamed = 0
  let droppedContainers = 0

  const push = (el: Element): void => {
    if (seen.has(el)) return
    seen.add(el)
    if (isA11yHidden(el)) return
    const rect = el.getBoundingClientRect()
    if (!isVisible(el, rect)) return
    if (isInViewport(el, rect)) inViewport.add(el)
    elements.push(el)
  }

  /** A generic container is worth listing only when it names itself. */
  const admitGeneric = (el: Element): boolean => {
    const name = nameOf(el)
    if (name === '') {
      droppedUnnamed += 1
      return false
    }
    const text = clean(el.textContent ?? '')
    if (text.length > MAX_GENERIC_TEXT_CHARS) {
      droppedContainers += 1
      return false
    }
    return true
  }

  // A selector can target a control or shadow host itself, not just a container.
  function* includingRoot(scope: Document | Element | ShadowRoot, selector: string): Iterable<Element> {
    if (scope instanceof Element && scope.matches(selector)) yield scope
    yield* scope.querySelectorAll(selector)
  }

  const scan = (scope: Document | Element | ShadowRoot, depth: number): void => {
    // 1. 语义交互元素（a/button/input/role/onclick/tabindex/label 等）
    for (const el of includingRoot(scope, INTERACTIVE_SELECTOR)) {
      // 泛型标签即使带了 role/tabindex/onclick 也要过名字与体量这两关：
      // 飞牛桌面上同一个图标会以 `button` + 若干 `div` 的形式重复出现，
      // 无名的那些以前被渲染成 `div "div"`，纯属占预算。
      if (GENERIC_TAGS.has(el.tagName.toLowerCase())) {
        if (el.querySelector(INTERACTIVE_SELECTOR) !== null) continue
        if (!admitGeneric(el)) continue
      }
      push(el)
    }
    // 2. cursor:pointer 启发式：捕获「事件委托」的可点击元素（div/span/li/p 等，
    //    元素本身无 onclick/tabindex/role，但 CSS 标了 pointer 表示可点击）。
    const candidates: HTMLElement[] = []
    for (const el of includingRoot(scope, POINTER_SELECTOR)) {
      if (seen.has(el)) continue
      if (!(el instanceof HTMLElement)) continue
      if (getComputedStyle(el).cursor !== 'pointer') continue
      candidates.push(el)
    }
    const pointerSet = new Set(candidates)
    for (const el of candidates) {
      // 父子去重：只处理最外层 pointer 容器。
      let hasPointerAncestor = false
      let parent = el === scope ? null : el.parentElement
      while (parent !== null) {
        if (pointerSet.has(parent)) { hasPointerAncestor = true; break }
        if (parent === scope) break
        parent = parent.parentElement
      }
      if (hasPointerAncestor) continue
      // 容器只是包着一个已经入册的控件时跳过它：飞牛桌面上同一个图标既
      // 出现在 button 里又出现在外层 div 里，两份编号指的是同一目标。
      if (el.querySelector(INTERACTIVE_SELECTOR) !== null) {
        // 内层控件会自己入册；只保留内层，避免同一目标两个编号。
        continue
      }
      if (!admitGeneric(el)) continue
      push(el)
    }
    // 3. 开放 shadow root：Web Component 桌面面板的控件在边界之后。
    if (depth < MAX_SHADOW_DEPTH) {
      for (const host of includingRoot(scope, '*')) {
        const shadow = openShadowRoot(host)
        if (shadow !== null) scan(shadow, depth + 1)
      }
    }
  }

  scan(root, 0)
  return { elements, droppedUnnamed, droppedContainers, inViewport, nameOf }
}

/**
 * Collect the page's interactive elements in document order.
 * @param root - document or element to scan.
 * @returns the interactive inventory.
 */
export function collectInteractive(root: Document | Element): Element[] {
  return collectInteractiveWithStats(root).elements
}

/**
 * Best-effort main-content extraction (readability-lite): prefer
 * `<article>`/`<main>`, else the largest block containing at least two
 * paragraphs. Intended for article pages; SPA shells degrade to body text.
 * @param doc - the document.
 * @returns the cleaned main text (unbounded; callers apply budgets).
 */
export function mainText(doc: Document): string {
  // pageText also walks open shadow roots, which a Web-Component shell needs:
  // `innerText` alone would report an empty article.
  const article = doc.querySelector('article')
  if (article !== null) return pageText(article)
  const main = doc.querySelector('main')
  if (main !== null) return pageText(main)

  let best: Element | null = null
  let bestScore = 0
  for (const candidate of doc.querySelectorAll('section, div, [role="main"]')) {
    const paragraphs = candidate.querySelectorAll('p').length
    if (paragraphs < 2) continue
    // textContent 只做评分（不强制布局、不复制渲染文本）；innerText 只对
    // 最终胜者调一次。嵌套 div 场景下旧实现逐级重复提取子树，是真实 O(n²)。
    const score = (candidate.textContent?.length ?? 0) * Math.min(paragraphs, 5)
    if (score > bestScore) {
      bestScore = score
      best = candidate
    }
  }
  if (best !== null) return pageText(best)
  return pageText(doc.body)
}

/**
 * Text held inside open shadow roots under a subtree.
 *
 * `innerText` stops at a shadow boundary, so a desktop shell built from Web
 * Components would otherwise contribute no main text at all.
 *
 * @param root - subtree to scan.
 * @returns concatenated shadow text, deduplicated against nothing.
 */
function shadowText(root: Document | Element): string {
  const parts: string[] = []
  const visitHost = (host: Element, depth: number): void => {
    const shadow = openShadowRoot(host)
    if (shadow === null) return
    const text = clean(shadow.textContent ?? '')
    if (text !== '') parts.push(text)
    walk(shadow, depth + 1)
  }
  const walk = (scope: Document | Element | ShadowRoot, depth: number): void => {
    if (depth >= MAX_SHADOW_DEPTH) return
    if (scope instanceof Element) visitHost(scope, depth)
    for (const host of scope.querySelectorAll('*')) visitHost(host, depth)
  }
  walk(root, 0)
  return parts.join(' ')
}

/**
 * The full text of an element (or the whole document), including open shadow
 * roots nested under it.
 * @param root - element to read; defaults to the document body.
 * @returns normalized text.
 */
export function pageText(root?: Element | null): string {
  const source = root ?? document.body
  if (source === null || source === undefined) return ''
  const own = clean(elementText(source))
  const inner = shadowText(source)
  if (inner === '') return own
  return own === '' ? inner : `${own} ${inner}`
}
