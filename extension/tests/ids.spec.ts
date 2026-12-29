// @vitest-environment jsdom
/**
 * Element numbering: stable while alive, compact overall.
 *
 * Two different promises, easy to conflate:
 * - a living element keeps its number (so a mid-task snapshot does not
 *   invalidate the model's plan);
 * - numbers stay near "how many elements exist" (so `[801] … [817]` never
 *   happens on a long-lived desktop shell).
 *
 * Recycling ids is what delivers the second without breaking the first.
 *
 * @module
 */

import { describe, expect, it } from 'vitest'
import { ElementIds } from '../src/content/ids.ts'

/** Build n detached buttons. */
function buttons(n: number): HTMLButtonElement[] {
  return Array.from({ length: n }, () => document.createElement('button'))
}

describe('ElementIds', () => {
  it('assigns stable ids across reconciles', () => {
    const ids = new ElementIds()
    const a = document.createElement('button')
    const b = document.createElement('button')
    ids.assign([a, b])
    const first = ids.indexOf(a)!
    expect(first).toBe(1)
    expect(ids.indexOf(b)).toBe(2)
    expect(a.getAttribute('data-dsh-el')).toBe('1')

    // Same set again: ids unchanged, nothing added or removed.
    expect(ids.assign([a, b])).toEqual({ added: 0, removed: 0, kept: 2 })
    expect(ids.indexOf(a)).toBe(first)
  })

  it('recycles a freed id so numbering stays compact', () => {
    const ids = new ElementIds()
    const [a, b, c] = buttons(3) as [HTMLButtonElement, HTMLButtonElement, HTMLButtonElement]
    ids.assign([a, b])
    // a (1) disappears, c appears: c should take the smallest free id, not 3.
    const result = ids.assign([b, c])
    expect(result).toEqual({ added: 1, removed: 1, kept: 1 })
    expect(ids.indexOf(b)).toBe(2)
    expect(ids.indexOf(c)).toBe(1)
    expect(ids.elementByIndex(1)).toBe(c)
    expect(ids.elementByIndex(3)).toBeUndefined()
  })

  it('never renumbers a surviving element, even while recycling', () => {
    const ids = new ElementIds()
    const [a, b, c, d] = buttons(4) as [HTMLButtonElement, HTMLButtonElement, HTMLButtonElement, HTMLButtonElement]
    ids.assign([a, b, c])
    const bId = ids.indexOf(b)!
    const cId = ids.indexOf(c)!
    // 移除 a 与 c，加入 d：存活者 b 的编号必须原样保留。
    ids.assign([b, d])
    expect(ids.indexOf(b)).toBe(bId)
    expect(ids.indexOf(c)).toBeUndefined()
    expect(ids.indexOf(d)).not.toBe(bId)
    void cId
  })

  it('keeps numbers bounded by the live element count', () => {
    const ids = new ElementIds()
    let pool = buttons(30)
    ids.assign(pool)
    // 反复整批换掉，模拟长时间运行的桌面页：编号不能无限增长。
    for (let round = 0; round < 10; round += 1) {
      pool = buttons(30)
      ids.assign(pool)
    }
    const live = ids.liveRange()
    expect(ids.size).toBe(30)
    expect(live).toBeDefined()
    // 30 个元素 + 回收池 → 最大编号不该远超 30（旧的单调计数器会到 330）。
    expect(live!.max).toBeLessThanOrEqual(30)
  })

  it('prefers the smallest free id when several are available', () => {
    const ids = new ElementIds()
    const [a, b, c, x] = buttons(4) as [HTMLButtonElement, HTMLButtonElement, HTMLButtonElement, HTMLButtonElement]
    ids.assign([a, b, c])
    ids.assign([]) // 全部回收
    ids.assign([x])
    expect(ids.indexOf(x)).toBe(1)
  })

  it('does not hand one id to two elements when the same set is reconciled twice', () => {
    const ids = new ElementIds()
    const [a, b] = buttons(2) as [HTMLButtonElement, HTMLButtonElement]
    ids.assign([a, b])
    ids.assign([b]) // 回收 1
    ids.assign([b, a]) // a 重新出现
    expect(ids.indexOf(a)).toBe(1)
    expect(ids.indexOf(b)).toBe(2)
    expect(ids.elementByIndex(1)).toBe(a)
    expect(ids.elementByIndex(2)).toBe(b)
  })

  it('reports the live range and size', () => {
    const ids = new ElementIds()
    expect(ids.liveRange()).toBeUndefined()
    expect(ids.size).toBe(0)
    const [a, b, c] = buttons(3) as [HTMLButtonElement, HTMLButtonElement, HTMLButtonElement]
    ids.assign([a, b, c])
    expect(ids.liveRange()).toEqual({ min: 1, max: 3 })
    ids.assign([a])
    expect(ids.liveRange()).toEqual({ min: 1, max: 1 })
    expect(ids.size).toBe(1)
  })

  it('resolves elements by index', () => {
    const ids = new ElementIds()
    const a = document.createElement('button')
    ids.assign([a])
    expect(ids.elementByIndex(ids.indexOf(a)!)).toBe(a)
    expect(ids.elementByIndex(99)).toBeUndefined()
  })

  it('retains outside ids during a scoped scan and reconciles open-shadow descendants', () => {
    const host = document.createElement('x-region')
    const shadow = host.attachShadow({ mode: 'open' })
    const inner = document.createElement('button')
    shadow.append(inner)
    const outside = document.createElement('button')
    document.body.append(host, outside)
    const ids = new ElementIds()
    ids.assign([inner, outside])
    expect(ids.assign([inner], host)).toMatchObject({ removed: 0 })
    expect(ids.indexOf(outside)).toBeDefined()
    expect(ids.assign([], host)).toMatchObject({ removed: 1 })
    expect(ids.indexOf(outside)).toBeDefined()
  })
})
