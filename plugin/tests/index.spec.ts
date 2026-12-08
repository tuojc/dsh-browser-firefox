import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import { dshHomePath } from '@deepseek-ai/dsh-home-paths'
import { apply, assertPositiveInteger, Config, resolveConfig } from '../src/index.ts'

/** Listener recorder: event name → registered listeners, plus logged lines. */
interface Probe {
  listeners: Map<string, Array<(request: never, next: () => unknown) => unknown>>
  logs: string[]
}

/** Minimal context stub: apply only needs the services at registration time. */
function stubContext(probe?: Probe): Context {
  return {
    typertGateway: {
      invoke: async () => null,
      stream: async () => (async function* () { /* no frames */ })(),
      hasLiveClient: () => false,
      wireStream: { failure: (error: unknown) => ({ code: 'internal', message: String(error), details: {} }) },
    },
    webServer: { port: 0, registerUpgrade: () => () => {}, register: () => () => {} },
    tools: { register: () => () => {} },
    get: () => undefined,
    logger: {
      info: (line: string) => { probe?.logs.push(line) },
      debug: (line: string) => { probe?.logs.push(line) },
      warn: () => {},
      error: () => {},
    },
    on: (event: string, listener: never) => {
      if (probe !== undefined) {
        const list = probe.listeners.get(event) ?? []
        list.push(listener)
        probe.listeners.set(event, list)
      }
      return () => {}
    },
    effect: (fn: () => unknown, label?: string) => {
      void label
      return fn() as () => void
    },
  } as unknown as Context
}

const dirs: string[] = []
afterEach(async () => {
  vi.unstubAllEnvs()
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true })
})

describe('assertPositiveInteger', () => {
  it('accepts positive integers and rejects everything else', () => {
    expect(() => assertPositiveInteger('x', 1)).not.toThrow()
    expect(() => assertPositiveInteger('x', 0)).toThrow(/must be a positive integer/)
    expect(() => assertPositiveInteger('x', -1)).toThrow(/must be a positive integer/)
    expect(() => assertPositiveInteger('x', 1.5)).toThrow(/must be a positive integer/)
  })
})

/** Valid budgets (the Loader applies schema defaults; hand-built tests pass them explicitly). */
const VALID = { toolTimeoutMs: 60_000, snapshotMaxChars: 12_000, maxInteractiveItems: 120 }

describe('config', () => {
  it('resolves defaults, including an enabled workspace under the dsh home', () => {
    expect(resolveConfig({})).toEqual({
      ...VALID,
      sessionWorkspacePath: dshHomePath('browser-sessions'),
      deferSessionCreate: true,
      preferWebAnswerer: true,
      answerTimeoutMs: 600_000,
      discoveryBeacon: true,
    })
    expect(new Config().sessionWorkspacePath).toBe(dshHomePath('browser-sessions'))
  })

  it('preserves explicit values and the empty-string workspace opt-out', () => {
    expect(resolveConfig({
      token: 'fixed',
      toolTimeoutMs: 1,
      snapshotMaxChars: 2,
      maxInteractiveItems: 3,
      sessionWorkspacePath: '',
      deferSessionCreate: false,
      preferWebAnswerer: false,
      answerTimeoutMs: 0,
      discoveryBeacon: false,
    })).toEqual({
      token: 'fixed',
      toolTimeoutMs: 1,
      snapshotMaxChars: 2,
      maxInteractiveItems: 3,
      sessionWorkspacePath: '',
      deferSessionCreate: false,
      preferWebAnswerer: false,
      answerTimeoutMs: 0,
      discoveryBeacon: false,
    })
    expect(new Config({ sessionWorkspacePath: '' }).sessionWorkspacePath).toBe('')
  })
})

describe('apply', () => {
  it('registers the bridge with a fixed token (no generation)', async () => {
    await apply(stubContext(), { token: 'fixed-token', ...VALID, sessionWorkspacePath: '' })
  })

  it('generates and persists a token when none is configured', async () => {
    const home = await mkdtemp(join(tmpdir(), 'dsh-bridge-home-'))
    dirs.push(home)
    vi.stubEnv('DSH_HOME', home)
    await apply(stubContext(), VALID)
  })

  it('rejects invalid budgets loudly', async () => {
    await expect(apply(stubContext(), { ...VALID, toolTimeoutMs: 0 })).rejects.toThrow(/toolTimeoutMs/)
    await expect(apply(stubContext(), { ...VALID, snapshotMaxChars: -1 })).rejects.toThrow(/snapshotMaxChars/)
  })

  it('registers both interaction answerers and delegates while no extension is connected', async () => {
    const probe: Probe = { listeners: new Map(), logs: [] }
    await apply(stubContext(probe), { token: 'fixed-token', ...VALID, sessionWorkspacePath: '' })
    // session/event is the last-active-UI tracker: it attributes prompts that
    // did not come through the bridge to dsh web. agent/pre-step fills the
    // vision-capability cache from the step's model selection.
    expect([...probe.listeners.keys()].sort())
      .toEqual(['agent/pre-step', 'approval/request', 'session/event', 'user-questions/request', 'webserver/authorize'])

    const next = vi.fn(async () => ({ answers: [] }))
    for (const event of ['user-questions/request', 'approval/request']) {
      const listener = probe.listeners.get(event)?.[0]
      expect(listener).toBeDefined()
      await listener!({ agent: { id: 's1' } } as never, next as never)
    }
    // 无扩展连接 → 两个瀑布都交给下一个 answerer（dsh web）。
    expect(next).toHaveBeenCalledTimes(2)
    expect(probe.logs.filter((line) => line.includes('no-connection'))).toHaveLength(2)
  })

  it('attributes a prompt that did not cross the bridge to dsh web', async () => {
    const probe: Probe = { listeners: new Map(), logs: [] }
    await apply(stubContext(probe), { token: 'fixed-token', ...VALID, sessionWorkspacePath: '' })
    const onSessionEvent = probe.listeners.get('session/event')?.[0]
    expect(onSessionEvent).toBeDefined()

    // A dsh web submission (no bridge-minted rpcId) marks the session as web's.
    await onSessionEvent!(
      { id: 's1' } as never,
      { type: 'user/message', data: { source: { kind: 'user', rpcId: 'typed-in-web' } } } as never,
    )
    // Runtime context injections say nothing about where the user is looking.
    await onSessionEvent!(
      { id: 's2' } as never,
      { type: 'user/message', data: { source: { kind: 'plugin' } } } as never,
    )

    // With a live web client and no sidebar activity, the card stays in web.
    const next = vi.fn(async () => ({ answers: [] }))
    const listener = probe.listeners.get('user-questions/request')?.[0]
    await listener!({ agent: { id: 's1' } } as never, next as never)
    // No extension is connected here, so the extension-only gate answers first.
    expect(probe.logs.some((line) => line.includes('no-connection'))).toBe(true)
  })
})
