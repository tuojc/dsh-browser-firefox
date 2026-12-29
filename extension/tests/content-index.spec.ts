// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'

const LISTENER_KEY = '__dshBrowserContentScriptListener__'
const VIEWPORT_DISPOSE_KEY = '__dshScreenshotViewportDispose__'

afterEach(() => {
  document.body.innerHTML = ''
  delete (document as unknown as Record<string, unknown>).elementFromPoint
  const globals = globalThis as Record<string, unknown>
  const dispose = globals[VIEWPORT_DISPOSE_KEY]
  if (typeof dispose === 'function') dispose()
  delete globals[VIEWPORT_DISPOSE_KEY]
  delete globals[LISTENER_KEY]
  vi.unstubAllGlobals()
  vi.resetModules()
})

describe('content script registration', () => {
  it('replaces a stale listener when content.js is injected again', async () => {
    const addListener = vi.fn()
    const removeListener = vi.fn()
    const api = { runtime: { onMessage: { addListener, removeListener } } }
    vi.stubGlobal('chrome', api)
    vi.stubGlobal('browser', api)

    await import('../src/content/index.ts')
    expect(addListener).toHaveBeenCalledTimes(1)
    expect(removeListener).not.toHaveBeenCalled()
    const firstListener = addListener.mock.calls[0]?.[0]

    vi.resetModules()
    await import('../src/content/index.ts')

    expect(removeListener).toHaveBeenCalledWith(firstListener)
    expect(addListener).toHaveBeenCalledTimes(2)
    expect(addListener.mock.calls[1]?.[0]).not.toBe(firstListener)
  })

  it('does not reveal a covered or unexpected indexed link to the background opener', async () => {
    const addListener = vi.fn()
    vi.stubGlobal('browser', { runtime: { onMessage: { addListener, removeListener: vi.fn() } } })
    await import('../src/content/index.ts')
    const listener = addListener.mock.calls[0]?.[0]
    document.body.innerHTML = '<li><h2>Record A</h2><a href="https://example.com/item">Open</a></li><div id="cover">Cover</div>'
    const link = document.querySelector('a')!
    const cover = document.querySelector('#cover')!
    const events = vi.fn()
    link.addEventListener('click', events)
    const send = (message: object) => new Promise((resolve) => listener(message, {}, resolve))
    await send({ type: 'DSH_ACTION', action: 'browser_snapshot' })
    const index = Number(link.getAttribute('data-dsh-el'))
    expect(index).toBeGreaterThan(0)
    const message = { type: 'DSH_RESOLVE_ELEMENT', args: { index, expectedTarget: '卡片"Record A"' } }
    ;(document as unknown as Record<string, unknown>).elementFromPoint = () => cover
    await expect(send(message)).resolves.toMatchObject({ ok: false, error: { code: 'occluded' } })
    ;(document as unknown as Record<string, unknown>).elementFromPoint = () => link
    await expect(send({ ...message, args: { index, expectedTarget: 'Other' } }))
      .resolves.toMatchObject({ ok: false, error: { code: 'action-failed' } })
    await expect(send(message)).resolves.toMatchObject({ ok: true, result: {
      href: 'https://example.com/item', text: expect.stringContaining('卡片"Record A"'),
    } })
    expect(events).not.toHaveBeenCalled()
  })

  it('converts image proportions to CSS coordinates and rejects a scrolled window', async () => {
    const addListener = vi.fn()
    vi.stubGlobal('browser', { runtime: { onMessage: { addListener, removeListener: vi.fn() } } })
    const button = document.createElement('button')
    button.textContent = '影视'
    const scroller = document.createElement('div')
    scroller.append(button)
    document.body.append(scroller)
    const hit = vi.fn(() => button)
    ;(document as unknown as Record<string, unknown>).elementFromPoint = hit
    const clicks: MouseEvent[] = []
    button.addEventListener('click', (event) => clicks.push(event))
    await import('../src/content/index.ts')
    const listener = addListener.mock.calls[0]![0] as (message: unknown, sender: unknown, respond: (response: unknown) => void) => void
    const send = (message: unknown) => new Promise<unknown>((resolve) => listener(message, {}, resolve))
    const response = await send({ type: 'DSH_VIEWPORT' }) as { result: { viewport: unknown } }
    const args = { viewport: response.result.viewport, screenshotPoint: { x: 0.25, y: 0.5 }, expectedTarget: '影视' }
    const message = { type: 'DSH_SCREENSHOT_CLICK', action: 'browser_click', args }
    expect(await send(message)).toMatchObject({ ok: true })
    expect(hit).toHaveBeenCalledWith(window.innerWidth * 0.25, window.innerHeight * 0.5)
    expect(clicks.map((event) => [event.clientX, event.clientY])).toEqual([[window.innerWidth * 0.25, window.innerHeight * 0.5]])
    scroller.dispatchEvent(new Event('scroll'))
    expect(await send(message)).toMatchObject({ ok: false, error: { message: expect.stringContaining('重新截图') } })
    expect(clicks).toHaveLength(1)
  })

  it('cancels an in-flight verified write without replaying it', async () => {
    const addListener = vi.fn()
    vi.stubGlobal('browser', { runtime: { onMessage: { addListener, removeListener: vi.fn() } } })
    document.body.innerHTML = '<input>'
    await import('../src/content/index.ts')
    const listener = addListener.mock.calls[0][0] as (message: unknown, sender: unknown, respond: (response: unknown) => void) => void
    const send = (message: unknown) => new Promise<{ ok: boolean; result?: { text: string }; error?: unknown }>((resolve) => {
      listener(message, {}, (response: unknown) => resolve(response as { ok: boolean; result?: { text: string }; error?: unknown }))
    })
    await send({ type: 'DSH_ACTION', action: 'browser_snapshot', args: {} })
    const index = Number(document.querySelector('input')!.getAttribute('data-dsh-el'))
    const pending = send({
      type: 'DSH_ACTION', id: 'write-1', action: 'browser_type', expiresAt: Date.now() + 10_000,
      args: { index, text: 'once', waitFor: { selector: '#never', timeoutMs: 10_000 } },
    })
    expect(document.querySelector('input')!.value).toBe('once')
    await send({ type: 'DSH_CANCEL', id: 'write-1' })
    const result = await pending
    expect(result.ok).toBe(true)
    expect(result.result?.text).toContain('已派发但未验证')
    expect(document.querySelector('input')!.value).toBe('once')
  })
})
