// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { dispatchAggregatedSnapshot, dispatchToolCall, type ToolAnswer, type ToolCall } from '../src/background/tools.ts'

const CALL: ToolCall = { id: 'tool-1', name: 'browser_snapshot', args: {} }
const OK: ToolAnswer = { ok: true, result: { text: 'page' } }

function mockChrome(options: {
  tab?: { id?: number; url?: string; discarded?: boolean; status?: string }
  responses?: Array<unknown>
  injectionError?: Error
}) {
  const responses = [...(options.responses ?? [OK])]
  const sendMessage = vi.fn(async (_tab: number, _msg: { type: string }, _frame: { frameId: number }): Promise<unknown> => {
    const response = responses.shift()
    if (response instanceof Error) throw response
    return response
  })
  const executeScript = options.injectionError === undefined
    ? vi.fn(async () => [{ frameId: 0, result: undefined }])
    : vi.fn(async () => { throw options.injectionError })
  const query = vi.fn(async () => options.tab === undefined ? [] : [options.tab])
  const reload = vi.fn(async () => {})
  const listeners = new Set<(tabId: number, changeInfo: { status?: string }) => void>()
  const onUpdated = {
    addListener: vi.fn((fn: (tabId: number, changeInfo: { status?: string }) => void) => { listeners.add(fn) }),
    removeListener: vi.fn((fn: (tabId: number, changeInfo: { status?: string }) => void) => { listeners.delete(fn) }),
  }
  // frame 传入编号时 dispatch 会先枚举当前帧列表，确认该编号仍存在。
  const getAllFrames = vi.fn(async () => [
    { frameId: 0, url: 'https://example.com' },
    { frameId: 3, url: 'https://example.com/three' },
    { frameId: 5, url: 'https://example.com/five' },
  ])
  const api = {
    tabs: { query, sendMessage, get: vi.fn(async () => options.tab), reload, onUpdated },
    scripting: { executeScript },
    webNavigation: { getAllFrames },
  }
  vi.stubGlobal('chrome', api)
  // 生产环境跑在 Firefox（browser.* 原生 API）；测试里两者指向同一 mock。
  vi.stubGlobal('browser', api)
  return { executeScript, query, sendMessage, reload, listeners, getAllFrames }
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('dispatchToolCall', () => {
  it('never replays actions when the receiver may have navigated after dispatch', async () => {
    for (const name of ['browser_click', 'browser_type']) {
      const mock = mockChrome({ tab: { id: 7, url: 'https://example.com' }, responses: [new Error('The message port closed before a response was received.'), OK] })
      const answer = await dispatchToolCall({ ...CALL, name, args: { waitFor: { selector: '#done' } } })
      expect(answer.error?.message).toContain('派发状态未知')
      expect(mock.executeScript).not.toHaveBeenCalled()
      expect(mock.sendMessage).toHaveBeenCalledTimes(1)
    }
  })

  it('relays cancellation to the original frame and never sends expired actions', async () => {
    const mock = mockChrome({ tab: { id: 7, url: 'https://example.com' } })
    const controller = new AbortController()
    let finish!: (answer: ToolAnswer) => void
    mock.sendMessage.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    const action = { ...CALL, name: 'browser_type', signal: controller.signal, expiresAt: Date.now() + 5000 }
    const pending = dispatchToolCall(action, undefined, 7, 'five')
    await vi.waitFor(() => expect(mock.sendMessage).toHaveBeenCalledOnce())
    controller.abort()
    expect(mock.sendMessage).toHaveBeenLastCalledWith(7, { type: 'DSH_CANCEL', id: CALL.id }, { frameId: 5 })
    finish(OK)
    await pending
    expect((await dispatchToolCall({ ...action, signal: undefined, expiresAt: 1 })).ok).toBe(false)
    expect(mock.sendMessage).toHaveBeenCalledTimes(2)
  })

  it('uses an already-loaded content script without injecting', async () => {
    const chromeMock = mockChrome({ tab: { id: 7, url: 'https://example.com' } })

    await expect(dispatchToolCall(CALL)).resolves.toEqual(OK)
    expect(chromeMock.sendMessage).toHaveBeenCalledTimes(1)
    expect(chromeMock.executeScript).not.toHaveBeenCalled()
  })

  it('injects content.js and retries for a page opened before extension load', async () => {
    const budget = { maxItems: 80, maxChars: 16_000 }
    const chromeMock = mockChrome({
      tab: { id: 7, url: 'https://example.com/already-open' },
      responses: [new Error('Could not establish connection. Receiving end does not exist.'), { ok: true }, OK],
    })

    await expect(dispatchToolCall(CALL, budget)).resolves.toEqual(OK)
    expect(chromeMock.executeScript).toHaveBeenCalledWith({
      target: { tabId: 7 },
      files: ['content.js'],
    })
    expect(chromeMock.sendMessage).toHaveBeenCalledTimes(3)
    expect(chromeMock.sendMessage).toHaveBeenNthCalledWith(2, 7, { type: 'DSH_BUDGET', budget }, { frameId: 0 })
  })

  it('routes actions to the requested iframe via frameId', async () => {
    const chromeMock = mockChrome({ tab: { id: 7, url: 'https://example.com' } })

    await expect(dispatchToolCall(CALL, undefined, undefined, 3)).resolves.toEqual(OK)
    expect(chromeMock.sendMessage).toHaveBeenCalledWith(7, expect.objectContaining({ type: 'DSH_ACTION' }), { frameId: 3 })
  })

  it('resolves an iframe by URL substring instead of a numeric id', async () => {
    const chromeMock = mockChrome({ tab: { id: 7, url: 'https://example.com' } })

    // 编号会随导航失效，URL 片段不会——这是 AstroCollab 上反复踩到的点。
    await expect(dispatchToolCall(CALL, undefined, undefined, 'five')).resolves.toEqual(OK)
    expect(chromeMock.sendMessage).toHaveBeenCalledWith(7, expect.objectContaining({ type: 'DSH_ACTION' }), { frameId: 5 })
  })

  it('reports a stale iframe id with the frames the tab has now', async () => {
    mockChrome({ tab: { id: 7, url: 'https://example.com' } })

    const answer = await dispatchToolCall(CALL, undefined, undefined, 999)
    expect(answer.ok).toBe(false)
    expect(answer.error?.message).toContain('999')
    // 必须直接把当前可用的 frame 列出来，否则模型还要再花一轮快照拿新 id。
    expect(answer.error?.message).toContain('#3')
  })

  it('injects into the requested iframe only when recovering', async () => {
    const chromeMock = mockChrome({
      tab: { id: 7, url: 'https://example.com' },
      responses: [new Error('no receiver'), OK],
    })

    await expect(dispatchToolCall(CALL, undefined, undefined, 5)).resolves.toEqual(OK)
    expect(chromeMock.executeScript).toHaveBeenCalledWith({
      target: { tabId: 7, frameIds: [5] },
      files: ['content.js'],
    })
  })

  it('reloads a discarded tab before injecting the content script', async () => {
    const chromeMock = mockChrome({
      tab: { id: 9, url: 'https://example.com/background', discarded: true, status: 'complete' },
      responses: [new Error('no receiver'), OK],
    })

    await expect(dispatchToolCall(CALL)).resolves.toEqual(OK)
    expect(chromeMock.reload).toHaveBeenCalledWith(9)
    expect(chromeMock.executeScript).toHaveBeenCalledWith({ target: { tabId: 9 }, files: ['content.js'] })
  })

  it('does not attempt injection on Chrome internal pages', async () => {
    const chromeMock = mockChrome({
      tab: { id: 8, url: 'chrome://extensions' },
      responses: [new Error('no receiver')],
    })

    await expect(dispatchToolCall(CALL)).resolves.toMatchObject({
      ok: false,
      error: { code: 'content-unavailable', message: expect.stringContaining('http/https') },
    })
    expect(chromeMock.executeScript).not.toHaveBeenCalled()
  })

  it('returns a clear error when recovery injection is blocked', async () => {
    mockChrome({
      tab: { id: 9, url: 'https://chromewebstore.google.com/detail/example' },
      responses: [new Error('no receiver')],
      injectionError: new Error('Cannot access contents of the page'),
    })

    await expect(dispatchToolCall(CALL)).resolves.toMatchObject({
      ok: false,
      error: { code: 'content-unavailable', message: expect.stringContaining('Cannot access contents of the page') },
    })
  })
})

describe('scoped and multi-frame snapshots', () => {
  const budget = { maxItems: 120, maxChars: 12000 }
  const tab = { id: 7, url: 'https://example.com' }
  it('uses the whole budget for one frame, and never includes unrelated frames', async () => {
    for (const args of [{ region: '#pane' }, { frame: 0 }, { frame: 'three', region: '#pane' }, { frame: 5 }]) {
      const mock = mockChrome({ tab })
      expect(await dispatchAggregatedSnapshot({ ...CALL, args }, budget, 7)).toEqual(OK)
      expect(mock.sendMessage).toHaveBeenCalledOnce()
      expect(mock.sendMessage).toHaveBeenCalledWith(7, expect.objectContaining({ args: { ...args, budget: { ...budget, maxForms: 30 } } }), { frameId: args.frame === 'three' ? 3 : args.frame ?? 0 })
      if (!args.frame) expect(mock.getAllFrames).not.toHaveBeenCalled()
    }
  })

  it('reads up to four warm frames two at a time, isolating failure in discovery order', async () => {
    const mock = mockChrome({ tab })
    mock.getAllFrames.mockResolvedValue([0, 3, 4, 5, 6, 7].map(frameId => ({ frameId, url: `https://example.com/${frameId}` })))
    let active = 0, peak = 0
    let unblock!: () => void
    const gate = new Promise<void>(resolve => { unblock = resolve })
    mock.sendMessage.mockImplementation(async (_, _msg, { frameId }) => {
      peak = Math.max(peak, ++active)
      if (frameId === 3) await gate
      if (frameId === 6) unblock()
      active--
      if (frameId === 4) throw new Error('Frame removed')
      return { ok: true, result: { text: `body-${frameId}` } }
    })
    const answer = await dispatchAggregatedSnapshot(CALL, budget, undefined)
    expect(peak).toBe(2)
    expect(mock.query).toHaveBeenCalledOnce()
    expect(mock.getAllFrames).toHaveBeenCalledOnce()
    expect(mock.executeScript).not.toHaveBeenCalled()
    expect(mock.sendMessage).toHaveBeenCalledTimes(5)
    expect((answer.result as {text:string}).text.match(/body-\d/g)).toEqual(['body-0', 'body-3', 'body-5', 'body-6'])
  })

  it('injects only a cold child and reuses it on the next delta', async () => {
    const mock = mockChrome({ tab, responses: [OK, new Error('Receiving end does not exist.'), OK, OK, OK, OK, OK, OK] })
    await dispatchAggregatedSnapshot(CALL, budget, tab.id)
    await dispatchAggregatedSnapshot({ ...CALL, args: { delta: true } }, budget, tab.id)
    expect(mock.executeScript).toHaveBeenCalledOnce()
    expect(mock.executeScript).toHaveBeenCalledWith({ target: { tabId: 7, frameIds: [3] }, files: ['content.js'] })
    expect(mock.sendMessage).toHaveBeenLastCalledWith(7, expect.objectContaining({ args: expect.objectContaining({ delta: true }) }), { frameId: 5 })
  })
})
