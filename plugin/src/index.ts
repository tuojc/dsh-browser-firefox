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
import { ExtensionSessionRegistry, FollowedSessions, resolveInteractionOwnership, type DelegateReason } from './extension-sessions.ts'
import { asQuestionAnswerArgs, QuestionBridge } from './questions.ts'
import { ApprovalBridge, asApprovalDecisionArgs } from './approvals.ts'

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
}

export const Config: z<Config> = z.object({
  token: z.string(),
  toolTimeoutMs: z.number().step(1).min(1).default(DEFAULT_TOOL_TIMEOUT_MS),
  snapshotMaxChars: z.number().step(1).min(1).default(DEFAULT_SNAPSHOT_MAX_CHARS),
  maxInteractiveItems: z.number().step(1).min(1).default(DEFAULT_MAX_INTERACTIVE_ITEMS),
  sessionWorkspacePath: z.string().default(DEFAULT_SESSION_WORKSPACE_PATH),
  deferSessionCreate: z.boolean().default(DEFAULT_DEFER_SESSION_CREATE),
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
  }
  assertPositiveInteger('toolTimeoutMs', resolved.toolTimeoutMs)
  assertPositiveInteger('snapshotMaxChars', resolved.snapshotMaxChars)
  assertPositiveInteger('maxInteractiveItems', resolved.maxInteractiveItems)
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
  })
  const approvals = new ApprovalBridge({
    push: (frame) => { server.push(frame) },
  })
  const server = new BridgeServer({
    token: tokenRes.token,
    dispatchRpc: notingDispatchRpc,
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
    onConnectionLost: () => {
      questions.delegateAll()
      approvals.delegateAll()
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
  ctx.effect(() => {
    const disposeListener = ctx.on('user-questions/request', (request, next) => {
      const ownership = resolveInteractionOwnership({
        hasExtensionConnection: server.hasConnection(),
        clientSupports: server.clientSupportsQuestions(),
        sessionId: request.agent?.id,
        sources: ownershipSources,
        parentOf,
      })
      if (!ownership.owned) {
        logDelegation('user-questions', request.agent?.id, ownership.reason)
        return next()
      }
      return questions.ask(ownership.sessionId, request.questions, next, request.signal)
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
        hasExtensionConnection: server.hasConnection(),
        clientSupports: server.clientSupportsApprovals(),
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
  ctx.effect(() => ctx.on('webserver/authorize', (request) => {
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

  ctx.effect(() => {
    const disposers = registerBrowserTools(ctx, server, {
      toolTimeoutMs: resolved.toolTimeoutMs,
      snapshotMaxChars: resolved.snapshotMaxChars,
      maxInteractiveItems: resolved.maxInteractiveItems,
    })
    return () => { for (const dispose of disposers.values()) dispose() }
  }, 'bridge-browser: browser tools')

  // Optional system-prompt contribution: a one-line hint only — the model is
  // told to fetch snapshots on demand instead of hoarding page text.
  const systemPrompt = ctx.get('systemPrompt')
  if (systemPrompt !== undefined) {
    ctx.effect(() => systemPrompt.section({
      name: 'tool:bridge-browser',
      order: 107,
      text: 'A browser bridge may be connected. To read or operate the user\'s active browser page, call browser_snapshot '
        + '(text-only; numbered items are the click/type targets). For content that defies text (images, charts, captchas), '
        + 'call browser_screenshot: the image is returned to you directly. Never assume page content you have not snapshot.',
    }), 'bridge-browser: system prompt section')
  }

  ctx.logger.info(
    tokenRes.generated
      ? `browser bridge: new token generated and persisted at ${tokenRes.file} (chmod 0600); connect the extension and paste it in its settings`
      : `browser bridge: using token from ${tokenRes.file}`,
  )
  ctx.logger.info(`browser bridge: listening on ${BRIDGE_PATH}`)
}
