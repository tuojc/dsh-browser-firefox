// @vitest-environment jsdom
/**
 * Deep-DOM primitives: shadow-root traversal, hit-testing, occlusion, scroll
 * container discovery, and synthesized pointer sequences.
 *
 * jsdom has no `elementFromPoint` and no `PointerEvent`, so the fallbacks these
 * tests exercise are the ones a real browser only needs on older engines —
 * which is exactly the contract worth pinning: a missing API must degrade, not
 * throw.
 *
 * @module
 */

import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  canHitTest,
  centerOf,
  deepActiveElement,
  deepElementFromPoint,
  describeElement,
  dispatchDrag,
  dispatchPointerSequence,
  isScrollContainer,
  occlusionOf,
  openShadowRoot,
  queryAllDeep,
  scrollableAncestor,
} from '../src/content/dom.ts'

afterEach(() => {
  document.body.innerHTML = ''
  vi.restoreAllMocks()
  delete (document as unknown as Record<string, unknown>).elementFromPoint
})

/** Record every event type a node receives. */
function record(el: EventTarget): string[] {
  const seen: string[] = []
  for (const type of [
    'pointerover', 'pointerenter', 'pointermove', 'pointerdown', 'pointerup',
    'mouseover', 'mousemove', 'mousedown', 'mouseup', 'click', 'dblclick', 'contextmenu',
  ]) {
    el.addEventListener(type, () => { seen.push(type) })
  }
  return seen
}

describe('openShadowRoot', () => {
  it('returns the open root and null for a plain element', () => {
    const host = document.createElement('div')
    expect(openShadowRoot(host)).toBeNull()
    const shadow = host.attachShadow({ mode: 'open' })
    expect(openShadowRoot(host)).toBe(shadow)
  })
})

describe('queryAllDeep', () => {
  it('falls back to open shadow roots when the light DOM has no match', () => {
    document.body.innerHTML = '<div id="shell"></div>'
    const host = document.querySelector('#shell') as HTMLElement
    host.attachShadow({ mode: 'open' }).innerHTML = '<button class="act">保存</button>'
    const found = queryAllDeep('.act')
    expect(found).toHaveLength(1)
    expect(found[0]?.textContent).toBe('保存')
  })

  it('prefers light-DOM matches over shadow ones', () => {
    document.body.innerHTML = '<button class="act">浅层</button><div id="host"></div>'
    const host = document.querySelector('#host') as HTMLElement
    host.attachShadow({ mode: 'open' }).innerHTML = '<button class="act">深层</button>'
    const found = queryAllDeep('.act')
    expect(found.map((el) => el.textContent)).toEqual(['浅层'])
  })

  it('descends through >>> levels across a shadow boundary', () => {
    document.body.innerHTML = '<app-window></app-window>'
    const shell = document.querySelector('app-window') as HTMLElement
    shell.attachShadow({ mode: 'open' }).innerHTML = '<div class="toolbar"><button>最小化</button></div>'
    const found = queryAllDeep('app-window >>> .toolbar button')
    expect(found).toHaveLength(1)
    expect(found[0]?.textContent).toBe('最小化')
  })

  it('returns nothing for an empty selector or a dead level', () => {
    document.body.innerHTML = '<div class="a"></div>'
    expect(queryAllDeep('')).toEqual([])
    expect(queryAllDeep('.a >>> .missing')).toEqual([])
  })
})

describe('deepElementFromPoint', () => {
  it('descends into the shadow root of the hit host', () => {
    document.body.innerHTML = '<div id="host"></div>'
    const host = document.querySelector('#host') as HTMLElement
    const shadow = host.attachShadow({ mode: 'open' })
    shadow.innerHTML = '<button id="inner">deep</button>'
    const inner = shadow.querySelector('#inner') as HTMLElement
    ;(shadow as unknown as { elementFromPoint: () => Element }).elementFromPoint = () => inner
    ;(document as unknown as Record<string, unknown>).elementFromPoint = () => host
    expect(deepElementFromPoint(10, 10)).toBe(inner)
  })

  it('returns null when the engine cannot hit-test', () => {
    expect(canHitTest()).toBe(false)
    expect(deepElementFromPoint(1, 1)).toBeNull()
  })
})

describe('describeElement', () => {
  it('prefers aria-label, then title, then text, and marks unnamed elements', () => {
    const labelled = document.createElement('button')
    labelled.setAttribute('aria-label', '关闭')
    labelled.textContent = 'X'
    expect(describeElement(labelled)).toBe('<button> "关闭"')

    const titled = document.createElement('div')
    titled.title = '拖我'
    expect(describeElement(titled)).toBe('<div> "拖我"')

    const empty = document.createElement('div')
    expect(describeElement(empty)).toBe('<div> (未命名)')
  })
})

describe('occlusionOf', () => {
  it('reports the covering element when another layer owns the point', () => {
    document.body.innerHTML = '<div id="target">目标</div><div id="cover">上层窗口</div>'
    const target = document.querySelector('#target') as HTMLElement
    const cover = document.querySelector('#cover') as HTMLElement
    ;(document as unknown as Record<string, unknown>).elementFromPoint = () => cover
    const result = occlusionOf(target, 5, 5)
    expect(result.occluded).toBe(true)
    expect(result.cover).toBe(cover)
    expect(result.description).toContain('上层窗口')
  })

  it('accepts the target and its descendant, but not its ancestor', () => {
    document.body.innerHTML = '<div id="wrap"><button id="target"><span id="child">x</span></button></div>'
    const target = document.querySelector('#target') as HTMLElement
    const child = document.querySelector('#child') as HTMLElement
    const wrap = document.querySelector('#wrap') as HTMLElement
    const point = (el: Element): void => {
      ;(document as unknown as Record<string, unknown>).elementFromPoint = () => el
    }
    point(target)
    expect(occlusionOf(target, 1, 1)).toEqual({ occluded: false, hit: target })
    point(child)
    expect(occlusionOf(target, 1, 1)).toEqual({ occluded: false, hit: child })
    point(wrap)
    expect(occlusionOf(target, 1, 1)).toMatchObject({ occluded: true, cover: wrap })
  })

  it('accepts a composed descendant, but not a shadow host as a substitute for its child', () => {
    document.body.innerHTML = '<div id="host"></div>'
    const host = document.querySelector('#host') as HTMLElement
    const shadow = host.attachShadow({ mode: 'open' })
    shadow.innerHTML = '<button id="inner">deep</button>'
    const inner = shadow.querySelector('#inner') as HTMLElement
    ;(document as unknown as Record<string, unknown>).elementFromPoint = () => host
    expect(occlusionOf(inner, 1, 1)).toMatchObject({ occluded: true, cover: host })
    ;(shadow as unknown as { elementFromPoint: () => Element }).elementFromPoint = () => inner
    expect(occlusionOf(host, 1, 1)).toEqual({ occluded: false, hit: inner })
  })

  it('follows assigned slots when checking a composed descendant', () => {
    document.body.innerHTML = '<div id="host"><button>Slotted</button></div>'
    const host = document.querySelector('#host')!
    const button = document.querySelector('button')!
    const shadow = host.attachShadow({ mode: 'open' })
    shadow.innerHTML = '<div id="wrapper"><slot></slot></div>'
    const wrapper = shadow.querySelector('#wrapper')!
    ;(document as unknown as Record<string, unknown>).elementFromPoint = () => button
    expect(occlusionOf(wrapper, 1, 1)).toEqual({ occluded: false, hit: button })
  })

  it('skips the check when hit-testing is unavailable', () => {
    const el = document.createElement('button')
    expect(occlusionOf(el, 1, 1)).toEqual({ occluded: false })
  })
})

describe('scrollableAncestor', () => {
  /** Stub the overflow metrics jsdom has no layout for. */
  function fakeScroller(el: Element, scrollHeight: number, clientHeight: number): void {
    Object.defineProperty(el, 'scrollHeight', { configurable: true, value: scrollHeight })
    Object.defineProperty(el, 'clientHeight', { configurable: true, value: clientHeight })
  }

  it('walks up to the nearest overflowing box', () => {
    document.body.innerHTML = '<div id="outer"><div id="inner"><button id="deep">x</button></div></div>'
    const outer = document.querySelector('#outer') as HTMLElement
    const inner = document.querySelector('#inner') as HTMLElement
    fakeScroller(outer, 500, 100)
    fakeScroller(inner, 100, 100)
    outer.style.overflowY = 'auto'
    const deep = document.querySelector('#deep') as HTMLElement
    expect(scrollableAncestor(deep)).toBe(outer)
  })

  it('falls back to the document scroller when nothing overflows', () => {
    document.body.innerHTML = '<div><span id="plain">x</span></div>'
    const plain = document.querySelector('#plain') as HTMLElement
    // jsdom 没有 scrollingElement，pageScroller() 退回 documentElement。
    expect(scrollableAncestor(plain)).toBe(document.scrollingElement ?? document.documentElement)
  })

  it('only counts auto/scroll/overlay overflow', () => {
    const el = document.createElement('div')
    // jsdom only computes a style for elements in the document.
    document.body.append(el)
    fakeScroller(el, 300, 100)
    el.style.overflowY = 'hidden'
    expect(isScrollContainer(el)).toBe(false)
    el.style.overflowY = 'auto'
    expect(isScrollContainer(el)).toBe(true)
  })
})

describe('dispatchPointerSequence', () => {
  it('fires the full over/enter/move/down/up/click sequence in order', () => {
    const button = document.createElement('button')
    document.body.append(button)
    const seen = record(button)
    const point = dispatchPointerSequence(button, { x: 12, y: 34 })
    expect(point).toEqual({ x: 12, y: 34 })
    expect(seen).toEqual([
      'pointerover', 'pointerenter', 'mouseover', 'pointermove', 'mousemove',
      'pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click',
    ])
  })

  it('adds dblclick on the second press detail and never on the first', () => {
    const button = document.createElement('button')
    document.body.append(button)
    const seen = record(button)
    dispatchPointerSequence(button)
    expect(seen).not.toContain('dblclick')
    dispatchPointerSequence(button, { detail: 2 })
    expect(seen.slice(-2)).toEqual(['click', 'dblclick'])
    expect(seen.filter((type) => type === 'click')).toHaveLength(2)
  })

  it('opens a context menu on right click and fires no click', () => {
    const button = document.createElement('button')
    document.body.append(button)
    const seen = record(button)
    dispatchPointerSequence(button, { button: 'right' })
    expect(seen).toContain('contextmenu')
    expect(seen).not.toContain('click')
    expect(seen).not.toContain('dblclick')
  })

  it('carries modifier keys and the pressed-button mask', () => {
    const button = document.createElement('button')
    document.body.append(button)
    const events: MouseEvent[] = []
    button.addEventListener('pointerdown', (event) => { events.push(event as MouseEvent) })
    button.addEventListener('mousedown', (event) => { events.push(event) })
    dispatchPointerSequence(button, { modifiers: ['Ctrl', 'Shift'] })
    expect(events).toHaveLength(2)
    for (const event of events) {
      expect(event.ctrlKey).toBe(true)
      expect(event.shiftKey).toBe(true)
      expect(event.altKey).toBe(false)
      expect(event.buttons).toBe(1)
    }
  })

  it('marks events composed so they cross a shadow boundary', () => {
    const button = document.createElement('button')
    const seen: Event[] = []
    button.addEventListener('click', (event) => { seen.push(event) })
    dispatchPointerSequence(button, {})
    expect(seen[0]?.composed).toBe(true)
  })

  it('stops after the move phase when press is false (hover)', () => {
    const button = document.createElement('button')
    document.body.append(button)
    const seen = record(button)
    dispatchPointerSequence(button, { press: false })
    expect(seen).toEqual(['pointerover', 'pointerenter', 'mouseover', 'pointermove', 'mousemove'])
  })

  it('defaults to the element center', () => {
    const button = document.createElement('button')
    document.body.append(button)
    const center = centerOf(button)
    expect(dispatchPointerSequence(button, {})).toEqual(center)
  })
})

describe('dispatchDrag', () => {
  it('emits one press, N moves, and one release in order', () => {
    const handle = document.createElement('div')
    document.body.append(handle)
    const seen = record(handle)
    const steps = dispatchDrag(handle, { x: 0, y: 0 }, { x: 100, y: 50 }, 4)
    expect(steps).toBe(4)
    expect(seen).toEqual([
      'pointerover', 'pointermove',
      'pointerdown', 'mousedown',
      'pointermove', 'mousemove',
      'pointermove', 'mousemove',
      'pointermove', 'mousemove',
      'pointermove', 'mousemove',
      'pointerup', 'mouseup',
    ])
  })

  it('ends exactly on the target point and clamps the step count', () => {
    const handle = document.createElement('div')
    document.body.append(handle)
    const points: Array<{ x: number; y: number }> = []
    handle.addEventListener('pointermove', (event) => {
      points.push({ x: (event as MouseEvent).clientX, y: (event as MouseEvent).clientY })
    })
    dispatchDrag(handle, { x: 0, y: 0 }, { x: 80, y: 40 }, 0)
    // 0 steps clamps to 1; the final move lands on the destination.
    expect(points.at(-1)).toEqual({ x: 80, y: 40 })
  })
})

describe('deepActiveElement', () => {
  it('descends into the shadow root holding focus', () => {
    document.body.innerHTML = '<div id="host"></div>'
    const host = document.querySelector('#host') as HTMLElement
    const shadow = host.attachShadow({ mode: 'open' })
    shadow.innerHTML = '<input id="inner" />'
    const inner = shadow.querySelector('#inner') as HTMLElement
    // jsdom keeps document.activeElement at body; stub the shadow side so the
    // descent logic itself is exercised.
    Object.defineProperty(shadow, 'activeElement', { configurable: true, value: inner })
    Object.defineProperty(document, 'activeElement', { configurable: true, value: host })
    expect(deepActiveElement()).toBe(inner)
  })
})
