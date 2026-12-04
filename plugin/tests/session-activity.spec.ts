import { describe, expect, it } from 'vitest'
import { SessionActivity } from '../src/extension-sessions.ts'

describe('SessionActivity', () => {
  it('reports unknown before any prompt and follows the latest speaker', () => {
    const activity = new SessionActivity()
    expect(activity.sourceOf('s1')).toBe('unknown')
    activity.noteSidebarPrompt('s1', 'req-1')
    expect(activity.sourceOf('s1')).toBe('sidebar')
    activity.noteWebPrompt('s1')
    expect(activity.sourceOf('s1')).toBe('web')
    activity.noteSidebarPrompt('s1', 'req-2')
    expect(activity.sourceOf('s1')).toBe('sidebar')
  })

  it('tracks sessions independently and ignores empty ids', () => {
    const activity = new SessionActivity()
    activity.noteSidebarPrompt('a', 'req-a')
    activity.noteWebPrompt('b')
    expect(activity.sourceOf('a')).toBe('sidebar')
    expect(activity.sourceOf('b')).toBe('web')
    expect(activity.sourceOf('c')).toBe('unknown')
    activity.noteSidebarPrompt(undefined, undefined)
    activity.noteWebPrompt('')
    expect(activity.sourceOf(undefined)).toBe('unknown')
    expect(activity.sourceOf('')).toBe('unknown')
  })

  it('attributes prompt identities minted by the bridge only', () => {
    const activity = new SessionActivity()
    activity.noteSidebarPrompt('s1', 'mine')
    expect(activity.isSidebarRequest('mine')).toBe(true)
    expect(activity.isSidebarRequest('theirs')).toBe(false)
    expect(activity.isSidebarRequest(undefined)).toBe(false)
  })

  it('bounds the tracked-request set so it cannot grow for the process life', () => {
    const activity = new SessionActivity()
    // Push past the 200-entry bound; the earliest entries must fall out.
    for (let index = 0; index < 260; index += 1) activity.noteSidebarPrompt('s1', `req-${index}`)
    expect(activity.isSidebarRequest('req-259')).toBe(true)
    expect(activity.isSidebarRequest('req-0')).toBe(false)
  })

  it('clears everything', () => {
    const activity = new SessionActivity()
    activity.noteSidebarPrompt('s1', 'req')
    activity.clear()
    expect(activity.sourceOf('s1')).toBe('unknown')
    expect(activity.isSidebarRequest('req')).toBe(false)
  })
})
