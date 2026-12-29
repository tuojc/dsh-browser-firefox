// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { isScreenshotViewport, readRegion, sameScreenshotViewport, screenshotCssPoint, type ScreenshotViewport } from '../src/content/screenshot-viewport.ts'

const atZoom = (width: number, height: number, pixelRatio: number): ScreenshotViewport => ({
  documentId: 'doc', revision: 0, width, height, scrollX: 0, scrollY: 0, pixelRatio,
  visualScale: 1, visualOffsetX: 0, visualOffsetY: 0,
})

describe('screenshot viewport geometry', () => {
  it('maps relative positions to CSS coordinates at normal and non-default browser zoom', () => {
    expect(screenshotCssPoint(atZoom(1200, 800, 1), 0.75, 0.5)).toEqual({ x: 900, y: 400 })
    expect(screenshotCssPoint(atZoom(800, 600, 1.5), 0.75, 0.5)).toEqual({ x: 600, y: 300 })
  })

  it('rejects points outside the screenshot and unsupported pinch-zoom offsets', () => {
    const viewport = atZoom(1200, 800, 1)
    for (const x of [1, -0.1, Infinity, NaN, undefined, '0.5']) {
      expect(screenshotCssPoint(viewport, x, 0.5)).toBeUndefined()
    }
    expect(screenshotCssPoint({ ...viewport, visualScale: 2 }, 0.5, 0.5)).toBeUndefined()
    expect(screenshotCssPoint({ ...viewport, visualOffsetY: 5 }, 0.5, 0.5)).toBeUndefined()
  })

  it('does not treat a new document, scroll, resize, or zoom as the old viewport', () => {
    const viewport = atZoom(1200, 800, 1)
    expect(isScreenshotViewport(viewport)).toBe(true)
    expect(isScreenshotViewport({ ...viewport, width: 0 })).toBe(false)
    for (const update of [{ documentId: 'next' }, { revision: 1 }, { scrollY: 40 }, { height: 700 }, { pixelRatio: 2 }]) {
      expect(sameScreenshotViewport(viewport, { ...viewport, ...update })).toBe(false)
    }
    expect(sameScreenshotViewport(viewport, { ...viewport })).toBe(true)
  })
})

describe('screenshot target measurement', () => {
  const viewport = atZoom(1200, 800, 1)

  it('selects the first match through open shadow roots and identifies replacement nodes without DOM attributes', () => {
    document.body.innerHTML = '<div id="panel"></div>'
    const shadow = document.querySelector('#panel')!.attachShadow({ mode: 'open' })
    shadow.innerHTML = '<canvas></canvas><canvas></canvas>'
    const target = shadow.querySelector('canvas')!
    const read = () => readRegion(viewport, '#panel >>> canvas')
    const before = read()
    expect(read()).toEqual(before)
    expect(target.attributes).toHaveLength(0)
    target.remove()
    const after = read()
    expect(after.elementId).not.toBe(before.elementId)
    expect({ ...after, elementId: before.elementId }).toEqual(before)
  })

  it('does not substitute the full page for a missing, invisible or invalid target', () => {
    document.body.innerHTML = '<main></main>'
    for (const selector of [' ', 'main >>>', 'main[', '#absent']) {
      expect(() => readRegion(viewport, selector)).toThrow()
    }
    const target = document.querySelector('main')!
    Object.defineProperty(target, 'checkVisibility', { value: () => false })
    expect(() => readRegion(viewport, 'main')).toThrow(/不可见/)
  })

  it('rejects an offscreen or zero-area target and leaves partially clipped coordinates unchanged', () => {
    document.body.innerHTML = '<main></main>'
    const target = document.querySelector('main')!
    let left = 1200
    Object.defineProperty(target, 'getBoundingClientRect', { value: () => ({ left, top: 0, right: left + 100, bottom: 50 }) })
    expect(() => readRegion(viewport, 'main')).toThrow(/滚入视口/)
    left = -100
    expect(() => readRegion(viewport, 'main')).toThrow(/无可见面积/)
    left = -35
    expect(readRegion(viewport, 'main')).toMatchObject({ left: -35, right: 65 })
    expect(() => readRegion({ ...viewport, visualOffsetX: 10 }, 'main')).toThrow(/缩放/)
  })
})
