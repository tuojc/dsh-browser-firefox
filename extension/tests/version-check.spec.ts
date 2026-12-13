// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { versionMismatch } from '../src/panel/version-check.ts'
import { setMessageSource } from '../src/panel/i18n.ts'

beforeEach(() => {
  setMessageSource({
    getMessage: (key) => (key === 'version.unknown'
      ? '未知（插件版本过旧）'
      : key === 'version.disconnected' ? '未连接' : ''),
  })
})
afterEach(() => { setMessageSource(undefined) })

describe('versionMismatch', () => {
  it('flags only when both versions are known and incompatible', () => {
    expect(versionMismatch('0.4.6', '0.4.6')).toBe(false)
    expect(versionMismatch('0.4.6', '0.4.5')).toBe(true)
    // 旧插件不带版本号：无法判断，不提示
    expect(versionMismatch('0.4.6', null)).toBe(false)
    expect(versionMismatch('0.4.6', undefined)).toBe(false)
    expect(versionMismatch('0.4.6', '')).toBe(false)
  })

  it('accepts mixed versions inside the supported peer range', () => {
    expect(versionMismatch('0.5.8', '0.5.7')).toBe(false)
    expect(versionMismatch('0.5.7', '0.5.8')).toBe(false)
    expect(versionMismatch('0.5.8', '0.5.6')).toBe(true)
    expect(versionMismatch('0.5.8', '0.6.0')).toBe(true)
  })

  it('accepts a fourth segment, so one component can ship alone', () => {
    // 加第 4 段的目的：只改扩展时不必同时给插件发版。
    expect(versionMismatch('0.5.5.1', '0.5.5')).toBe(false)
    expect(versionMismatch('0.5.5.2', '0.5.5.1')).toBe(false)
    expect(versionMismatch('0.5.5', '0.5.5.1')).toBe(false)
    // 前三段不同仍然报警。
    expect(versionMismatch('0.5.5.1', '0.5.6')).toBe(true)
  })
})

describe('pluginVersionLabel', () => {
  it('已知版本号时直接显示，否则按连接状态解释', async () => {
    const { pluginVersionLabel } = await import('../src/panel/version-check.ts')
    expect(pluginVersionLabel('0.4.8', 'connected')).toBe('0.4.8')
    // 已连接但插件过旧（0.4.6 之前不互带 version）
    expect(pluginVersionLabel(null, 'connected')).toContain('过旧')
    expect(pluginVersionLabel('', 'connected')).toContain('过旧')
    // 未连接时直说未连接，而不是误报「插件过旧」
    expect(pluginVersionLabel(null, 'stopped')).toBe('未连接')
    expect(pluginVersionLabel(null, 'reconnecting')).toBe('未连接')
  })
})
