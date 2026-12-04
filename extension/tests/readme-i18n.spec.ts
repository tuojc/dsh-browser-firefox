// @vitest-environment jsdom

/**
 * Bilingual README pairing guard.
 *
 * `README.md` (English) and `README.zh.md` (Chinese) are two renderings of the
 * same document. Nothing else keeps them in step, so a section added to one side
 * silently disappears for readers of the other. This asserts they still describe
 * the same document: matching heading counts at every level, the same fenced code
 * blocks, and a language switcher pointing at each other.
 *
 * It deliberately does not compare prose — translation wording may differ — only
 * structure that translation never changes.
 *
 * @module
 */

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const repoRoot = join(process.cwd(), '..')
const enPath = join(repoRoot, 'README.md')
const zhPath = join(repoRoot, 'README.zh.md')

function read(path: string): string {
  return readFileSync(path, 'utf8')
}

/** Headings outside fenced code blocks, with their level. */
function headingsOf(markdown: string): { level: number; text: string }[] {
  const headings: { level: number; text: string }[] = []
  let inFence = false
  for (const line of markdown.split(/\r?\n/)) {
    if (line.trimStart().startsWith('```')) {
      inFence = !inFence
      continue
    }
    if (inFence) continue
    const match = /^(#{1,6})\s+(.*)$/.exec(line)
    if (match !== null) headings.push({ level: (match[1] as string).length, text: (match[2] as string).trim() })
  }
  return headings
}

/** Number of fenced code blocks (opening fences only). */
function fenceCount(markdown: string): number {
  return markdown.split(/\r?\n/).filter((line) => line.trimStart().startsWith('```')).length / 2
}

describe('README 中英双语一致性', () => {
  const en = read(enPath)
  const zh = read(zhPath)

  it('两侧用语言切换链接互相指向', () => {
    expect(en).toContain('(README.zh.md)')
    expect(zh).toContain('(README.md)')
  })

  it('章节层级与数量一致', () => {
    const enHeadings = headingsOf(en)
    const zhHeadings = headingsOf(zh)
    expect(zhHeadings.length, '两侧章节数量不同').toBe(enHeadings.length)
    // 层级序列必须相同：标题文案是译文，但结构不该被翻译改变。
    expect(zhHeadings.map((h) => h.level)).toEqual(enHeadings.map((h) => h.level))
  })

  it('代码块数量一致', () => {
    expect(fenceCount(zh)).toBe(fenceCount(en))
  })

  it('英文版不残留成段中文（标题与正文）', () => {
    // 允许引用附加组件的中文名（搜索指引、AMO 链接），用引号括起来的部分不是漏译；
    // 其余成句中文说明英文版有段落没翻译。
    const withoutQuotedNames = en.replace(/"[^"]*"/g, '""').replace(/\([^)]*[\u4e00-\u9fff][^)]*\)/g, '()')
    const proseLines = withoutQuotedNames.split(/\r?\n/).filter((line) => /[\u4e00-\u9fff]{4,}/.test(line))
    expect(proseLines, `英文版疑似残留中文：\n${proseLines.slice(0, 3).join('\n')}`).toHaveLength(0)
  })
})
