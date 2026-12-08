import { describe, expect, it } from 'vitest'
import { BrowserPermissionPrompt, PERMISSION_REPLACEMENT, parseBrowserPermissionLevel } from '../src/permission-prompt.ts'

describe('browser permission prompt', () => {
  it('stays empty until a level is reported', () => {
    expect(new BrowserPermissionPrompt().text()).toBe('')
  })

  it('renders the current level and its behavior rule', () => {
    const prompt = new BrowserPermissionPrompt()
    expect(prompt.set('read')).toBe(true)
    expect(prompt.text()).toContain('Current level: "read"')
    expect(prompt.text()).toContain('The current browser automation permission level')
    expect(prompt.text()).not.toContain('The user changed')
    expect(prompt.text()).toContain('read-only')
    expect(prompt.text()).toContain('do not click')
    expect(PERMISSION_REPLACEMENT).toContain('apply immediately')
  })

  it('rejects unknown levels and unchanged repeats', () => {
    const prompt = new BrowserPermissionPrompt()
    expect(prompt.set('admin')).toBe(false)
    expect(prompt.text()).toBe('')
    expect(prompt.set('read')).toBe(true)
    expect(prompt.set('readwrite')).toBe(true)
    expect(prompt.set('readwrite')).toBe(false)
    expect(prompt.text()).toContain('read/write')
    expect(prompt.text()).toContain('The user changed the browser automation permission level')
    expect(prompt.set('locked')).toBe(true)
    expect(prompt.text()).toContain('locked')
  })

  it('accepts only the three wire values', () => {
    expect(parseBrowserPermissionLevel('locked')).toBe('locked')
    expect(parseBrowserPermissionLevel('read')).toBe('read')
    expect(parseBrowserPermissionLevel('readwrite')).toBe('readwrite')
    expect(parseBrowserPermissionLevel('')).toBeUndefined()
    expect(parseBrowserPermissionLevel(1)).toBeUndefined()
  })
})
