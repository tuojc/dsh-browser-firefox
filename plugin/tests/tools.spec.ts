import { describe, expect, it, vi } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import type { BridgeServer } from '../src/server.ts'
import { BridgeToolError } from '../src/server.ts'
import { BROWSER_TOOL_NAMES, registerBrowserTools } from '../src/tools.ts'

describe('registerBrowserTools', () => {
  function makeHarness() {
    const registered: { name: string; definition: Record<string, unknown> }[] = []
    const ctx = {
      tools: {
        register: vi.fn((definition: { name: string }) => {
          registered.push({ name: definition.name, definition: definition as Record<string, unknown> })
          return () => {}
        }),
      },
    } as unknown as Context
    const requestTool = vi.fn(async (_name: string, _args: Record<string, unknown>, _signal: AbortSignal, _timeoutMs?: number): Promise<unknown> => {
      return { text: 'ok' }
    })
    const bridge = { requestTool, clientSupportsScrollIntoView: vi.fn(() => true) } as unknown as BridgeServer
    return { ctx, bridge, requestTool, registered }
  }

  it('registers the full v1 tool set', () => {
    const { ctx, bridge, registered } = makeHarness()
    const disposers = registerBrowserTools(ctx, bridge, { toolTimeoutMs: 1_000, snapshotMaxChars: 12_000, maxInteractiveItems: 60 })
    expect(registered.map((r) => r.name).sort()).toEqual([...BROWSER_TOOL_NAMES].sort())
    expect(disposers.size).toBe(BROWSER_TOOL_NAMES.length)
    for (const dispose of disposers.values()) dispose()
  })

  it('executes browser_click with mapped args', async () => {
    const { ctx, bridge, requestTool, registered } = makeHarness()
    registerBrowserTools(ctx, bridge, { toolTimeoutMs: 1_000, snapshotMaxChars: 12_000, maxInteractiveItems: 60 })
    const tool = registered.find((r) => r.name === 'browser_click')!
    const exec = { signal: new AbortController().signal }
    const result = await (tool.definition.execute as (args: unknown, e: { signal: AbortSignal }) => Promise<unknown>)({ index: 3 }, exec)
    expect(requestTool).toHaveBeenCalledWith('browser_click', { index: 3 }, exec.signal, 1_000)
    expect(result).toEqual({ text: expect.stringContaining('<UNTRUSTED_PAGE_CONTENT') })
  })

  it('forwards scroll-into-view targeting and degrades cleanly on an older extension', async () => {
    const { ctx, bridge, requestTool, registered } = makeHarness()
    registerBrowserTools(ctx, bridge, { toolTimeoutMs: 1_000, snapshotMaxChars: 12_000, maxInteractiveItems: 60 })
    const tool = registered.find((r) => r.name === 'browser_scroll_into_view')!
    const execute = tool.definition.execute as (args: unknown, e: { signal: AbortSignal }) => Promise<{ text: string }>
    const exec = { signal: new AbortController().signal }
    const args = { selector: '#note img', index: 1, block: 'start', frame: 'note' }
    const result = await execute(args, exec)
    expect(requestTool).toHaveBeenLastCalledWith('browser_scroll_into_view', args, exec.signal, 1_000)
    expect(result.text).toContain('<UNTRUSTED_PAGE_CONTENT')

    vi.mocked(bridge.clientSupportsScrollIntoView).mockReturnValue(false)
    requestTool.mockClear()
    const degraded = await execute({ selector: '#note img' }, exec)
    expect(degraded.text).toContain('0.5.8')
    expect(requestTool).not.toHaveBeenCalled()
  })

  it('normalizes snapshot args (delta/region omitted when absent)', async () => {
    const { ctx, bridge, requestTool, registered } = makeHarness()
    registerBrowserTools(ctx, bridge, { toolTimeoutMs: 1_000, snapshotMaxChars: 12_000, maxInteractiveItems: 60 })
    const tool = registered.find((r) => r.name === 'browser_snapshot')!
    const exec = { signal: new AbortController().signal }
    await (tool.definition.execute as (args: unknown, e: { signal: AbortSignal }) => Promise<unknown>)({ delta: true }, exec)
    expect(requestTool).toHaveBeenLastCalledWith('browser_snapshot', { delta: true }, exec.signal, 1_000)
    await (tool.definition.execute as (args: unknown, e: { signal: AbortSignal }) => Promise<unknown>)({}, exec)
    expect(requestTool).toHaveBeenLastCalledWith('browser_snapshot', {}, exec.signal, 1_000)
    await (tool.definition.execute as (args: unknown, e: { signal: AbortSignal }) => Promise<unknown>)({ delta: true, region: 'main' }, exec)
    expect(requestTool).toHaveBeenLastCalledWith('browser_snapshot', { delta: true, region: 'main' }, exec.signal, 1_000)
  })

  it('forwards opt-in new-tab observation and identifies old-extension replies', async () => {
    const { ctx, bridge, requestTool, registered } = makeHarness()
    registerBrowserTools(ctx, bridge, { toolTimeoutMs: 1_000, snapshotMaxChars: 12_000, maxInteractiveItems: 60 })
    const definition = registered.find((entry) => entry.name === 'browser_click')!.definition
    const execute = definition.execute as (args: unknown, exec: { signal: AbortSignal }) => Promise<{ text: string }>
    const exec = { signal: new AbortController().signal }
    const args = { index: 3, expectNewTab: true }
    expect((await execute(args, exec)).text).toContain('未返回新标签观察结果')
    expect(requestTool).toHaveBeenLastCalledWith('browser_click', args, exec.signal, 1_000)
    requestTool.mockResolvedValueOnce({ text: '未观察到新标签', newTab: { status: 'none' } })
    expect((await execute(args, exec)).text).not.toContain('未返回新标签观察结果')
  })

  it('executes every remaining tool with mapped args', async () => {
    const { ctx, bridge, requestTool, registered } = makeHarness()
    registerBrowserTools(ctx, bridge, { toolTimeoutMs: 1_000, snapshotMaxChars: 12_000, maxInteractiveItems: 60 })
    const byName = new Map(registered.map((r) => [r.name, r.definition]))
    const exec = { signal: new AbortController().signal }
    const run = async (name: string, args: unknown): Promise<void> => {
      await (byName.get(name)!.execute as (a: unknown, e: { signal: AbortSignal }) => Promise<unknown>)(args, exec)
    }

    await run('browser_type', { index: 2, text: 'hello' })
    expect(requestTool).toHaveBeenLastCalledWith('browser_type', { index: 2, text: 'hello' }, exec.signal, 1_000)
    await run('browser_type', { index: 2, text: 'hello', replace: true })
    expect(requestTool).toHaveBeenLastCalledWith('browser_type', { index: 2, text: 'hello', replace: true }, exec.signal, 1_000)

    await run('browser_press', { key: 'Enter' })
    expect(requestTool).toHaveBeenLastCalledWith('browser_press', { key: 'Enter' }, exec.signal, 1_000)
    await run('browser_press', { key: 's', modifiers: ['Ctrl'] })
    expect(requestTool).toHaveBeenLastCalledWith('browser_press', { key: 's', modifiers: ['Ctrl'] }, exec.signal, 1_000)

    await run('browser_scroll', { direction: 'down', amount: 200 })
    expect(requestTool).toHaveBeenLastCalledWith('browser_scroll', { direction: 'down', amount: 200 }, exec.signal, 1_000)
    await run('browser_scroll', { direction: 'top' })
    expect(requestTool).toHaveBeenLastCalledWith('browser_scroll', { direction: 'top' }, exec.signal, 1_000)
    await run('browser_scroll', { direction: 'down', selector: '#list', container: 'element' })
    expect(requestTool).toHaveBeenLastCalledWith(
      'browser_scroll',
      { direction: 'down', selector: '#list', container: 'element' },
      exec.signal,
      1_000,
    )

    await run('browser_navigate', { url: 'https://example.com' })
    expect(requestTool).toHaveBeenLastCalledWith('browser_navigate', { url: 'https://example.com' }, exec.signal, 1_000)

    for (const name of ['browser_back', 'browser_forward', 'browser_reload'] as const) {
      await run(name, {})
      expect(requestTool).toHaveBeenLastCalledWith(name, {}, exec.signal, 1_000)
    }

    await run('browser_get_text', { selector: '#main' })
    expect(requestTool).toHaveBeenLastCalledWith('browser_get_text', { selector: '#main' }, exec.signal, 1_000)
    await run('browser_get_text', {})
    expect(requestTool).toHaveBeenLastCalledWith('browser_get_text', {}, exec.signal, 1_000)

    await run('browser_wait', { ms: 100 })
    expect(requestTool).toHaveBeenLastCalledWith('browser_wait', { ms: 100 }, exec.signal, 1_000)
    await run('browser_wait', {})
    expect(requestTool).toHaveBeenLastCalledWith('browser_wait', {}, exec.signal, 1_000)
    await run('browser_wait', { selector: '#win', state: 'visible', timeoutMs: 5_000, quietMs: 300 })
    expect(requestTool).toHaveBeenLastCalledWith(
      'browser_wait',
      { selector: '#win', state: 'visible', timeoutMs: 5_000, quietMs: 300 },
      exec.signal,
      1_000,
    )
  })

  it('forwards pointer options for click, hover, and drag', async () => {
    const { ctx, bridge, requestTool, registered } = makeHarness()
    registerBrowserTools(ctx, bridge, { toolTimeoutMs: 1_000, snapshotMaxChars: 12_000, maxInteractiveItems: 60 })
    const byName = new Map(registered.map((r) => [r.name, r.definition]))
    const exec = { signal: new AbortController().signal }
    const run = async (name: string, args: unknown): Promise<void> => {
      await (byName.get(name)!.execute as (a: unknown, e: { signal: AbortSignal }) => Promise<unknown>)(args, exec)
    }

    await run('browser_click', { index: 7, button: 'right' })
    expect(requestTool).toHaveBeenLastCalledWith(
      'browser_click',
      { index: 7, button: 'right' },
      exec.signal,
      1_000,
    )
    await run('browser_click', { x: 40, y: 60, clickCount: 2, modifiers: ['Shift'] })
    expect(requestTool).toHaveBeenLastCalledWith(
      'browser_click',
      { x: 40, y: 60, clickCount: 2, modifiers: ['Shift'] },
      exec.signal,
      1_000,
    )
    const point = { screenshotPoint: { screenshotId: 'n', x: 0.4, y: 0.6 }, expectedTarget: '影视' }
    await run('browser_click', point)
    expect(requestTool).toHaveBeenLastCalledWith('browser_click', point, exec.signal, 1_000)

    await run('browser_hover', { selector: '#icon' })
    expect(requestTool).toHaveBeenLastCalledWith('browser_hover', { selector: '#icon' }, exec.signal, 1_000)

    await run('browser_drag', { from: { selector: '#handle' }, to: { x: 200, y: 100 }, steps: 12 })
    expect(requestTool).toHaveBeenLastCalledWith(
      'browser_drag',
      { from: { selector: '#handle' }, to: { x: 200, y: 100 }, steps: 12 },
      exec.signal,
      1_000,
    )
  })

  it('lets the model decide grouping when it deliberately opens a tab', async () => {
    const { ctx, bridge, requestTool, registered } = makeHarness()
    registerBrowserTools(ctx, bridge, { toolTimeoutMs: 1_000, snapshotMaxChars: 12_000, maxInteractiveItems: 60 })
    const byName = new Map(registered.map((r) => [r.name, r.definition]))
    const exec = { signal: new AbortController().signal }
    const run = async (name: string, args: unknown): Promise<void> => {
      await (byName.get(name)!.execute as (a: unknown, e: { signal: AbortSignal }) => Promise<unknown>)(args, exec)
    }

    // 分组是模型的判断，所以两个主动开页的工具都要能带上它。
    await run('browser_navigate', { url: 'https://example.com', group: 'new' })
    expect(requestTool).toHaveBeenLastCalledWith(
      'browser_navigate',
      { url: 'https://example.com', group: 'new' },
      exec.signal,
      1_000,
    )
    await run('browser_open_tab', { url: 'https://arxiv.org', group: 'arxiv' })
    expect(requestTool).toHaveBeenLastCalledWith(
      'browser_open_tab',
      { url: 'https://arxiv.org', group: 'arxiv' },
      exec.signal,
      1_000,
    )
    // 不传时保持原样：扩展侧会继续当前分组。
    await run('browser_open_tab', { url: 'https://arxiv.org' })
    expect(requestTool).toHaveBeenLastCalledWith('browser_open_tab', { url: 'https://arxiv.org' }, exec.signal, 1_000)
  })

  it('describes grouping as a decision, not a domain rule', () => {
    const { ctx, bridge, registered } = makeHarness()
    registerBrowserTools(ctx, bridge, { toolTimeoutMs: 1_000, snapshotMaxChars: 12_000, maxInteractiveItems: 60 })
    const schemaOf = (name: string) => {
      const tool = registered.find((r) => r.name === name)!
      return tool.definition.parameters as { properties: Record<string, { description?: string }>; required: string[] }
    }
    for (const name of ['browser_navigate', 'browser_open_tab']) {
      const group = schemaOf(name).properties.group
      expect(group, `${name} 缺 group 参数`).toBeDefined()
      expect(group?.description).toContain('你的判断')
      expect(group?.description).toContain('current')
      expect(group?.description).toContain('飞牛影视')
      expect(schemaOf(name).required).toContain('group')
    }
  })

  it('tells the model that screenshots are a first-class view, not a fallback', () => {
    const { ctx, bridge, registered } = makeHarness()
    registerBrowserTools(ctx, bridge, { toolTimeoutMs: 1_000, snapshotMaxChars: 12_000, maxInteractiveItems: 60 })
    const description = (name: string): string =>
      String(registered.find((r) => r.name === name)!.definition.description)
    // 「视觉兜底 / 无法用文本表达」这类措辞会让有视觉的路由也绕开截图。
    expect(description('browser_screenshot')).toContain('优先用它')
    expect(description('browser_screenshot')).not.toContain('视觉兜底')
    expect(description('browser_snapshot')).not.toContain('无截图')
    expect(description('browser_click')).toContain('合成指针序列')
  })

  it('declares a raw JSON Schema object root on every tool with non-empty properties', () => {
    const { ctx, bridge, registered } = makeHarness()
    registerBrowserTools(ctx, bridge, { toolTimeoutMs: 1_000, snapshotMaxChars: 12_000, maxInteractiveItems: 60 })
    for (const { name, definition } of registered) {
      // register() hands `parameters` to the model verbatim as JSON Schema, so
      // the root must be { type:'object', properties:{...} } and every field
      // must live under `properties` (a field left at the root — the original
      // bug — was invisible to the model and args were dropped).
      const params = definition.parameters as { type?: unknown; properties?: Record<string, unknown> }
      expect(params.type).toBe('object')
      expect(params.properties).toBeTypeOf('object')
      expect(params.properties).not.toBeNull()
    }
  })

  it('declares each argument-bearing tool with the right fields and requiredness', () => {
    const { ctx, bridge, registered } = makeHarness()
    registerBrowserTools(ctx, bridge, { toolTimeoutMs: 1_000, snapshotMaxChars: 12_000, maxInteractiveItems: 60 })
    const schemaOf = (name: string) => {
      const tool = registered.find((r) => r.name === name)!
      return tool.definition.parameters as { properties: Record<string, unknown>; required?: string[] }
    }

    // browser_navigate: url required (the field that was being dropped).
    const navigate = schemaOf('browser_navigate')
    expect(Object.keys(navigate.properties)).toContain('url')
    expect(navigate.required).toContain('url')

    // browser_type: index + text required, replace optional.
    const type = schemaOf('browser_type')
    expect(Object.keys(type.properties)).toEqual(expect.arrayContaining(['index', 'text', 'replace']))
    expect(type.required).toEqual(expect.arrayContaining(['index', 'text']))

    // browser_scroll: direction required with enum.
    const scroll = schemaOf('browser_scroll')
    expect(scroll.required).toContain('direction')
    expect(scroll.properties.direction).toHaveProperty('enum', ['up', 'down', 'top', 'bottom'])

    const intoView = schemaOf('browser_scroll_into_view')
    expect(intoView.required).toEqual(['selector'])
    expect(intoView.properties.block).toHaveProperty('enum', ['start', 'center', 'end', 'nearest'])
    expect(Object.keys(intoView.properties)).toEqual(expect.arrayContaining(['selector', 'index', 'block', 'frame']))

    // browser_click: index + selector both optional (either/or).
    const click = schemaOf('browser_click')
    expect(Object.keys(click.properties)).toEqual(expect.arrayContaining(['index', 'selector', 'screenshotPoint', 'expectedTarget']))

    // browser_evaluate: action + selector required (the field that reported the empty action).
    const evaluate = schemaOf('browser_evaluate')
    expect(evaluate.required).toEqual(expect.arrayContaining(['action', 'selector']))
    expect(evaluate.properties.action).toHaveProperty('enum', ['count', 'getText', 'click', 'setValue', 'querySelectorAll'])
  })

  it('declares cooperative timeoutMs on every tool', () => {
    const { ctx, bridge, registered } = makeHarness()
    registerBrowserTools(ctx, bridge, { toolTimeoutMs: 5_000, snapshotMaxChars: 12_000, maxInteractiveItems: 60 })
    for (const { definition } of registered) {
      expect(definition.timeoutMs).toBe(5_000)
    }
  })

  it('falls back to a no-text payload when the extension returns non-text', async () => {
    const { ctx, bridge, requestTool, registered } = makeHarness()
    requestTool.mockResolvedValueOnce(null)
    registerBrowserTools(ctx, bridge, { toolTimeoutMs: 1_000, snapshotMaxChars: 12_000, maxInteractiveItems: 60 })
    const tool = registered.find((r) => r.name === 'browser_wait')!
    const exec = { signal: new AbortController().signal }
    const result = await (tool.definition.execute as (args: unknown, e: { signal: AbortSignal }) => Promise<unknown>)({}, exec)
    expect(result).toEqual({ text: expect.stringContaining('no text') })
  })

  it('renders the canonical result as one text block', () => {
    const { ctx, bridge, registered } = makeHarness()
    registerBrowserTools(ctx, bridge, { toolTimeoutMs: 1_000, snapshotMaxChars: 12_000, maxInteractiveItems: 60 })
    const tool = registered.find((r) => r.name === 'browser_click')!
    const output = tool.definition.output as { render: (args: unknown, value: unknown) => unknown }
    expect(output.render({}, { text: 'hello' })).toEqual([{ type: 'text', text: 'hello' }])
  })

  it('forwards scoped reads, frame-local text, and post-action verification', async () => {
    const { ctx, bridge, requestTool, registered } = makeHarness()
    registerBrowserTools(ctx, bridge, { toolTimeoutMs: 1_000, snapshotMaxChars: 12_000, maxInteractiveItems: 60 })
    const byName = new Map(registered.map((r) => [r.name, r.definition]))
    const exec = { signal: new AbortController().signal }
    const run = (name: string, args: Record<string, unknown>) =>
      (byName.get(name)!.execute as (a: unknown, e: unknown) => Promise<unknown>)(args, exec)
    const waitFor = { selector: '#saved', state: 'visible', timeoutMs: 800, quietMs: 20 }
    await run('browser_snapshot', { region: '#pane', frame: 'tasks' })
    expect(requestTool).toHaveBeenLastCalledWith('browser_snapshot', { region: '#pane', frame: 'tasks' }, exec.signal, 1_000)
    await run('browser_get_text', { frame: 0 })
    expect(requestTool).toHaveBeenLastCalledWith('browser_get_text', { frame: 0 }, exec.signal, 1_000)
    await run('browser_click', { index: 3, waitFor })
    expect(requestTool).toHaveBeenLastCalledWith('browser_click', { index: 3, waitFor }, exec.signal, 1_000)
    await run('browser_type', { index: 2, text: 'hello', waitFor })
    expect(requestTool).toHaveBeenLastCalledWith('browser_type', { index: 2, text: 'hello', waitFor }, exec.signal, 1_000)
  })

  it('rejects malformed verification before any browser dispatch', async () => {
    const { ctx, bridge, requestTool, registered } = makeHarness()
    registerBrowserTools(ctx, bridge, { toolTimeoutMs: 1_000, snapshotMaxChars: 12_000, maxInteractiveItems: 60 })
    const tool = registered.find((r) => r.name === 'browser_click')!
    const execute = tool.definition.execute as (a: unknown, e: unknown) => Promise<unknown>
    const exec = { signal: new AbortController().signal }
    for (const waitFor of [null, [], {}, { selector: '' }, { selector: '#x', state: 'bad' },
      { selector: '#x', timeoutMs: 0 }, { selector: '#x', timeoutMs: 1, quietMs: 2 }, { selector: '#x', extra: true }]) {
      await expect(execute({ index: 1, waitFor }, exec)).rejects.toMatchObject({ code: 'bad-args' })
    }
    await expect(execute({ index: 1, waitFor: { selector: '#x' }, expectNewTab: true }, exec)).rejects.toMatchObject({ code: 'bad-args' })
    expect(requestTool).not.toHaveBeenCalled()
  })

  it('only marks a lost waitFor call as uncertain after the frame was dispatched', async () => {
    const { ctx, bridge, requestTool, registered } = makeHarness()
    registerBrowserTools(ctx, bridge, { toolTimeoutMs: 1_000, snapshotMaxChars: 12_000, maxInteractiveItems: 60 })
    const tool = registered.find((r) => r.name === 'browser_click')!
    const execute = tool.definition.execute as (a: unknown, e: unknown) => Promise<unknown>
    const exec = { signal: new AbortController().signal }
    const args = { index: 1, waitFor: { selector: '#done' } }
    requestTool.mockRejectedValueOnce(new BridgeToolError('bridge-closed', 'not connected'))
    await expect(execute(args, exec)).rejects.toMatchObject({ message: expect.not.stringContaining('派发状态未知') })
    requestTool.mockRejectedValueOnce(new BridgeToolError('timeout', 'reply lost', true))
    await expect(execute(args, exec)).rejects.toMatchObject({ message: expect.stringContaining('派发状态未知') })
  })
})

describe('browser_screenshot', () => {
  function makeScreenshotHarness(result: unknown, attachments: unknown) {
    const registered: { name: string; definition: Record<string, unknown> }[] = []
    const ctx = {
      tools: {
        register: vi.fn((definition: { name: string }) => {
          registered.push({ name: definition.name, definition: definition as Record<string, unknown> })
          return () => {}
        }),
      },
      get: vi.fn((name: string) => name === 'attachments' ? attachments : undefined),
    } as unknown as Context
    const requestTool = vi.fn(async (): Promise<unknown> => result)
    const bridge = { requestTool } as unknown as BridgeServer
    registerBrowserTools(ctx, bridge, { toolTimeoutMs: 1_000, snapshotMaxChars: 12_000, maxInteractiveItems: 60 })
    const tool = registered.find((r) => r.name === 'browser_screenshot')!
    const exec = { signal: new AbortController().signal }
    return { tool: tool.definition as { execute: (a: unknown, e: unknown) => Promise<unknown>; output?: { render: (a: unknown, v: unknown) => unknown } }, exec, requestTool }
  }

  it('parses the structured payload and the legacy data URL', async () => {
    const { parseScreenshotPayload } = await import('../src/tools.ts')
    expect(parseScreenshotPayload({ mediaType: 'image/png', data: 'aGk=' }))
      .toEqual({ mediaType: 'image/png', data: 'aGk=' })
    expect(parseScreenshotPayload('data:image/jpeg;base64,aGk='))
      .toEqual({ mediaType: 'image/jpeg', data: 'aGk=' })
    expect(parseScreenshotPayload('data:text/html;base64,aGk=')).toBeUndefined()
    expect(parseScreenshotPayload({ mediaType: 'image/svg+xml', data: 'aGk=' })).toBeUndefined()
    expect(parseScreenshotPayload({ mediaType: 'image/png' })).toBeUndefined()
    expect(parseScreenshotPayload(42)).toBeUndefined()
  })

  it('saves the capture to the host attachment store and renders an image block first', async () => {
    const attachment = { attachmentId: 'att-1', mediaType: 'image/png', bytes: 2, width: 800, height: 600, name: 'shot.png' }
    const saveImage = vi.fn(async () => attachment)
    const { tool, exec } = makeScreenshotHarness({ mediaType: 'image/png', data: 'aGk=' }, { saveImage })
    const result = await tool.execute({}, exec) as { text: string; attachment?: unknown }
    expect(saveImage).toHaveBeenCalledTimes(1)
    expect(result.attachment).toEqual(attachment)
    expect(result.text).toContain('800×600')
    const blocks = tool.output?.render({}, result) as { type: string }[]
    expect(blocks[0]?.type).toBe('image')
    expect(blocks[1]?.type).toBe('text')
  })

  it('advertises a screenshot ID only when saved image and viewport proportions match', async () => {
    const screenshotId = '42c2809a-5ea5-4b0e-b0da-324c2ff3a492'
    const point = { screenshotId, tabId: 3, width: 800, height: 600 }
    const payload = { mediaType: 'image/png', data: 'aGk=', point }
    const saveImage = vi.fn().mockResolvedValueOnce({ width: 1200, height: 900 }).mockResolvedValueOnce({ width: 800, height: 480 })
    const { tool, exec } = makeScreenshotHarness(payload, { saveImage })
    const matched = await tool.execute({}, exec) as { text: string }
    expect(matched.text).toContain(screenshotId)
    expect(matched.text).toContain('800×600')
    const mismatched = await tool.execute({}, exec) as { text: string }
    expect(mismatched.text).not.toContain(screenshotId)
    expect(mismatched.text).toContain('无可用截图坐标')
  })

  it('saves a confirmed crop without a click id and rejects a viewport substituted for one', async () => {
    const saveImage = vi.fn(async () => ({ width: 300, height: 200 }))
    const crop = await makeScreenshotHarness({ mediaType: 'image/png', data: 'Y3JvcA==', region: true, point: { screenshotId: 'ignored', tabId: 1, width: 800, height: 600 } }, { saveImage })
    const result = await crop.tool.execute({ region: '#chart' }, crop.exec) as { text: string }
    expect(result.text).toContain('区域截图')
    expect(result.text).not.toContain('ignored')
    const viewport = await makeScreenshotHarness({ mediaType: 'image/png', data: 'Y3JvcA==' }, { saveImage })
    const rejected = await viewport.tool.execute({ region: '#chart' }, viewport.exec) as { text: string }
    expect(rejected.text).toContain('截图范围未经确认')
  })

  it('distinguishes attachment storage failures from successful captures', async () => {
    const saveImage = vi.fn().mockRejectedValueOnce(new Error('storage offline'))
    const { tool, exec } = makeScreenshotHarness({ mediaType: 'image/png', data: 'aGk=' }, { saveImage })
    const result = await tool.execute({}, exec) as { text: string; attachment?: unknown }
    expect(result.attachment).toBeUndefined()
    expect(result.text).toContain('附件保存失败')
    expect(result.text).toContain('storage offline')
  })

  it('returns an error text when the attachments service is missing', async () => {
    const { tool, exec } = makeScreenshotHarness({ mediaType: 'image/png', data: 'aGk=' }, undefined)
    const result = await tool.execute({}, exec) as { text: string }
    expect(result.text).toContain('attachments')
  })

  it('returns an error text for an unrecognized extension payload', async () => {
    const { tool, exec } = makeScreenshotHarness({ nope: true }, { saveImage: vi.fn() })
    const result = await tool.execute({}, exec) as { text: string }
    expect(result.text).toContain('无法识别')
  })

  it('renders text-only output when no attachment is present', async () => {
    const { tool } = makeScreenshotHarness({}, undefined)
    const blocks = tool.output?.render({}, { text: 'oops' }) as { type: string; text?: string }[]
    expect(blocks).toEqual([{ type: 'text', text: 'oops' }])
  })
})
