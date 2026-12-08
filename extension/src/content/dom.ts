/**
 * Deep-DOM primitives for desktop-style web apps.
 *
 * The page a model operates on is often not a document of links and buttons
 * but a desktop shell: absolutely positioned windows, icon docks, tooltips and
 * Web-Component panels. Three things break there with plain DOM calls:
 *
 * 1. **Shadow DOM** — `document.querySelectorAll` and `elementFromPoint` stop
 *    at a shadow boundary, so a Web-Component window looks empty.
 * 2. **Synthetic `click()`** — many desktop UIs listen for `pointerdown` /
 *    `mousedown` on a drag-handling layer and ignore a bare `click`, which is
 *    why "the click did nothing".
 * 3. **Scroll containers** — desktop panels scroll their own `overflow: auto`
 *    box; `window.scrollBy` moves nothing visible.
 *
 * The primitives feature-detect browser APIs: jsdom has no `elementFromPoint`
 * and no `PointerEvent`. Without hit-testing a checked click cannot proceed.
 *
 * @module
 */

/** Selector separator that descends through shadow roots: `host >>> .inner`. */
const SHADOW_SEPARATOR = '>>>'

/** How deep shadow roots are followed before giving up (guards hostile nesting). */
const MAX_SHADOW_DEPTH = 8

/** How many scroll ancestors are inspected when looking for the real scroller. */
const MAX_ANCESTOR_WALK = 20

/** Extra pixels a box must overflow before it counts as scrollable. */
const SCROLL_EPSILON = 2

/**
 * The open shadow root of an element, when it has one. Closed roots are
 * invisible to extensions by design and are simply skipped.
 * @param el - host element.
 * @returns the open shadow root, or null.
 */
export function openShadowRoot(el: Element): ShadowRoot | null {
  const root = (el as Element & { shadowRoot?: ShadowRoot | null }).shadowRoot
  return root === null || root === undefined ? null : root
}

/**
 * Query one selector level inside a root, descending into open shadow roots
 * when the root itself has no match. This is the fallback that makes a plain
 * CSS selector work on a shadow-DOM UI without the model knowing about it.
 * @param root - document, shadow root, or element to search.
 * @param selector - one CSS selector (no `>>>`).
 * @returns matches in document order.
 */
function queryLevel(root: Document | ShadowRoot | Element, selector: string): Element[] {
  const direct = [...root.querySelectorAll(selector)]
  if (direct.length > 0) return direct
  const found: Element[] = []
  collectShadowMatches(root, selector, found, 0)
  return found
}

/**
 * Recursively search open shadow roots for one selector.
 * @param root - subtree to walk.
 * @param selector - CSS selector.
 * @param found - accumulator.
 * @param depth - current shadow depth.
 */
function collectShadowMatches(
  root: Document | ShadowRoot | Element,
  selector: string,
  found: Element[],
  depth: number,
): void {
  if (depth >= MAX_SHADOW_DEPTH) return
  for (const el of root.querySelectorAll('*')) {
    const shadow = openShadowRoot(el)
    if (shadow === null) continue
    for (const hit of shadow.querySelectorAll(selector)) found.push(hit)
    collectShadowMatches(shadow, selector, found, depth + 1)
  }
}

/**
 * Query the document (or a subtree) with shadow-aware selectors.
 *
 * A selector is split on `>>>`; each level is resolved inside the previous
 * level's matches *and their open shadow roots*, which is how a Web-Component
 * panel written as `<app-window> >>> .toolbar button` becomes addressable.
 *
 * @param selector - CSS selector, optionally with `>>>` levels.
 * @param root - search root; defaults to the document.
 * @returns every match, in discovery order, deduplicated.
 */
export function queryAllDeep(selector: string, root: Document | ShadowRoot | Element = document): Element[] {
  const levels = selector.split(SHADOW_SEPARATOR).map((part) => part.trim()).filter((part) => part !== '')
  if (levels.length === 0) return []
  let current: Element[] = []
  let scope: Array<Document | ShadowRoot | Element> = [root]
  for (const level of levels) {
    const next: Element[] = []
    const seen = new Set<Element>()
    for (const one of scope) {
      for (const hit of queryLevel(one, level)) {
        if (seen.has(hit)) continue
        seen.add(hit)
        next.push(hit)
      }
    }
    current = next
    if (current.length === 0) return []
    // The next level searches inside each match and inside each match's shadow
    // root, because a host element's own querySelectorAll cannot cross its
    // shadow boundary.
    scope = []
    for (const hit of current) {
      scope.push(hit)
      const shadow = openShadowRoot(hit)
      if (shadow !== null) scope.push(shadow)
    }
  }
  return current
}

/**
 * The deepest element at a viewport point, descending through open shadow
 * roots. `document.elementFromPoint` returns the shadow *host*; desktop shells
 * put the real interactive node inside it.
 * @param x - viewport CSS pixel x.
 * @param y - viewport CSS pixel y.
 * @returns the deepest hit element, or null when nothing is there.
 */
export function deepElementFromPoint(x: number, y: number): Element | null {
  if (typeof document.elementFromPoint !== 'function') return null
  let hit = document.elementFromPoint(x, y)
  let depth = 0
  while (hit !== null && depth < MAX_SHADOW_DEPTH) {
    const shadow = openShadowRoot(hit)
    if (shadow === null || typeof shadow.elementFromPoint !== 'function') break
    const inner = shadow.elementFromPoint(x, y)
    if (inner === null || inner === hit || !isComposedDescendant(inner, hit)) break
    hit = inner
    depth += 1
  }
  return hit
}

/**
 * Describe an element for a status line: role plus a short name.
 * @param el - element to describe.
 * @returns text such as `<button> "保存"`, or `<div> (未命名)`.
 */
export function describeElement(el: Element): string {
  const tag = el.tagName.toLowerCase()
  const name = (el.getAttribute('aria-label') ?? el.getAttribute('title') ?? el.textContent ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 40)
  return name === '' ? `<${tag}> (未命名)` : `<${tag}> "${name}"`
}

/** The next element along a composed event path. */
export function composedParent(el: Element): Element | null {
  const parent = el.parentNode
  return el.assignedSlot ?? (parent instanceof ShadowRoot ? parent.host : el.parentElement)
}

function isComposedDescendant(el: Element, ancestor: Element): boolean {
  for (let current: Element | null = el; current !== null; current = composedParent(current)) {
    if (current === ancestor) return true
  }
  return false
}

/** What sits on top of a target point. */
export interface Occlusion {
  /** true when the hit is outside the target's composed subtree. */
  occluded: boolean
  /** The verified target or descendant, if hit-testing found one. */
  hit?: Element
  /** The covering element, when occluded. */
  cover?: Element
  /** Human-readable cover description. */
  description?: string
}

/**
 * Whether a point is covered by an element unrelated to the intended target.
 *
 * A desktop shell stacks windows, so a click aimed at a covered button would
 * silently land on whatever window is on top. Reporting that is far better
 * than clicking the wrong thing.
 *
 * @param el - intended target.
 * @param x - viewport CSS pixel x.
 * @param y - viewport CSS pixel y.
 * @returns the occlusion verdict; `occluded: false` when the check cannot run.
 */
export function occlusionOf(el: Element, x: number, y: number): Occlusion {
  const hit = deepElementFromPoint(x, y)
  // No hit-testing (jsdom or a point outside the viewport): nothing to report.
  if (hit === null) return { occluded: false }
  if (isComposedDescendant(hit, el)) return { occluded: false, hit }
  return { occluded: true, cover: hit, description: describeElement(hit) }
}

/**
 * The nearest ancestor (or the element itself) that actually scrolls.
 *
 * Desktop panels keep their lists inside `overflow: auto` boxes; scrolling the
 * window instead produces the "it did nothing" symptom.
 *
 * @param el - element whose scroll context is wanted.
 * @returns the scrollable element, `document.scrollingElement` for the page, or null.
 */
export function scrollableAncestor(el: Element | null): Element | null {
  let current: Element | null = el
  let walked = 0
  while (current !== null && walked < MAX_ANCESTOR_WALK) {
    if (isScrollContainer(current)) return current
    current = current.parentElement
    walked += 1
  }
  return pageScroller()
}

/**
 * The element that scrolls the whole document.
 *
 * `document.scrollingElement` is the correct answer in a browser but is null in
 * some engines and in jsdom, so the document element stands in.
 *
 * @returns the page scroller.
 */
export function pageScroller(): Element {
  return document.scrollingElement ?? document.documentElement
}

/**
 * Whether one element scrolls its own content.
 * @param el - candidate.
 * @returns true for an overflowing box with a scrolling overflow.
 */
export function isScrollContainer(el: Element): boolean {
  if (!(el instanceof HTMLElement) && !(el instanceof Element)) return false
  if (el.scrollHeight <= el.clientHeight + SCROLL_EPSILON) return false
  const style = getComputedStyle(el)
  const overflowY = style.overflowY
  return overflowY === 'auto' || overflowY === 'scroll' || overflowY === 'overlay'
}

/** One pointer interaction to synthesize. */
export interface PointerOptions {
  /** Viewport CSS pixel x; defaults to the element's center. */
  x?: number
  /** Viewport CSS pixel y; defaults to the element's center. */
  y?: number
  /** Which mouse button the interaction uses. */
  button?: 'left' | 'right' | 'middle'
  /** This press's click detail; 2 emits `dblclick` after the second click. */
  detail?: 1 | 2
  /** Held modifier keys. */
  modifiers?: readonly ('Ctrl' | 'Shift' | 'Alt' | 'Meta')[]
  /** Whether to synthesize the full press/release sequence. */
  press?: boolean
}

const BUTTON_CODES: Record<'left' | 'right' | 'middle', number> = { left: 0, middle: 1, right: 2 }

/** Modifier flags shared by every synthesized event. */
function modifierInit(modifiers: readonly ('Ctrl' | 'Shift' | 'Alt' | 'Meta')[] | undefined): {
  ctrlKey: boolean
  shiftKey: boolean
  altKey: boolean
  metaKey: boolean
} {
  const has = (name: 'Ctrl' | 'Shift' | 'Alt' | 'Meta'): boolean => modifiers?.includes(name) === true
  return { ctrlKey: has('Ctrl'), shiftKey: has('Shift'), altKey: has('Alt'), metaKey: has('Meta') }
}

/**
 * The element's center in viewport coordinates.
 * @param el - target element.
 * @returns x/y CSS pixels.
 */
export function centerOf(el: Element): { x: number; y: number } {
  const rect = el.getBoundingClientRect()
  return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }
}

/**
 * Dispatch one pointer event, preferring `PointerEvent` and falling back to
 * `MouseEvent` (jsdom and older engines have no `PointerEvent`).
 * @param target - dispatch target.
 * @param type - event type.
 * @param init - mouse init fields.
 */
function firePointer(target: EventTarget, type: string, init: MouseEventInit): void {
  const PointerEventCtor = (globalThis as { PointerEvent?: typeof PointerEvent }).PointerEvent
  // `composed: true` is what lets the event cross a shadow boundary, which a
  // Web-Component desktop shell requires to see it at all.
  const base: MouseEventInit & { composed: boolean; pointerType: string } = {
    bubbles: true,
    cancelable: true,
    composed: true,
    pointerType: 'mouse',
    isPrimary: true,
    ...init,
  } as MouseEventInit & { composed: boolean; pointerType: string }
  const event = PointerEventCtor === undefined
    ? new MouseEvent(type, base)
    : new PointerEventCtor(type, base as PointerEventInit)
  target.dispatchEvent(event)
}

/**
 * Dispatch one plain `MouseEvent` (dblclick/contextmenu are not pointer events).
 * @param target - dispatch target.
 * @param type - event type.
 * @param init - mouse init fields.
 */
function fireMouse(target: EventTarget, type: string, init: MouseEventInit): void {
  target.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, composed: true, ...init } as MouseEventInit))
}

/**
 * Synthesize a complete pointer interaction at a point.
 *
 * The full sequence (over → enter → move → down → up → click) is what desktop
 * UIs actually listen for; a bare `click()` is ignored by anything that tracks
 * pointer state, which is the bug this replaces.
 *
 * @param target - element receiving the interaction.
 * @param options - button, click detail, modifiers, and the point.
 * @returns the coordinates used, so callers can report them.
 */
export function dispatchPointerSequence(target: Element, options: PointerOptions = {}): { x: number; y: number } {
  const center = centerOf(target)
  const x = options.x ?? center.x
  const y = options.y ?? center.y
  const button = options.button ?? 'left'
  const buttonCode = BUTTON_CODES[button]
  const detail = options.detail ?? 1
  const modifiers = modifierInit(options.modifiers)
  const shared: MouseEventInit = {
    clientX: x,
    clientY: y,
    screenX: x,
    screenY: y,
    button: buttonCode,
    ...modifiers,
  }
  firePointer(target, 'pointerover', { ...shared, buttons: 0 })
  firePointer(target, 'pointerenter', { ...shared, buttons: 0 })
  fireMouse(target, 'mouseover', { ...shared, buttons: 0 })
  firePointer(target, 'pointermove', { ...shared, buttons: 0 })
  fireMouse(target, 'mousemove', { ...shared, buttons: 0 })
  if (options.press === false) return { x, y }

  const buttonsMask = button === 'left' ? 1 : button === 'right' ? 2 : 4
  firePointer(target, 'pointerdown', { ...shared, buttons: buttonsMask })
  fireMouse(target, 'mousedown', { ...shared, buttons: buttonsMask, detail })
  firePointer(target, 'pointerup', { ...shared, buttons: 0 })
  fireMouse(target, 'mouseup', { ...shared, buttons: 0, detail })
  if (button === 'right') {
    // A right click opens the context menu; it must NOT also fire a `click`,
    // which many UIs treat as "open" and would dismiss the menu we just opened.
    fireMouse(target, 'contextmenu', { ...shared, buttons: 2 })
    return { x, y }
  }
  fireMouse(target, button === 'middle' ? 'auxclick' : 'click', { ...shared, buttons: 0, detail })
  if (detail === 2 && button === 'left' && target.isConnected) {
    fireMouse(target, 'dblclick', { ...shared, buttons: 0, detail })
  }
  return { x, y }
}

/**
 * Synthesize a drag between two points.
 *
 * Used for moving windows, dragging sliders, and reordering list items. It does
 * NOT produce an HTML5 native `drop` with files: browsers only trust real user
 * gestures for `DataTransfer`, so OS-level file drag-and-drop cannot be faked.
 *
 * @param target - element that receives the gesture (the drag origin).
 * @param from - start point in viewport CSS pixels.
 * @param to - end point in viewport CSS pixels.
 * @param steps - number of intermediate moves.
 * @param modifiers - held modifier keys.
 * @returns the number of move events dispatched.
 */
export function dispatchDrag(
  target: Element,
  from: { x: number; y: number },
  to: { x: number; y: number },
  steps = 8,
  modifiers?: readonly ('Ctrl' | 'Shift' | 'Alt' | 'Meta')[],
): number {
  const total = Math.max(1, Math.min(64, Math.floor(steps)))
  const shared = { button: 0, ...modifierInit(modifiers) }
  firePointer(target, 'pointerover', { ...shared, clientX: from.x, clientY: from.y, screenX: from.x, screenY: from.y, buttons: 0 })
  firePointer(target, 'pointermove', { ...shared, clientX: from.x, clientY: from.y, screenX: from.x, screenY: from.y, buttons: 0 })
  firePointer(target, 'pointerdown', { ...shared, clientX: from.x, clientY: from.y, screenX: from.x, screenY: from.y, buttons: 1 })
  fireMouse(target, 'mousedown', { ...shared, clientX: from.x, clientY: from.y, screenX: from.x, screenY: from.y, buttons: 1 })
  for (let step = 1; step <= total; step += 1) {
    const ratio = step / total
    const x = from.x + (to.x - from.x) * ratio
    const y = from.y + (to.y - from.y) * ratio
    firePointer(target, 'pointermove', { ...shared, clientX: x, clientY: y, screenX: x, screenY: y, buttons: 1 })
    fireMouse(target, 'mousemove', { ...shared, clientX: x, clientY: y, screenX: x, screenY: y, buttons: 1 })
  }
  firePointer(target, 'pointerup', { ...shared, clientX: to.x, clientY: to.y, screenX: to.x, screenY: to.y, buttons: 0 })
  fireMouse(target, 'mouseup', { ...shared, clientX: to.x, clientY: to.y, screenX: to.x, screenY: to.y, buttons: 0 })
  return total
}

/**
 * Whether the engine can hit-test (needed for coordinate clicks and occlusion).
 * @returns true when `document.elementFromPoint` exists.
 */
export function canHitTest(): boolean {
  return typeof document.elementFromPoint === 'function'
}

/**
 * The focused element, descending through open shadow roots.
 *
 * When focus lives inside a Web Component, `document.activeElement` reports the
 * host; a key sent there never reaches the input the user is looking at.
 *
 * @returns the deepest focused element, or null when nothing is focused.
 */
export function deepActiveElement(): Element | null {
  let active: Element | null = document.activeElement
  let depth = 0
  while (active !== null && depth < MAX_SHADOW_DEPTH) {
    const shadow = openShadowRoot(active)
    const inner = shadow?.activeElement
    if (inner === null || inner === undefined || inner === active) break
    active = inner
    depth += 1
  }
  return active
}
