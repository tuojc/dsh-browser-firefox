import { buildSnapshot, renderSnapshot, SnapshotRegionError, type SnapshotBudget, type SnapshotView } from './snapshot.ts'
import type { ElementIds } from './ids.ts'
import { ActionError } from './wait.ts'

export interface SnapshotActionContext {
  ids: ElementIds
  budget: SnapshotBudget
}

interface Baseline {
  view: SnapshotView | null
  selector?: string
  budget?: SnapshotBudget
}

let full: Baseline = { view: null }
let scoped: Baseline = { view: null }
/** Auto-delta follows the most recently read scope, not whichever scope was built last. */
let latest: { scoped: boolean } = { scoped: false }

function budgetOf(value: SnapshotBudget): SnapshotBudget {
  return { maxItems: value.maxItems, maxForms: value.maxForms, maxChars: value.maxChars }
}

function sameBudget(a: SnapshotBudget | undefined, b: SnapshotBudget): boolean {
  return a !== undefined && a.maxItems === b.maxItems && a.maxForms === b.maxForms && a.maxChars === b.maxChars
}

function requestedBudget(args: Record<string, unknown>, fallback: SnapshotBudget): SnapshotBudget {
  const raw = args.budget
  if (typeof raw !== 'object' || raw === null) return budgetOf(fallback)
  const input = raw as Record<string, unknown>
  const positive = (key: keyof SnapshotBudget): number | undefined => {
    const value = input[key]
    return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : undefined
  }
  const maxItems = positive('maxItems')
  const maxForms = positive('maxForms')
  const maxChars = positive('maxChars')
  return maxItems === undefined || maxForms === undefined || maxChars === undefined ? budgetOf(fallback) : { maxItems, maxForms, maxChars }
}

function build(ctx: SnapshotActionContext, args: Record<string, unknown>, baseline: Baseline, inheritedBudget?: SnapshotBudget): { view: SnapshotView; delta: boolean } {
  const delta = args.delta === true
  const explicit = args.region !== undefined
  const rawRegion = explicit ? args.region : inheritedBudget === undefined ? undefined : baseline.selector
  const region = typeof rawRegion === 'string' && rawRegion.trim() !== '' ? rawRegion.trim() : undefined
  if (explicit && region === undefined) throw new ActionError('bad-args', 'region 需要非空的 CSS 选择器。')
  const options = { delta, region, budget: inheritedBudget === undefined ? requestedBudget(args, ctx.budget) : budgetOf(inheritedBudget) }
  let matches = delta && baseline.view !== null && baseline.selector === region && sameBudget(baseline.budget, options.budget)
  let view: SnapshotView
  if (matches) {
    view = buildSnapshot(ctx.ids, options, baseline.view)
    if (region !== undefined && baseline.view?.region?.element !== view.region?.element) {
      matches = false
      view = buildSnapshot(ctx.ids, { ...options, delta: false }, null)
    }
  } else {
    view = buildSnapshot(ctx.ids, { ...options, delta: false }, null)
  }
  baseline.selector = region
  baseline.budget = budgetOf(options.budget)
  baseline.view = view
  return { view, delta: matches }
}

function regionFailure(error: unknown): never {
  if (error instanceof SnapshotRegionError) throw new ActionError(error.code, error.message)
  throw error
}

export function snapshotAction(args: Record<string, unknown>, ctx: SnapshotActionContext): { text: string } {
  try {
    const isScoped = typeof args.region === 'string' && args.region.trim() !== ''
    const { view, delta } = build(ctx, args, isScoped ? scoped : full)
    latest.scoped = isScoped
    return { text: renderSnapshot(view, delta) }
  } catch (error) {
    return regionFailure(error)
  }
}

const AUTO_DELTA_MAX_CHARS = 2_000
const AUTO_DELTA_EXCERPT_CHARS = 300

export function autoDelta(ctx: SnapshotActionContext): string {
  const baseline = latest.scoped ? scoped : full
  if (baseline.view === null) return ''
  try {
    const { view, delta } = build(ctx, { delta: true }, baseline, baseline.budget)
    if (!delta || !view.reindexed && view.changed.length === 0 && view.removed.length === 0) return ''
    const rendered = renderSnapshot(view, true)
    const onlyMain = view.changed.length === 1 && view.changed[0] === -1 && view.removed.length === 0
    const excerpt = onlyMain && view.main !== ''
      ? `\n正文摘录: ${view.main.slice(0, AUTO_DELTA_EXCERPT_CHARS)}${view.main.length > AUTO_DELTA_EXCERPT_CHARS ? '…' : ''}`
      : ''
    const combined = `${rendered}${excerpt}`
    const capped = combined.length <= AUTO_DELTA_MAX_CHARS
      ? combined
      : `${combined.slice(0, AUTO_DELTA_MAX_CHARS)}…(自动 delta 已截断)`
    return `\n\n${capped}`
  } catch (error) {
    if (latest.scoped && error instanceof SnapshotRegionError) {
      baseline.view = null
      return '\n\n原快照区域已消失；未展开到整页，请重新读取目标区域。'
    }
    return ''
  }
}

export function resetDeltaState(): void {
  full = { view: null }
  scoped = { view: null }
  latest = { scoped: false }
}
