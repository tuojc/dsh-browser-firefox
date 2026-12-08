// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { isScreenshotViewport, sameScreenshotViewport, screenshotCssPoint, type ScreenshotViewport } from '../src/content/screenshot-viewport.ts'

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
