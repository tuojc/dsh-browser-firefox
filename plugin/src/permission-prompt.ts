/**
 * Current browser-tool permission as a dynamic system-prompt section.
 *
 * The extension owns the setting and reports changes over the bridge. Keeping
 * the level here lets DSH update the model's system prompt on its next step
 * without sending a visible user message or starting another turn.
 *
 * @module
 */

export type BrowserPermissionLevel = 'locked' | 'read' | 'readwrite'

export const PERMISSION_SECTION_NAME = 'browser:permission'
export const PERMISSION_REPLACEMENT = 'The browser automation permission level has changed. The rules below apply immediately and replace any earlier permission assumptions.'

const RULES: Record<BrowserPermissionLevel, string> = {
  locked: 'Browser automation is locked. Do not navigate, click, type, submit forms, or otherwise change pages. Ask the user to change the permission level if an action is required.',
  read: 'Browser permission is read-only. You may inspect pages and tabs, but do not click, type, submit forms, or modify pages.',
  readwrite: 'Browser permission is read/write. Page interactions are allowed, subject to the host approval policy.',
}

/** Validate one wire value without trusting the extension. */
export function parseBrowserPermissionLevel(value: unknown): BrowserPermissionLevel | undefined {
  return value === 'locked' || value === 'read' || value === 'readwrite' ? value : undefined
}

/** Mutable permission state rendered into the system prompt. */
export class BrowserPermissionPrompt {
  private level: BrowserPermissionLevel | undefined
  private changed = false
  private initialized = false

  /**
   * Apply one permission level.
   * @returns false for an unknown level or when the level did not change.
   */
  set(value: unknown): boolean {
    const next = parseBrowserPermissionLevel(value)
    if (next === undefined || next === this.level) return false
    const first = !this.initialized
    this.initialized = true
    this.level = next
    if (!first) this.changed = true
    return true
  }

  /** Empty before the extension first reports a level. */
  text(): string {
    if (this.level === undefined) return ''
    const lead = this.changed
      ? 'The user changed the browser automation permission level.'
      : 'The current browser automation permission level is in effect.'
    return `${lead}\nCurrent level: "${this.level}". ${RULES[this.level]} Always use this current level; do not assume a permission that applied earlier.`
  }
}
