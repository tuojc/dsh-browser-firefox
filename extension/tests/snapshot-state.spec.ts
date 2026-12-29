// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest'
import { autoDelta, resetDeltaState, snapshotAction } from '../src/content/snapshot-state.ts'
import { ElementIds } from '../src/content/ids.ts'

const budget = { maxItems: 20, maxForms: 5, maxChars: 4_000 }
let ctx: { ids: ElementIds; budget: typeof budget }

beforeEach(() => {
  resetDeltaState()
  document.body.innerHTML = '<section id="a"><button>Alpha</button></section><section id="b"><button>Beta</button></section>'
  ctx = { ids: new ElementIds(), budget }
})

describe('scope-aware snapshot baselines', () => {
  it('returns a full result for the first delta and never falls back when a region is missing', async () => {
    expect(snapshotAction({ delta: true }, ctx).text).toContain('标题:')
    await expect(Promise.resolve().then(() => snapshotAction({ region: '#missing' }, ctx))).rejects.toMatchObject({ code: 'action-failed' })
  })

  it('keeps full and scoped baselines independent when switching back and forth', async () => {
    snapshotAction({}, ctx)
    snapshotAction({ region: '#a' }, ctx)
    document.querySelector('#b button')!.textContent = 'B changed'
    const full = snapshotAction({ delta: true }, ctx).text
    expect(full).toContain('页面变化')
    expect(full).toContain('B changed')
    expect(full).not.toContain('button "A"')
  })

  it('starts a fresh baseline on scope, budget, or element replacement', async () => {
    snapshotAction({ region: '#a' }, ctx)
    const other = snapshotAction({ region: '#b', delta: true }, ctx).text
    expect(other).toContain('标题:')
    expect(other).toContain('button "Beta"')
    expect(other).not.toContain('button "Alpha"')
    const smaller = snapshotAction({ region: '#b', delta: true, budget: { maxItems: 1, maxForms: 1, maxChars: 1_000 } }, ctx).text
    expect(smaller).toContain('标题:')
    document.querySelector('#b')!.outerHTML = '<section id="b"><button>replacement</button></section>'
    const replaced = snapshotAction({ region: '#b', delta: true }, ctx).text
    expect(replaced).toContain('标题:')
    expect(replaced).toContain('replacement')
  })

  it('auto-delta only reads the latest scope and reports a disappeared region', async () => {
    snapshotAction({ region: '#a' }, ctx)
    document.querySelector('#b button')!.textContent = 'outside secret'
    expect(autoDelta(ctx)).toBe('')
    document.querySelector('#a button')!.textContent = 'inside change'
    expect(autoDelta(ctx)).toContain('inside change')
    document.querySelector('#a')!.remove()
    const message = autoDelta(ctx)
    expect(message).toContain('原快照区域已消失')
    expect(message).not.toContain('outside secret')
  })
})
