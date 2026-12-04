/**
 * Test double for `browser.i18n` backed by the real zh_CN bundle.
 *
 * Panel copy now comes from `t()`, so a test that asserts on wording needs the
 * message source wired up. Reading the shipped bundle (rather than hardcoding
 * strings per test) means the assertions also fail when a translation is
 * accidentally changed.
 *
 * @module
 */

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { setMessageSource } from '../../src/panel/i18n.ts'

interface Bundle {
  [key: string]: { message?: string }
}

let bundle: Bundle | undefined

/** Load (once) the zh_CN catalogue shipped in `_locales`. */
function zhBundle(): Bundle {
  bundle ??= JSON.parse(readFileSync(join(process.cwd(), '_locales', 'zh_CN', 'messages.json'), 'utf8')) as Bundle
  return bundle
}

/** Install the zh_CN bundle as the active message source. */
export function useChineseMessages(): void {
  const source = zhBundle()
  setMessageSource({
    getMessage: (key, substitutions) => {
      const value = source[key]?.message
      if (value === undefined) return ''
      if (substitutions === undefined) return value
      const list = Array.isArray(substitutions) ? substitutions : [substitutions]
      return list.reduce((text, item, index) => text.split(`$${index + 1}`).join(item), value)
    },
  })
}

/** Restore the ambient source. */
export function clearMessages(): void {
  setMessageSource(undefined)
}
