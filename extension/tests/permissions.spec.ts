// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { permissionLevelHint, permissionLevelLabel, permissionLevelShort } from '../src/panel/permissions.ts'
import { setMessageSource } from '../src/panel/i18n.ts'

/** Minimal catalog stand-in: mirrors the shape `browser.i18n.getMessage` returns. */
function stub(catalog: Record<string, string>): void {
  setMessageSource({ getMessage: (key) => catalog[key] ?? '' })
}

afterEach(() => { setMessageSource(undefined) })

describe('permission level copy', () => {
  const LEVELS = ['locked', 'read', 'readwrite'] as const

  it('resolves a label, short label and hint for every level', () => {
    stub({
      'permission.locked': 'Locked (hands off)',
      'permission.read': 'Read-only (read but do not act)',
      'permission.readwrite': 'Read-write (all allowed)',
      'permission.locked.short': 'Locked',
      'permission.read.short': 'Read-only',
      'permission.readwrite.short': 'Read-write',
      'permission.locked.hint': 'Chat only.',
      'permission.read.hint': 'Reads allowed.',
      'permission.readwrite.hint': 'Everything allowed.',
    })
    for (const level of LEVELS) {
      expect(permissionLevelLabel(level).length).toBeGreaterThan(0)
      expect(permissionLevelShort(level).length).toBeGreaterThan(0)
      expect(permissionLevelHint(level).length).toBeGreaterThan(0)
      // The long label names the short one (e.g. "Locked (hands off)" contains "Locked").
      expect(permissionLevelLabel(level)).toContain(permissionLevelShort(level))
    }
  })

  it('uses the Chinese bundle when it is the active one', () => {
    stub({
      'permission.locked': '锁定（不碰页面）',
      'permission.read': '只读（可读页面，禁止操作）',
      'permission.readwrite': '读写（读取与操作都允许）',
      'permission.locked.short': '锁定',
      'permission.read.short': '只读',
      'permission.readwrite.short': '读写',
    })
    expect(permissionLevelLabel('locked')).toContain('锁定')
    expect(permissionLevelLabel('read')).toContain('只读')
    expect(permissionLevelLabel('readwrite')).toContain('读写')
  })

  it('falls back to the key so a missing translation is visible, not blank', () => {
    stub({})
    expect(permissionLevelLabel('read')).toBe('permission.read')
  })
})
