/**
 * Route-aware vision guidance for the browser tools.
 *
 * The bridge used to tell the model that `browser_screenshot` was a *fallback*
 * for content text could not express. On a route that reads images natively
 * that instruction is simply wrong, and models obeyed it — they kept reading
 * text even when one capture would have answered the question. The fix is not
 * another vague nudge but a statement of fact: whether *this* route can see.
 *
 * The capability comes from the host, not from a hardcoded model list:
 * `ctx.llm.resolveModelInfo(provider, model)` reports `inputModalities`, which
 * is `undefined` when the provider discloses nothing. Three states therefore
 * exist, and each renders different guidance:
 *
 * - `vision` — images are readable; seeing is a first-class choice.
 * - `text-only` — images are not readable; capturing wastes a turn, and the
 *   model must stay on snapshots and text extraction.
 * - `unknown` — nothing disclosed; neither rule is asserted.
 *
 * Resolution is asynchronous and must never block a step, so the provider is
 * read from a cache filled by an `agent/pre-step` listener: the first step on
 * a route renders `unknown`, later steps render the resolved answer.
 *
 * @module
 */

/** What the current model route can read. */
export type VisionRoute = 'vision' | 'text-only' | 'unknown'

/** How many routes are remembered (a session narrows to one, but selection changes). */
const MAX_CACHED_ROUTES = 20
const MAX_SESSION_ROUTES = 100
const PROBE_RETRY_MS = 5_000

/** One resolved route. */
interface RouteEntry {
  route: VisionRoute
  probing: boolean
  retryAt: number
}

/** The `llm` surface this module needs (structurally typed: no hard dependency). */
export interface LlmModelInfoReader {
  resolveModelInfo(
    provider: string,
    model: string,
    signal?: AbortSignal,
  ): Promise<{ inputModalities?: readonly string[] } | undefined>
}

/** Key one route for the cache. */
function routeKey(provider: string, model: string): string {
  return `${provider}/${model}`
}

/**
 * Tracks which routes can read images, and renders that fact for the model.
 *
 * The class is pure state: it never calls the host itself, so a caller can feed
 * it resolved capabilities and unit-test the rendering without a Cordis context.
 */
export class VisionGuidance {
  private readonly routes = new Map<string, RouteEntry>()
  /** Last route seen per session, so the section provider can render per session. */
  private readonly sessionRoute = new Map<string, string>()

  /**
   * Record a model selection seen on a step and, when its capability is not
   * cached yet, ask the host once.
   *
   * @param sessionId - session whose step is starting.
   * @param provider - selected provider route.
   * @param model - selected model id.
   * @param llm - host model-info reader, when the service exists.
   * @param signal - the step's signal.
   */
  observe(
    sessionId: string | undefined,
    provider: string | undefined,
    model: string | undefined,
    llm: LlmModelInfoReader | undefined,
    signal?: AbortSignal,
  ): void {
    if (provider === undefined || model === undefined || provider === '' || model === '') return
    const key = routeKey(provider, model)
    if (sessionId !== undefined) {
      this.sessionRoute.delete(sessionId)
      this.sessionRoute.set(sessionId, key)
      if (this.sessionRoute.size > MAX_SESSION_ROUTES) {
        const oldest = this.sessionRoute.keys().next()
        if (!oldest.done) this.sessionRoute.delete(oldest.value)
      }
    }
    let entry = this.routes.get(key)
    if (entry === undefined) {
      entry = { route: 'unknown', probing: false, retryAt: 0 }
      this.routes.set(key, entry)
      this.evict()
    }
    if (llm === undefined || entry.probing || Date.now() < entry.retryAt) return
    const probe = entry
    probe.probing = true
    void Promise.resolve().then(() => llm.resolveModelInfo(provider, model, signal))
      .then((info) => {
        const modalities = info?.inputModalities
        // Mutate only this cache entry, never resurrect an evicted result.
        probe.retryAt = Number.POSITIVE_INFINITY
        if (modalities !== undefined && modalities.length > 0) {
          probe.route = modalities.includes('image') ? 'vision' : 'text-only'
        }
      })
      .catch(() => {
        // Stay neutral, but don't pin unknown for the rest of the session.
        probe.retryAt = signal?.aborted === true ? 0 : Date.now() + PROBE_RETRY_MS
      })
      .finally(() => { probe.probing = false })
  }

  /** Keep the route cache bounded (oldest insertion first). */
  private evict(): void {
    while (this.routes.size > MAX_CACHED_ROUTES) {
      const oldest = this.routes.keys().next()
      if (oldest.done === true) return
      this.routes.delete(oldest.value)
    }
  }

  /**
   * The capability of a session's last seen route.
   * @param sessionId - session to look up, or undefined for the default route.
   * @returns the route state; `unknown` when nothing has been observed.
   */
  routeFor(sessionId: string | undefined): VisionRoute {
    if (sessionId === undefined) return 'unknown'
    const key = this.sessionRoute.get(sessionId)
    if (key === undefined) return 'unknown'
    return this.routes.get(key)?.route ?? 'unknown'
  }

  /**
   * Render the system-prompt section for one session.
   *
   * @param sessionId - session being assembled.
   * @returns the section text.
   */
  text(sessionId: string | undefined): string {
    return `Use browser tools to observe before acting. ${VISION_RULES[this.routeFor(sessionId)]} `
      + 'A click being dispatched does not prove the app opened: verify the expected window, page state or new tab. '
      + 'For repeated labels, use the observed card context as expectedTarget. If nothing changes, refresh the observation before retrying; '
      + 'do not repeat blind clicks or guess DOM ordinals. If an expected new tab is not observed, check the current page and existing tabs, '
      + 'try one verified alternative entry, then use an evidenced HTTP(S) destination in the current task group if it is equivalent and authorized. '
      + 'Do not guess a URL or call the site broken. Continue independent work first; ask the user to click only if the remaining step requires a real gesture and no verified route works.'
  }
}

/** Guidance per capability state. */
const VISION_RULES: Record<VisionRoute, string> = {
  vision: 'THIS ROUTE READS IMAGES: vision is a first-class choice, not a fallback. For desktop-style apps, icon-only controls, '
    + 'overlays, canvases or charts, use browser_screenshot first to understand the layout and use a fresh image to check visual outcomes. '
    + 'Use browser_snapshot for exact text and actionable element IDs. If the screenshot did not deliver a readable image, '
    + 'use structured targets instead of guessing image coordinates.',
  'text-only': 'THIS ROUTE CANNOT READ IMAGES: do not call browser_screenshot or guess visual coordinates. '
    + 'Use browser_snapshot for actionable IDs, browser_get_text for text, or a narrowly scoped DOM query.',
  unknown: 'Whether this route can read images is not known. For a visual task (desktop apps, overlays, icons, canvas or charts), '
    + 'try browser_screenshot once. If it is not readable, use browser_snapshot and other structured targets, not guessed image coordinates.',
}
