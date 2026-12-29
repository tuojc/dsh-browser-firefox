import { queryAllDeep } from './dom.ts'

/** Geometry and document identity shared by capture and the final hit test. */
export interface ScreenshotViewport {
  documentId: string
  revision: number
  width: number
  height: number
  scrollX: number
  scrollY: number
  pixelRatio: number
  visualScale: number
  visualOffsetX: number
  visualOffsetY: number
}

const keys = ['revision', 'width', 'height', 'scrollX', 'scrollY', 'pixelRatio', 'visualScale', 'visualOffsetX', 'visualOffsetY'] as const

export function isScreenshotViewport(value: unknown): value is ScreenshotViewport {
  if (typeof value !== 'object' || value === null) return false
  const viewport = value as Partial<ScreenshotViewport>
  return typeof viewport.documentId === 'string' && viewport.documentId.length > 0
    && keys.every((key) => Number.isFinite(viewport[key]))
    && (viewport.width ?? 0) > 0 && (viewport.height ?? 0) > 0 && (viewport.pixelRatio ?? 0) > 0
}

export function sameScreenshotViewport(a: ScreenshotViewport, b: ScreenshotViewport): boolean {
  return a.documentId === b.documentId && keys.every((key) => a[key] === b[key])
}

export function isSupportedScreenshotViewport(viewport: ScreenshotViewport): boolean {
  // Browser page zoom changes CSS viewport and pixelRatio. Pinch zoom can crop
  // the captured paint differently from the layout viewport; fail closed.
  return viewport.visualScale === 1 && viewport.visualOffsetX === 0 && viewport.visualOffsetY === 0
}

/** Unclipped CSS edges: a partly off-screen element moving must invalidate the capture too. */
export interface RegionMeasurement {
  viewport: ScreenshotViewport
  elementId: number
  left: number
  top: number
  right: number
  bottom: number
}

// Do not write to the DOM or reuse a snapshot id: a replacement element can inherit that id.
const regionIds = new WeakMap<Element, number>()
let nextRegionId = 1

export function readRegion(viewport: ScreenshotViewport, selector: string): RegionMeasurement {
  if (!isSupportedScreenshotViewport(viewport)) throw new Error('当前视口缩放或偏移不支持区域截图。')
  if (typeof selector !== 'string' || selector.split('>>>').some((part) => !part.trim())) {
    throw new Error('区域截图需要完整的 CSS 选择器。')
  }
  let target: Element | undefined
  try {
    target = queryAllDeep(selector)[0]
  } catch {
    throw new Error('区域截图的 CSS 选择器无效。')
  }
  if (!target) throw new Error('未找到截图区域。请核对主帧中的选择器。')
  const visible = target.checkVisibility?.({ opacityProperty: true, visibilityProperty: true, contentVisibilityAuto: true })
  if (visible === false) throw new Error('截图区域不可见。')
  const { left, top, right, bottom } = target.getBoundingClientRect()
  let elementId = regionIds.get(target)
  if (elementId === undefined) {
    elementId = nextRegionId++
    regionIds.set(target, elementId)
  }
  const measurement = { viewport, elementId, left, top, right, bottom }
  assertVisibleRegion(measurement)
  return measurement
}

/** Check both local measurements and structured-clone responses from the captured page. */
export function assertVisibleRegion(region: RegionMeasurement): void {
  if (!region || !isScreenshotViewport(region.viewport) || !isSupportedScreenshotViewport(region.viewport)
    || !Number.isSafeInteger(region.elementId) || region.elementId <= 0
    || ![region.left, region.top, region.right, region.bottom].every(Number.isFinite)) {
    throw new Error('无法可靠测量截图区域及视口。')
  }
  if (Math.min(region.viewport.width, region.right) <= Math.max(0, region.left)
    || Math.min(region.viewport.height, region.bottom) <= Math.max(0, region.top)) {
    throw new Error('截图区域无可见面积。请先用 browser_scroll_into_view 将目标滚入视口。')
  }
}

export function screenshotCssPoint(viewport: ScreenshotViewport, x: unknown, y: unknown): { x: number; y: number } | undefined {
  if (!isSupportedScreenshotViewport(viewport) || typeof x !== 'number' || typeof y !== 'number'
    || !Number.isFinite(x) || !Number.isFinite(y) || x < 0 || y < 0 || x >= 1 || y >= 1) return undefined
  return { x: x * viewport.width, y: y * viewport.height }
}

/** Track nested scrolling too: a scrolled app window can leave window.scrollY unchanged. */
export function trackScreenshotViewport(win: Window): { read: () => ScreenshotViewport; dispose: () => void } {
  // getRandomValues also exists on plain HTTP, unlike crypto.randomUUID().
  const documentId = Array.from(win.crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, '0')).join('')
  let revision = 0
  const invalidate = (): void => { revision += 1 }
  const events = ['scroll', 'resize', 'pagehide', 'pageshow'] as const
  for (const event of events) win.addEventListener(event, invalidate, true)
  win.document.addEventListener('visibilitychange', invalidate)
  return {
    read: () => ({
      documentId, revision, width: win.innerWidth, height: win.innerHeight,
      scrollX: win.scrollX, scrollY: win.scrollY, pixelRatio: win.devicePixelRatio,
      visualScale: win.visualViewport?.scale ?? 1,
      visualOffsetX: win.visualViewport?.offsetLeft ?? 0,
      visualOffsetY: win.visualViewport?.offsetTop ?? 0,
    }),
    dispose: () => {
      for (const event of events) win.removeEventListener(event, invalidate, true)
      win.document.removeEventListener('visibilitychange', invalidate)
    },
  }
}
