// @vitest-environment jsdom
/**
 * iframe addressing.
 *
 * Frame ids are opaque and die on navigation — AstroCollab's widget reported
 * `34359738407`, and the next navigation produced a different one, surfacing as
 * `Invalid frame IDs`. Addressing by URL substring survives that, and a stale
 * numeric id now answers with the tab's current frames instead of a dead end.
 *
 * @module
 */

import { describe, expect, it } from 'vitest'
import { describeFrames, resolveFrame, type FrameInfo } from '../src/background/frames.ts'

const FRAMES: FrameInfo[] = [
  { frameId: 0, url: 'https://114.212.184.22/desktop' },
  { frameId: 34359738407, url: 'https://114.212.184.22/my-tasks?desktop_widget=1&ac_frame=1' },
  { frameId: 34359738408, url: 'https://114.212.184.22/calendar?desktop_calendar=1' },
]

describe('resolveFrame', () => {
  it('defaults to the main frame', () => {
    expect(resolveFrame(undefined, FRAMES)).toEqual({ kind: 'resolved', frameId: 0 })
    expect(resolveFrame(null, FRAMES)).toEqual({ kind: 'resolved', frameId: 0 })
    expect(resolveFrame(0, FRAMES)).toEqual({ kind: 'resolved', frameId: 0 })
    expect(resolveFrame('', FRAMES)).toEqual({ kind: 'resolved', frameId: 0 })
  })

  it('accepts a live frame id', () => {
    expect(resolveFrame(34359738407, FRAMES)).toEqual({ kind: 'resolved', frameId: 34359738407 })
  })

  it('reports a stale frame id together with what the tab has now', () => {
    const result = resolveFrame(999, FRAMES)
    expect(result.kind).toBe('not-found')
    if (result.kind !== 'not-found') return
    expect(result.reason).toContain('999')
    // 关键：附带当前帧列表，模型不必再为拿新 id 花一轮快照。
    expect(result.available).toHaveLength(3)
  })

  it('resolves a URL substring, which survives navigation', () => {
    expect(resolveFrame('my-tasks?desktop_widget=1', FRAMES)).toEqual({ kind: 'resolved', frameId: 34359738407 })
    expect(resolveFrame('desktop_calendar', FRAMES)).toEqual({ kind: 'resolved', frameId: 34359738408 })
  })

  it('reports an unmatched URL substring with the available frames', () => {
    const result = resolveFrame('does-not-exist', FRAMES)
    expect(result.kind).toBe('not-found')
    if (result.kind !== 'not-found') return
    expect(result.reason).toContain('does-not-exist')
    expect(result.available.length).toBe(3)
  })

  it('rejects malformed arguments', () => {
    expect(resolveFrame(-1, FRAMES).kind).toBe('bad-args')
    expect(resolveFrame(1.5, FRAMES).kind).toBe('bad-args')
    expect(resolveFrame({}, FRAMES).kind).toBe('bad-args')
    expect(resolveFrame(true, FRAMES).kind).toBe('bad-args')
  })
})

describe('describeFrames', () => {
  it('lists child frames with their ids and URLs', () => {
    const text = describeFrames(FRAMES)
    expect(text).toContain('#34359738407')
    expect(text).toContain('my-tasks')
    // 主帧不进清单（它不需要被定位）。
    expect(text).not.toContain('#0 ')
  })

  it('says so when a page has no iframe', () => {
    expect(describeFrames([{ frameId: 0 }])).toContain('没有 iframe')
  })

  it('caps the listing', () => {
    const many: FrameInfo[] = Array.from({ length: 10 }, (_, i) => ({ frameId: i + 1, url: `https://x/${i}` }))
    const text = describeFrames(many, 2)
    expect(text).toContain('…')
  })
})
