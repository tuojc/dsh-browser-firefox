import { describe, expect, it } from 'vitest'
import { versionsCompatible } from '../src/protocol.ts'

describe('versionsCompatible', () => {
  it('accepts identical versions', () => {
    expect(versionsCompatible('0.5.5', '0.5.5')).toBe(true)
    expect(versionsCompatible('1.0.0', '1.0.0')).toBe(true)
  })

  it('accepts a fourth segment differing on either side', () => {
    // 这正是加第 4 段的目的：只改一端时不必同时发版。
    expect(versionsCompatible('0.5.5.1', '0.5.5')).toBe(true)
    expect(versionsCompatible('0.5.5', '0.5.5.1')).toBe(true)
    expect(versionsCompatible('0.5.5.2', '0.5.5.1')).toBe(true)
    expect(versionsCompatible('0.5.5.10', '0.5.5.3')).toBe(true)
  })

  it('allows either side to update first inside the reviewed peer range', () => {
    expect(versionsCompatible('0.5.7', '0.5.8')).toBe(true)
    expect(versionsCompatible('0.5.8', '0.5.7')).toBe(true)
    expect(versionsCompatible('0.5.9', '0.5.7')).toBe(true)
    expect(versionsCompatible('0.5.7.1', '0.5.8')).toBe(true)
  })

  it('enforces the mixed-release range boundaries', () => {
    expect(versionsCompatible('0.5.6', '0.5.8')).toBe(false)
    expect(versionsCompatible('0.5.8', '0.5.6')).toBe(false)
    expect(versionsCompatible('0.6.0', '0.5.8')).toBe(false)
    expect(versionsCompatible('0.5.8', '0.6.0')).toBe(false)
  })

  it('rejects a difference in any of the first three segments', () => {
    expect(versionsCompatible('0.5.5', '0.5.6')).toBe(false)
    expect(versionsCompatible('0.5.5', '0.6.5')).toBe(false)
    expect(versionsCompatible('0.5.5', '1.5.5')).toBe(false)
    // 第 4 段不同也救不回前三段的差异。
    expect(versionsCompatible('0.5.5.9', '0.5.6.1')).toBe(false)
  })

  it('compares strictly when either side has fewer than three segments', () => {
    // 两段版本不说明属于哪个补丁线，当成前缀会静默接受真正不同的构建。
    expect(versionsCompatible('0.5', '0.5.5')).toBe(false)
    expect(versionsCompatible('0.5.5', '0.5')).toBe(false)
    expect(versionsCompatible('0.5', '0.5')).toBe(true)
  })

  it('does not crash on unusual shapes', () => {
    expect(versionsCompatible('0.5.5-beta', '0.5.5')).toBe(false)
    expect(versionsCompatible('', '0.5.5')).toBe(false)
    expect(versionsCompatible('0.5.5.1.2', '0.5.5.1')).toBe(true)
    expect(versionsCompatible('0.5.5.1.2', '0.5.5.9')).toBe(true)
  })
})
