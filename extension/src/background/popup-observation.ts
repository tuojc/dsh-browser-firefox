const MAX_OBSERVATION_MS = 2_000

export type PopupObservationResult =
  | { status: 'opened'; tabId: number }
  | { status: 'none' }
  | { status: 'ambiguous' }
  | { status: 'cancelled' }

interface ObservationOptions {
  signal?: AbortSignal
  /** A synchronous check that the initiating working page is still current. */
  isValid?: () => boolean
  timeoutMs?: number
}

type ObservationStart =
  | { status: 'busy' }
  | { status: 'started'; result: Promise<PopupObservationResult>; cancel(): void }

interface PendingObservation {
  record(tabId: number): void
  cancel(): void
}

/** Bounded, source-keyed bookkeeping; never opens, follows, or groups tabs. */
export class PopupObservations {
  private readonly pending = new Map<number, PendingObservation>()

  start(sourceTabId: number, options: ObservationOptions = {}): ObservationStart {
    if (this.pending.has(sourceTabId)) return { status: 'busy' }

    const { signal, isValid, timeoutMs } = options
    const duration = timeoutMs !== undefined && Number.isFinite(timeoutMs)
      ? Math.max(0, Math.min(timeoutMs, MAX_OBSERVATION_MS))
      : MAX_OBSERVATION_MS
    const deadline = performance.now() + duration
    let firstChildId: number | undefined
    let ambiguous = false
    let timer: ReturnType<typeof setTimeout> | undefined
    let resolve!: (result: PopupObservationResult) => void
    const result = new Promise<PopupObservationResult>((done) => { resolve = done })

    const valid = () => {
      if (signal?.aborted) return false
      try {
        return (isValid?.() ?? true) && !signal?.aborted
      } catch {
        return false
      }
    }
    const finish = (outcome: PopupObservationResult) => {
      if (this.pending.get(sourceTabId) !== entry) return
      this.pending.delete(sourceTabId)
      if (timer !== undefined) clearTimeout(timer)
      signal?.removeEventListener('abort', cancel)
      resolve(outcome)
    }
    const cancel = () => finish({ status: 'cancelled' })
    const finishAtDeadline = () => {
      if (!valid()) cancel()
      else if (ambiguous) finish({ status: 'ambiguous' })
      else if (firstChildId === undefined) finish({ status: 'none' })
      else finish({ status: 'opened', tabId: firstChildId })
    }
    const entry: PendingObservation = {
      cancel,
      record: (tabId) => {
        if (performance.now() >= deadline) {
          // An event can run before an overdue timeout callback; exclude it.
          finishAtDeadline()
        } else if (!valid()) {
          cancel()
        } else if (tabId !== sourceTabId) {
          if (firstChildId === undefined) firstChildId = tabId
          else if (tabId !== firstChildId) ambiguous = true
          // Even when ambiguous, hold the source until the window closes.
        }
      },
    }
    this.pending.set(sourceTabId, entry)
    signal?.addEventListener('abort', cancel, { once: true })
    if (!valid()) cancel()
    else if (this.pending.get(sourceTabId) === entry) timer = setTimeout(finishAtDeadline, duration)
    return { status: 'started', result, cancel }
  }

  /** Feed only new child IDs whose source was verified by browser events. */
  observe(sourceTabId: number, childTabId: number): boolean {
    const entry = this.pending.get(sourceTabId)
    if (entry === undefined) return false
    entry.record(childTabId)
    // The caller must not auto-follow this event, even if it just cancelled us.
    return true
  }

  cancelSource(sourceTabId: number): void {
    this.pending.get(sourceTabId)?.cancel()
  }
}
