// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PopupObservations } from '../src/background/popup-observation.ts'

function start(observations: PopupObservations, sourceTabId = 1, options?: Parameters<PopupObservations['start']>[1]) {
  const started = observations.start(sourceTabId, options)
  if (started.status !== 'started') throw new Error('observation did not start')
  return started
}

describe('PopupObservations', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => {
    vi.restoreAllMocks()
    vi.useRealTimers()
  })

  it('does not accept events before registration, self events, or a different source', async () => {
    const observations = new PopupObservations()
    expect(observations.observe(1, 11)).toBe(false)
    const watch = start(observations)
    expect(observations.observe(1, 1)).toBe(true)
    expect(observations.observe(2, 11)).toBe(false)
    await vi.advanceTimersByTimeAsync(2_000)
    await expect(watch.result).resolves.toEqual({ status: 'none' })
    expect(observations.observe(1, 12)).toBe(false)
  })

  it('reports one distinct child only at the deadline, ignoring duplicate events', async () => {
    const observations = new PopupObservations()
    const watch = start(observations)
    const settled = vi.fn()
    void watch.result.then(settled)
    expect(observations.observe(1, 11)).toBe(true)
    await vi.advanceTimersByTimeAsync(1_999)
    expect(observations.observe(1, 11)).toBe(true)
    expect(settled).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    await expect(watch.result).resolves.toEqual({ status: 'opened', tabId: 11 })
    expect(settled).toHaveBeenCalledTimes(1)
  })

  it('keeps sources independent and rejects same-source overlap even after ambiguity is known', async () => {
    const observations = new PopupObservations()
    const first = start(observations, 1)
    expect(observations.start(1)).toEqual({ status: 'busy' })
    const second = start(observations, 2)
    observations.observe(1, 11)
    observations.observe(2, 21)
    await vi.advanceTimersByTimeAsync(1_999)
    observations.observe(1, 12)
    expect(observations.start(1)).toEqual({ status: 'busy' })
    await vi.advanceTimersByTimeAsync(1)
    await expect(first.result).resolves.toEqual({ status: 'ambiguous' })
    await expect(second.result).resolves.toEqual({ status: 'opened', tabId: 21 })
    expect(vi.getTimerCount()).toBe(0)
  })

  it('releases the source, timer, and abort listener synchronously on abort or source close', async () => {
    const observations = new PopupObservations()
    const controller = new AbortController()
    const removeListener = vi.spyOn(controller.signal, 'removeEventListener')
    const first = start(observations, 1, { signal: controller.signal })
    observations.observe(1, 11)
    controller.abort()
    expect(vi.getTimerCount()).toBe(0)
    expect(removeListener).toHaveBeenCalledWith('abort', first.cancel)

    const second = start(observations)
    first.cancel() // stale handle must not affect the replacement
    expect(vi.getTimerCount()).toBe(1)
    observations.cancelSource(1)
    expect(vi.getTimerCount()).toBe(0)
    expect(observations.observe(1, 12)).toBe(false)
    await expect(first.result).resolves.toEqual({ status: 'cancelled' })
    await expect(second.result).resolves.toEqual({ status: 'cancelled' })
  })

  it('never reserves a source with an already-aborted signal and can cancel by handle', async () => {
    const observations = new PopupObservations()
    const preAborted = start(observations, 1, { signal: AbortSignal.abort() })
    expect(vi.getTimerCount()).toBe(0)
    await expect(preAborted.result).resolves.toEqual({ status: 'cancelled' })
    const replacement = start(observations)
    replacement.cancel()
    await expect(replacement.result).resolves.toEqual({ status: 'cancelled' })
    expect(vi.getTimerCount()).toBe(0)
  })

  it('consumes an event that loses the revision gate, and rechecks the gate at deadline', async () => {
    const observations = new PopupObservations()
    let valid = true
    const options = { isValid: () => valid }
    const first = start(observations, 1, options)
    valid = false
    expect(observations.observe(1, 11)).toBe(true)
    expect(observations.observe(1, 11)).toBe(false)
    await expect(first.result).resolves.toEqual({ status: 'cancelled' })
    valid = true
    const second = start(observations, 1, options)
    observations.observe(1, 11)
    valid = false
    await vi.advanceTimersByTimeAsync(2_000)
    await expect(second.result).resolves.toEqual({ status: 'cancelled' })
  })

  it('caps the observation at two seconds and excludes an event before an overdue timer runs', async () => {
    const observations = new PopupObservations()
    const clock = vi.spyOn(performance, 'now').mockReturnValue(0)
    const long = start(observations, 1, { timeoutMs: 5_000 })
    const short = start(observations, 2, { timeoutMs: 50 })
    clock.mockReturnValue(50)
    expect(observations.observe(2, 21)).toBe(true)
    await expect(short.result).resolves.toEqual({ status: 'none' })
    expect(vi.getTimerCount()).toBe(1)
    clock.mockRestore()
    await vi.advanceTimersByTimeAsync(2_000)
    await expect(long.result).resolves.toEqual({ status: 'none' })
    expect(vi.getTimerCount()).toBe(0)
  })
})
