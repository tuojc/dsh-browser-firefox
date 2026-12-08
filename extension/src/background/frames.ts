/**
 * iframe addressing for tool calls.
 *
 * A frame id is an opaque 64-bit-ish integer that changes whenever the frame
 * navigates or remounts — AstroCollab's task widget used `34359738407`, and the
 * next navigation produced a different one. Asking a model to remember that
 * number, and to notice when it silently stopped working, is asking it to fail:
 *
 * ```
 * 无法在当前页面加载内容脚本（Invalid frame IDs: [34359738407]）
 * ```
 *
 * So a frame may be addressed three ways, and only the last one requires the
 * model to read a number out of a previous snapshot:
 *
 * - `0` (or omitted) — the main frame;
 * - a **number** — a frame id from the snapshot's iframe section;
 * - a **string** — a substring of the frame's URL, which survives navigation
 *   and is what a human would call the frame (`my-tasks?desktop_widget=1`).
 *
 * Resolution is pure: the caller supplies the frame list, so this is testable
 * without a browser.
 *
 * @module
 */

/** One frame as `browser.webNavigation.getAllFrames` reports it. */
export interface FrameInfo {
  frameId: number
  /** Frame URL; may be empty for a frame that has not committed a document. */
  url?: string
}

/** What a `frame` argument resolved to (or why it did not). */
export type FrameResolution =
  | { kind: 'resolved'; frameId: number }
  /** The address was well formed but nothing matches it now. */
  | { kind: 'not-found'; reason: string; available: FrameInfo[] }
  /** The argument itself was unusable. */
  | { kind: 'bad-args'; reason: string; available: FrameInfo[] }

/**
 * Resolve a tool call's `frame` argument against the current frame list.
 *
 * @param frame - the raw argument: number, URL substring, or undefined.
 * @param frames - the tab's current frames (main frame included).
 * @returns the resolved frame id, or a reason plus what *is* available.
 */
export function resolveFrame(frame: unknown, frames: readonly FrameInfo[]): FrameResolution {
  if (frame === undefined || frame === null) return { kind: 'resolved', frameId: 0 }
  if (typeof frame === 'number') {
    if (!Number.isInteger(frame) || frame < 0) {
      return { kind: 'bad-args', reason: `frame 必须是非负整数或 URL 片段，收到 ${String(frame)}`, available: [...frames] }
    }
    if (frame === 0) return { kind: 'resolved', frameId: 0 }
    if (frames.some((entry) => entry.frameId === frame)) return { kind: 'resolved', frameId: frame }
    // A stale id is the common case (the page navigated): say so, and list
    // what the tab has now so the model does not need another snapshot.
    return {
      kind: 'not-found',
      reason: `iframe #${frame} 已不存在（页面可能已导航或该 iframe 已重新挂载）`,
      available: [...frames],
    }
  }
  if (typeof frame === 'string') {
    const needle = frame.trim()
    if (needle === '') return { kind: 'resolved', frameId: 0 }
    const match = frames.find((entry) => (entry.url ?? '').includes(needle))
    if (match !== undefined) return { kind: 'resolved', frameId: match.frameId }
    return {
      kind: 'not-found',
      reason: `没有 URL 含 "${needle}" 的 iframe`,
      available: [...frames],
    }
  }
  return { kind: 'bad-args', reason: `frame 必须是整数或字符串，收到 ${typeof frame}`, available: [...frames] }
}

/**
 * A one-line listing of the frames a tab currently has.
 *
 * Appended to "not found" errors so the model can retry immediately instead of
 * spending a snapshot round to rediscover ids that were already in hand.
 *
 * @param frames - the tab's current frames.
 * @param limit - how many to list.
 * @returns text like `当前 iframe：#34359738407 https://…` or `（当前没有 iframe）`.
 */
export function describeFrames(frames: readonly FrameInfo[], limit = 4): string {
  const children = frames.filter((entry) => entry.frameId !== 0).slice(0, limit)
  if (children.length === 0) return '（当前页面没有 iframe）'
  const listed = children.map((entry) => `#${entry.frameId} ${entry.url ?? '(无地址)'}`).join('；')
  const more = frames.filter((entry) => entry.frameId !== 0).length > children.length ? '…' : ''
  return `当前 iframe：${listed}${more}`
}
