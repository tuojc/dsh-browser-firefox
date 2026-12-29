// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { captureRegion } from '../src/background/region-capture.ts'
import type { RegionMeasurement } from '../src/content/screenshot-viewport.ts'

const region: RegionMeasurement = {
  viewport: {
    documentId: 'doc', revision: 1, width: 800, height: 600, scrollX: 20, scrollY: 30,
    pixelRatio: 2, visualScale: 1, visualOffsetX: 0, visualOffsetY: 0,
  },
  elementId: 3, left: -60, top: 20.5, right: 399.9, bottom: 650,
}

function mockCapture() {
  const captureTab = vi.fn(async () => `data:image/png;base64,${btoa('viewport')}`)
  const image = { width: 1200, height: 900, close: vi.fn() }
  const decode = vi.fn(async () => image)
  const drawImage = vi.fn()
  const size = vi.fn()
  const convertToBlob = vi.fn(async () => new Blob(['crop'], { type: 'image/png' }))
  vi.stubGlobal('browser', { tabs: { captureTab } })
  vi.stubGlobal('createImageBitmap', decode)
  vi.stubGlobal('OffscreenCanvas', class {
    constructor(w: number, h: number) { size(w, h) }
    getContext() { return { drawImage } }
    convertToBlob = convertToBlob
  })
  const measure = vi.fn(async () => region)
  return { captureTab, measure, image, decode, size, drawImage, convertToBlob }
}

afterEach(() => { vi.unstubAllGlobals() })

describe('captureRegion', () => {
  it('uses the actual bitmap scale, clips to the viewport and sends only inward-rounded PNG pixels without a point id', async () => {
    const { captureTab, measure, image, size, drawImage } = mockCapture()
    const result = await captureRegion(41, measure, () => true)
    expect(captureTab).toHaveBeenCalledWith(41, { format: 'png' })
    expect(measure).toHaveBeenCalledTimes(2)
    expect(size).toHaveBeenCalledWith(599, 869)
    expect(drawImage).toHaveBeenCalledWith(image, 0, 31, 599, 869, 0, 0, 599, 869)
    expect(image.close).toHaveBeenCalledOnce()
    expect(result).toEqual({ data: btoa('crop'), mediaType: 'image/png', region: true })
  })

  it('does not capture before a valid measurement, including on unsupported zoom', async () => {
    const { captureTab } = mockCapture()
    for (const invalid of [{ right: NaN }, { bottom: 1 }, { elementId: 0 }, { viewport: { ...region.viewport, visualScale: 2 } }]) {
      await expect(captureRegion(41, async () => ({ ...region, ...invalid }), () => true)).rejects.toThrow()
    }
    expect(captureTab).not.toHaveBeenCalled()
  })

  it('refuses changes in document, nested scroll, element identity, or unclipped geometry', async () => {
    const { decode, measure } = mockCapture()
    for (const change of [
      { viewport: { ...region.viewport, documentId: 'new' } }, { viewport: { ...region.viewport, revision: 2 } },
      { elementId: 4 }, { left: -59 },
    ]) {
      measure.mockResolvedValueOnce(region).mockResolvedValueOnce({ ...region, ...change })
      await expect(captureRegion(41, measure, () => true)).rejects.toThrow(/已变化/)
    }
    expect(decode).not.toHaveBeenCalled()
  })

  it('never substitutes the full image on mismatched aspect, subpixel area, or failed encoding', async () => {
    const { measure, image, convertToBlob } = mockCapture()
    image.width = 900
    await expect(captureRegion(41, measure, () => true)).rejects.toThrow(/比例/)
    image.width = 1200
    await expect(captureRegion(41, async () => ({ ...region, right: 0.01 }), () => true)).rejects.toThrow(/太小/)
    convertToBlob.mockRejectedValueOnce(new Error('encoding failed'))
    await expect(captureRegion(41, measure, () => true)).rejects.toThrow(/encoding failed/)
    expect(image.close).toHaveBeenCalledTimes(3)
  })

  it('discards a superseded capture even when the tab changes while encoding', async () => {
    const { measure, image, convertToBlob } = mockCapture()
    let valid = true
    convertToBlob.mockImplementationOnce(async () => {
      valid = false
      return new Blob(['crop'], { type: 'image/png' })
    })
    await expect(captureRegion(41, measure, () => valid)).rejects.toThrow(/取消/)
    expect(image.close).toHaveBeenCalledOnce()
  })
})
