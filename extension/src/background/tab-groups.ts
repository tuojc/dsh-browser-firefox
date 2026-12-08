/**
 * Tab groups as **model decisions**, not domain inference.
 *
 * An earlier version derived the group from the URL: every host got its own
 * group, and later every registrable domain did. Both were wrong in the same
 * way — they guessed at intent from a string. `t.bilibili.com` and
 * `bilibili.com` are one site, so splitting them is noise; but no suffix rule
 * can know whether a second host belongs with the first for *this* task.
 *
 * The rule that actually matches how work happens:
 *
 * - **Tabs the agent's own clicking produced belong to the opener's group.**
 *   Following a link, opening a `target=_blank`, or landing on a login page
 *   after submitting a form is the same piece of work; asking about each one
 *   would be noise.
 * - **A deliberate `browser_open_tab` / `browser_navigate` is a decision the
 *   model states.** It passes `group` for exactly that reason:
 *
 *   | `group` | meaning |
 *   |---|---|
 *   | absent / `'current'` | keep working in the current group |
 *   | `'new'` | start a separate group (different task) |
 *   | `'<name>'` | reuse the group with that name, creating it if needed |
 *
 * So the module's job is small and honest: track the groups a session has, by
 * model-chosen name. No suffix table, no host parsing beyond a label for the
 * default name.
 *
 * Pure module — no `browser.*` access — so grouping decisions stay testable.
 *
 * @module
 */

/** A group the session owns: the Firefox id and its model-chosen name. */
export interface GroupRecord {
  /** Firefox tab group id. Group ids are unique per browser session. */
  id: number
  /** Model-chosen name; also what `group: '<name>'` matches against. */
  name: string
}

/**
 * How a tool asked for its tab to be grouped.
 *
 * `undefined` and `'current'` mean "same group as what I am doing"; the
 * difference is only that `'current'` is explicit.
 */
export type GroupRequest = 'current' | 'new' | string

/**
 * A default name for a new group, derived from the URL only as a *label*.
 *
 * The label never decides grouping; it is what the tab strip shows when the
 * model asked for a new group without naming it. `www.` is dropped because it
 * is noise in a tab title, and that is the only host manipulation here.
 *
 * @param url - the page being opened.
 * @returns a short label such as `bilibili.com`, or `dsh` when unparsable.
 */
export function defaultGroupName(url: string): string {
  try {
    const parsed = new URL(url)
    const host = parsed.hostname.toLowerCase().replace(/^www\./, '')
    if (host === '') return 'dsh'
    // 端口留着：同一台机器上的 5666（飞牛）与 8080 是两个应用，
    // 默认名至少不该让它们看起来是同一样东西。
    const port = parsed.port
    return port === '' ? host : `${host}:${port}`
  } catch {
    return 'dsh'
  }
}

/** What a `group` argument resolved to. */
export type GroupTarget =
  /** Reuse this existing group. */
  | { kind: 'existing'; group: GroupRecord }
  /** Create a group with this name and adopt it. */
  | { kind: 'create'; name: string }
  /** Leave the tab ungrouped (nothing to reuse, and none was asked for). */
  | { kind: 'none' }

/**
 * Resolve a `group` argument against the groups a session already has.
 *
 * Matching is by exact name after trimming, so `group: 'fnOS'` finds the group
 * the model created earlier as `fnOS`. `'new'` always creates, which is how a
 * model says "this is a different task even though it is the same host".
 *
 * @param request - the tool argument.
 * @param existing - live groups this session already owns, oldest first.
 * @param fallbackName - name to use when creating without one (from the URL).
 * @param workingGroupId - the working tab's actual group, if known.
 * @returns the group to reuse, the name to create, or none.
 */
export function resolveGroupTarget(
  request: unknown,
  existing: readonly GroupRecord[],
  fallbackName: string,
  workingGroupId?: number,
): GroupTarget {
  const wanted = request == null ? 'current' : typeof request === 'string' ? request.trim() : ''
  const current = existing.find((group) => group.id === workingGroupId)
  if (wanted === 'current') {
    const group = current ?? existing[existing.length - 1]
    return group === undefined ? { kind: 'create', name: fallbackName } : { kind: 'existing', group }
  }
  if (wanted === '') return { kind: 'none' }
  if (wanted === 'new') return { kind: 'create', name: fallbackName }
  // Multiple groups can share a label after 'new'; prefer the current one,
  // then the most recently created live match.
  if (current?.name === wanted) return { kind: 'existing', group: current }
  for (let index = existing.length - 1; index >= 0; index--) {
    const group = existing[index]
    if (group.name === wanted) return { kind: 'existing', group }
  }
  return { kind: 'create', name: wanted }
}
