// @vitest-environment jsdom
/**
 * Per-session tab state, now holding model-named groups.
 *
 * The regression this guards is visible in the tab strip: one conversation that
 * browsed bilibili.com and then operated a LAN appliance ended up with both in
 * a single group named `bilibili.com`. Groups are now records the model names,
 * so a session can own several without one overwriting another.
 *
 * @module
 */

import { describe, expect, it } from 'vitest'
import { TabSessionManager, pushTab } from '../src/background/session-state.ts'

describe('TabSessionManager', () => {
  it('creates fresh state per session and switches without wiping others', () => {
    const m = new TabSessionManager()
    const a = m.ensure('A')
    a.useTab(11, true)
    a.addGroup({ id: 100, name: 'bilibili.com' })

    const b = m.ensure('B')
    expect(b.workingTabId).toBeUndefined()
    expect(b.groups).toEqual([])
    expect(b.tabStack).toEqual([])

    // A delayed action should still mutate the original object, not the newly current B.
    a.useTab(12, true)
    expect(m.current()).toBe(b)
    expect(b.workingTabId).toBeUndefined()
    // 切回 A：工作 tab / 各组 / 栈全部恢复。
    const a2 = m.ensure('A')
    expect(a2.workingTabId).toBe(12)
    expect(a2.groups).toEqual([{ id: 100, name: 'bilibili.com' }])
    expect(a2.tabStack).toEqual([11, 12])
  })

  it('keeps several groups per session instead of one', () => {
    const m = new TabSessionManager()
    const state = m.ensure('A')
    state.addGroup({ id: 100, name: 'bilibili.com' })
    state.addGroup({ id: 200, name: 'fnOS' })

    expect(state.groups).toEqual([
      { id: 100, name: 'bilibili.com' },
      { id: 200, name: 'fnOS' },
    ])
    expect(state.ownsTab(1, 100)).toBe(true)
    expect(state.ownsTab(1, 200)).toBe(true)
  })

  it('does not record the same group twice', () => {
    const m = new TabSessionManager()
    const state = m.ensure('A')
    state.addGroup({ id: 100, name: 'bilibili.com' })
    state.addGroup({ id: 100, name: 'bilibili.com' })
    expect(state.groups).toHaveLength(1)
  })

  it('resolves a tab group back to the record that owns it', () => {
    const m = new TabSessionManager()
    const state = m.ensure('A')
    state.addGroup({ id: 100, name: 'bilibili.com' })
    expect(state.groupById(100)).toEqual({ id: 100, name: 'bilibili.com' })
    expect(state.groupById(999)).toBeUndefined()
    expect(state.groupById(undefined)).toBeUndefined()
  })

  it('keeps an anonymous session for calls without a sessionId', () => {
    const m = new TabSessionManager()
    const anon = m.ensure(undefined)
    anon.workingTabId = 5
    anon.addGroup({ id: 100, name: 'bilibili.com' })
    m.ensure('A')
    expect(m.ensure(undefined).workingTabId).toBe(5)
    expect(m.current().workingTabId).toBe(5)
    expect(anon.groups).toEqual([{ id: 100, name: 'bilibili.com' }])
  })

  it('removeTab forgets the tab in every session', () => {
    const m = new TabSessionManager()
    const a = m.ensure('A')
    a.useTab(10, true)
    a.useTab(11, true)
    const b = m.ensure('B')
    b.workingTabId = 11 // 同一 tab 被两个 session 引用的情况也要清
    pushTab(b.tabStack, 11)

    m.removeTab(11)
    expect(m.ensure('A').workingTabId).toBeUndefined()
    expect(m.ensure('A').tabStack).toEqual([10])
    expect(a.ownsTab(11, undefined)).toBe(false)
    expect(m.ensure('B').workingTabId).toBeUndefined()
    expect(m.ensure('B').tabStack).toEqual([])
  })

  it('removeGroup drops one dead group, leaving the others intact', () => {
    const m = new TabSessionManager()
    const a = m.ensure('A')
    a.workingTabId = 11
    a.addGroup({ id: 100, name: 'bilibili.com' })
    a.addGroup({ id: 200, name: 'fnOS' })
    const b = m.ensure('B')
    b.addGroup({ id: 300, name: 'arxiv' })

    // 该组死了（用户关掉了它的所有 tab）：只清它。
    m.removeGroup(200)
    expect(a.groups).toEqual([{ id: 100, name: 'bilibili.com' }])
    expect(a.ownsTab(1, 200)).toBe(false)
    expect(a.ownsTab(1, 100)).toBe(true)
    expect(a.workingTabId).toBe(11)
    expect(b.groups).toEqual([{ id: 300, name: 'arxiv' }])
  })

  it('does not turn navigation history into ownership', () => {
    const m = new TabSessionManager()
    const a = m.ensure('A')
    a.useTab(3, true)
    const b = m.ensure('B')
    b.addGroup({ id: 300, name: 'arxiv' })
    a.useTab(7)
    a.useTab(8)
    expect(a.tabStack).toEqual([3, 7, 8])
    expect(a.ownsTab(3, undefined)).toBe(true)
    expect(b.ownsTab(3, undefined)).toBe(false)
    expect(a.ownsTab(7, 300)).toBe(false)
    expect(a.ownsTab(8, undefined)).toBe(false)
  })

  it('invalidates a capture when a working tab is left and later revisited', () => {
    const state = new TabSessionManager().ensure('A')
    state.useTab(11)
    const first = state.workingTabRevision
    state.useTab(11)
    expect(state.workingTabRevision).toBe(first)
    state.useTab(12)
    state.useTab(11)
    expect(state.workingTabRevision).toBe(first + 2)
  })
})

describe('pushTab', () => {
  it('dedupes and keeps most recent last', () => {
    const stack: number[] = []
    pushTab(stack, 1)
    pushTab(stack, 2)
    pushTab(stack, 1)
    expect(stack).toEqual([2, 1])
  })
})
