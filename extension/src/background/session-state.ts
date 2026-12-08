/**
 * Per-session tab state: which tab a dsh session is working on, which Firefox
 * tab groups it owns, and the stack of tabs it opened (for browser_back and
 * browser_list_tabs).
 *
 * A group is a `{ id, name }` record the *model* chose when it deliberately
 * opened a tab; nothing is inferred from URLs. See `tab-groups.ts`.
 *
 * Pure module — no browser.* API access — so the session-switching, tab
 * cleanup, and group-invalidation rules are unit-testable without mocks.
 *
 * @module
 */

import type { GroupRecord } from './tab-groups.ts'

/** Tab state owned by one dsh session (or the anonymous default session). */
export class SessionTabState {
  private workingId: number | undefined
  private workingRevision = 0

  /** The session's working tab (background tab opened by navigate/link-click). */
  get workingTabId(): number | undefined { return this.workingId }

  set workingTabId(tabId: number | undefined) {
    if (this.workingId === tabId) return
    this.workingId = tabId
    this.workingRevision++
  }

  /** Changes even if work leaves a tab and later returns to it. */
  get workingTabRevision(): number { return this.workingRevision }
  /**
   * Groups this session owns, oldest first, each with its model-chosen name.
   *
   * Grouping is a **decision the model makes** when it deliberately opens a
   * tab; tabs produced by the agent's own clicking just join the current group.
   * Nothing here is derived from URLs — a name is a label, not a key.
   */
  readonly groups: GroupRecord[] = []
  /** Working-tab history (deduped, most recent last) for browser_back. */
  tabStack: number[] = []
  /** A history entry alone is not permission to close a user tab. */
  readonly openedTabs = new Set<number>()

  useTab(tabId: number, opened = false): void {
    this.workingTabId = tabId
    pushTab(this.tabStack, tabId)
    if (opened) this.openedTabs.add(tabId)
  }

  addGroup(group: GroupRecord): void {
    // Explicit 'new' may create another group with the same display name.
    if (this.groupById(group.id) === undefined) this.groups.push(group)
  }

  forgetGroup(groupId: number): void {
    const index = this.groups.findIndex((group) => group.id === groupId)
    if (index !== -1) this.groups.splice(index, 1)
  }

  groupById(groupId: number | undefined): GroupRecord | undefined {
    return this.groups.find((group) => group.id === groupId)
  }

  ownsTab(tabId: number | undefined, groupId: number | undefined): boolean {
    return (tabId !== undefined && this.openedTabs.has(tabId)) || this.groupById(groupId) !== undefined
  }
}

/** Key for the anonymous session (tool calls without a sessionId). */
const ANONYMOUS = ''

/** LRU 上限：长期运行时见过的 sessionId 会无限累积，超出后淘汰最久未用的非当前会话。 */
const MAX_TRACKED_SESSIONS = 50

/**
 * Tracks tab state per dsh session. Switching sessions never discards the
 * other sessions' state: returning to a session restores its working tab,
 * group, and tab stack exactly as they were left.
 */
export class TabSessionManager {
  private readonly sessions = new Map<string, SessionTabState>()
  private currentKeyInner = ANONYMOUS

  /**
   * Make `sessionId` the current session and return its state, creating a
   * fresh state on first sight. State of other sessions is preserved.
   * @param sessionId - dsh session id, or undefined for the anonymous session.
   * @returns the session's (mutable) tab state.
   */
  ensure(sessionId: string | undefined): SessionTabState {
    const key = sessionId ?? ANONYMOUS
    this.currentKeyInner = key
    let state = this.sessions.get(key)
    if (state !== undefined) {
      // LRU touch：Map 保持插入序，重插移到最新端。
      this.sessions.delete(key)
      this.sessions.set(key, state)
    } else {
      state = new SessionTabState()
      this.sessions.set(key, state)
      this.evictOverflow()
    }
    return state
  }

  /** 淘汰最久未使用的非当前会话（当前会话永不淘汰）。 */
  private evictOverflow(): void {
    while (this.sessions.size > MAX_TRACKED_SESSIONS) {
      let victim: string | undefined
      for (const key of this.sessions.keys()) {
        if (key !== this.currentKeyInner) { victim = key; break }
      }
      if (victim === undefined) return
      this.sessions.delete(victim)
    }
  }

  /** @returns the current session's state (created on demand). */
  current(): SessionTabState {
    return this.ensure(this.currentKeyInner === ANONYMOUS ? undefined : this.currentKeyInner)
  }

  /** Browser events can arrive while a different bridge session is executing. */
  workingSessions(tabId: number): SessionTabState[] {
    return [...this.sessions.values()].filter((state) => state.workingTabId === tabId)
  }

  /**
   * Forget a tab everywhere: it closed or is otherwise gone. Clears working
   * tab references and drops the id from every stack.
   * @param tabId - the closed tab id.
   */
  removeTab(tabId: number): void {
    for (const state of this.sessions.values()) {
      if (state.workingTabId === tabId) state.workingTabId = undefined
      state.tabStack = state.tabStack.filter((id) => id !== tabId)
      state.openedTabs.delete(tabId)
    }
  }

  /** Firefox destroyed a group; clear its ownership record. */
  removeGroup(groupId: number): void {
    for (const state of this.sessions.values()) state.forgetGroup(groupId)
  }
}

/**
 * Push a tab onto a stack, deduped, most recent last.
 * @param stack - the stack to mutate.
 * @param tabId - tab to push.
 */
export function pushTab(stack: number[], tabId: number): void {
  const next = stack.filter((id) => id !== tabId)
  next.push(tabId)
  stack.length = 0
  stack.push(...next)
}
