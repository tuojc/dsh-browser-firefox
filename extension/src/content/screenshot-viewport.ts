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
