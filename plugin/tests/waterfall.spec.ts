import { describe, expect, it, vi } from 'vitest'
import { PendingWaterfalls } from '../src/waterfall.ts'

describe('PendingWaterfalls', () => {
  it('settles once and detaches the abort listener', () => {
    const controller = new AbortController()
    const complete = vi.fn()
    const waterfalls = new PendingWaterfalls<'done' | 'fail'>()
    waterfalls.register({
      id: 'x',
      sessionId: 's',
      signal: controller.signal,
      payload: undefined,
      complete,
      fail: vi.fn(),
      onAbort: vi.fn(),
    })
    expect(waterfalls.settle('x', 'done')).toBe(true)
    expect(waterfalls.settle('x', 'done')).toBe(false)
    expect(complete).toHaveBeenCalledTimes(1)
    controller.abort()
    expect(complete).toHaveBeenCalledTimes(1)
  })

  it('routes a throwing complete to fail instead of escaping or hanging', () => {
    const waterfalls = new PendingWaterfalls<string>()
    const fail = vi.fn()
    waterfalls.register({
      id: 'x',
      sessionId: 's',
      signal: undefined,
      payload: undefined,
      complete: () => { throw new Error('next() threw synchronously') },
      fail,
      onAbort: vi.fn(),
    })
    expect(() => waterfalls.settle('x', 'done')).not.toThrow()
    expect(fail).toHaveBeenCalledTimes(1)
    expect((fail.mock.calls[0]?.[0] as Error).message).toContain('threw')
  })
})
