// @vitest-environment jsdom
import type { ClientFrame, ServerFrame } from 'dsh-browser-firefox/src/protocol.ts'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BridgeSinks } from '../src/background/bridge.ts'

const bridge = vi.hoisted(() => ({ sinks: undefined as BridgeSinks | undefined, send: vi.fn<(frame: ClientFrame) => boolean>(() => true) }))
const tools = vi.hoisted(() => ({
  crop: vi.fn(async (_tab: number, measure: () => Promise<unknown>, valid: () => boolean) => {
    if (!valid()) throw new Error('stale')
    await measure()
    return { region: true, data: 'cropped', mediaType: 'image/png' }
  }),
  dispatch: vi.fn(async (..._args: unknown[]) => ({ ok: true, result: {} as Record<string, unknown> })),
  boundClick: vi.fn(async (..._args: unknown[]) => ({ ok: true, result: { text: 'dispatched' } })),
}))
vi.mock('../src/background/region-capture.ts', () => ({ captureRegion: tools.crop }))
vi.mock('../src/background/bridge.ts', () => ({
  BridgeClient: class {
    state = 'connected'
    get connected() { return true }
    constructor(readonly sinks: BridgeSinks) { bridge.sinks = sinks }
    start() {}
    notifyPanelPresence() {}
    send = bridge.send
  },
}))
vi.mock('../src/background/updates.ts', () => ({ checkAmoUpdate: async () => undefined }))
vi.mock('../src/background/tools.ts', () => ({
  dispatchToolCall: tools.dispatch,
  dispatchAggregatedSnapshot: async () => ({ ok: true }),
  sendBoundScreenshotClick: tools.boundClick,
  snapshotTabAfterNavigation: async () => undefined,
}))

function hook<T>() {
  let listener: ((event: T) => void) | undefined
  return { addListener: (fn: typeof listener) => { listener = fn }, emit: (event: T) => listener?.(event) }
}

type MockTab = { id: number; windowId: number; groupId: number; url: string; openerTabId?: number; status: string }
type ActionResult = { ok: boolean; result?: { text?: string; point?: { screenshotId: string; tabId: number } }; error?: { code: string } }

function browserMock() {
  const tabs = new Map<number, MockTab>()
  let nextTabId = 0
  let nextGroupId = 100
  const add = (url: string, windowId = 1, openerTabId?: number) => {
    const tab = { id: ++nextTabId, windowId, groupId: -1, url, openerTabId, status: 'complete' }
    tabs.set(tab.id, tab)
    return tab
  }
  return {
    add,
    tabs: {
      create: vi.fn(async (options: { url: string; windowId?: number }) => add(options.url, options.windowId)),
      query: vi.fn(async () => [...tabs.values()]),
      captureTab: vi.fn(async (_id: number) => 'data:image/png;base64,aGk='),
      get: vi.fn(async (id: number) => {
        const tab = tabs.get(id)
        if (tab === undefined) throw new Error('tab closed')
        return { ...tab }
      }),
      group: vi.fn(async ({ tabIds, groupId = ++nextGroupId }: { tabIds: number[]; groupId?: number }) => {
        for (const id of tabIds) {
          const tab = tabs.get(id)
          if (tab === undefined) throw new Error('tab closed')
          tab.groupId = groupId
        }
        return groupId
      }),
      remove: vi.fn(async (tabId: number) => { tabs.delete(tabId) }),
      onCreated: hook<MockTab>(),
      onActivated: hook<{ tabId: number }>(),
      onRemoved: hook<number>(),
      onUpdated: hook<unknown>(),
    },
    tabGroups: { update: vi.fn(async () => {}), onRemoved: hook<{ id: number }>() },
    webNavigation: { onCreatedNavigationTarget: hook<{ tabId: number; sourceTabId: number }>() },
    storage: { local: {
      get: async () => ({ dshSettings: { bridgeUrl: 'ws://example.test', permissionLevel: 'readwrite' } }),
      set: vi.fn(async () => {}),
    } },
    runtime: { getManifest: () => ({ version: '0.0.0' }), onConnect: hook<unknown>() },
    alarms: { create: () => {}, onAlarm: hook<unknown>() },
    action: { onClicked: hook<unknown>() },
  }
}

let browser: ReturnType<typeof browserMock>
let nextRequest: number

async function call(sessionId: string, name: string, args: Record<string, unknown> = {}): Promise<ActionResult> {
  const id = String(++nextRequest)
  const frame: ServerFrame = { t: 'tool.call', id, name, args, sessionId }
  bridge.sinks!.onFrame(frame)
  return vi.waitFor(() => {
    const result = bridge.send.mock.calls.find(([message]) => message.t === 'tool.result' && message.id === id)
    expect(result).toBeDefined()
    return result![0] as ActionResult
  }, { timeout: 3_000 })
}

const example = 'https://example.test/'

describe('background group and tab routing', () => {
  beforeEach(async () => {
    vi.resetModules()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    bridge.sinks = undefined
    bridge.send.mockClear()
    tools.dispatch.mockReset().mockResolvedValue({ ok: true, result: {} })
    tools.boundClick.mockClear()
    nextRequest = 0
    browser = browserMock()
    vi.stubGlobal('browser', browser)
    await import('../src/background/index.ts')
    await vi.waitFor(() => expect(bridge.sinks).toBeDefined())
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('resolves the task before deduplication, honoring new, named, current, and live fallbacks', async () => {
    expect((await call('A', 'browser_navigate', { url: example, group: 'older' })).result?.text).toContain('组：older [101]')
    const older = await browser.tabs.get(1)
    // The same URL is a separate tab and group when explicitly requested.
    expect((await call('A', 'browser_navigate', { url: example, group: 'new' })).result?.text).toContain('组：example.test [102]')
    expect(browser.tabs.create).toHaveBeenCalledTimes(2)
    expect((await call('A', 'browser_navigate', { url: example, group: 'older' })).result?.text).toContain('[1]')
    expect(browser.tabs.create).toHaveBeenCalledTimes(2)
    // The first group's tab is now working, despite the second group's newer creation.
    expect((await call('A', 'browser_open_tab', { url: 'https://other.test/' })).result?.text).toContain('组：older [101]')
    expect((await browser.tabs.get(3)).groupId).toBe(older.groupId)
    expect((await call('B', 'browser_navigate', { url: example, group: 'older' })).result?.text).toContain('组：older [103]')

    // Stale group records are ignored even if a browser removal event was missed.
    await browser.tabs.remove(2)
    const external = browser.add('https://external.test/')
    await call('A', 'browser_follow_tab', { tabId: external.id })
    expect((await call('A', 'browser_open_tab', { url: 'https://fallback.test/' })).result?.text).toContain('组：older [101]')
    expect((await call('A', 'browser_close_tab', { tabId: external.id })).error?.code).toBe('approval-denied')
  })

  it('does not regroup on activation or adopt a new user tab; a verified opener inherits its own group', async () => {
    await call('A', 'browser_open_tab', { url: example, group: 'first' })
    await call('A', 'browser_open_tab', { url: example, group: 'second' })
    browser.tabs.onActivated.emit({ tabId: 1 })
    await vi.waitFor(async () => expect((await call('A', 'browser_list_tabs')).result?.text).toContain('[1] *'))
    expect(browser.tabs.group).toHaveBeenCalledTimes(2)

    const manual = browser.add('https://manual.test/')
    browser.tabs.onCreated.emit(manual)
    browser.tabs.onActivated.emit({ tabId: manual.id })
    expect((await call('A', 'browser_list_tabs')).result?.text).toContain('[1] *')
    expect((await call('A', 'browser_close_tab', { tabId: manual.id })).error?.code).toBe('approval-denied')

    // Firefox can provide sourceTabId via webNavigation even without openerTabId in onCreated.
    // The bridge may already be handling a request from a different session.
    await call('B', 'browser_list_tabs')
    const child = browser.add('https://popup.test/')
    browser.webNavigation.onCreatedNavigationTarget.emit({ sourceTabId: 1, tabId: child.id })
    await vi.waitFor(async () => expect((await browser.tabs.get(child.id)).groupId).toBe(101))
    expect((await call('B', 'browser_list_tabs')).result?.text).not.toContain(' *')
    expect((await call('A', 'browser_list_tabs')).result?.text).toContain(`[${child.id}] *`)
  })

  it('keeps open mutations on the originating state when bridge calls overlap', async () => {
    const originalCreate = browser.tabs.create.getMockImplementation()!
    let release!: () => void
    const paused = new Promise<void>((resolve) => { release = resolve })
    browser.tabs.create.mockImplementationOnce(async (options) => {
      await paused
      return originalCreate(options)
    })
    const openingA = call('A', 'browser_open_tab', { url: example, group: 'A' })
    try {
      await vi.waitFor(() => expect(browser.tabs.create).toHaveBeenCalledTimes(1))
      await call('B', 'browser_open_tab', { url: 'https://b.test/', group: 'B' })
    } finally {
      release()
    }
    expect((await openingA).result?.text).toContain('组：A [102]')
    expect((await call('B', 'browser_list_tabs')).result?.text).toContain('[1] *')
    expect((await call('A', 'browser_list_tabs')).result?.text).toContain('[2] *')
  })

  it('keeps a clicked Bilibili link in the Bilibili group, apart from fnOS', async () => {
    const fn = await call('A', 'browser_open_tab', { url: 'http://fn.test/', group: '飞牛影视' })
    const bili = await call('A', 'browser_open_tab', { url: 'https://www.bilibili.com/', group: 'B 站动态' })
    expect(fn.result?.text).toContain('飞牛影视 [101]')
    expect(bili.result?.text).toContain('B 站动态 [102]')
    tools.dispatch.mockResolvedValueOnce({ ok: true, result: { text: '动态', href: 'https://t.bilibili.com/' } })
    expect((await call('A', 'browser_click', { index: 8, expectedTarget: '动态' })).result?.text).toContain('B 站动态 [102]')
    expect((await browser.tabs.get(3)).groupId).toBe(102)
    expect((await browser.tabs.get(1)).groupId).toBe(101)
  })

  it('refuses waitFor before creating a child tab, including conflicting popup options', async () => {
    await call('A', 'browser_open_tab', { url: example, group: 'A' })
    const args = { index: 1, waitFor: { selector: '#done' } }
    expect((await call('A', 'browser_click', { ...args, expectNewTab: true })).error?.code).toBe('bad-args')
    expect(tools.dispatch).not.toHaveBeenCalled()
    tools.dispatch.mockResolvedValueOnce({ ok: true, result: { href: 'https://example.org' } })
    expect((await call('A', 'browser_click', args)).error?.code).toBe('bad-args')
    expect(tools.dispatch).toHaveBeenCalledOnce()
    expect(browser.tabs.create).toHaveBeenCalledOnce()
  })

  it('only returns a crop, invalidates older points and fails closed on missing geometry', async () => {
    await call('A', 'browser_open_tab', { url: example, group: 'A' })
    const viewport = { documentId: 'doc', revision: 0, width: 800, height: 600,
      scrollX: 0, scrollY: 0, pixelRatio: 1, visualScale: 1, visualOffsetX: 0, visualOffsetY: 0 }
    tools.dispatch.mockResolvedValue({ ok: true, result: { viewport } })
    const point = (await call('A', 'browser_screenshot')).result!.point!
    expect(point).toBeDefined()
    tools.dispatch.mockResolvedValueOnce({ ok: true, result: { measurement: { viewport } } })
    const cropped = await call('A', 'browser_screenshot', { region: '#chart' })
    expect(cropped.result).toEqual({ region: true, data: 'cropped', mediaType: 'image/png' })
    expect(tools.dispatch).toHaveBeenLastCalledWith(expect.objectContaining({ args: { region: '#chart' } }), undefined, 1, 0, 'DSH_REGION')
    expect((await call('A', 'browser_click', { screenshotPoint: { screenshotId: point.screenshotId, x: 0, y: 0 } })).ok).toBe(false)
    expect((await call('A', 'browser_screenshot', { region: '#missing' })).ok).toBe(false)
    expect(browser.tabs.captureTab).toHaveBeenCalledOnce()
  })

  it('reports a created but ungrouped tab when Firefox refuses grouping', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      browser.tabs.group.mockRejectedValueOnce(new Error('Tab groups are disabled'))
      const opened = await call('A', 'browser_open_tab', { url: example, group: 'new' })
      expect(opened.ok).toBe(true)
      expect(opened.result?.text).toContain('未分组')
      expect((await call('A', 'browser_list_tabs')).result?.text).toContain('未分组')
    } finally { warn.mockRestore() }
  })

  it('binds screenshot points to a single use and invalidates them even after switching back', async () => {
    await call('A', 'browser_open_tab', { url: example, group: 'A' })
    await call('A', 'browser_open_tab', { url: 'https://other.test/', group: 'B' })
    await call('A', 'browser_follow_tab', { tabId: 1 })
    const viewport = { documentId: 'doc', revision: 0, width: 800, height: 600,
      scrollX: 0, scrollY: 0, pixelRatio: 1.25, visualScale: 1, visualOffsetX: 0, visualOffsetY: 0 }
    tools.dispatch.mockResolvedValue({ ok: true, result: { viewport } })
    const capture = async () => (await call('A', 'browser_screenshot')).result?.point
    const click = (screenshotId: string) => call('A', 'browser_click', { screenshotPoint: { screenshotId, x: 0.6, y: 0.4 } })
    const old = await capture()
    expect(old?.tabId).toBe(1)
    await call('A', 'browser_follow_tab', { tabId: 2 })
    await call('A', 'browser_follow_tab', { tabId: 1 })
    expect((await click(old!.screenshotId)).ok).toBe(false)
    expect(tools.boundClick).not.toHaveBeenCalled()
    const fresh = await capture()
    expect((await click(fresh!.screenshotId)).ok).toBe(true)
    expect(tools.boundClick).toHaveBeenCalledWith(1, expect.objectContaining({ args: expect.objectContaining({ viewport }) }))
    expect((await click(fresh!.screenshotId)).ok).toBe(false)
    expect(tools.boundClick).toHaveBeenCalledTimes(1)
  })

  it('confirms a native popup once and continues in the originating group', async () => {
    await call('A', 'browser_open_tab', { url: example, group: 'A' })
    tools.dispatch.mockImplementationOnce(async () => ({ ok: true, result: {} }))
    tools.dispatch.mockImplementationOnce(async () => {
      const child = browser.add('https://popup.test/', 1, 1)
      browser.tabs.onCreated.emit(child)
      browser.webNavigation.onCreatedNavigationTarget.emit({ sourceTabId: 1, tabId: child.id })
      return { ok: true, result: { text: '合成点击已派发' } }
    })
    const result = await call('A', 'browser_click', { index: 1, expectNewTab: true })
    expect(result.result).toMatchObject({ newTab: { status: 'opened', tabId: 2, group: { id: 101, name: 'A' } } })
    expect(browser.tabs.create).toHaveBeenCalledTimes(1)
    expect(browser.tabs.group).toHaveBeenCalledTimes(2)
    expect((await call('A', 'browser_list_tabs')).result?.text).toContain('[2] *')
  })

  it('does not count an unrelated popup as a successful expected open', async () => {
    await call('A', 'browser_open_tab', { url: example, group: 'A' })
    const unrelated = browser.add('https://other.test/')
    tools.dispatch.mockImplementationOnce(async () => ({ ok: true, result: {} }))
    tools.dispatch.mockImplementationOnce(async () => {
      browser.tabs.onCreated.emit(browser.add('https://unrelated-popup.test/', 1, unrelated.id))
      return { ok: true, result: { text: '合成点击已派发' } }
    })
    const result = await call('A', 'browser_click', { index: 1, expectNewTab: true })
    expect(result.result).toMatchObject({ newTab: { status: 'none' } })
    expect(result.result?.text).toContain('其他入口或已知地址')
    expect((await call('A', 'browser_list_tabs')).result?.text).toContain('[1] *')
  })

  it('forwards permission settings immediately and re-synchronizes them after authentication', async () => {
    const port = {
      name: 'dsh-panel', postMessage: vi.fn(),
      onMessage: hook<unknown>(), onDisconnect: hook<unknown>(),
    }
    browser.runtime.onConnect.emit(port)
    port.onMessage.emit({ type: 'settings', settings: { permissionLevel: 'read' } })
    const sent = bridge.send.mock.calls.map(([frame]) => frame).filter((frame) => frame.t === 'rpc'
      && frame.method === 'bridge/permissionChanged' && frame.args.level === 'read')
    expect(sent).toHaveLength(1)
    const first = sent[0] as Extract<ClientFrame, { t: 'rpc' }>
    bridge.sinks!.onFrame({ t: 'rpc.result', id: first.id, ok: true, value: { accepted: true } })

    // Reconnect and authentication recovery must not depend on a mounted panel.
    bridge.sinks!.onHelloOk({ snapshotMaxChars: 12_000, maxInteractiveItems: 60 }, '0.5.9')
    const all = bridge.send.mock.calls.map(([frame]) => frame).filter((frame) => frame.t === 'rpc'
      && frame.method === 'bridge/permissionChanged' && frame.args.level === 'read')
    expect(all).toHaveLength(2)
    const second = all[1] as Extract<ClientFrame, { t: 'rpc' }>
    bridge.sinks!.onFrame({ t: 'rpc.result', id: second.id, ok: true, value: { accepted: false } })
    expect(browser.storage.local.set).toHaveBeenCalledWith({ dshSettings: expect.objectContaining({ permissionLevel: 'read' }) })
  })
})
