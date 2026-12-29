/**
 * Stable, compact element numbering for the interactive inventory.
 *
 * Numbers are the model's addressing scheme ("click 7"), so two properties
 * matter and they are not the same thing:
 *
 * - **Stability**: an element keeps its number for as long as it exists. This
 *   was already true (`WeakMap`), and it is why a snapshot in the middle of a
 *   task does not invalidate the model's plan.
 * - **Compactness**: numbers stay close to "how many elements are there",
 *   so they remain interpretable and the inventory does not drift into
 *   `[801] … [817]` after a few hundred DOM swaps.
 *
 * The old registry only had the first: ids were handed out as a monotonic
 * counter and never reused, so a long-lived page (fnOS, AstroCollab) inflated
 * numbers until they carried no meaning, and a boolean "reindexed" flag fired
 * on any large DOM change even though surviving elements kept their ids.
 *
 * Ids are recycled through a free list that prefers the smallest available
 * number, which keeps the numbering dense without ever moving a live element.
 *
 * `data-dsh-el` attributes are written so the numbering stays observable from
 * the outside.
 *
 * @module
 */

/** Attribute written on every inventoried element (observable numbering). */
const ID_ATTRIBUTE = 'data-dsh-el'

/** DOM contains() does not enter an open shadow root; snapshot scope does. */
function regionContains(region: Element, element: Element): boolean {
  let current: Element | null = element
  for (let depth = 0; current !== null && depth < 32; depth++) {
    if (current === region) return true
    if (current.parentElement !== null) current = current.parentElement
    else {
      const root = current.getRootNode()
      current = root instanceof ShadowRoot ? root.host : null
    }
  }
  return false
}

/**
 * Stable element → id registry. One instance per content-script lifetime.
 */
export class ElementIds {
  private readonly idByElement = new WeakMap<Element, number>()
  private readonly elementById = new Map<number, Element>()
  /** Recycled ids, kept sorted ascending so the smallest is cheap to take. */
  private readonly free: number[] = []
  private nextId = 1
  /** A local snapshot is not evidence about controls elsewhere on the page. */
  private lastRegion: Element[] = []

  /**
   * Reconcile the registry against the current element set: return ids of
   * vanished elements to the free list, assign ids to new ones.
   * @param elements - the current interactive inventory (document order).
   * @returns counts of added and removed elements, and the survivors.
   */
  assign(elements: Element[], region?: Element): { added: number; removed: number; kept: number } {
    const seen = new Set(elements)
    let removed = 0
    // No full-registry pass in the scoped hot path. Outside controls (even
    // ones moved out of the old panel) are reconciled on the next full scan.
    const previous = region === undefined ? this.elementById.values() : this.lastRegion
    for (const el of previous) {
      if (seen.has(el)) continue
      if (region !== undefined && el.isConnected && !regionContains(region, el)) continue
      const id = this.idByElement.get(el)
      if (id === undefined) continue
      this.elementById.delete(id)
      this.idByElement.delete(el)
      this.release(id)
      removed += 1
    }
    this.lastRegion = region === undefined ? [] : elements
    let added = 0
    for (const el of elements) {
      if (!this.idByElement.has(el)) {
        const id = this.take()
        this.idByElement.set(el, id)
        this.elementById.set(id, el)
        el.setAttribute(ID_ATTRIBUTE, String(id))
        added += 1
      }
    }
    return { added, removed, kept: elements.length - added }
  }

  /** Take the smallest free id, or mint a new one. */
  private take(): number {
    const recycled = this.free.shift()
    return recycled === undefined ? this.nextId++ : recycled
  }

  /** Return one id to the free list, keeping it sorted and duplicate-free. */
  private release(id: number): void {
    let low = 0
    let high = this.free.length
    while (low < high) {
      const mid = (low + high) >> 1
      if ((this.free[mid] as number) < id) low = mid + 1
      else high = mid
    }
    if (this.free[low] === id) return
    this.free.splice(low, 0, id)
  }

  /**
   * Resolve an element's stable id.
   * @param el - element.
   * @returns the assigned id, or undefined when not inventoried.
   */
  indexOf(el: Element): number | undefined {
    return this.idByElement.get(el)
  }

  /**
   * Resolve an id to its element.
   * @param index - inventory number.
   * @returns the element, or undefined when stale or removed.
   */
  elementByIndex(index: number): Element | undefined {
    return this.elementById.get(index)
  }

  /**
   * The numbering range currently in use, for status lines and error text.
   * @returns the lowest and highest live id, or undefined when nothing is tracked.
   */
  liveRange(): { min: number; max: number } | undefined {
    if (this.elementById.size === 0) return undefined
    let min = Infinity
    let max = -Infinity
    for (const id of this.elementById.keys()) {
      if (id < min) min = id
      if (id > max) max = id
    }
    return { min, max }
  }

  /** How many elements currently hold an id. */
  get size(): number {
    return this.elementById.size
  }
}
