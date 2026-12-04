/**
 * Track session ids that the browser extension has driven through the bridge.
 * Sessions the extension never touched must keep the host waterfalls
 * (user-questions, approvals) so the dsh web UI (or any other answerer)
 * renders the cards.
 *
 * Ownership has three sources, all revocable:
 *  - **driven**: the extension created or prompted the session (kept until the
 *    session disappears or the plugin unloads);
 *  - **followed**: an open `session/follow` stream means the sidebar is
 *    displaying that session right now (released when the stream closes);
 *  - **inherited**: an ask from a subagent child session belongs to the
 *    nearest extension-owned ancestor, so child questions/approvals surface in
 *    the parent conversation the user is actually watching.
 *
 * Inheritance only ever matters for **approvals**: the host's `ask()` rejects a
 * delegated caller outright (`DELEGATED_CALLER`) before the questions waterfall
 * runs, so a subagent never reaches the user-questions event.
 *
 * @module
 */

/** Mutable registry of extension-owned session ids. */
export class ExtensionSessionRegistry {
  private readonly ids = new Set<string>()

  /** Sessions that disappeared from the store are dropped on the next read. */
  private readonly missing = new Set<string>()

  /** Whether a session the registry tracks has since been disposed. */
  private exists: (sessionId: string) => boolean = () => true

  /** Remember a session the extension successfully created or prompted. */
  note(sessionId: string | undefined): void {
    if (typeof sessionId === 'string' && sessionId.length > 0) this.ids.add(sessionId)
  }

  /** Forget a session (a failed dispatch revoked an optimistic note). */
  forget(sessionId: string | undefined): void {
    if (typeof sessionId === 'string') this.ids.delete(sessionId)
  }

  /**
   * Install the store lookup that lets a disposed session release its
   * ownership. Called lazily by the plugin so a Session store registered after
   * this plugin still takes effect.
   *
   * @param exists - session-id → whether the store still holds it.
   */
  watchStore(exists: (sessionId: string) => boolean): void {
    this.exists = exists
  }

  /** Record that a session was disposed; the next {@link has} drops it. */
  dispose(sessionId: string | undefined): void {
    if (typeof sessionId === 'string' && sessionId.length > 0) this.missing.add(sessionId)
  }

  /** Whether the extension has touched this session over the bridge. */
  has(sessionId: string | undefined): boolean {
    if (typeof sessionId !== 'string') return false
    if (this.missing.delete(sessionId)) this.ids.delete(sessionId)
    if (!this.ids.has(sessionId)) return false
    // A session the store no longer holds cannot ask again; releasing it keeps
    // the id from shadowing a future session that reuses the identity.
    if (!this.exists(sessionId)) {
      this.ids.delete(sessionId)
      return false
    }
    return true
  }

  /** Test helper: drop all tracked ids. */
  clear(): void {
    this.ids.clear()
    this.missing.clear()
  }
}

/**
 * Live `session/follow` subscriptions: the sidebar is displaying these
 * sessions, so they count as extension-owned while the stream is open.
 * Reference-counted per session because one session can be followed by more
 * than one panel connection.
 */
export class FollowedSessions {
  private readonly counts = new Map<string, number>()

  /** Register one open follow stream for a session. */
  open(sessionId: string | undefined): void {
    if (typeof sessionId !== 'string' || sessionId.length === 0) return
    this.counts.set(sessionId, (this.counts.get(sessionId) ?? 0) + 1)
  }

  /** Release one follow stream; the last release drops the session. */
  close(sessionId: string | undefined): void {
    if (typeof sessionId !== 'string') return
    const current = this.counts.get(sessionId)
    if (current === undefined) return
    if (current <= 1) this.counts.delete(sessionId)
    else this.counts.set(sessionId, current - 1)
  }

  /** Whether any open follow stream is displaying this session. */
  has(sessionId: string | undefined): boolean {
    return typeof sessionId === 'string' && this.counts.has(sessionId)
  }

  /** Drop every subscription (bridge generation replacement, plugin unload). */
  clear(): void {
    this.counts.clear()
  }
}


/** Ownership sources consulted by {@link owningSessionId}. */
export interface OwnershipSources {
  /** Sessions the extension created or prompted. */
  driven: Pick<ExtensionSessionRegistry, 'has'>
  /** Sessions an open follow stream is displaying. */
  followed?: Pick<FollowedSessions, 'has'>
}

/** Maximum ancestor hops when looking for an owned session. */
const MAX_OWNER_DEPTH = 8

/** Whether one exact session id is extension-owned by either source. */
export function isOwnedSession(sessionId: string | undefined, sources: OwnershipSources): boolean {
  if (sessionId === undefined) return false
  return sources.driven.has(sessionId) || sources.followed?.has(sessionId) === true
}

/**
 * Resolve which session id the sidebar card should be filed under: the asking
 * session itself when it is owned, otherwise the nearest owned ancestor (a
 * subagent child session inherits its parent's ownership).
 *
 * @param sessionId - the asking session (the host event's agent id).
 * @param sources - ownership sources.
 * @param parentOf - session-id → parent-session-id lookup; absent disables inheritance.
 * @returns the owned session id to route to, or undefined when nothing owns it.
 */
export function owningSessionId(
  sessionId: string | undefined,
  sources: OwnershipSources,
  parentOf?: (sessionId: string) => string | undefined,
): string | undefined {
  if (sessionId === undefined) return undefined
  if (isOwnedSession(sessionId, sources)) return sessionId
  if (parentOf === undefined) return undefined
  const seen = new Set<string>([sessionId])
  let current = sessionId
  for (let depth = 0; depth < MAX_OWNER_DEPTH; depth += 1) {
    const parent = parentOf(current)
    if (parent === undefined || parent.length === 0 || seen.has(parent)) return undefined
    if (isOwnedSession(parent, sources)) return parent
    seen.add(parent)
    current = parent
  }
  return undefined
}

/** Which UI most recently spoke in a session. */
export type InteractionSource = 'sidebar' | 'web' | 'unknown'

/** Most `rpcId`s retained for attribution; older ones fall out (FIFO). */
const MAX_TRACKED_REQUESTS = 200

/**
 * Last-active-UI tracking, per session.
 *
 * The host exposes no focus or visibility signal (its `TypertGateway` surface
 * has none), so "which window is the user looking at" cannot be asked
 * directly. What CAN be observed exactly is **which path the session's last
 * prompt came through**:
 *
 *  - a prompt the extension sends crosses the bridge, so the plugin sees it in
 *    its RPC dispatch and knows the sidebar spoke;
 *  - a prompt typed in dsh web never crosses the bridge, so it reaches this
 *    plugin only as a durable `user/message` whose source carries the prompt's
 *    `rpcId`. Anything not minted by the bridge came from another UI.
 *
 * That makes "who spoke last" the routing rule: the card follows the UI the
 * user is actually driving, which is the closest reliable proxy for attention.
 */
export class SessionActivity {
  private readonly last = new Map<string, InteractionSource>()
  /** Prompt identities this bridge minted, in arrival order (bounded). */
  private readonly sidebarRequests = new Set<string>()

  /** Record that the sidebar sent a prompt (called from the bridge's RPC dispatch). */
  noteSidebarPrompt(sessionId: string | undefined, requestId: string | undefined): void {
    if (typeof requestId === 'string' && requestId.length > 0) {
      this.sidebarRequests.add(requestId)
      // Bound the set: the oldest entries are unreachable once their prompt has
      // long been admitted, and an unbounded Set would grow for the process life.
      while (this.sidebarRequests.size > MAX_TRACKED_REQUESTS) {
        const oldest = this.sidebarRequests.values().next().value
        if (oldest === undefined) break
        this.sidebarRequests.delete(oldest)
      }
    }
    if (typeof sessionId === 'string' && sessionId.length > 0) this.last.set(sessionId, 'sidebar')
  }

  /** Record that another UI (dsh web) sent a prompt. */
  noteWebPrompt(sessionId: string | undefined): void {
    if (typeof sessionId === 'string' && sessionId.length > 0) this.last.set(sessionId, 'web')
  }

  /** Whether this prompt identity was minted by the bridge (i.e. the sidebar). */
  isSidebarRequest(requestId: string | undefined): boolean {
    return typeof requestId === 'string' && this.sidebarRequests.has(requestId)
  }

  /** Which UI last spoke in this session; `unknown` before any prompt. */
  sourceOf(sessionId: string | undefined): InteractionSource {
    if (typeof sessionId !== 'string') return 'unknown'
    return this.last.get(sessionId) ?? 'unknown'
  }

  /** Test helper / bridge generation reset. */
  clear(): void {
    this.last.clear()
    this.sidebarRequests.clear()
  }
}

/** Why a host interaction was delegated to the next answerer. */
export type DelegateReason =
  /** No extension is connected, so only the native answerer remains. */
  | 'no-connection'
  /** The connected extension predates this card kind. */
  | 'unsupported-client'
  /** Connected, capable, but no side panel is open: a card would be invisible. */
  | 'no-panel'
  /**
   * A dsh web client is live and the session's most recent prompt did NOT come
   * from the sidebar — so the user is driving that UI and the card belongs there.
   */
  | 'recently-web'
  | 'not-owned'

/** One interaction-ownership decision, kept inspectable for logging and tests. */
export type InteractionOwnership =
  | { owned: true; sessionId: string }
  | { owned: false; reason: DelegateReason }

/**
 * Decide whether the bridge should own one host interaction (question or
 * approval). All gates must pass: an extension is connected, it advertised the
 * matching card capability in its hello caps, a panel is attached to show the
 * card, the sidebar (not dsh web) drove the session most recently, and the
 * asking session is extension-owned (directly or through an owned ancestor).
 * Everything else falls through to `next()` so the native answerer waterfall
 * keeps working.
 *
 * Gate order matters for diagnostics: the connection/capability/presence gates
 * are about the extension alone and are answered first, so a log line names the
 * real obstacle instead of blaming the web client for a missing socket.
 */
export function resolveInteractionOwnership(input: {
  hasExtensionConnection: boolean
  clientSupports: boolean
  /**
   * Whether a side panel is attached. A socket without a panel cannot show a
   * card, and claiming the waterfall anyway would strand the turn.
   */
  uiAttached: boolean
  /**
   * Whether another answerer (the dsh web client) is live right now. On its own
   * this says nothing about whether the user is looking at that UI, so it only
   * decides the card when the sidebar did not speak last.
   */
  webAnswersInteractions: boolean
  /** Which UI most recently sent a prompt for this session. */
  activeSource: InteractionSource
  sessionId: string | undefined
  sources: OwnershipSources
  parentOf?: (sessionId: string) => string | undefined
}): InteractionOwnership {
  if (!input.hasExtensionConnection) return { owned: false, reason: 'no-connection' }
  if (!input.clientSupports) return { owned: false, reason: 'unsupported-client' }
  if (!input.uiAttached) return { owned: false, reason: 'no-panel' }
  // A live dsh web client wins ONLY when the sidebar did not drive this session
  // last: a card belongs to the UI the user is actually typing in.
  if (input.webAnswersInteractions && input.activeSource !== 'sidebar') {
    return { owned: false, reason: 'recently-web' }
  }
  const sessionId = owningSessionId(input.sessionId, input.sources, input.parentOf)
  if (sessionId === undefined) return { owned: false, reason: 'not-owned' }
  return { owned: true, sessionId }
}
