import { assertVisibleRegion, sameScreenshotViewport, type RegionMeasurement } from '../content/screenshot-viewport.ts'

const pngPrefix = 'data:image/png;base64,'

// The extension CSP does not permit fetch(data:...). Decode locally without network access.
async function decodeScreenshot(url: string): Promise<ImageBitmap> {
  if (!url.startsWith(pngPrefix)) throw new Error('未获得可裁剪的 PNG 截图。')
  const binary = atob(url.slice(pngPrefix.length))
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < bytes.length; i++) bytes[i] = binary.charCodeAt(i)
  return createImageBitmap(new Blob([bytes], { type: 'image/png' }))
}

function pngBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    const fail = () => reject(new Error('区域截图编码失败。'))
    reader.onerror = reader.onabort = fail
    reader.onload = () => {
      const url = reader.result
      if (typeof url !== 'string' || !url.startsWith(pngPrefix) || url.length <= pngPrefix.length) return fail()
      resolve(url.slice(pngPrefix.length))
    }
    reader.readAsDataURL(blob)
  })
}

async function crop(image: ImageBitmap, region: RegionMeasurement): Promise<Blob> {
  const { width, height } = region.viewport
  const sx = image.width / width
  const sy = image.height / height
  // The capture's actual scale is authoritative, not devicePixelRatio. Allow a rounded
  // CSS pixel in either dimension at non-integral zoom, but not a different aspect ratio.
  if (!(sx > 0 && sy > 0) || Math.abs(sx - sy) > Math.max(1, sx, sy) * (1 / width + 1 / height)) {
    throw new Error('截图与视口比例不符，无法可靠裁剪。')
  }
  // Round inwards so no neighbouring pixels enter the attachment.
  const x = Math.max(0, Math.ceil(region.left * sx))
  const y = Math.max(0, Math.ceil(region.top * sy))
  const w = Math.min(image.width, Math.floor(region.right * sx)) - x
  const h = Math.min(image.height, Math.floor(region.bottom * sy)) - y
  if (w <= 0 || h <= 0) throw new Error('截图区域太小，没有完整的可见像素。')
  const canvas = new OffscreenCanvas(w, h)
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('无法创建区域截图画布。')
  ctx.drawImage(image, x, y, w, h, 0, 0, w, h)
  return canvas.convertToBlob({ type: 'image/png' })
}

/** Only the cropped PNG can leave the extension. Never fall back to the viewport or issue a click id. */
export async function captureRegion(
  tabId: number,
  measure: () => Promise<RegionMeasurement>,
  isValid: () => boolean,
): Promise<{ mediaType: string; data: string; region: true }> {
  const check = () => {
    if (!isValid()) throw new Error('工作页已变化或截图已取消。')
  }
  check()
  const before = await measure()
  assertVisibleRegion(before)
  check()
  const tabs = browser.tabs as unknown as { captureTab(id: number, options: { format: 'png' }): Promise<string> }
  const url = await tabs.captureTab(tabId, { format: 'png' })
  check()
  const after = await measure()
  assertVisibleRegion(after)
  check()
  if (!sameScreenshotViewport(before.viewport, after.viewport) || before.elementId !== after.elementId
    || before.left !== after.left || before.top !== after.top || before.right !== after.right || before.bottom !== after.bottom) {
    throw new Error('截图期间页面、视口或目标区域已变化，请重新截图。')
  }
  const image = await decodeScreenshot(url)
  let cropped: Blob
  try {
    check()
    cropped = await crop(image, before)
  } finally {
    image.close()
  }
  check()
  const data = await pngBase64(cropped)
  check()
  return { mediaType: 'image/png', data, region: true }
}
