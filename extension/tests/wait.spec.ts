// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { waitAction } from '../src/content/wait.ts'
import { resetDeltaState, runAction } from '../src/content/actions.ts'
import { ElementIds } from '../src/content/ids.ts'

beforeEach(() => {
  document.body.innerHTML = ''
  resetDeltaState()
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('event-driven waits', () => {
  it('answers on the next mutation batch instead of the next 100ms poll', async () => {
    vi.useFakeTimers()
    const pending = waitAction({ selector: '#late', timeoutMs: 1_000 }, {})
    await vi.advanceTimersByTimeAsync(20)
    document.body.innerHTML = '<div id="late">ready</div>'
    await vi.advanceTimersByTimeAsync(0)
    await expect(pending).resolves.toEqual({ text: expect.stringContaining('20ms') })
    expect(vi.getTimerCount()).toBe(0)
  })

  it('restarts quietMs when a matching state flickers away', async () => {
    vi.useFakeTimers()
    const pending = waitAction({ selector: '#ready', quietMs: 100, timeoutMs: 1_000 }, {})
    await vi.advanceTimersByTimeAsync(20)
    document.body.innerHTML = '<div id="ready">first</div>'
    await vi.advanceTimersByTimeAsync(30)
    document.body.innerHTML = ''
    await vi.advanceTimersByTimeAsync(20)
    document.body.innerHTML = '<div id="ready">stable</div>'
    await vi.advanceTimersByTimeAsync(99)
    await expect(Promise.race([pending.then(() => 'done'), Promise.resolve('pending')])).resolves.toBe('pending')
    await vi.advanceTimersByTimeAsync(1)
    await expect(pending).resolves.toEqual({ text: expect.stringContaining('170ms') })
    expect(vi.getTimerCount()).toBe(0)
  })

  it('cancels promptly and removes the outstanding timer and observers', async () => {
    const controller = new AbortController()
    const pending = waitAction({ selector: '#never', timeoutMs: 10_000 }, { signal: controller.signal })
    controller.abort()
    await expect(pending).rejects.toThrow('等待已取消')
  })
})

describe('post-action verification', () => {
  function inputContext() {
    document.body.innerHTML = '<input id="field"><div id="done">saved</div>'
    const input = document.querySelector('input')!
    const ids = new ElementIds()
    ids.assign([input])
    return { input, ids, ctx: { ids, budget: { maxItems: 20, maxForms: 10, maxChars: 4_000 } } }
  }

  it('rejects an invalid condition before dispatching a click or type', async () => {
    const { ctx } = inputContext()
    for (const args of [
      { selector: ' ', expectNewTab: false },
      { selector: '#done', expectNewTab: true },
      { selector: '#done', state: 'invalid' },
      { selector: '#done', quietMs: 20, timeoutMs: 10 },
    ]) {
      await expect(runAction('browser_type', { index: 1, text: 'secret', waitFor: args }, ctx)).rejects.toMatchObject({ code: 'bad-args' })
    }
    expect(document.querySelector('input')!.value).toBe('')
  })

  it('writes once and verifies the existing condition without a fixed settle delay', async () => {
    const { input, ctx } = inputContext()
    const result = await runAction('browser_type', {
      index: 1, text: 'hello', waitFor: { selector: '#done', timeoutMs: 100 },
    }, ctx)
    expect(input.value).toBe('hello')
    expect(result.text).toContain('条件已满足')
    expect(result.text).not.toContain('未验证')
  })

  it('reports a timed-out verification as dispatched, never repeats the write', async () => {
    const { input, ctx } = inputContext()
    const result = await runAction('browser_type', {
      index: 1, text: 'once', waitFor: { selector: '#never', timeoutMs: 5 },
    }, ctx)
    expect(input.value).toBe('once')
    expect(result.text).toContain('已派发但未验证')
  })

  it('cancels a screenshot-bound second click after the first was dispatched', async () => {
    document.body.innerHTML = '<button id="target">go</button>'
    const button = document.querySelector('button')!
    ;(document as unknown as Record<string, unknown>).elementFromPoint = () => button
    const controller = new AbortController()
    button.addEventListener('click', () => controller.abort(), { once: true })
    const result = await runAction('browser_click', {
      x: 1, y: 1, clickCount: 2, waitFor: { selector: '#done', timeoutMs: 10 },
    }, { ids: new ElementIds(), budget: { maxItems: 10, maxForms: 5, maxChars: 1_000 }, signal: controller.signal })
    expect(result.text).toContain('仅派发第一次')
    expect(result.text).toContain('已派发但未验证')
  })
})
