// @vitest-environment jsdom
/**
 * Locale bundle guard.
 *
 * The locale bundles have no compiler: a key present in one bundle and
 * missing from the other silently falls back to the default locale, so half a
 * dialog can appear in the wrong language. These checks keep the two bundles in
 * lockstep and make sure every key the source actually asks for exists.
 *
 * @module
 */

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { MESSAGE_KEYS, setMessageSource, t } from '../src/panel/i18n.ts'

interface Bundle {
  [key: string]: { message?: string; description?: string; placeholders?: Record<string, { content?: string }> }
}

const packageDir = process.cwd()
const LOCALES = ['en', 'zh_CN'] as const

function readBundle(locale: string): Bundle {
  return JSON.parse(readFileSync(join(packageDir, '_locales', locale, 'messages.json'), 'utf8')) as Bundle
}

afterEach(() => { setMessageSource(undefined) })

describe('_locales bundles', () => {
  const bundles = Object.fromEntries(LOCALES.map((locale) => [locale, readBundle(locale)])) as Record<typeof LOCALES[number], Bundle>

  it('both locales carry exactly the same key set', () => {
    const en = Object.keys(bundles.en).sort()
    const zh = Object.keys(bundles.zh_CN).sort()
    const missingInZh = en.filter((key) => !zh.includes(key))
    const missingInEn = zh.filter((key) => !en.includes(key))
    expect(missingInZh, `zh_CN 缺键: ${missingInZh.join(', ')}`).toHaveLength(0)
    expect(missingInEn, `en 缺键: ${missingInEn.join(', ')}`).toHaveLength(0)
  })

  it('every declared key exists in both bundles and is non-empty', () => {
    for (const locale of LOCALES) {
      for (const key of MESSAGE_KEYS) {
        const entry = bundles[locale][key]
        expect(entry, `${locale} 缺 ${key}`).toBeDefined()
        expect(entry?.message?.trim(), `${locale} 的 ${key} 为空`).toBeTruthy()
      }
    }
  })

  it('every key in the bundles is declared in MESSAGE_KEYS', () => {
    // 反向守卫：新增译文却忘了加进 MESSAGE_KEYS 时，t() 无法引用它，等于死键。
    for (const key of Object.keys(bundles.en)) {
      expect(MESSAGE_KEYS, `${key} 未列入 MESSAGE_KEYS`).toContain(key)
    }
  })

  it('placeholder counts match between locales', () => {
    for (const key of MESSAGE_KEYS) {
      const en = bundles.en[key]?.message ?? ''
      const zh = bundles.zh_CN[key]?.message ?? ''
      const count = (value: string): number => (value.match(/\$\d+/g) ?? []).length
      expect(count(zh), `${key} 的占位符数量与英文不一致`).toBe(count(en))
    }
  })

  it('the add-on summary stays within the AMO limit and carries no Chinese in the English bundle', () => {
    const en = bundles.en.extensionDescription?.message ?? ''
    expect(en.length).toBeLessThanOrEqual(250)
    expect(/[\u4e00-\u9fff]/.test(en), '英文概述里出现了中文').toBe(false)
  })
})

describe('t()', () => {
  it('returns the localized value', () => {
    setMessageSource({ getMessage: (key) => (key === 'progress.thinking' ? 'Thinking' : '') })
    expect(t('progress.thinking')).toBe('Thinking')
  })

  it('falls back to the key so a missing translation is visible, never blank', () => {
    setMessageSource({ getMessage: () => '' })
    expect(t('progress.thinking')).toBe('progress.thinking')
  })

  it('passes substitutions through', () => {
    const seen: (string | string[] | undefined)[] = []
    setMessageSource({
      getMessage: (_key, substitutions) => {
        seen.push(substitutions)
        return 'ok'
      },
    })
    t('progress.thinking', ['a'])
    expect(seen).toEqual([['a']])
  })
})
