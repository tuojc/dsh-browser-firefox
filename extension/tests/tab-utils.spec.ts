// @vitest-environment jsdom
/**
 * Whether a click adopts link semantics.
 *
 * This predicate lives between the model's intent and the browser: getting it
 * wrong turns "open the context menu" into "open a new tab", and the page never
 * sees the gesture. It is pure, so it can be pinned directly.
 *
 * @module
 */

import { describe, expect, it } from 'vitest'
import { isPlainLeftClick } from '../src/background/tab-utils.ts'

describe('isPlainLeftClick', () => {
  it('treats an argument-less click as a plain left click', () => {
    expect(isPlainLeftClick({})).toBe(true)
    expect(isPlainLeftClick({ index: 3 })).toBe(true)
  })

  it('accepts explicitly left, single, unmodified clicks', () => {
    expect(isPlainLeftClick({ button: 'left', clickCount: 1, modifiers: [] })).toBe(true)
  })

  it('refuses right and middle clicks, which want menus and autoscroll', () => {
    expect(isPlainLeftClick({ button: 'right' })).toBe(false)
    expect(isPlainLeftClick({ button: 'middle' })).toBe(false)
  })

  it('refuses double clicks', () => {
    expect(isPlainLeftClick({ clickCount: 2 })).toBe(false)
  })

  it('refuses any modifier, because Ctrl/Shift/Meta all change the gesture', () => {
    for (const modifier of ['Ctrl', 'Shift', 'Alt', 'Meta']) {
      expect(isPlainLeftClick({ modifiers: [modifier] })).toBe(false)
    }
  })

  it('refuses a malformed modifier value rather than assuming a plain click', () => {
    expect(isPlainLeftClick({ modifiers: 'Ctrl' })).toBe(false)
    expect(isPlainLeftClick({ modifiers: null })).toBe(false)
  })
})
