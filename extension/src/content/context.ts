/**
 * The owning "record" of an interactive element, for the snapshot's context hint.
 *
 * A card grid is the case that motivated this. fnOS's app center renders each
 * app as a card with a button in the corner, and a flat inventory of buttons —
 *
 * ```
 * [801] button "更新"   [802] button "卸载"   [803] button "打开"
 * [804] button "卸载"   [805] button "打开"   [806] button "打开"
 * ```
 *
 * — says nothing about *which* app each one belongs to. The model's only
 * remaining option is a screenshot, which defeats the point of a text
 * snapshot. Attaching the nearest semantic ancestor's title fixes it:
 *
 * ```
 * [801] button "更新" ← 卡片"轻阅读"
 * ```
 *
 * Two deliberate limits keep the hint useful rather than noisy:
 *
 * - **Upward only.** Descending would attribute a card's title to every button
 *   inside it, including the ones in nested toolbars.
 * - **Stop at page furniture.** `article`/`main`/`body`/`[role=main]` end the
 *   walk: their title is the page title, and repeating it on every button
 *   carries no information.
 *
 * Everything here is heuristic and best-effort; when nothing matches, the
 * context is simply absent instead of guessed.
 *
 * @module
 */

/** How many ancestors to inspect before giving up. */
const MAX_ANCESTOR_WALK = 6

/** Cap on one context label. */
const MAX_CONTEXT_CHARS = 40

/** Container markers (class substrings) that make an ancestor a "record". */
const CONTAINER_CLASS_HINTS = ['card', 'item', 'cell', 'tile', 'entry', 'row']

/** Roles/tags that end the upward walk: their own title is page-level. */
const PAGE_FURNITURE_ROLES = new Set(['main', 'article', 'navigation', 'banner', 'contentinfo'])
const PAGE_FURNITURE_TAGS = new Set(['body', 'html', 'main', 'article', 'nav', 'header', 'footer'])

/** A text-ish helper: normalize whitespace and trim. */
function clean(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}

/**
 * Whether an element looks like a record container (a card, list row, tile).
 * @param el - candidate ancestor.
 * @returns true when it should be treated as the owner of its controls.
 */
function isRecordContainer(el: Element): boolean {
  const role = el.getAttribute('role')
  if (role === 'article' || role === 'listitem' || role === 'group' || role === 'row') return true
  const tag = el.tagName.toLowerCase()
  if (tag === 'article' || tag === 'li') return true
  // class/id 子串匹配：组件库五花八门，属性选择器比枚举类名可靠。
  const marker = `${el.className} ${el.id}`.toLowerCase()
  return CONTAINER_CLASS_HINTS.some((hint) => marker.includes(hint))
}

/**
 * Whether an element is page furniture, ending the upward walk.
 * @param el - candidate ancestor.
 * @returns true when the walk should stop without using it as a context.
 */
function isPageFurniture(el: Element): boolean {
  const role = el.getAttribute('role')
  if (role !== null && PAGE_FURNITURE_ROLES.has(role)) return true
  return PAGE_FURNITURE_TAGS.has(el.tagName.toLowerCase())
}

/**
 * The title text of a record container, excluding the element that is asking.
 *
 * Preference order mirrors how a sighted user reads a card: a heading, then
 * something classed as a title/name, then the container's own accessible name,
 * then its leading text.
 *
 * @param container - the record container.
 * @param asked - the interactive element whose context is wanted.
 * @returns a ≤40-char label, or undefined when the container offers none.
 */
function titleOf(container: Element, asked: Element): string | undefined {
  const heading = container.querySelector('h1, h2, h3, h4, h5, h6')
  const headingText = heading === null ? '' : clean(heading.textContent ?? '')
  if (headingText !== '') return headingText.slice(0, MAX_CONTEXT_CHARS)

  for (const candidate of container.querySelectorAll('[class*=title], [class*=Title], [class*=name], [class*=Name]')) {
    // 跳过问话元素自己的子树：按钮内部的 "name" class 不是卡片标题。
    if (candidate.contains(asked)) continue
    const text = clean(candidate.textContent ?? '')
    if (text !== '') return text.slice(0, MAX_CONTEXT_CHARS)
  }

  const labelled = container.getAttribute('aria-label') ?? container.getAttribute('title')
  if (labelled !== null && clean(labelled) !== '') return clean(labelled).slice(0, MAX_CONTEXT_CHARS)

  // 最后退到容器文本，但要扣掉问话元素自己的文字——否则会得到
  // 「轻阅读更新」，把按钮名字算进卡片标题里。
  const own = clean(asked.textContent ?? '')
  const whole = clean(container.textContent ?? '')
  const rest = own === '' ? whole : whole.split(own).join(' ')
  const trimmed = clean(rest)
  return trimmed === '' ? undefined : trimmed.slice(0, MAX_CONTEXT_CHARS)
}

/**
 * The context label for one interactive element: the title of its nearest
 * record container.
 *
 * @param el - the interactive element.
 * @returns a label such as `卡片"轻阅读"`, or undefined when it has no owner.
 */
export function contextOf(el: Element, boundary?: Element): string | undefined {
  if (el === boundary) return undefined
  let current: Element | null = el.parentElement
  let walked = 0
  while (current !== null && walked < MAX_ANCESTOR_WALK) {
    if (isPageFurniture(current)) return undefined
    if (isRecordContainer(current)) {
      const title = titleOf(current, el)
      return title === undefined ? undefined : `卡片"${title}"`
    }
    if (current === boundary) break
    current = current.parentElement
    walked += 1
  }
  return undefined
}
