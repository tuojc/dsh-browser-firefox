/**
 * Wire contract between the dsh bridge plugin and the browser extension.
 *
 * Zero-dependency module (pure types, constants, and a parser): both the
 * plugin (node) and the Firefox extension (browser bundle) import this file,
 * so the frame shapes can never drift between the two halves.
 *
 * Frames are one JSON object per WebSocket message, discriminated by `t`.
 * Correlation ids (`id`) are minted by the requestor and echoed by the
 * responder; they are opaque strings, never parsed.
 *
 * The RPC/stream vocabulary is the alpha Typert Remote dialect verbatim:
 * methods are slash-joined endpoints (`session/create`), `args` is the Remote
 * descriptor's native args object (`{ request: {...} }`, `{ _request: {} }`),
 * and stream frames carry the native Session/Workspace follow frames
 * unmodified.
 *
 * @module
 */

/** WebSocket pathname the bridge plugin registers on the host webserver. */
export const BRIDGE_PATH = '/ext/bridge'

/** Zero-config discovery endpoint: returns `{ wsUrl }` for the extension. */
export const BRIDGE_CONFIG_PATH = '/ext/bridge-config'

/**
 * Fixed discovery beacons. A dsh Desktop host may bind its real webserver on
 * an ephemeral port (`--port 0`); the bridge binds the first free port in this
 * range and answers {@link BRIDGE_CONFIG_PATH} with the real ws URL. This
 * borrows the approach used by `natgurlain/dsh-browser-agent` (MIT).
 *
 * The extension already lists 43189 as a legacy probe; 43190–43198 extend it.
 */
export const BEACON_PORTS = [43189, 43190, 43191, 43192, 43193, 43194, 43195, 43196, 43197, 43198] as const

/** Payload the config endpoint (real bridge and discovery beacon) returns. */
export interface BridgeConfigPayload {
  wsUrl: string
}

/** Parse one bridge-config response body. */
export function parseBridgeConfigPayload(value: unknown): BridgeConfigPayload | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined
  const wsUrl = (value as { wsUrl?: unknown }).wsUrl
  return typeof wsUrl === 'string' && wsUrl.length > 0 ? { wsUrl } : undefined
}

/** Seconds a fresh socket may take to present `hello` before it is closed. */
export const HELLO_TIMEOUT_MS = 5_000

/**
 * Wire-protocol generation. Bumped only for a change an older peer cannot
 * ignore safely: a client that does not understand a new frame type fails to
 * parse it, and the bridge closes the socket as `unparseable frame`.
 *
 * - 1: 0.4.x/0.5.x — hello/rpc/stream/tool/question/approval frames.
 * - 2: 0.5.2 — adds the `ui.attached` client frame (panel presence).
 *
 * Both ends stay on one generation: the plugin ignores the frame from an older
 * client (which never sends it), and the client only sends it after `hello.ok`
 * names a generation that understands it.
 */
export const BRIDGE_PROTOCOL_VERSION = 2

/** Close codes the bridge uses, so a client can tell why a socket ended. */
export const BRIDGE_CLOSE_CODES = {
  /** A newer authenticated connection replaced this one (do not reconnect). */
  replaced: 4000,
  /** No `hello` arrived inside {@link HELLO_TIMEOUT_MS}. */
  helloTimeout: 4001,
  /** The bearer token was missing or wrong. */
  badToken: 4002,
} as const

/** Server-side ping cadence; the client answers `pong` to prove liveness. */
export const PING_INTERVAL_MS = 30_000

/** Default bytes of the generated bearer token (256-bit). */
export const DEFAULT_TOKEN_BYTES = 32

/** Error codes a tool call may settle with. Open set: consumers must tolerate unknown codes. */
export type ToolErrorCode =
  | 'no-active-tab'
  | 'content-unavailable'
  | 'action-failed'
  /** 目标元素被其他层覆盖（桌面式网页里窗口互相遮挡），点击会落到错误的层。 */
  | 'occluded'
  /** 目标标签页不是 http/https 页面（about:、moz-extension: 等），无法注入内容脚本。 */
  | 'unsupported-page'
  | 'timeout'
  | 'bridge-closed'
  | 'bad-args'
  | 'approval-denied'
  | 'cancelled'
  | 'internal'

/** One tool-call failure: stable machine code plus human text for the model. */
export interface ToolError {
  code: ToolErrorCode
  message: string
}

/**
 * Capabilities negotiated in `hello`/`hello.ok`. The extension performs its
 * own actions; the numeric bounds shape page snapshots. Optional booleans are
 * feature advertisements: a peer that does not know a flag simply leaves it
 * undefined, and the feature stays off for that pairing (graceful
 * cross-version degradation inside the supported version range). Legacy
 * 0.4.x `textOnly` is gone: DeepSeek routes on the 0.1.2
 * line read images natively, so screenshots now cross the bridge as image
 * blocks instead of file paths.
 */
export interface BridgeCaps {
  /** Upper bound on one rendered snapshot's characters (plugin config). */
  snapshotMaxChars: number
  /** Upper bound on interactive inventory items per snapshot (plugin config). */
  maxInteractiveItems: number
  /** Client advertises it can render ask_user_question cards; the plugin only claims the user-questions waterfall for extension-owned sessions when set. */
  questions?: boolean
  /** Client advertises it can render host approval (permission) cards; the plugin only claims the approval waterfall for extension-owned sessions when set. */
  approvals?: boolean
  /** Client advertises it understands the `ui.attached` frame (0.5.2+); absent means the bridge cannot tell whether a panel is open. */
  panelPresence?: boolean
  /** Client can scroll an arbitrary element into view (0.5.8+); absent on older extensions. */
  scrollIntoView?: boolean
  /** Restricts snapshots to one region/frame and supports reading text from a single frame. */
  scopedRead?: boolean
  /** Click and type can verify a condition in the same document without replaying the action. */
  actionWait?: boolean
  /** A region screenshot is cropped before transmission and marked `region: true`. */
  regionScreenshot?: boolean
}

/** Largest raw attachment the bridge accepts for verbatim DSH staging (20 MiB). */
export const MAX_FILE_ATTACHMENT_BYTES = 20 * 1024 * 1024

/** One Remote failure as plain wire data (RemoteError's message is non-enumerable, so it is restated explicitly). */
export interface RemoteWireFailure {
  code: string
  message: string
  details?: object
}

/** The RemoteResult wire form answered to one `rpc` frame. */
export type RemoteWireResult =
  | { ok: true; value: unknown }
  | { ok: false; error: RemoteWireFailure }

/** One ask_user_question option (the host AskUserQuestionOption wire form). */
export interface QuestionOption {
  label: string
  description?: string
}

/** Most questions one card may carry (the host never asks more in practice; this bounds a hostile frame). */
export const MAX_QUESTIONS_PER_CARD = 50

/**
 * One ask_user_question item as it crosses the bridge (the host
 * AskUserQuestionItem wire form, minus the host-internal `intent`).
 */
export interface QuestionItem {
  id: string
  question: string
  detail?: string
  header?: string
  options?: QuestionOption[]
  multiSelect?: boolean
}

/** Frames sent by the extension to the bridge plugin. */
export type ClientFrame =
  /** First frame, within HELLO_TIMEOUT_MS of socket open. `version` (extension version) lets the plugin detect a version mismatch; absent on pre-0.4.6 clients. */
  | { t: 'hello'; token: string; caps: BridgeCaps; version?: string }
  /**
   * A side panel opened (`attached: true`) or the last one closed
   * (`attached: false`). The bridge claims a host interaction waterfall only
   * while a panel is attached, so a closed sidebar can never leave a card that
   * nobody can see. Sent only to a plugin that advertises
   * {@link BridgeCaps.panelPresence}.
   */
  | { t: 'ui.attached'; attached: boolean }
  /** Unary Remote call: slash-joined endpoint plus the descriptor's native args object. */
  | { t: 'rpc'; id: string; method: string; args: Record<string, unknown> }
  /** Open one Remote stream (`session/follow`, `workspace/follow`); frames arrive as `stream.frame`. */
  | { t: 'stream.open'; id: string; method: string; args: Record<string, unknown> }
  /** Cancel one open stream. */
  | { t: 'stream.close'; id: string }
  /** Result of a previously dispatched tool call. */
  | { t: 'tool.result'; id: string; ok: true; result: unknown }
  | { t: 'tool.result'; id: string; ok: false; error: ToolError }
  /** Liveness reply. */
  | { t: 'pong' }

/** Frames sent by the bridge plugin to the extension. */
export type ServerFrame =
  /** Accepted after a valid `hello`. `version` (plugin version) lets the extension detect a version mismatch; absent on pre-0.4.6 servers. */
  | { t: 'hello.ok'; caps: BridgeCaps; version?: string; protocolVersion?: number }
  /** Reply to an `rpc` frame: the RemoteResult wire form, flattened onto the frame. */
  | { t: 'rpc.result'; id: string; ok: true; value: unknown }
  | { t: 'rpc.result'; id: string; ok: false; error: RemoteWireFailure }
  /** One native frame of an open stream (SessionFollowFrame / WorkspaceFollowFrame, unmodified). */
  | { t: 'stream.frame'; id: string; frame: unknown }
  /** A stream failed (or its open was rejected); the client may reopen it. */
  | { t: 'stream.error'; id: string; message: string }
  /** A model-requested browser action to execute in the user-controlled tab. `expiresAt` (ms epoch) withdraws the call once the caller stops waiting. */
  | { t: 'tool.call'; id: string; name: string; args: Record<string, unknown>; expiresAt?: number; sessionId?: string; title?: string }
  /** Withdraw a tool call that timed out or whose caller was cancelled. */
  | { t: 'tool.cancel'; id: string }
  /**
   * The host asked the user (ask_user_question) in an extension-owned session
   * and the bridge claimed the waterfall: the extension should render a
   * question card. The answer rides a normal `rpc` frame with the
   * plugin-local method `bridge/questionAnswer` (args `{questionId, sessionId,
   * answer?} | {questionId, sessionId, decline: true}`), answered
   * `{accepted: true} | {accepted: false, reason: 'not-pending'}`.
   */
  | { t: 'question.requested'; id: string; sessionId: string; questions: QuestionItem[] }
  /** A previously pushed question is gone (host aborted it or the bridge delegated the waterfall elsewhere); dismiss the card without answering. */
  | { t: 'question.resolved'; id: string; sessionId: string }
  /**
   * The host needs one approval decision (a hooked tool call, a permission
   * ask) in an extension-owned session and the bridge claimed the waterfall:
   * the extension should render an approval card. The decision rides a normal
   * `rpc` frame with the plugin-local method `bridge/approvalDecision` (args
   * `{approvalId, sessionId, decision: 'allowed-once' | 'rejected'}`),
   * answered `{accepted: true} | {accepted: false, reason: 'not-pending' |
   * 'bad-decision'}`.
   */
  | { t: 'approval.requested'; id: string; sessionId: string; toolName: string; callId?: string; reason?: string }
  /** A previously pushed approval is gone (host cancelled it or the bridge delegated the waterfall elsewhere); dismiss the card without deciding. */
  | { t: 'approval.resolved'; id: string; sessionId: string }
  /** Liveness probe. */
  | { t: 'ping' }
  /** Fatal connection error; the client should re-authenticate. */
  | { t: 'error'; code: string; message: string }

/** Any frame on the wire. */
export type BridgeFrame = ClientFrame | ServerFrame

/**
 * Type guard: is this frame one the SERVER may send? Client-only shapes
 * (hello/rpc/stream.open/stream.close/tool.result/pong) narrow out, so
 * server-side consumers never dispatch on their own request vocabulary.
 * @param frame - parsed frame.
 * @returns true for server-sendable frames.
 */
export function isServerFrame(frame: BridgeFrame): frame is ServerFrame {
  return frame.t === 'hello.ok'
    || frame.t === 'rpc.result'
    || frame.t === 'stream.frame'
    || frame.t === 'stream.error'
    || frame.t === 'tool.call'
    || frame.t === 'tool.cancel'
    || frame.t === 'question.requested'
    || frame.t === 'question.resolved'
    || frame.t === 'approval.requested'
    || frame.t === 'approval.resolved'
    || frame.t === 'ping'
    || frame.t === 'error'
}

/**
 * Type guard: is this frame one the CLIENT may send? Server-only shapes
 * narrow out, so client-side consumers never dispatch on server vocabulary.
 * @param frame - parsed frame.
 * @returns true for client-sendable frames.
 */
export function isClientFrame(frame: BridgeFrame): frame is ClientFrame {
  return frame.t === 'hello'
    || frame.t === 'ui.attached'
    || frame.t === 'rpc'
    || frame.t === 'stream.open'
    || frame.t === 'stream.close'
    || frame.t === 'tool.result'
    || frame.t === 'pong'
}

/** Wire args must be a plain object (the Remote descriptor's named arguments). */
function isArgs(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Parse one WebSocket message into a frame.
 * @param text - raw message text.
 * @returns the frame, or `undefined` when the message is not a valid frame.
 */
export function parseBridgeFrame(text: string): BridgeFrame | undefined {
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch {
    return undefined
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined
  const frame = value as Record<string, unknown>
  if (typeof frame.t !== 'string') return undefined
  switch (frame.t) {
    case 'hello':
      if (typeof frame.token !== 'string' || !isCaps(frame.caps)) return undefined
      if (frame.version !== undefined && typeof frame.version !== 'string') return undefined
      return {
        t: 'hello',
        token: frame.token,
        caps: frame.caps,
        ...(frame.version === undefined ? {} : { version: frame.version as string }),
      }
    case 'ui.attached':
      return typeof frame.attached === 'boolean' ? { t: 'ui.attached', attached: frame.attached } : undefined
    case 'rpc':
      return typeof frame.id === 'string' && typeof frame.method === 'string' && isArgs(frame.args)
        ? { t: 'rpc', id: frame.id, method: frame.method, args: frame.args }
        : undefined
    case 'stream.open':
      return typeof frame.id === 'string' && typeof frame.method === 'string' && isArgs(frame.args)
        ? { t: 'stream.open', id: frame.id, method: frame.method, args: frame.args }
        : undefined
    case 'stream.close':
      return typeof frame.id === 'string' ? { t: 'stream.close', id: frame.id } : undefined
    case 'tool.result':
      if (typeof frame.id !== 'string') return undefined
      if (frame.ok === true && 'result' in frame) {
        return { t: 'tool.result', id: frame.id, ok: true, result: frame.result }
      }
      return isToolError(frame.error)
        ? { t: 'tool.result', id: frame.id, ok: false, error: frame.error }
        : undefined
    case 'pong':
      return { t: 'pong' }
    case 'hello.ok':
      if (!isCaps(frame.caps)) return undefined
      if (frame.version !== undefined && typeof frame.version !== 'string') return undefined
      if (frame.protocolVersion !== undefined
        && (typeof frame.protocolVersion !== 'number' || !Number.isInteger(frame.protocolVersion) || frame.protocolVersion < 1)) return undefined
      return {
        t: 'hello.ok',
        caps: frame.caps,
        ...(typeof frame.protocolVersion === 'number' ? { protocolVersion: frame.protocolVersion } : {}),
        ...(frame.version === undefined ? {} : { version: frame.version as string }),
      }
    case 'rpc.result':
      if (typeof frame.id !== 'string') return undefined
      if (frame.ok === true && 'value' in frame) {
        return { t: 'rpc.result', id: frame.id, ok: true, value: frame.value }
      }
      return isWireFailure(frame.error)
        ? { t: 'rpc.result', id: frame.id, ok: false, error: frame.error }
        : undefined
    case 'stream.frame':
      return typeof frame.id === 'string'
        ? { t: 'stream.frame', id: frame.id, frame: frame.frame }
        : undefined
    case 'stream.error':
      return typeof frame.id === 'string' && typeof frame.message === 'string'
        ? { t: 'stream.error', id: frame.id, message: frame.message }
        : undefined
    case 'tool.call':
      if (typeof frame.id !== 'string' || typeof frame.name !== 'string') return undefined
      if (typeof frame.args !== 'object' || frame.args === null || Array.isArray(frame.args)) return undefined
      // expiresAt is optional for backwards compatibility with pre-0.3.1
      // plugins; when present it must be a finite positive ms-epoch.
      if (frame.expiresAt !== undefined
        && (typeof frame.expiresAt !== 'number' || !Number.isFinite(frame.expiresAt) || frame.expiresAt <= 0)) return undefined
      return {
        t: 'tool.call',
        id: frame.id,
        name: frame.name,
        args: frame.args as Record<string, unknown>,
        ...(typeof frame.expiresAt === 'number' ? { expiresAt: frame.expiresAt } : {}),
        ...(typeof frame.sessionId === 'string' ? { sessionId: frame.sessionId } : {}),
        ...(typeof frame.title === 'string' ? { title: frame.title } : {}),
      }
    case 'tool.cancel':
      return typeof frame.id === 'string' ? { t: 'tool.cancel', id: frame.id } : undefined
    case 'question.requested':
      return typeof frame.id === 'string'
        && typeof frame.sessionId === 'string'
        && Array.isArray(frame.questions)
        && frame.questions.length > 0
        && frame.questions.length <= MAX_QUESTIONS_PER_CARD
        && frame.questions.every(isQuestionItem)
        ? { t: 'question.requested', id: frame.id, sessionId: frame.sessionId, questions: frame.questions }
        : undefined
    case 'question.resolved':
      return typeof frame.id === 'string' && typeof frame.sessionId === 'string'
        ? { t: 'question.resolved', id: frame.id, sessionId: frame.sessionId }
        : undefined
    case 'approval.requested':
      if (typeof frame.id !== 'string' || typeof frame.sessionId !== 'string' || typeof frame.toolName !== 'string') {
        return undefined
      }
      if (frame.callId !== undefined && typeof frame.callId !== 'string') return undefined
      if (frame.reason !== undefined && typeof frame.reason !== 'string') return undefined
      return {
        t: 'approval.requested',
        id: frame.id,
        sessionId: frame.sessionId,
        toolName: frame.toolName,
        ...(typeof frame.callId === 'string' ? { callId: frame.callId } : {}),
        ...(typeof frame.reason === 'string' ? { reason: frame.reason } : {}),
      }
    case 'approval.resolved':
      return typeof frame.id === 'string' && typeof frame.sessionId === 'string'
        ? { t: 'approval.resolved', id: frame.id, sessionId: frame.sessionId }
        : undefined
    case 'ping':
      return { t: 'ping' }
    case 'error':
      return typeof frame.code === 'string' && typeof frame.message === 'string'
        ? { t: 'error', code: frame.code, message: frame.message }
        : undefined
    default:
      return undefined
  }
}

function isCaps(value: unknown): value is BridgeCaps {
  if (typeof value !== 'object' || value === null) return false
  const caps = value as Record<string, unknown>
  // Unknown keys (legacy `textOnly`, future flags) are tolerated: each side
  // only acts on the flags it understands.
  return typeof caps.snapshotMaxChars === 'number' && caps.snapshotMaxChars > 0
    && typeof caps.maxInteractiveItems === 'number' && caps.maxInteractiveItems > 0
    && (caps.questions === undefined || typeof caps.questions === 'boolean')
    && (caps.approvals === undefined || typeof caps.approvals === 'boolean')
    && (caps.panelPresence === undefined || typeof caps.panelPresence === 'boolean')
    && (caps.scrollIntoView === undefined || typeof caps.scrollIntoView === 'boolean')
    && (caps.scopedRead === undefined || typeof caps.scopedRead === 'boolean')
    && (caps.actionWait === undefined || typeof caps.actionWait === 'boolean')
    && (caps.regionScreenshot === undefined || typeof caps.regionScreenshot === 'boolean')
}

/** Narrow one question item; unknown extra keys (e.g. host `intent`) pass through. */
function isQuestionItem(value: unknown): value is QuestionItem {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const item = value as Record<string, unknown>
  return typeof item.id === 'string' && typeof item.question === 'string'
}

function isToolError(value: unknown): value is ToolError {
  return typeof value === 'object' && value !== null
    && typeof (value as Record<string, unknown>).code === 'string'
    && typeof (value as Record<string, unknown>).message === 'string'
}

function isWireFailure(value: unknown): value is RemoteWireFailure {
  return typeof value === 'object' && value !== null
    && typeof (value as Record<string, unknown>).code === 'string'
    && typeof (value as Record<string, unknown>).message === 'string'
}

/** Number of numeric segments that identify a component's release line. */
const COMPARED_SEGMENTS = 3

/** Inclusive lower bound for mixed patch releases on the current bridge line. */
const MIN_MIXED_PEER_VERSION = [0, 5, 7] as const
/** Exclusive upper bound: 0.6 may change the wire contract and needs a fresh review. */
const MAX_MIXED_PEER_VERSION = [0, 6, 0] as const

/** Human-readable peer range shared by the compatibility check and sidebar copy. */
export const BRIDGE_PEER_VERSION_RANGE = '>=0.5.7 <0.6.0'

type VersionPrefix = readonly [number, number, number]

/** Parse the numeric major/minor/patch prefix; later numeric segments are component-local. */
function versionPrefix(version: string): VersionPrefix | undefined {
  const parts = version.split('.')
  if (parts.length < COMPARED_SEGMENTS) return undefined
  const numbers = parts.slice(0, COMPARED_SEGMENTS).map(part => /^\d+$/.test(part) ? Number(part) : Number.NaN)
  if (numbers.some(number => !Number.isSafeInteger(number))) return undefined
  return [numbers[0]!, numbers[1]!, numbers[2]!]
}

/** Compare two numeric prefixes lexicographically. */
function compareVersionPrefix(left: VersionPrefix, right: VersionPrefix): number {
  for (let index = 0; index < COMPARED_SEGMENTS; index += 1) {
    const a = left[index]!
    const b = right[index]!
    if (a !== b) return a - b
  }
  return 0
}

/** Whether one version belongs to the reviewed mixed-release range. */
function inMixedPeerRange(version: VersionPrefix): boolean {
  return compareVersionPrefix(version, MIN_MIXED_PEER_VERSION) >= 0
    && compareVersionPrefix(version, MAX_MIXED_PEER_VERSION) < 0
}

/**
 * Whether two component versions are compatible.
 *
 * Firefox can update the extension before the user updates the npm plugin.
 * Within {@link BRIDGE_PEER_VERSION_RANGE}, mixed patch releases stay connected
 * and optional capabilities decide which features are available. Identical
 * numeric prefixes on older releases remain compatible, and a fourth segment
 * is always component-local.
 *
 * A version with fewer than three segments is compared strictly: `0.5` is not a
 * prefix of `0.5.7` for this purpose, because a two-segment version does not say
 * which patch line it belongs to, and treating it as a prefix would silently
 * accept a genuinely different build.
 *
 * AMO only accepts 1–4 dot-separated integers, so a fourth segment is the only
 * way to add a component-local revision; a `-beta` suffix would be rejected at
 * upload.
 *
 * @param a - one component's version.
 * @param b - the other component's version.
 * @returns true for identical versions, matching numeric prefixes, or two versions inside the mixed-release range.
 */
export function versionsCompatible(a: string, b: string): boolean {
  if (a === b) return true
  const left = versionPrefix(a)
  const right = versionPrefix(b)
  // Older releases retain the original matching-prefix behavior. Mixed
  // patch releases are accepted only inside the reviewed range.
  if (left === undefined || right === undefined) return false
  return compareVersionPrefix(left, right) === 0 || (inMixedPeerRange(left) && inMixedPeerRange(right))
}
