// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { progressLabel } from '../src/panel/progress.ts'
import type { Row } from '../src/panel/events.ts'
import { setMessageSource } from '../src/panel/i18n.ts'

/** Copy the panel shows when the Chinese bundle is active. */
const ZH: Record<string, string> = {
  'progress.thinking': '正在思考',
  'progress.acting': '正在操作页面',
  'progress.collecting': '正在整理结果',
}

beforeEach(() => { setMessageSource({ getMessage: (key) => ZH[key] ?? '' }) })
afterEach(() => { setMessageSource(undefined) })

describe('progressLabel', () => {
  it('无消息时是「正在思考」', () => {
    expect(progressLabel([])).toBe('正在思考')
  })

  it('工具运行中是「正在操作页面」', () => {
    const rows: Row[] = [{ seq: 1, kind: 'tool', text: '读取页面', status: 'running' }]
    expect(progressLabel(rows)).toBe('正在操作页面')
  })

  it('工具完成后是「正在整理结果」', () => {
    const rows: Row[] = [{ seq: 1, kind: 'tool', text: '读取页面', status: 'complete' }]
    expect(progressLabel(rows)).toBe('正在整理结果')
  })

  it('用户/助手消息后回到「正在思考」', () => {
    const rows: Row[] = [{ seq: 1, kind: 'assistant', text: 'hi' }]
    expect(progressLabel(rows)).toBe('正在思考')
  })
})

describe('progressLabel with an English bundle', () => {
  it('follows the active locale', () => {
    setMessageSource({
      getMessage: (key) => ({
        'progress.thinking': 'Thinking',
        'progress.acting': 'Operating the page',
        'progress.collecting': 'Collecting results',
      } as Record<string, string>)[key] ?? '',
    })
    expect(progressLabel([])).toBe('Thinking')
    expect(progressLabel([{ seq: 1, kind: 'tool', text: 'x', status: 'running' }])).toBe('Operating the page')
  })
})
