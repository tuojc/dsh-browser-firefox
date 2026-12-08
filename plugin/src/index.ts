/**
 * `@deepseek-ai/dsh-bridge-browser`: token-authenticated WebSocket bridge for
 * the browser extension plus the `browser_*` tool set.
 *
 * The bridge mounts its own upgrade route (`/ext/bridge`) on the host
 * webserver, OUTSIDE the /api trust fence — so it brings its own bearer-token
 * authentication (first frame `hello` within HELLO_TIMEOUT_MS). The wire
 * protocol IS the alpha Typert Remote dialect: unary `rpc` frames carry
 * slash-joined endpoints and native args objects straight into
 * `ctx.typertGateway.invoke`, and `stream.open` frames open
 * `ctx.typertGateway.stream` subscriptions whose native follow frames flow
 * back unmodified. Tools execute by dispatching `tool.call` frames to the
 * connected extension, which performs the action in the user's active tab;
 * `browser_screenshot` returns a native image block (the host attachment
 * store owns the bytes), so the model sees the page directly.
 *
 * For sessions the extension has created or prompted, the plugin also claims
 * the host `user-questions/request` waterfall (prepended listener) and pushes
 * `question.requested` to the extension, so the user answers
 * ask_user_question in the sidebar instead of the dsh web UI. Every other
 * session delegates to `next()`.
 *
 * Opt-in by design: nothing is registered unless this plugin appears in the
 * composition. No dsh core code is touched.
 *
 * @module @deepseek-ai/dsh-bridge-browser
 */

import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type {} from '@deepseek-ai/dsh-tools'
import type {} from '@deepseek-ai/dsh-api-gateway/types'
import type {} from '@deepseek-ai/dsh-user-questions/types'
import type { ApprovalRequestEvent } from '@deepseek-ai/dsh-user-approval/types'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { WebRoute, WebUpgradeRoute } from '@deepseek-ai/dsh-host-webserver'
import { readFileSync } from 'node:fs'
import { dshHomePath } from '@deepseek-ai/dsh-home-paths'
import { BridgeServer } from './server.ts'
import { registerBrowserTools } from './tools.ts'
import { BRIDGE_CONFIG_PATH, BRIDGE_PATH, type RemoteWireResult } from './protocol.ts'
import { withSessionDeferral } from './session-deferral.ts'
import { withSessionWorkspace, type RpcDispatch } from './session-workspace.ts'
import { resolveToken } from './token.ts'
import { createGatewayPeer } from './gateway-peer.ts'
import { stageBridgeFile, type HostFileUploads } from './file-stage.ts'
import { BrowserPermissionPrompt, PERMISSION_REPLACEMENT, PERMISSION_SECTION_NAME } from './permission-prompt.ts'
import { VisionGuidance, type LlmModelInfoReader } from './vision-guidance.ts'
import { ExtensionSessionRegistry, FollowedSessions, SessionActivity, resolveInteractionOwnership, type DelegateReason } from './extension-sessions.ts'
import { asQuestionAnswerArgs, QuestionBridge } from './questions.ts'
import { ApprovalBridge, asApprovalDecisionArgs } from './approvals.ts'
import { startDiscoveryBeacon } from './discovery-beacon.ts'

/** Cordis plugin name used by loader diagnostics. */
export const name = 'bridge-browser'

/** Services required by this plugin. */
export const inject = ['webServer', 'typertGateway', 'tools']

/** Default per-tool-call budget (ms). */
const DEFAULT_TOOL_TIMEOUT_MS = 60_000

/** Default rendered-snapshot character budget (protects model context). */
const DEFAULT_SNAPSHOT_MAX_CHARS = 12_000

/** Default cap on interactive inventory items per snapshot. */
const DEFAULT_MAX_INTERACTIVE_ITEMS = 120

/** Default directory backing the browser extension's session group. */
const DEFAULT_SESSION_WORKSPACE_PATH = dshHomePath('browser-sessions')

/** Default: sessions materialize only on the first message (open-and-close leaves no trace). */
const DEFAULT_DEFER_SESSION_CREATE = true

/**
 * Default: a live dsh web client owns host interactions. The bridge claims a
 * waterfall only when nothing else can answer it — otherwise the user would
 * answer in the sidebar while the conversation they are watching stays silent.
 */
const DEFAULT_PREFER_WEB_ANSWERER = true

/**
 * Default budget for one pushed card (ms). An unanswered card would otherwise
 * hold the agent turn open forever, because a connected-but-unattended bridge
 * looks exactly like a user who is thinking.
 */
const DEFAULT_ANSWER_TIMEOUT_MS = 10 * 60_000

/** Plugin config: deployment-varying tunables only; the wire contract stays fixed. */
export interface Config {
  /** Fixed bearer token. When absent, a token is generated on first boot and persisted under the dsh home (0600). */
  token?: string
  /** Per-tool-call timeout in ms. Defaults to 60000. */
  toolTimeoutMs?: number
  /** Upper bound on one snapshot's rendered characters. Defaults to 12000. */
  snapshotMaxChars?: number
  /** Upper bound on interactive inventory items per snapshot. Defaults to 60. */
  maxInteractiveItems?: number
  /** Dedicated workspace path for extension-created sessions. Empty disables grouping. */
  sessionWorkspacePath?: string
  /** Defer real session creation until the first prompt. Defaults to true. */
  deferSessionCreate?: boolean
  /** Prefer the dsh web client as the interaction answerer. Defaults to true. */
  preferWebAnswerer?: boolean
  /** How long one pushed question/approval may wait for an answer before it settles; 0 disables. Defaults to 600000. */
  answerTimeoutMs?: number
  /** Bind a fixed-port discovery beacon so an ephemeral-port host is still findable. Defaults to true. */
  discoveryBeacon?: boolean
}

export const Config: z<Config> = z.object({
  token: z.string(),
  toolTimeoutMs: z.number().step(1).min(1).default(DEFAULT_TOOL_TIMEOUT_MS),
  snapshotMaxChars: z.number().step(1).min(1).default(DEFAULT_SNAPSHOT_MAX_CHARS),
  maxInteractiveItems: z.number().step(1).min(1).default(DEFAULT_MAX_INTERACTIVE_ITEMS),
  sessionWorkspacePath: z.string().default(DEFAULT_SESSION_WORKSPACE_PATH),
  deferSessionCreate: z.boolean().default(DEFAULT_DEFER_SESSION_CREATE),
  preferWebAnswerer: z.boolean().default(DEFAULT_PREFER_WEB_ANSWERER),
  answerTimeoutMs: z.number().step(1).min(0).default(DEFAULT_ANSWER_TIMEOUT_MS),
  discoveryBeacon: z.boolean().default(true),
})

/** The shape after schemastery applies its defaults to every field. */
type ResolvedConfig = Required<Omit<Config, 'token'>> & Pick<Config, 'token'>

/** Configured budgets must be positive integers. Exported for validation tests. */
export function assertPositiveInteger(name: string, value: number): void {
  if (!Number.isInteger(value) || value < 1) {
    throw new Error(`bridge-browser: ${name} must be a positive integer`)
  }
}

/** Extract the session id from an rpc args/result object, when present. */
function sessionIdOf(value: unknown): string | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined
  const sessionId = (value as Record<string, unknown>).sessionId
  return typeof sessionId === 'string' && sessionId.length > 0 ? sessionId : undefined
}

/**
 * Extract the client-minted prompt identity from an rpc args/result object.
 * The host echoes it onto the durable `user/message` as `source.rpcId`, which
 * is how this plugin later tells a sidebar prompt from a dsh web one.
 */
function requestIdOf(value: unknown): string | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined
  const requestId = (value as Record<string, unknown>).requestId
  return typeof requestId === 'string' && requestId.length > 0 ? requestId : undefined
}

/**
 * Human-readable approval reason: the asker's localized text when present
 * (zh first, then en), otherwise the raw reason string.
 *
 * @param request - pending host approval request.
 * @returns display text, or undefined when the asker supplied none.
 */
function approvalReasonText(request: ApprovalRequestEvent): string | undefined {
  const display = request.displayReason
  if (display !== undefined) {
    const localized = display.zh ?? display['zh-Hans'] ?? display.en
    if (typeof localized === 'string' && localized.length > 0) return localized
  }
  return typeof request.reason === 'string' && request.reason.length > 0 ? request.reason : undefined
}

/**
 * Apply defaults and direct-call validation at the plugin boundary.
 * @param config - Loader-resolved or directly supplied plugin configuration.
 * @returns a complete configuration ready for runtime use.
 */
export function resolveConfig(config: Config): ResolvedConfig {
  const resolved: ResolvedConfig = {
    ...(config.token === undefined ? {} : { token: config.token }),
    toolTimeoutMs: config.toolTimeoutMs ?? DEFAULT_TOOL_TIMEOUT_MS,
    snapshotMaxChars: config.snapshotMaxChars ?? DEFAULT_SNAPSHOT_MAX_CHARS,
    maxInteractiveItems: config.maxInteractiveItems ?? DEFAULT_MAX_INTERACTIVE_ITEMS,
    sessionWorkspacePath: config.sessionWorkspacePath ?? DEFAULT_SESSION_WORKSPACE_PATH,
    deferSessionCreate: config.deferSessionCreate ?? DEFAULT_DEFER_SESSION_CREATE,
    preferWebAnswerer: config.preferWebAnswerer ?? DEFAULT_PREFER_WEB_ANSWERER,
    answerTimeoutMs: config.answerTimeoutMs ?? DEFAULT_ANSWER_TIMEOUT_MS,
    discoveryBeacon: config.discoveryBeacon ?? true,
  }
  assertPositiveInteger('toolTimeoutMs', resolved.toolTimeoutMs)
  assertPositiveInteger('snapshotMaxChars', resolved.snapshotMaxChars)
  assertPositiveInteger('maxInteractiveItems', resolved.maxInteractiveItems)
  if (!Number.isInteger(resolved.answerTimeoutMs) || resolved.answerTimeoutMs < 0) {
    throw new Error('bridge-browser: answerTimeoutMs must be a non-negative integer')
  }
  return resolved
}

/**
 * Mount the bridge: resolve the token, register the upgrade route, the tool
 * set, and an optional system-prompt section, all effect-scoped for HMR.
 *
 * @param ctx - Cordis context.
 * @param config - plugin config (schema defaults applied).
 */
export async function apply(ctx: Context, config: Config): Promise<void> {
  const resolved = resolveConfig(config)

  const tokenRes = await resolveToken(resolved.token)
  // dsh 0.2.1 made the Gateway Peer mandatory; the bridge's token-authenticated
  // carrier speaks as the host owner and aborts the peer when this fiber dies.
  const peer = createGatewayPeer(ctx)
  // Base dispatch: split the slash-joined endpoint and invoke the Remote
  // method; Remote failures are folded into the wire result (never thrown
  // across the bridge), everything else is an internal failure.
  const invoke: RpcDispatch = async (method, args, signal) => {
    const slash = method.indexOf('/')
    const namespace = slash === -1 ? method : method.slice(0, slash)
    const remoteMethod = slash === -1 ? '' : method.slice(slash + 1)
    try {
      const value = await ctx.typertGateway.invoke({ namespace, method: remoteMethod, args, signal, peer })
      return { ok: true, value }
    } catch (error: unknown) {
      const failure = ctx.typertGateway.wireStream.failure(error)
      const result: RemoteWireResult = { ok: false, error: failure }
      return result
    }
  }
  // Workspace grouping intercepts session/create; session deferral wraps the
  // result so materialization at first prompt still flows through grouping.
  const dispatchRpc = withSessionDeferral(
    withSessionWorkspace(
      invoke,
      resolved.sessionWorkspacePath,
      message => { ctx.logger.warn(message) },
    ),
    resolved.deferSessionCreate,
  )
  // Ownership tracking for the interaction waterfalls (ask_user_question and
  // host approvals). A session becomes extension-owned when a create/prompt is
  // DISPATCHED over the bridge (noted optimistically so a question asked
  // during the very first turn still finds an owner) and is released again
  // when the dispatch fails hard — a failed prompt against a desktop session
  // must not steal its cards away from the native answerer.
  const extensionSessions = new ExtensionSessionRegistry()
  const followedSessions = new FollowedSessions()
  const ownershipSources = { driven: extensionSessions, followed: followedSessions }
  // Which UI spoke last, per session. The routing rule for pushed cards: the
  // card follows the UI the user is actually driving (see SessionActivity).
  const activity = new SessionActivity()
  // A session that left the store can no longer ask, so it must stop counting
  // as extension-owned; the lookup stays lazy for the same reason as parentOf.
  extensionSessions.watchStore((sessionId) => ctx.get('sessions')?.get(sessionId as SessionId) !== undefined)
  // Subagent child sessions inherit their parent's ownership: a question asked
  // by a delegated agent belongs in the conversation the user is watching.
  // The Session store is read lazily on every hop: capturing it once at mount
  // would silently disable inheritance whenever it is registered after this
  // plugin (or recreated by an HMR reload).
  const parentOf = (sessionId: string): string | undefined => {
    const sessions = ctx.get('sessions')
    return sessions?.get(sessionId as SessionId)?.header.parentSession
  }
  const notingDispatchRpc: RpcDispatch = async (method, args, signal) => {
    const tracksOwnership = method === 'session/create' || method === 'session/prompt'
    const dispatched = tracksOwnership ? sessionIdOf(args.request) : undefined
    if (dispatched !== undefined) extensionSessions.note(dispatched)
    // A prompt through the bridge means the SIDEBAR is the UI being driven, so
    // the session's cards belong there until another UI speaks. The requestId is
    // recorded too: the durable user/message echoes it, which lets the
    // session/event listener below attribute later messages back to this path.
    if (method === 'session/prompt') activity.noteSidebarPrompt(dispatched, requestIdOf(args.request))
    const result = await dispatchRpc(method, args, signal)
    if (!result.ok) {
      // Only a lookup failure disproves the optimistic note (the session does
      // not exist); transient failures keep the session extension-owned.
      const code = result.error.code
      if (dispatched !== undefined && (code.includes('not-found') || code.includes('session-invalid'))) {
        extensionSessions.forget(dispatched)
      }
      return result
    }
    if (tracksOwnership) extensionSessions.note(sessionIdOf(result.value))
    return result
  }
  // Plugin version for the hello.ok handshake (extension flags a mismatch in
  // the sidebar). src/ and lib/ layouts both resolve to the same package.json.
  let pluginVersion: string | undefined
  try {
    const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version?: unknown }
    pluginVersion = typeof pkg.version === 'string' ? pkg.version : undefined
  } catch {
    pluginVersion = undefined
  }

  const questions = new QuestionBridge({
    // Late-bound through the closure: server is constructed right below.
    push: (frame) => { server.push(frame) },
    // A timed ask must hold the host's foreground wait while the sidebar owns
    // the card, or the host's own countdown withdraws it mid-typing. The claim
    // is a `userQuestions/attachWait` stream that lives exactly as long as the
    // card; the frames it yields are irrelevant, holding it is the point.
    attachWait: (agentId, callId, signal) => {
      let released = false
      const pump = (async () => {
        const stream = await ctx.typertGateway.stream({
          namespace: 'userQuestions',
          method: 'attachWait',
          args: { agentId, callId },
          signal,
          peer,
        })
        for await (const _frame of stream) {
          // Frames only carry the remaining duration; holding the stream open
          // is what pauses the host countdown.
          if (signal.aborted) break
        }
      })()
      // An escaping rejection would reach the host's fail-loud handler; the
      // claim is best-effort, so absorb it here.
      void pump.catch(() => undefined)
      return () => {
        if (released) return
        released = true
        void pump.catch(() => undefined)
      }
    },
    answerTimeoutMs: resolved.answerTimeoutMs,
  })
  const approvals = new ApprovalBridge({
    push: (frame) => { server.push(frame) },
    answerTimeoutMs: resolved.answerTimeoutMs,
  })
  const permissionPrompt = new BrowserPermissionPrompt()
  type PermissionPromptScope = {
    systemPrompt: {
      section(section: {
        name: string
        order: number
        text: () => string
        replacement: string
      }): () => void
    }
    effect(fn: () => () => void, label: string): void
  }
  const registerPermissionSection = (scope: PermissionPromptScope): void => {
    scope.effect(() => scope.systemPrompt.section({
      name: PERMISSION_SECTION_NAME,
      order: 150,
      text: () => permissionPrompt.text(),
      replacement: PERMISSION_REPLACEMENT,
    }), 'browser: permission prompt')
  }
  const inject = (ctx as unknown as {
    inject?: (deps: readonly string[], callback: (scope: PermissionPromptScope) => void) => void
  }).inject
  if (typeof inject === 'function') {
    inject.call(ctx, ['systemPrompt'], registerPermissionSection)
  } else {
    const systemPrompt = (ctx as unknown as {
      get?: (name: string) => PermissionPromptScope['systemPrompt'] | undefined
    }).get?.('systemPrompt')
    if (systemPrompt !== undefined) registerPermissionSection({ systemPrompt, effect: ctx.effect })
  }
  const server = new BridgeServer({
    token: tokenRes.token,
    dispatchRpc: notingDispatchRpc,
    // The panel-presence frame is a protocol addition; a peer that predates it
    // would close the socket on an unknown frame type.
    panelPresence: true,
    openStream: (method, args, signal) => {
      const slash = method.indexOf('/')
      const namespace = slash === -1 ? method : method.slice(0, slash)
      const remoteMethod = slash === -1 ? '' : method.slice(slash + 1)
      return ctx.typertGateway.stream({ namespace, method: remoteMethod, args, signal, peer })
    },
    answerQuestion: (args) => {
      const parsed = asQuestionAnswerArgs(args)
      return parsed === undefined
        ? { accepted: false, reason: 'bad-answer' }
        : questions.answer(parsed)
    },
    answerApproval: (args) => {
      const parsed = asApprovalDecisionArgs(args)
      return parsed === undefined
        ? { accepted: false, reason: 'bad-decision' }
        : approvals.decide(parsed)
    },
    stageFile: async (args, signal) => {
      const request = args.request
      const sessionId = typeof request === 'object' && request !== null && !Array.isArray(request)
        ? (request as Record<string, unknown>).sessionId
        : undefined
      if (typeof sessionId === 'string' && sessionId !== '') {
        // A session opened but never prompted is provisional; file uploads need
        // the real Agent before the receipt can be minted.
        const materialized = await dispatchRpc.materialize(sessionId, signal)
        if (!materialized.ok) throw new Error(materialized.error.message)
      }
      const uploads = (ctx as unknown as { get(name: string): HostFileUploads | undefined }).get('fileUploads')
      return stageBridgeFile(args, signal, uploads)
    },
    setPermission: (level) => permissionPrompt.set(level),
    onConnectionLost: () => {
      questions.delegateAll()
      approvals.delegateAll()
    },
    onConnectionReplaced: () => {
      // Keep pending cards alive across a transient reconnect: re-push them to
      // the newly promoted panel instead of stranding the host turn.
      questions.replay()
      approvals.replay()
    },
    onFollowChanged: (sessionId, open) => {
      if (open) followedSessions.open(sessionId)
      else followedSessions.close(sessionId)
    },
    version: pluginVersion,
    onVersionMismatch: (clientVersion) => {
      ctx.logger.warn(`browser extension version ${clientVersion} != plugin version ${pluginVersion ?? '?'}; both components must be updated together`)
    },
    toolTimeoutMs: resolved.toolTimeoutMs,
    caps: {
      snapshotMaxChars: resolved.snapshotMaxChars,
      maxInteractiveItems: resolved.maxInteractiveItems,
      panelPresence: true,
    },
  })

  // Sidebar ask_user_question: claim the waterfall only for sessions the
  // extension owns (driven over the bridge, currently followed, or a subagent
  // child of an owned session) while a question-capable extension is
  // connected; everything else keeps the native answerer chain (dsh web).
  // Prepended so the claim runs before the Remote event forwarding listener
  // in dsh-api-remotes. Delegations are logged with the failing gate so an
  // "invisible card" report is diagnosable from the host log.
  // 委托日志：只有「扩展在线但不支持该卡片」是用户可操作的（扩展版本旧），
  // 其余（无连接、会话不归属）在 dsh web 会话里每次都发生，压到 debug 免得刷屏。
  const logDelegation = (kind: 'user-questions' | 'approval', sessionId: string | undefined, reason: DelegateReason): void => {
    const line = `browser bridge: delegated ${kind} for session ${sessionId ?? '<unknown>'} (${reason})`
    if (reason === 'unsupported-client') ctx.logger.info(line)
    else ctx.logger.debug(line)
  }

  // Observe the other UI's prompts. A prompt typed in dsh web never crosses the
  // bridge, so it surfaces only as a durable `user/message`; anything whose
  // source.rpcId was NOT minted by the bridge came from another UI. That makes
  // "who spoke last" observable without any host focus signal.
  ctx.effect(() => ctx.on('session/event', (session, event) => {
    if (event.type !== 'user/message') return
    const source = (event.data as { source?: { kind?: string; rpcId?: unknown } }).source
    // Only a real user submission counts; runtime context injections
    // (`plugin`/`developer` sources) say nothing about where the user is looking.
    if (source?.kind !== 'user') return
    if (activity.isSidebarRequest(typeof source.rpcId === 'string' ? source.rpcId : undefined)) return
    activity.noteWebPrompt(session.id)
  }, { global: true }), 'bridge-browser: track last-active UI')

  ctx.effect(() => {
    const disposeListener = ctx.on('user-questions/request', (request, next) => {
      const ownership = resolveInteractionOwnership({
        webAnswersInteractions: resolved.preferWebAnswerer && ctx.typertGateway.hasLiveClient(),
        hasExtensionConnection: server.hasConnection(),
        clientSupports: server.clientSupportsQuestions(),
        uiAttached: server.uiAttached(),
        activeSource: activity.sourceOf(request.agent?.id),
        sessionId: request.agent?.id,
        sources: ownershipSources,
        parentOf,
      })
      if (!ownership.owned) {
        logDelegation('user-questions', request.agent?.id, ownership.reason)
        return next()
      }
      return questions.ask(
        ownership.sessionId,
        request.questions,
        next,
        request.signal,
        {
          agentId: request.agent?.id,
          ...(request.wait === undefined ? {} : { wait: request.wait }),
        },
      )
    }, { prepend: true })
    return () => {
      disposeListener()
      questions.dispose()
    }
  }, 'bridge-browser: user-questions answerer')

  // Host approvals (a hooked tool call / permission ask): same ownership rule,
  // same sidebar surface, so the user is not sent to dsh web for a decision.
  ctx.effect(() => {
    const disposeListener = ctx.on('approval/request', (request, next) => {
      const ownership = resolveInteractionOwnership({
        webAnswersInteractions: resolved.preferWebAnswerer && ctx.typertGateway.hasLiveClient(),
        hasExtensionConnection: server.hasConnection(),
        clientSupports: server.clientSupportsApprovals(),
        uiAttached: server.uiAttached(),
        activeSource: activity.sourceOf(request.agent?.id),
        sessionId: request.agent?.id,
        sources: ownershipSources,
        parentOf,
      })
      if (!ownership.owned) {
        logDelegation('approval', request.agent?.id, ownership.reason)
        return next()
      }
      const reason = approvalReasonText(request)
      return approvals.ask(
        ownership.sessionId,
        {
          toolName: request.toolName,
          ...(typeof request.callId === 'string' ? { callId: request.callId } : {}),
          ...(reason === undefined ? {} : { reason }),
        },
        next,
        request.signal,
      )
    }, { prepend: true })
    return () => {
      disposeListener()
      approvals.dispose()
    }
  }, 'bridge-browser: approval answerer')

  // dsh 0.2.2 made every WebServer route authenticated by default, and the
  // connection fence also rejects browser-extension origins on anonymous
  // routes. The bridge is its own carrier: it authenticates with the bearer
  // token inside `hello`, so its two paths must bypass the web app's route/auth
  // fence and stay reachable from a `moz-extension://` origin. The allow is
  // scoped to exactly these paths; every other route keeps the host policy.
  ctx.effect(() => ctx.on('webserver/authorize', (request, policy) => {
    // Never override an explicit deny from another listener: our allow is
    // scoped to the bridge's own paths, not a blanket override.
    if (policy === 'deny') return undefined
    const path = request.url.pathname
    return path === BRIDGE_PATH || path === BRIDGE_CONFIG_PATH
      ? { kind: 'allow' as const }
      : undefined
  }, { prepend: true, global: true }), 'bridge-browser: authorize bridge routes')

  const route: WebUpgradeRoute = {
    path: BRIDGE_PATH,
    auth: 'anonymous',
    handler: (req, socket, head) => { server.handleUpgrade(req, socket, head) },
  }
  ctx.effect(() => ctx.webServer.registerUpgrade(route), 'bridge-browser: /ext/bridge upgrade route')
  // 异步 disposer：HMR/卸载时先等桥完全关闭（socket/泵/acceptor 静默）再继续。
  ctx.effect(() => () => server.close(), 'bridge-browser: bridge server')

  // Zero-config discovery endpoint: the extension fetches this to learn the
  // bridge WebSocket URL without any manual configuration. The URL carries no
  // secret; the WS itself authenticates (loopback chrome-extension origins
  // skip the token; Firefox clients and non-loopback remotes must present it).
  const configRoute: WebRoute = {
    kind: 'exact',
    path: BRIDGE_CONFIG_PATH,
    auth: 'anonymous',
    handler: (req, res) => {
      // CORS: browser extensions fetch this from their own origin during
      // bridge auto-detection. Firefox enforces CORS on extension fetches
      // (Chrome with host_permissions does not) — without ACAO the discovery
      // response is unreadable and the extension never learns the WS URL.
      const cors = { 'access-control-allow-origin': '*' }
      if (req.method === 'OPTIONS') {
        res.writeHead(204, { ...cors, 'access-control-allow-methods': 'GET, OPTIONS' })
        res.end()
        return
      }
      res.writeHead(200, { 'content-type': 'application/json', ...cors })
      res.end(JSON.stringify({ wsUrl: `ws://127.0.0.1:${ctx.webServer.port}${BRIDGE_PATH}` }))
    },
  }
  ctx.effect(() => ctx.webServer.register(configRoute), 'bridge-browser: /ext/bridge-config route')

  // Discovery beacon: a Desktop host on an ephemeral port still advertises a
  // stable address (borrowed from natgurlain/dsh-browser-agent, MIT).
  if (resolved.discoveryBeacon) {
    ctx.effect(async () => {
      const beacon = await startDiscoveryBeacon(
        () => ctx.webServer.port,
        undefined,
        message => { ctx.logger.warn(message) },
      )
      if (beacon === undefined) return () => {}
      ctx.logger.info(`browser bridge: discovery beacon listening on ${beacon.port}`)
      return () => { void beacon.close() }
    }, 'bridge-browser: discovery beacon')
  }

  ctx.effect(() => {
    const disposers = registerBrowserTools(ctx, server, {
      toolTimeoutMs: resolved.toolTimeoutMs,
      snapshotMaxChars: resolved.snapshotMaxChars,
      maxInteractiveItems: resolved.maxInteractiveItems,
    })
    return () => { for (const dispose of disposers.values()) dispose() }
  }, 'bridge-browser: browser tools')

  // Optional system-prompt contribution. The wording depends on whether the
  // selected route can read images: telling a vision route that screenshots
  // are a last resort taught models to stay on text even when one capture was
  // the obvious answer. The capability is resolved from the host's model
  // catalog and cached, so the section never blocks a step on it.
  const vision = new VisionGuidance()
  ctx.effect(() => ctx.on('agent/pre-step', (payload, next) => {
    const selection = payload.modelSelection as { provider?: unknown; model?: unknown } | undefined
    const provider = typeof selection?.provider === 'string' ? selection.provider : undefined
    const model = typeof selection?.model === 'string' ? selection.model : undefined
    vision.observe(
      payload.agent?.id,
      provider,
      model,
      ctx.get('llm') as LlmModelInfoReader | undefined,
      payload.signal,
    )
    // Pure observer: the probe is fire-and-forget and never delays the step.
    return next()
  }, { global: true }), 'bridge-browser: probe model vision capability')

  const systemPrompt = ctx.get('systemPrompt')
  if (systemPrompt !== undefined) {
    ctx.effect(() => systemPrompt.section({
      name: 'tool:bridge-browser',
      order: 107,
      text: (assemble) => vision.text(assemble.session?.id),
    }), 'bridge-browser: system prompt section')
  }

  ctx.logger.info(
    tokenRes.generated
      ? `browser bridge: new token generated and persisted at ${tokenRes.file} (chmod 0600); connect the extension and paste it in its settings`
      : `browser bridge: using token from ${tokenRes.file}`,
  )
  ctx.logger.info(`browser bridge: listening on ${BRIDGE_PATH}`)
}
