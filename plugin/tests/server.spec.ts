import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it, vi } from 'vitest'
import WebSocket from 'ws'
import { ALLOWED_NAMESPACES, BridgeServer, BridgeToolError, DENIED_METHODS, isLoopbackAddress, messageToText, payloadCode, payloadMessage, PRIVILEGED_METHODS } from '../src/server.ts'
import type { BridgeFrame, RemoteWireResult } from '../src/protocol.ts'
import { sessionFollowArgs } from '../src/session-follow.ts'
import { BrowserPermissionPrompt } from '../src/permission-prompt.ts'

const TOKEN = 'deadbeefdeadbeefdeadbeefdeadbeef'

/** 扩展上下文的 Origin（回环免 token 的必要条件）。 */
const EXT_ORIGIN = 'chrome-extension://test-extension-id'

/** Extension caps used by every hello in this suite. */
const CAPS = { snapshotMaxChars: 12_000, maxInteractiveItems: 60 }

interface Harness {
  bridge: BridgeServer
  server: Server
  url: string
  dispatchMock: ReturnType<typeof vi.fn>
  streamMock: ReturnType<typeof vi.fn>
}

/** Close one test HTTP server and wait for it to release the port. */
function closeServer(server: Server): Promise<void> {
  return new Promise<void>((resolve) => { server.close(() => { resolve() }) })
}

async function startBridge(overrides: Partial<ConstructorParameters<typeof BridgeServer>[0]> = {}): Promise<Harness> {
  const dispatchMock = vi.fn(async (): Promise<RemoteWireResult> => ({ ok: true, value: 'ok' }))
  const streamMock = vi.fn(async () => (async function* () { /* no frames */ })())
  const bridge = new BridgeServer({
    token: TOKEN,
    dispatchRpc: dispatchMock,
    openStream: streamMock,
    answerQuestion: () => ({ accepted: false, reason: 'not-pending' }),
    answerApproval: () => ({ accepted: false, reason: 'not-pending' }),
    stageFile: async () => ({ receiptId: 'receipt-test', name: 'test.txt', bytes: 4 }),
    setPermission: () => true,
    toolTimeoutMs: 1_000,
    caps: { snapshotMaxChars: 12_000, maxInteractiveItems: 60 },
    ...overrides,
  })
  const server = createServer()
  server.on('upgrade', (req, socket, head) => { bridge.handleUpgrade(req, socket, head) })
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
  const port = (server.address() as AddressInfo).port
  return { bridge, server, url: `ws://127.0.0.1:${port}/ext/bridge`, dispatchMock, streamMock }
}

function connect(url: string, origin?: string): Promise<{ ws: WebSocket; frames: BridgeFrame[]; done: Promise<void> }> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, origin !== undefined ? { headers: { origin } } : undefined)
    const frames: BridgeFrame[] = []
    ws.on('message', (data) => { frames.push(JSON.parse(data.toString()) as BridgeFrame) })
    ws.on('error', reject)
    ws.on('open', () => {
      resolve({
        ws,
        frames,
        done: new Promise<void>((doneResolve) => {
          ws.on('close', () => { doneResolve() })
        }),
      })
    })
  })
}

function send(ws: WebSocket, frame: BridgeFrame): void {
  ws.send(JSON.stringify(frame))
}

async function hello(ws: WebSocket, frames: BridgeFrame[]): Promise<void> {
  send(ws, { t: 'hello', token: TOKEN, caps: CAPS })
  await waitFor(() => frames.some((f) => f.t === 'hello.ok'))
}

async function waitFor(predicate: () => boolean, timeoutMs = 2_000): Promise<void> {
  const start = Date.now()
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) throw new Error('waitFor timed out')
    await new Promise((resolve) => { setTimeout(resolve, 10) })
  }
}

const harnesses: Harness[] = []
afterEach(async () => {
  for (const h of harnesses.splice(0)) {
    await h.bridge.close()
    await new Promise<void>((resolve) => { h.server.close(() => resolve()) })
  }
})

describe('BridgeServer', () => {
  it('decodes every ws message delivery shape', () => {
    expect(messageToText([Buffer.from('a'), Buffer.from('b')])).toBe('ab')
    expect(messageToText(Buffer.from('hi'))).toBe('hi')
    expect(messageToText(new TextEncoder().encode('x').buffer)).toBe('x')
  })

  it('extracts tool error codes and messages with parser-gated fallbacks', () => {
    expect(payloadCode({ code: 'timeout', message: 'm' })).toBe('timeout')
    expect(payloadCode({ code: 42, message: 'm' })).toBe('internal')
    expect(payloadCode('garbage')).toBe('internal')
    expect(payloadCode(null)).toBe('internal')
    expect(payloadMessage({ code: 'x', message: 'm' })).toBe('m')
    expect(payloadMessage({ code: 'x', message: '' })).toBe('browser action failed')
    expect(payloadMessage({ code: 'x', message: 42 })).toBe('browser action failed')
    expect(payloadMessage('garbage')).toBe('browser action failed')
  })

  it('authenticates a valid hello and acknowledges caps', async () => {
    const h = await startBridge()
    harnesses.push(h)
    const { ws, frames } = await connect(h.url)
    send(ws, { t: 'hello', token: TOKEN, caps: { snapshotMaxChars: 12000, maxInteractiveItems: 60 } })
    await waitFor(() => frames.some((f) => f.t === 'hello.ok'))
    expect(frames.find((f) => f.t === 'hello.ok')).toEqual({ t: 'hello.ok', caps: { snapshotMaxChars: 12000, maxInteractiveItems: 60 }, protocolVersion: 2 })
    ws.close()
  })

  it('accepts loopback connections without a token when Origin is an extension (zero-config mode)', async () => {
    const h = await startBridge()
    harnesses.push(h)
    const { ws, frames } = await connect(h.url, EXT_ORIGIN)
    send(ws, { t: 'hello', token: '', caps: CAPS })
    await waitFor(() => frames.some((f) => f.t === 'hello.ok'))
    expect(frames.find((f) => f.t === 'hello.ok')).toBeDefined()
    ws.close()
  })

  it('rejects loopback connections without a token when Origin is not an extension (malicious page)', async () => {
    const h = await startBridge()
    harnesses.push(h)
    const { ws, done } = await connect(h.url, 'https://evil.example')
    send(ws, { t: 'hello', token: '', caps: CAPS })
    await done
    expect(ws.readyState).toBe(WebSocket.CLOSED)
  })

  it('rejects loopback connections without a token and without any Origin', async () => {
    const h = await startBridge()
    harnesses.push(h)
    const { ws, done } = await connect(h.url)
    send(ws, { t: 'hello', token: '', caps: CAPS })
    await done
    expect(ws.readyState).toBe(WebSocket.CLOSED)
  })

  it('requires the token from loopback moz-extension origins (per-install UUID is not an identity)', async () => {
    const h = await startBridge()
    harnesses.push(h)
    const { ws, done } = await connect(h.url, 'moz-extension://9c8f7a2b-1111-4222-8333-444455556666')
    send(ws, { t: 'hello', token: '', caps: CAPS })
    await done
    expect(ws.readyState).toBe(WebSocket.CLOSED)
  })

  it('accepts loopback moz-extension origins that present the token', async () => {
    const h = await startBridge()
    harnesses.push(h)
    const { ws, frames } = await connect(h.url, 'moz-extension://9c8f7a2b-1111-4222-8333-444455556666')
    send(ws, { t: 'hello', token: TOKEN, caps: CAPS })
    await waitFor(() => frames.some((f) => f.t === 'hello.ok'))
    expect(frames.find((f) => f.t === 'hello.ok')).toBeDefined()
    ws.close()
  })

  it('still requires the token from non-loopback remotes', async () => {
    const h = await startBridge({ remoteAddressOverride: '192.168.1.5' })
    harnesses.push(h)
    const { ws, done } = await connect(h.url)
    send(ws, { t: 'hello', token: '', caps: CAPS })
    await done
    expect(ws.readyState).toBe(WebSocket.CLOSED)
  })

  it('echoes the plugin version in hello.ok and flags a client version mismatch', async () => {
    const mismatches: string[] = []
    const { server, url } = await startBridge({
      version: '0.4.6',
      onVersionMismatch: (v) => { mismatches.push(v) },
    })
    try {
      const { ws, frames } = await connect(url)
      send(ws, { t: 'hello', token: TOKEN, caps: CAPS, version: '0.4.5' })
      await waitFor(() => frames.some((f) => f.t === 'hello.ok'))
      expect(frames.find((f) => f.t === 'hello.ok')).toEqual({ t: 'hello.ok', caps: CAPS, version: '0.4.6', protocolVersion: 2 })
      expect(mismatches).toEqual(['0.4.5'])
      ws.close()
      await waitFor(() => false, 30).catch(() => {})

      // 同版本不告警
      const again = await connect(url)
      send(again.ws, { t: 'hello', token: TOKEN, caps: CAPS, version: '0.4.6' })
      await waitFor(() => again.frames.some((f) => f.t === 'hello.ok'))
      expect(mismatches).toEqual(['0.4.5'])
      again.ws.close()
    } finally {
      await closeServer(server)
    }
  })

  it('treats a fourth version segment as compatible', async () => {
    // 只改扩展时给它加第 4 段，插件保持三段：不该触发不一致告警。
    const mismatches: string[] = []
    const { server, url } = await startBridge({
      version: '0.5.5',
      onVersionMismatch: (v) => { mismatches.push(v) },
    })
    try {
      const { ws, frames } = await connect(url)
      send(ws, { t: 'hello', token: TOKEN, caps: CAPS, version: '0.5.5.1' })
      await waitFor(() => frames.some((f) => f.t === 'hello.ok'))
      expect(mismatches).toEqual([])
      ws.close()
      await waitFor(() => false, 30).catch(() => {})

      // 前三段不同仍然告警。
      const other = await connect(url)
      send(other.ws, { t: 'hello', token: TOKEN, caps: CAPS, version: '0.5.6' })
      await waitFor(() => other.frames.some((f) => f.t === 'hello.ok'))
      expect(mismatches).toEqual(['0.5.6'])
      other.ws.close()
    } finally {
      await closeServer(server)
    }
  })

  it('accepts mixed peer versions and negotiates scrollIntoView independently', async () => {
    const mismatches: string[] = []
    const h = await startBridge({ version: '0.5.8', onVersionMismatch: (v) => { mismatches.push(v) } })
    harnesses.push(h)
    const { ws, frames } = await connect(h.url)
    send(ws, { t: 'hello', token: TOKEN, caps: { ...CAPS, scrollIntoView: true }, version: '0.5.7' })
    await waitFor(() => frames.some((f) => f.t === 'hello.ok'))
    expect(h.bridge.clientSupportsScrollIntoView()).toBe(true)
    expect(mismatches).toEqual([])
    ws.close()
  })

  it('omits version in hello.ok when the plugin version is unknown', async () => {
    const { server, url } = await startBridge()
    try {
      const { ws, frames } = await connect(url)
      send(ws, { t: 'hello', token: TOKEN, caps: CAPS })
      await waitFor(() => frames.some((f) => f.t === 'hello.ok'))
      expect(frames.find((f) => f.t === 'hello.ok')).toEqual({ t: 'hello.ok', caps: CAPS, protocolVersion: 2 })
      ws.close()
    } finally {
      await closeServer(server)
    }
  })

  it('closes sockets that never present hello', async () => {
    const h = await startBridge({ helloTimeoutMs: 500 })
    harnesses.push(h)
    const { ws, done } = await connect(h.url)
    await done
    expect(ws.readyState).toBe(WebSocket.CLOSED)
  })

  it('rejects frames before hello', async () => {
    const h = await startBridge()
    harnesses.push(h)
    const { ws, done } = await connect(h.url)
    send(ws, { t: 'pong' })
    await done
    expect(ws.readyState).toBe(WebSocket.CLOSED)
  })

  it('passes rpc frames to dispatchRpc with native args and relays the RemoteResult', async () => {
    const h = await startBridge()
    harnesses.push(h)
    const { ws, frames } = await connect(h.url)
    await hello(ws, frames)
    send(ws, { t: 'rpc', id: 'rpc-1', method: 'session/list', args: { _request: {} } })
    await waitFor(() => frames.some((f) => f.t === 'rpc.result'))
    const result = frames.find((f) => f.t === 'rpc.result')
    expect(result).toMatchObject({ t: 'rpc.result', id: 'rpc-1', ok: true, value: 'ok' })
    expect(h.dispatchMock).toHaveBeenCalledTimes(1)
    expect(h.dispatchMock).toHaveBeenCalledWith('session/list', { _request: {} }, expect.any(AbortSignal))
    ws.close()
  })

  it('relays business failures as rpc.result errors', async () => {
    const h = await startBridge({
      dispatchRpc: async (): Promise<RemoteWireResult> => ({
        ok: false,
        error: { code: 'session/not-found', message: 'no such session', details: {} },
      }),
    })
    harnesses.push(h)
    const { ws, frames } = await connect(h.url)
    await hello(ws, frames)
    send(ws, { t: 'rpc', id: 'rpc-2', method: 'session/cancel', args: { request: { sessionId: 'gone' } } })
    await waitFor(() => frames.some((f) => f.t === 'rpc.result' && f.id === 'rpc-2'))
    expect(frames.find((f) => f.t === 'rpc.result' && f.id === 'rpc-2'))
      .toMatchObject({ t: 'rpc.result', id: 'rpc-2', ok: false, error: { code: 'session/not-found', message: 'no such session' } })
    ws.close()
  })

  it('maps a thrown dispatch failure to an internal rpc.result error', async () => {
    const h = await startBridge({
      dispatchRpc: async () => { throw new Error('boom') },
    })
    harnesses.push(h)
    const { ws, frames } = await connect(h.url)
    await hello(ws, frames)
    send(ws, { t: 'rpc', id: 'rpc-4', method: 'session/list', args: { _request: {} } })
    await waitFor(() => frames.some((f) => f.t === 'rpc.result' && f.id === 'rpc-4'))
    expect(frames.find((f) => f.t === 'rpc.result' && f.id === 'rpc-4'))
      .toMatchObject({ t: 'rpc.result', id: 'rpc-4', ok: false, error: { code: 'internal', message: 'Error: boom' } })
    ws.close()
  })

  it('rejects privileged methods from non-loopback remotes', async () => {
    expect(isLoopbackAddress('127.0.0.1')).toBe(true)
    expect(isLoopbackAddress('::1')).toBe(true)
    expect(isLoopbackAddress('::ffff:127.0.0.1')).toBe(true)
    expect(isLoopbackAddress('192.168.1.5')).toBe(false)
    expect(isLoopbackAddress(undefined)).toBe(false)
  })

  it('dispatches tool calls and resolves on tool.result', async () => {
    const h = await startBridge()
    harnesses.push(h)
    const { ws, frames } = await connect(h.url)
    await hello(ws, frames)
    const result = h.bridge.requestTool('browser_click', { index: 1 }, new AbortController().signal)
    await waitFor(() => frames.some((f) => f.t === 'tool.call'))
    const call = frames.find((f) => f.t === 'tool.call') as Extract<BridgeFrame, { t: 'tool.call' }>
    expect(call.name).toBe('browser_click')
    expect(call.args).toEqual({ index: 1 })
    send(ws, { t: 'tool.result', id: call.id, ok: true, result: { text: 'clicked' } })
    await expect(result).resolves.toEqual({ text: 'clicked' })
    ws.close()
  })

  it('gates new arguments by the capabilities of the actual connected extension', async () => {
    const h = await startBridge()
    harnesses.push(h)
    const { ws, frames } = await connect(h.url)
    await hello(ws, frames)
    const requests: [string, Record<string, unknown>][] = [
      ['browser_snapshot', { region: '#pane' }],
      ['browser_get_text', { frame: 'tasks' }],
      ['browser_click', { index: 1, waitFor: { selector: '#done' } }],
      ['browser_screenshot', { region: '#chart' }],
    ]
    for (const [name, args] of requests) {
      expect(() => h.bridge.requestTool(name, args, new AbortController().signal)).toThrowError(/不支持/)
    }
    const plain = h.bridge.requestTool('browser_snapshot', {}, new AbortController().signal)
    await waitFor(() => frames.some((f) => f.t === 'tool.call'))
    const call = frames.find((f) => f.t === 'tool.call') as Extract<BridgeFrame, { t: 'tool.call' }>
    send(ws, { t: 'tool.result', id: call.id, ok: true, result: { text: 'ok' } })
    await plain
    ws.close()
  })

  it('accepts each advertised feature and uses replacement capabilities, not a cached global flag', async () => {
    const h = await startBridge()
    harnesses.push(h)
    const first = await connect(h.url)
    send(first.ws, { t: 'hello', token: TOKEN, caps: { ...CAPS, scopedRead: true, actionWait: true, regionScreenshot: true } })
    await waitFor(() => first.frames.some((f) => f.t === 'hello.ok'))
    const requests: [string, Record<string, unknown>][] = [
      ['browser_snapshot', { region: '#pane', frame: 0 }],
      ['browser_click', { index: 1, waitFor: { selector: '#done' } }],
      ['browser_screenshot', { region: '#chart' }],
    ]
    for (const [index, [name, args]] of requests.entries()) {
      const pending = h.bridge.requestTool(name, args, new AbortController().signal)
      await waitFor(() => first.frames.filter((f) => f.t === 'tool.call').length === index + 1)
      const call = [...first.frames].reverse().find((f) => f.t === 'tool.call') as Extract<BridgeFrame, { t: 'tool.call' }>
      send(first.ws, { t: 'tool.result', id: call.id, ok: true, result: { text: 'ok' } })
      await pending
    }
    const second = await connect(h.url)
    await hello(second.ws, second.frames)
    expect(() => h.bridge.requestTool('browser_snapshot', { region: '#pane' }, new AbortController().signal)).toThrowError(/不支持/)
    first.ws.close()
    second.ws.close()
  })

  it('sends expiresAt on tool.call and withdraws the call with tool.cancel on timeout', async () => {
    const h = await startBridge({ toolTimeoutMs: 80 })
    harnesses.push(h)
    const { ws, frames } = await connect(h.url)
    await hello(ws, frames)
    const before = Date.now()
    const result = h.bridge.requestTool('browser_click', { index: 1 }, new AbortController().signal)
    await waitFor(() => frames.some((f) => f.t === 'tool.call'))
    const call = frames.find((f) => f.t === 'tool.call') as Extract<BridgeFrame, { t: 'tool.call' }>
    expect(typeof call.expiresAt).toBe('number')
    expect(call.expiresAt!).toBeGreaterThanOrEqual(before + 80)
    // 扩展不应答：超时后必须在网线上撤回该调用。
    await expect(result).rejects.toMatchObject({ code: 'timeout' })
    await waitFor(() => frames.some((f) => f.t === 'tool.cancel' && (f as { id: string }).id === call.id))
    ws.close()
  })

  it('withdraws tool calls with tool.cancel when the caller signal fires', async () => {
    const h = await startBridge()
    harnesses.push(h)
    const { ws, frames } = await connect(h.url)
    await hello(ws, frames)
    const controller = new AbortController()
    const result = h.bridge.requestTool('browser_click', { index: 1 }, controller.signal)
    await waitFor(() => frames.some((f) => f.t === 'tool.call'))
    const call = frames.find((f) => f.t === 'tool.call') as Extract<BridgeFrame, { t: 'tool.call' }>
    controller.abort()
    await expect(result).rejects.toMatchObject({ code: 'bridge-closed' })
    await waitFor(() => frames.some((f) => f.t === 'tool.cancel' && (f as { id: string }).id === call.id))
    ws.close()
  })

  it('preserves arrival order for session-scoped prompt/cancel rpc frames', async () => {
    const calls: string[] = []
    let releaseFirst!: () => void
    const gate = new Promise<void>((resolve) => { releaseFirst = resolve })
    const h = await startBridge({
      dispatchRpc: async (method: string, args: Record<string, unknown>): Promise<RemoteWireResult> => {
        const requestId = (args.request as { requestId?: string }).requestId ?? method
        calls.push(requestId)
        if (requestId === 'p1') await gate
        return { ok: true, value: null }
      },
    })
    harnesses.push(h)
    const { ws, frames } = await connect(h.url)
    await hello(ws, frames)
    send(ws, { t: 'rpc', id: 'r1', method: 'session/prompt', args: { request: { sessionId: 's1', requestId: 'p1' } } })
    send(ws, { t: 'rpc', id: 'r2', method: 'session/cancel', args: { request: { sessionId: 's1' } } })
    // 无序时 cancel 会立即进入 handler；有序时它必须等 p1 的 dispatch 完成。
    await new Promise((resolve) => { setTimeout(resolve, 60) })
    expect(calls).toEqual(['p1'])
    releaseFirst()
    await waitFor(() => calls.length === 2)
    expect(calls).toEqual(['p1', 'session/cancel'])
    await waitFor(() => frames.some((f) => f.t === 'rpc.result' && f.id === 'r2'))
    ws.close()
  })

  it('rejects tool calls whose signal is already aborted before dispatch', async () => {
    const h = await startBridge()
    harnesses.push(h)
    const { ws, frames } = await connect(h.url, EXT_ORIGIN)
    send(ws, { t: 'hello', token: '', caps: CAPS })
    await waitFor(() => frames.some((f) => f.t === 'hello.ok'))
    const abort = new AbortController()
    abort.abort()
    expect(() => h.bridge.requestTool('browser_click', {}, abort.signal))
      .toThrowError(expect.objectContaining({ code: 'bridge-closed' }))
    // 没有 tool.call 被发出
    await new Promise((resolve) => { setTimeout(resolve, 50) })
    expect(frames.some((f) => f.t === 'tool.call')).toBe(false)
    ws.close()
  })

  it('rejects tool calls when no extension is connected', async () => {
    const h = await startBridge()
    harnesses.push(h)
    expect(() => h.bridge.requestTool('browser_click', {}, new AbortController().signal))
      .toThrowError(expect.objectContaining({ code: 'bridge-closed' }))
  })

  it('times out tool calls that never settle', async () => {
    const h = await startBridge()
    harnesses.push(h)
    const { ws, frames } = await connect(h.url)
    await hello(ws, frames)
    await expect(h.bridge.requestTool('browser_wait', {}, new AbortController().signal, 30))
      .rejects.toMatchObject({ code: 'timeout' })
    ws.close()
  })

  it('propagates extension-reported tool errors', async () => {
    const h = await startBridge()
    harnesses.push(h)
    const { ws, frames } = await connect(h.url)
    await hello(ws, frames)
    const result = h.bridge.requestTool('browser_navigate', { url: 'https://x' }, new AbortController().signal)
    await waitFor(() => frames.some((f) => f.t === 'tool.call'))
    const call = frames.find((f) => f.t === 'tool.call') as Extract<BridgeFrame, { t: 'tool.call' }>
    send(ws, { t: 'tool.result', id: call.id, ok: false, error: { code: 'action-failed', message: 'blocked' } })
    await expect(result).rejects.toBeInstanceOf(BridgeToolError)
    await expect(result).rejects.toMatchObject({ code: 'action-failed', message: 'blocked' })
    ws.close()
  })

  it('settles pending tool calls when a replacement connection arrives', async () => {
    const h = await startBridge()
    harnesses.push(h)
    const first = await connect(h.url)
    await hello(first.ws, first.frames)
    const pending = h.bridge.requestTool('browser_click', {}, new AbortController().signal)
    // Attach the assertion eagerly: the replacement below settles it before the final await.
    const pendingAssertion = expect(pending).rejects.toMatchObject({ code: 'bridge-closed' })
    await waitFor(() => first.frames.some((f) => f.t === 'tool.call'))

    const second = await connect(h.url)
    await hello(second.ws, second.frames)

    await pendingAssertion
    first.ws.close()
    second.ws.close()
  })

  it('aborts tool calls when the caller signal fires', async () => {
    const h = await startBridge()
    harnesses.push(h)
    const { ws, frames } = await connect(h.url)
    await hello(ws, frames)
    const abort = new AbortController()
    const pending = h.bridge.requestTool('browser_click', {}, abort.signal)
    await waitFor(() => frames.some((f) => f.t === 'tool.call'))
    abort.abort()
    await expect(pending).rejects.toMatchObject({ code: 'bridge-closed' })
    ws.close()
  })

  it('pumps native stream frames under the subscription id', async () => {
    const h = await startBridge({
      openStream: async (method: string, args: Record<string, unknown>) => {
        expect(method).toBe('session/follow')
        expect(args).toEqual({ request: { address: { kind: 'session', sessionId: 's1' } } })
        return (async function* () {
          yield { type: 'snapshot', records: [] }
          yield { type: 'event', event: { type: 'user/message', seq: 1 } }
        })()
      },
    })
    harnesses.push(h)
    const { ws, frames } = await connect(h.url)
    await hello(ws, frames)
    send(ws, { t: 'stream.open', id: 'st-1', method: 'session/follow', args: { request: { address: { kind: 'session', sessionId: 's1' } } } })
    await waitFor(() => frames.filter((f) => f.t === 'stream.frame').length >= 2)
    const streamFrames = frames.filter((f) => f.t === 'stream.frame') as Extract<BridgeFrame, { t: 'stream.frame' }>[]
    expect(streamFrames.map((f) => f.id)).toEqual(['st-1', 'st-1'])
    expect((streamFrames[1]!.frame as { type: string }).type).toBe('event')
    ws.close()
  })

  it('aborts the stream on stream.close and stops pumping', async () => {
    let observedSignal: AbortSignal | undefined
    const h = await startBridge({
      openStream: async (_method: string, _args: Record<string, unknown>, signal: AbortSignal) => {
        observedSignal = signal
        return (async function* () {
          yield { type: 'baseline', value: { items: [] } }
          await new Promise<void>((resolve) => { signal.addEventListener('abort', () => { resolve() }, { once: true }) })
        })()
      },
    })
    harnesses.push(h)
    const { ws, frames } = await connect(h.url)
    await hello(ws, frames)
    send(ws, { t: 'stream.open', id: 'st-2', method: 'workspace/follow', args: {} })
    await waitFor(() => frames.some((f) => f.t === 'stream.frame'))
    send(ws, { t: 'stream.close', id: 'st-2' })
    await waitFor(() => observedSignal?.aborted === true)
    ws.close()
  })

  it('reports stream failures as stream.error and lets the client reopen', async () => {
    let attempts = 0
    const h = await startBridge({
      openStream: async () => {
        attempts += 1
        if (attempts === 1) return (async function* () { throw new Error('session not found') })()
        return (async function* () { yield { type: 'snapshot', records: [] } })()
      },
    })
    harnesses.push(h)
    const { ws, frames } = await connect(h.url)
    await hello(ws, frames)
    send(ws, { t: 'stream.open', id: 'st-3', method: 'session/follow', args: { request: { address: { kind: 'session', sessionId: 'gone' } } } })
    await waitFor(() => frames.some((f) => f.t === 'stream.error' && f.id === 'st-3'))
    expect(frames.find((f) => f.t === 'stream.error')).toMatchObject({ t: 'stream.error', id: 'st-3', message: 'Error: session not found' })
    // Reopening the same id works after the failure.
    send(ws, { t: 'stream.open', id: 'st-3', method: 'session/follow', args: { request: { address: { kind: 'session', sessionId: 's1' } } } })
    await waitFor(() => frames.some((f) => f.t === 'stream.frame' && f.id === 'st-3'))
    ws.close()
  })

  it('aborts all streams when a replacement connection arrives', async () => {
    const signals: AbortSignal[] = []
    const h = await startBridge({
      openStream: async (_method: string, _args: Record<string, unknown>, signal: AbortSignal) => {
        signals.push(signal)
        return (async function* () {
          await new Promise<void>((resolve) => { signal.addEventListener('abort', () => { resolve() }, { once: true }) })
        })()
      },
    })
    harnesses.push(h)
    const first = await connect(h.url)
    await hello(first.ws, first.frames)
    send(first.ws, { t: 'stream.open', id: 'st-a', method: 'workspace/follow', args: {} })
    send(first.ws, { t: 'stream.open', id: 'st-b', method: 'session/follow', args: { request: { address: { kind: 'session', sessionId: 's1' } } } })
    await waitFor(() => signals.length === 2)

    const second = await connect(h.url)
    await hello(second.ws, second.frames)

    await waitFor(() => signals.every((signal) => signal.aborted))
    first.ws.close()
    second.ws.close()
  })

  it('rejects privileged stream opens from non-loopback remotes', async () => {
    const h = await startBridge({ remoteAddressOverride: '192.168.1.5' })
    harnesses.push(h)
    const { ws, frames } = await connect(h.url)
    await hello(ws, frames)
    send(ws, { t: 'stream.open', id: 'st-p', method: 'settings/describe', args: {} })
    await waitFor(() => frames.some((f) => f.t === 'stream.error' && f.id === 'st-p'))
    expect(h.streamMock).not.toHaveBeenCalled()
    ws.close()
  })

  it('closes cleanly twice (second close is a no-op on the acceptor)', async () => {
    const h = await startBridge()
    harnesses.push(h)
    await h.bridge.close()
    await h.bridge.close()
  })

  it('sends protocol pings on the configured cadence and the client answers pong', async () => {
    const h = await startBridge({ pingIntervalMs: 50 })
    harnesses.push(h)
    const { ws, frames } = await connect(h.url)
    await hello(ws, frames)
    await waitFor(() => frames.some((f) => f.t === 'ping'))
    send(ws, { t: 'pong' })
    ws.close()
  })

  it('closes cleanly and rejects pending work', async () => {
    const h = await startBridge()
    const { ws, frames } = await connect(h.url)
    await hello(ws, frames)
    const pending = h.bridge.requestTool('browser_click', {}, new AbortController().signal)
    // Attach the assertion eagerly: close() settles it before the final await.
    const pendingAssertion = expect(pending).rejects.toMatchObject({ code: 'bridge-closed' })
    await h.bridge.close()
    await pendingAssertion
    expect(() => h.bridge.requestTool('browser_click', {}, new AbortController().signal))
      .toThrowError(expect.objectContaining({ code: 'bridge-closed' }))
    ws.close()
  })

  it('tracks connection state through auth, close, and replacement', async () => {
    const h = await startBridge()
    harnesses.push(h)
    expect(h.bridge.hasConnection()).toBe(false)
    const { ws, frames, done } = await connect(h.url)
    await hello(ws, frames)
    expect(h.bridge.hasConnection()).toBe(true)
    ws.close()
    await done
    // The server processes the close asynchronously; poll for the outcome.
    await expect.poll(() => h.bridge.hasConnection()).toBe(false)
  })

  it('closes sockets on unparseable frames and ignores client-only frames when ready', async () => {
    const h = await startBridge()
    harnesses.push(h)
    const { ws, frames, done } = await connect(h.url)
    await hello(ws, frames)
    // Client-only shapes after ready are ignored (no error frame, no close).
    send(ws, { t: 'pong' })
    send(ws, { t: 'hello', token: TOKEN, caps: CAPS })
    await new Promise((resolve) => { setTimeout(resolve, 50) })
    expect(ws.readyState).toBe(WebSocket.OPEN)
    // Garbage is a protocol violation and closes the socket.
    ws.send('not-json')
    await done
    expect(ws.readyState).toBe(WebSocket.CLOSED)
  })

  it('ignores tool results with unknown ids', async () => {
    const h = await startBridge()
    harnesses.push(h)
    const { ws, frames } = await connect(h.url)
    await hello(ws, frames)
    // Unknown id: ignored, connection stays healthy.
    send(ws, { t: 'tool.result', id: 'nope', ok: true, result: {} })
    await new Promise((resolve) => { setTimeout(resolve, 50) })
    expect(ws.readyState).toBe(WebSocket.OPEN)
    ws.close()
  })

  it('rejects privileged methods from non-loopback remotes over a real socket', async () => {
    // The sandbox cannot bind arbitrary loopback literals, so the remote
    // address is forced through the test seam; the socket itself is real.
    const h = await startBridge({ remoteAddressOverride: '192.168.1.5' })
    harnesses.push(h)
    const { ws, frames } = await connect(h.url)
    await hello(ws, frames)
    send(ws, { t: 'rpc', id: 'priv-1', method: 'settings/describe', args: {} })
    await waitFor(() => frames.some((f) => f.t === 'rpc.result' && f.id === 'priv-1'))
    expect(frames.find((f) => f.t === 'rpc.result' && f.id === 'priv-1'))
      .toMatchObject({ t: 'rpc.result', id: 'priv-1', ok: false, error: { code: 'forbidden' } })
    // Non-privileged methods still pass for the same remote.
    send(ws, { t: 'rpc', id: 'priv-2', method: 'session/list', args: { _request: {} } })
    await waitFor(() => frames.some((f) => f.t === 'rpc.result' && f.id === 'priv-2'))
    const allowed = frames.find((f): f is Extract<BridgeFrame, { t: 'rpc.result' }> => f.t === 'rpc.result' && f.id === 'priv-2')!
    expect(allowed.ok).toBe(true)
    ws.close()
  })

  it('settles an idle stream pump on stream.close via iterator.return', async () => {
    // 永不 yield 的空闲流：abort 只是建议，泵必须 raceAbort 退出并显式 return()。
    let nextCalled = false
    let returned = false
    const idle: AsyncIterable<unknown> = {
      [Symbol.asyncIterator]() {
        return {
          next: () => { nextCalled = true; return new Promise<IteratorResult<unknown>>(() => {}) },
          return: () => { returned = true; return Promise.resolve({ done: true, value: undefined }) },
        }
      },
    }
    const h = await startBridge({ openStream: async () => idle })
    harnesses.push(h)
    const { ws, frames } = await connect(h.url)
    await hello(ws, frames)
    send(ws, { t: 'stream.open', id: 'st-idle', method: 'session/follow', args: {} })
    await waitFor(() => nextCalled)
    send(ws, { t: 'stream.close', id: 'st-idle' })
    await waitFor(() => returned)
    ws.close()
  })

  it('bounds close() when a wedged gateway iterator never answers return()', async () => {
    const wedged: AsyncIterable<unknown> = {
      [Symbol.asyncIterator]() {
        return {
          next: () => new Promise<IteratorResult<unknown>>(() => {}),
          return: () => new Promise<IteratorResult<unknown>>(() => {}),
        }
      },
    }
    let nextCalled = false
    const h = await startBridge({
      closePumpTimeoutMs: 300,
      openStream: async () => {
        const inner = wedged[Symbol.asyncIterator]()
        return {
          [Symbol.asyncIterator]() {
            return {
              next: () => { nextCalled = true; return inner.next() },
              return: () => inner.return!(),
            }
          },
        }
      },
    })
    const { ws, frames } = await connect(h.url)
    await hello(ws, frames)
    send(ws, { t: 'stream.open', id: 'st-wedged', method: 'workspace/follow', args: {} })
    await waitFor(() => nextCalled)
    const start = Date.now()
    await h.bridge.close()
    expect(Date.now() - start).toBeLessThan(3_000)
    ws.close()
    await new Promise<void>((resolve) => { h.server.close(() => resolve()) })
  })

  it('drops frames exceeding the configured maxPayload', async () => {
    const h = await startBridge({ maxPayloadBytes: 256 })
    harnesses.push(h)
    const { ws, frames, done } = await connect(h.url)
    await hello(ws, frames)
    // 超过 256B 的合法帧也会被 ws 层以 1009 断开。
    send(ws, { t: 'rpc', id: `big-${'x'.repeat(500)}`, method: 'session/list', args: {} })
    await done
    expect(ws.readyState).toBe(WebSocket.CLOSED)
  })

  it('terminates zombie connections that never answer pings, keeps ponging ones', async () => {
    const h = await startBridge({ pingIntervalMs: 100, missedPongsAllowed: 2 })
    harnesses.push(h)
    // 不应答 ping 的连接：约 3 个周期内被 terminate。
    const zombie = await connect(h.url)
    await hello(zombie.ws, zombie.frames)
    await waitFor(() => zombie.ws.readyState === WebSocket.CLOSED, 3_000)
    // 正常应答的连接保持活跃（替换僵尸后占用连接槽）。
    const alive = await connect(h.url)
    await hello(alive.ws, alive.frames)
    alive.ws.on('message', (data) => {
      const frame = JSON.parse(data.toString()) as BridgeFrame
      if (frame.t === 'ping') alive.ws.send(JSON.stringify({ t: 'pong' }))
    })
    await new Promise((resolve) => { setTimeout(resolve, 450) })
    expect(alive.ws.readyState).toBe(WebSocket.OPEN)
    alive.ws.close()
  })

  it('keeps the non-loopback method surface a strict allowlist', () => {
    // 桥以 owner 身份说话，宿主对 owner 跳过 access 决策——这份白名单是唯一闸门。
    // 只放行扩展真正调用的三个命名空间；宿主新增端点默认拒绝。
    expect([...ALLOWED_NAMESPACES].sort()).toEqual(['session', 'userQuestions', 'workspace'])
    expect(DENIED_METHODS.has('session/openWorkspacePath')).toBe(true)
    expect(PRIVILEGED_METHODS.has('session/openWorkspacePath')).toBe(true)
    for (const family of ['terminal/', 'dynamicCordisRunner/', 'pluginManager/', 'workspaceFiles/', 'settings/', 'credentials/']) {
      expect([...ALLOWED_NAMESPACES].some((ns) => family.startsWith(`${ns}/`))).toBe(false)
    }
  })

  it('refuses a non-loopback rpc outside the allowlist', async () => {
    const h = await startBridge({ remoteAddressOverride: '192.168.1.5' })
    harnesses.push(h)
    const { ws, frames } = await connect(h.url)
    send(ws, { t: 'hello', token: TOKEN, caps: CAPS })
    await waitFor(() => frames.some((f) => f.t === 'hello.ok'))
    send(ws, { t: 'rpc', id: 'r1', method: 'terminal/create', args: {} })
    await waitFor(() => frames.some((f) => f.t === 'rpc.result' && f.id === 'r1'))
    expect(frames.find((f) => f.t === 'rpc.result' && f.id === 'r1')).toMatchObject({ ok: false, error: { code: 'forbidden' } })
    ws.close()
  })

  it('tracks panel presence from ui.attached frames', async () => {
    const h = await startBridge()
    harnesses.push(h)
    expect(h.bridge.uiAttached()).toBe(false)
    const { ws, frames } = await connect(h.url)
    send(ws, { t: 'hello', token: TOKEN, caps: CAPS })
    await waitFor(() => frames.some((f) => f.t === 'hello.ok'))
    send(ws, { t: 'ui.attached', attached: true })
    await waitFor(() => h.bridge.uiAttached())
    expect(h.bridge.uiAttached()).toBe(true)
    send(ws, { t: 'ui.attached', attached: false })
    await waitFor(() => !h.bridge.uiAttached())
    expect(h.bridge.uiAttached()).toBe(false)
    ws.close()
  })
})

describe('BridgeServer question uplink', () => {
  it('intercepts bridge/questionAnswer before gateway dispatch and relays the receipt', async () => {
    const answerMock = vi.fn(() => ({ accepted: true }))
    const { server, url, dispatchMock } = await startBridge({ answerQuestion: answerMock })
    const client = await connect(url)
    send(client.ws, { t: 'hello', token: TOKEN, caps: { ...CAPS, questions: true } })
    await waitFor(() => client.frames.some((f) => f.t === 'hello.ok'))
    send(client.ws, {
      t: 'rpc', id: 'qa-1', method: 'bridge/questionAnswer',
      args: { questionId: 'q1', sessionId: 's1', answer: { answers: [] } },
    })
    await waitFor(() => client.frames.some((f) => f.t === 'rpc.result' && f.id === 'qa-1'))
    expect(client.frames.find((f) => f.t === 'rpc.result' && f.id === 'qa-1'))
      .toEqual({ t: 'rpc.result', id: 'qa-1', ok: true, value: { accepted: true } })
    expect(answerMock).toHaveBeenCalledWith({ questionId: 'q1', sessionId: 's1', answer: { answers: [] } })
    // 插件本地方法绝不能落到 Typert 网关。
    expect(dispatchMock).not.toHaveBeenCalled()
    client.ws.close()
    await closeServer(server)
  })

  it('reports clientSupportsQuestions from the hello caps', async () => {
    const { bridge, server, url } = await startBridge({ answerQuestion: () => ({ accepted: false, reason: 'not-pending' }) })
    expect(bridge.clientSupportsQuestions()).toBe(false)
    const client = await connect(url)
    send(client.ws, { t: 'hello', token: TOKEN, caps: CAPS })
    await waitFor(() => client.frames.some((f) => f.t === 'hello.ok'))
    expect(bridge.clientSupportsQuestions()).toBe(false)
    client.ws.close()
    await waitFor(() => !bridge.hasConnection())

    const client2 = await connect(url)
    send(client2.ws, { t: 'hello', token: TOKEN, caps: { ...CAPS, questions: true } })
    await waitFor(() => client2.frames.some((f) => f.t === 'hello.ok'))
    expect(bridge.clientSupportsQuestions()).toBe(true)
    client2.ws.close()
    await closeServer(server)
  })

  it('pushes question frames to the connected extension', async () => {
    const { bridge, server, url } = await startBridge({ answerQuestion: () => ({ accepted: true }) })
    const client = await connect(url)
    send(client.ws, { t: 'hello', token: TOKEN, caps: { ...CAPS, questions: true } })
    await waitFor(() => client.frames.some((f) => f.t === 'hello.ok'))
    bridge.push({
      t: 'question.requested', id: 'q1', sessionId: 's1',
      questions: [{ id: 'pick', question: '选？' }],
    })
    await waitFor(() => client.frames.some((f) => f.t === 'question.requested'))
    expect(client.frames.find((f) => f.t === 'question.requested')).toEqual({
      t: 'question.requested', id: 'q1', sessionId: 's1', questions: [{ id: 'pick', question: '选？' }],
    })
    bridge.push({ t: 'question.resolved', id: 'q1', sessionId: 's1' })
    await waitFor(() => client.frames.some((f) => f.t === 'question.resolved'))
    client.ws.close()
    await closeServer(server)
  })

  it('fires onConnectionLost when the extension socket closes', async () => {
    const lostMock = vi.fn()
    const { server, url } = await startBridge({ answerQuestion: () => ({ accepted: true }), onConnectionLost: lostMock })
    const client = await connect(url)
    send(client.ws, { t: 'hello', token: TOKEN, caps: CAPS })
    await waitFor(() => client.frames.some((f) => f.t === 'hello.ok'))
    expect(lostMock).not.toHaveBeenCalled()
    client.ws.close()
    await waitFor(() => lostMock.mock.calls.length > 0)
    await closeServer(server)
  })

  it('accepts rpc frames above the legacy 4MiB cap (screenshots ride rpc args now)', async () => {
    const { server, url, dispatchMock } = await startBridge({ answerQuestion: () => ({ accepted: true }) })
    const client = await connect(url)
    send(client.ws, { t: 'hello', token: TOKEN, caps: CAPS })
    await waitFor(() => client.frames.some((f) => f.t === 'hello.ok'))
    const big = 'a'.repeat(5 * 1024 * 1024)
    send(client.ws, { t: 'rpc', id: 'big-1', method: 'session/prompt', args: { request: { blob: big } } })
    await waitFor(() => client.frames.some((f) => f.t === 'rpc.result' && f.id === 'big-1'), 10_000)
    expect(client.frames.find((f) => f.t === 'rpc.result' && f.id === 'big-1'))
      .toEqual({ t: 'rpc.result', id: 'big-1', ok: true, value: 'ok' })
    expect(dispatchMock).toHaveBeenCalled()
    client.ws.close()
    await closeServer(server)
  })
})

describe('BridgeServer attachment staging', () => {
  it('intercepts bridge/stageFile before gateway dispatch', async () => {
    const stageFile = vi.fn(async () => ({ receiptId: 'r1', name: 'a.pdf', bytes: 3 }))
    const { server, url, dispatchMock } = await startBridge({ stageFile })
    const client = await connect(url)
    send(client.ws, { t: 'hello', token: TOKEN, caps: CAPS })
    await waitFor(() => client.frames.some((f) => f.t === 'hello.ok'))
    send(client.ws, {
      t: 'rpc', id: 'sf-1', method: 'bridge/stageFile',
      args: { request: { sessionId: 's1', name: 'a.pdf', data: 'YWJj' } },
    })
    await waitFor(() => client.frames.some((f) => f.t === 'rpc.result' && f.id === 'sf-1'))
    expect(client.frames.find((f) => f.t === 'rpc.result' && f.id === 'sf-1'))
      .toEqual({ t: 'rpc.result', id: 'sf-1', ok: true, value: { receiptId: 'r1', name: 'a.pdf', bytes: 3 } })
    expect(stageFile).toHaveBeenCalledWith(
      { request: { sessionId: 's1', name: 'a.pdf', data: 'YWJj' } },
      expect.any(AbortSignal),
    )
    expect(dispatchMock).not.toHaveBeenCalled()
    client.ws.close()
    await closeServer(server)
  })

  it('returns a stage-file failure without touching the gateway', async () => {
    const { server, url, dispatchMock } = await startBridge({
      stageFile: async () => { throw new Error('attachment exceeds the limit') },
    })
    const client = await connect(url)
    send(client.ws, { t: 'hello', token: TOKEN, caps: CAPS })
    await waitFor(() => client.frames.some((f) => f.t === 'hello.ok'))
    send(client.ws, {
      t: 'rpc', id: 'sf-2', method: 'bridge/stageFile',
      args: { request: { sessionId: 's1', name: 'a.pdf', data: 'YWJj' } },
    })
    await waitFor(() => client.frames.some((f) => f.t === 'rpc.result' && f.id === 'sf-2'))
    expect(client.frames.find((f) => f.t === 'rpc.result' && f.id === 'sf-2')).toEqual({
      t: 'rpc.result',
      id: 'sf-2',
      ok: false,
      error: { code: 'stage-file-failed', message: 'attachment exceeds the limit' },
    })
    expect(dispatchMock).not.toHaveBeenCalled()
    client.ws.close()
    await closeServer(server)
  })
})

describe('BridgeServer permission updates', () => {
  it('accepts a permission level locally and reports an unchanged value', async () => {
    const permission = new BrowserPermissionPrompt()
    const setPermission = vi.fn((level: unknown) => permission.set(level))
    const { server, url, dispatchMock } = await startBridge({ setPermission })
    const client = await connect(url)
    send(client.ws, { t: 'hello', token: TOKEN, caps: CAPS })
    await waitFor(() => client.frames.some((f) => f.t === 'hello.ok'))
    send(client.ws, { t: 'rpc', id: 'perm-1', method: 'bridge/permissionChanged', args: { level: 'read' } })
    await waitFor(() => client.frames.some((f) => f.t === 'rpc.result' && f.id === 'perm-1'))
    expect(client.frames.find((f) => f.t === 'rpc.result' && f.id === 'perm-1'))
      .toEqual({ t: 'rpc.result', id: 'perm-1', ok: true, value: { accepted: true } })
    send(client.ws, { t: 'rpc', id: 'perm-2', method: 'bridge/permissionChanged', args: { level: 'read' } })
    await waitFor(() => client.frames.some((f) => f.t === 'rpc.result' && f.id === 'perm-2'))
    expect(client.frames.find((f) => f.t === 'rpc.result' && f.id === 'perm-2'))
      .toEqual({ t: 'rpc.result', id: 'perm-2', ok: true, value: { accepted: false, reason: 'bad-level-or-unchanged' } })
    expect(dispatchMock).not.toHaveBeenCalled()
    client.ws.close()
    await closeServer(server)
  })
})

describe('BridgeServer approval uplink', () => {
  it('intercepts bridge/approvalDecision before gateway dispatch and relays the receipt', async () => {
    const decideMock = vi.fn(() => ({ accepted: true }))
    const { server, url, dispatchMock } = await startBridge({ answerApproval: decideMock })
    const client = await connect(url)
    send(client.ws, { t: 'hello', token: TOKEN, caps: { ...CAPS, approvals: true } })
    await waitFor(() => client.frames.some((f) => f.t === 'hello.ok'))
    send(client.ws, {
      t: 'rpc', id: 'ad-1', method: 'bridge/approvalDecision',
      args: { approvalId: 'a1', sessionId: 's1', decision: 'allowed-once' },
    })
    await waitFor(() => client.frames.some((f) => f.t === 'rpc.result' && f.id === 'ad-1'))
    expect(client.frames.find((f) => f.t === 'rpc.result' && f.id === 'ad-1'))
      .toEqual({ t: 'rpc.result', id: 'ad-1', ok: true, value: { accepted: true } })
    expect(decideMock).toHaveBeenCalledWith({ approvalId: 'a1', sessionId: 's1', decision: 'allowed-once' })
    // 插件本地方法绝不能落到 Typert 网关。
    expect(dispatchMock).not.toHaveBeenCalled()
    client.ws.close()
    await closeServer(server)
  })

  it('reports clientSupportsApprovals from the hello caps', async () => {
    const { bridge, server, url } = await startBridge()
    try {
      const capable = await connect(url)
      send(capable.ws, { t: 'hello', token: TOKEN, caps: { ...CAPS, approvals: true } })
      await waitFor(() => capable.frames.some((f) => f.t === 'hello.ok'))
      expect(bridge.clientSupportsApprovals()).toBe(true)
      expect(bridge.clientSupportsQuestions()).toBe(false)
      capable.ws.close()
    } finally {
      await closeServer(server)
    }
  })
})

describe('BridgeServer follow ownership hook', () => {
  /** 一个永不产出帧的流：保持订阅打开，直到客户端 stream.close。 */
  const hangingStream = async (): Promise<AsyncIterable<unknown>> => ({
    [Symbol.asyncIterator]: () => ({ next: () => new Promise<IteratorResult<unknown>>(() => {}) }),
  })

  it('reports session/follow stream lifetime and ignores other streams', async () => {
    const events: Array<[string, boolean]> = []
    const { server, url } = await startBridge({
      openStream: hangingStream,
      onFollowChanged: (sessionId, open) => { events.push([sessionId, open]) },
    })
    try {
      const client = await connect(url)
      send(client.ws, { t: 'hello', token: TOKEN, caps: CAPS })
      await waitFor(() => client.frames.some((f) => f.t === 'hello.ok'))

      // 真实形状：扩展经 sessionFollowArgs() 发出 {request:{address:{kind:'session',sessionId}}}
      send(client.ws, {
        t: 'stream.open', id: 'st-1', method: 'session/follow',
        args: sessionFollowArgs('s1') as unknown as Record<string, unknown>,
      })
      await waitFor(() => events.length === 1)
      expect(events[0]).toEqual(['s1', true])

      // 无关方法不产生归属事件
      send(client.ws, { t: 'stream.open', id: 'st-2', method: 'workspace/follow', args: { request: { workspaceId: 'w1' } } })
      await new Promise((resolve) => { setTimeout(resolve, 30) })
      expect(events).toHaveLength(1)

      send(client.ws, { t: 'stream.close', id: 'st-1' })
      await waitFor(() => events.length === 2)
      expect(events[1]).toEqual(['s1', false])
      client.ws.close()
    } finally {
      await closeServer(server)
    }
  })
})

/**
 * 加载期致命失败回归：dsh-app-boot 装了 process.on('unhandledRejection')，
 * 任何逃逸的拒绝都会 `fatal load failure` 并 exit(1)。
 * 下面的 raceAbort 单测是**真正的守卫**（无修复时必失败）；集成用例是冒烟。
 */
describe('未处理的 Promise 拒绝（加载期致命失败回归）', () => {
  it('raceAbort 在 signal 已 abort 时吞掉迟到拒绝，不产生 unhandledRejection', async () => {
    const { raceAbort } = await import('../src/server.ts')
    const seen: unknown[] = []
    const onUnhandled = (reason: unknown): void => { seen.push(reason) }
    process.on('unhandledRejection', onUnhandled)
    try {
      const controller = new AbortController()
      let rejectLate: (error: unknown) => void = () => {}
      // 复刻真实时序：iterator.next() 先创建 promise，随后 abort 才落地
      const late = new Promise<never>((_resolve, reject) => { rejectLate = reject })
      controller.abort()
      await expect(raceAbort(late, controller.signal)).resolves.toBeUndefined()
      rejectLate(Object.assign(new Error('Remote invocation "workspace/follow" was aborted'), { code: 'gateway/cancelled' }))
      await new Promise((resolve) => { setTimeout(resolve, 20) })
      expect(seen).toEqual([])
    } finally {
      process.off('unhandledRejection', onUnhandled)
    }
  })

  it('冒烟：stream.open 未就绪时客户端已 close，泵拆除后不留未处理拒绝', async () => {
    const seen: unknown[] = []
    const onUnhandled = (reason: unknown): void => { seen.push(reason) }
    process.on('unhandledRejection', onUnhandled)
    try {
      // 真实时序：扩展在 workspace/follow 还没 open 完就发了 stream.close
      // → 泵带着已 abort 的 signal 首次调用 iterator.next()。
      let releaseOpen: () => void = () => {}
      const openGate = new Promise<void>((resolve) => { releaseOpen = resolve })
      const slowOpen = async (): Promise<AsyncIterable<unknown>> => {
        await openGate
        return {
          [Symbol.asyncIterator]: () => ({
            next: () => new Promise<IteratorResult<unknown>>((_resolve, reject) => {
              // 网关行为：abort 落地后异步拒绝 in-flight next()
              setTimeout(() => {
                reject(Object.assign(new Error('Remote invocation "workspace/follow" was aborted'), { code: 'gateway/cancelled' }))
              }, 5)
            }),
            return: () => Promise.resolve({ done: true, value: undefined }),
          }),
        }
      }
      const { server, url } = await startBridge({ openStream: slowOpen })
      try {
        const client = await connect(url)
        send(client.ws, { t: 'hello', token: TOKEN, caps: CAPS })
        await waitFor(() => client.frames.some((f) => f.t === 'hello.ok'))
        send(client.ws, { t: 'stream.open', id: 'wf-1', method: 'workspace/follow', args: { request: {} } })
        await new Promise((resolve) => { setTimeout(resolve, 20) })
        send(client.ws, { t: 'stream.close', id: 'wf-1' })
        releaseOpen()
        await new Promise((resolve) => { setTimeout(resolve, 60) })
        expect(seen).toEqual([])
        client.ws.close()
      } finally {
        await closeServer(server)
      }
    } finally {
      process.off('unhandledRejection', onUnhandled)
    }
  })
})
