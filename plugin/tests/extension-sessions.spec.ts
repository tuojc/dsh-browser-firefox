import { describe, expect, it } from 'vitest'
import {
  ExtensionSessionRegistry,
  FollowedSessions,
  owningSessionId,
  resolveInteractionOwnership,
} from '../src/extension-sessions.ts'

describe('ExtensionSessionRegistry', () => {
  it('notes and checks session ids', () => {
    const registry = new ExtensionSessionRegistry()
    expect(registry.has('s1')).toBe(false)
    registry.note('s1')
    expect(registry.has('s1')).toBe(true)
    expect(registry.has('s2')).toBe(false)
    registry.clear()
    expect(registry.has('s1')).toBe(false)
  })

  it('ignores undefined and empty ids', () => {
    const registry = new ExtensionSessionRegistry()
    registry.note(undefined)
    registry.note('')
    expect(registry.has(undefined)).toBe(false)
    expect(registry.has('')).toBe(false)
  })
})

describe('FollowedSessions', () => {
  it('owns a session while a follow stream is open, reference-counted', () => {
    const followed = new FollowedSessions()
    expect(followed.has('s1')).toBe(false)
    followed.open('s1')
    expect(followed.has('s1')).toBe(true)
    followed.open('s1')
    followed.close('s1')
    expect(followed.has('s1')).toBe(true)
    followed.close('s1')
    expect(followed.has('s1')).toBe(false)
  })

  it('ignores empty ids, tolerates stray closes, and clears wholesale', () => {
    const followed = new FollowedSessions()
    followed.open(undefined)
    followed.open('')
    followed.close('missing')
    expect(followed.has('')).toBe(false)
    followed.open('s1')
    followed.clear()
    expect(followed.has('s1')).toBe(false)
  })
})

describe('owningSessionId', () => {
  const registry = new ExtensionSessionRegistry()
  registry.note('root')
  const followed = new FollowedSessions()
  const sources = { driven: registry, followed }
  const parents: Record<string, string> = { child: 'root', grandchild: 'child', deep1: 'deep2', deep2: 'deep3' }
  const parentOf = (id: string): string | undefined => parents[id]

  it('returns the asking session when it is owned directly', () => {
    expect(owningSessionId('root', sources, parentOf)).toBe('root')
  })

  it('inherits an owned ancestor for subagent child sessions', () => {
    expect(owningSessionId('child', sources, parentOf)).toBe('root')
    expect(owningSessionId('grandchild', sources, parentOf)).toBe('root')
  })

  it('never claims an unrelated chain', () => {
    expect(owningSessionId('stranger', sources, parentOf)).toBeUndefined()
    expect(owningSessionId(undefined, sources, parentOf)).toBeUndefined()
  })

  it('honours followed sessions as owners', () => {
    followed.open('watched')
    expect(owningSessionId('watched', sources, parentOf)).toBe('watched')
    followed.close('watched')
    expect(owningSessionId('watched', sources, parentOf)).toBeUndefined()
  })

  it('works without a parent lookup and stops at the depth cap', () => {
    expect(owningSessionId('child', sources)).toBeUndefined()
    expect(owningSessionId('deep1', sources, parentOf)).toBeUndefined()
  })

  it('survives a parent cycle', () => {
    const cyclic = (id: string): string | undefined => (id === 'a' ? 'b' : 'a')
    expect(owningSessionId('a', sources, cyclic)).toBeUndefined()
  })
})

describe('resolveInteractionOwnership', () => {
  const registry = new ExtensionSessionRegistry()
  registry.note('root')
  const sources = { driven: registry }
  const parentOf = (id: string): string | undefined => (id === 'child' ? 'root' : undefined)

  it('reports the owned session id and the failing gate', () => {
    expect(resolveInteractionOwnership({
      webAnswersInteractions: false, hasExtensionConnection: true, clientSupports: true, uiAttached: true, activeSource: 'unknown', sessionId: 'child', sources, parentOf,
    })).toEqual({ owned: true, sessionId: 'root' })
    expect(resolveInteractionOwnership({
      webAnswersInteractions: false, hasExtensionConnection: false, clientSupports: true, uiAttached: true, activeSource: 'unknown', sessionId: 'root', sources, parentOf,
    })).toEqual({ owned: false, reason: 'no-connection' })
    expect(resolveInteractionOwnership({
      webAnswersInteractions: false, hasExtensionConnection: true, clientSupports: false, uiAttached: true, activeSource: 'unknown', sessionId: 'root', sources, parentOf,
    })).toEqual({ owned: false, reason: 'unsupported-client' })
    expect(resolveInteractionOwnership({
      webAnswersInteractions: false, hasExtensionConnection: true, clientSupports: true, uiAttached: true, activeSource: 'unknown', sessionId: 'foreign', sources, parentOf,
    })).toEqual({ owned: false, reason: 'not-owned' })
    // A socket with no attached panel cannot show a card.
    expect(resolveInteractionOwnership({
      webAnswersInteractions: false, hasExtensionConnection: true, clientSupports: true, uiAttached: false, activeSource: 'unknown', sessionId: 'root', sources, parentOf,
    })).toEqual({ owned: false, reason: 'no-panel' })
  })

  it('routes the card to whichever UI spoke last', () => {
    // The sidebar drove the session, so its card belongs in the sidebar even
    // though a dsh web client is live (regression: 0.5.2 handed it to web).
    expect(resolveInteractionOwnership({
      webAnswersInteractions: true, hasExtensionConnection: true, clientSupports: true, uiAttached: true, activeSource: 'sidebar', sessionId: 'root', sources, parentOf,
    })).toEqual({ owned: true, sessionId: 'root' })
    // dsh web spoke last (or never anything): web keeps the card.
    expect(resolveInteractionOwnership({
      webAnswersInteractions: true, hasExtensionConnection: true, clientSupports: true, uiAttached: true, activeSource: 'web', sessionId: 'root', sources, parentOf,
    })).toEqual({ owned: false, reason: 'recently-web' })
    expect(resolveInteractionOwnership({
      webAnswersInteractions: true, hasExtensionConnection: true, clientSupports: true, uiAttached: true, activeSource: 'unknown', sessionId: 'root', sources, parentOf,
    })).toEqual({ owned: false, reason: 'recently-web' })
    // No web client at all: the sidebar keeps it whatever the activity says.
    expect(resolveInteractionOwnership({
      webAnswersInteractions: false, hasExtensionConnection: true, clientSupports: true, uiAttached: true, activeSource: 'web', sessionId: 'root', sources, parentOf,
    })).toEqual({ owned: true, sessionId: 'root' })
  })

  it('answers the extension-only gates before blaming the web client', () => {
    // A missing socket is reported as such even when dsh web is live too.
    expect(resolveInteractionOwnership({
      webAnswersInteractions: true, hasExtensionConnection: false, clientSupports: true, uiAttached: true, activeSource: 'sidebar', sessionId: 'root', sources, parentOf,
    })).toEqual({ owned: false, reason: 'no-connection' })
    expect(resolveInteractionOwnership({
      webAnswersInteractions: true, hasExtensionConnection: true, clientSupports: false, uiAttached: true, activeSource: 'sidebar', sessionId: 'root', sources, parentOf,
    })).toEqual({ owned: false, reason: 'unsupported-client' })
    // Presence outranks activity: a sidebar that spoke last but has no panel
    // open cannot show the card.
    expect(resolveInteractionOwnership({
      webAnswersInteractions: true, hasExtensionConnection: true, clientSupports: true, uiAttached: false, activeSource: 'sidebar', sessionId: 'root', sources, parentOf,
    })).toEqual({ owned: false, reason: 'no-panel' })
  })
})
