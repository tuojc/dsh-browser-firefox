// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { App } from '../src/panel/App.tsx'
import { t } from '../src/panel/i18n.ts'
import { clearMessages, useChineseMessages } from './helpers/zh-messages.ts'

const api = vi.hoisted(() => ({
  rpc: vi.fn(), onStatus: vi.fn(), openStream: vi.fn(), requestStatus: vi.fn(),
  onUpdateAvailable: () => () => {}, onQuestion: () => () => {}, onApproval: () => () => {},
}))
vi.mock('../src/panel/api.ts', async (original) => ({
  ...await original<typeof import('../src/panel/api.ts')>(),
  connectPanel: () => api,
}))

const titles = ['Firefox 首页', '研究笔记', 'FireFox 设置']
const reply = { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: 'hello' }] } } }
const scrollTo = vi.fn()
let root: Root
let container: HTMLElement
let follow: (frame: unknown) => void

function get<T extends HTMLElement = HTMLElement>(selector: string): T {
  const el = container.querySelector<T>(selector)
  expect(el, selector).not.toBeNull()
  return el!
}

async function click(selector: string): Promise<void> {
  await act(async () => get(selector).click())
}

async function type(value: string): Promise<void> {
  const input = get<HTMLInputElement>('[role=combobox]')
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

async function press(key: string, isComposing = false): Promise<void> {
  await act(async () => {
    get('[role=combobox]').dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key, isComposing }))
  })
}

async function scroll(top: number): Promise<void> {
  const view = get('.messages')
  await act(async () => {
    view.scrollTop = top
    view.dispatchEvent(new Event('scroll'))
  })
}

beforeEach(async () => {
  vi.clearAllMocks()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('browser', {
    permissions: { contains: vi.fn().mockResolvedValue(true) },
    storage: { local: { get: vi.fn().mockResolvedValue({}), set: vi.fn().mockResolvedValue(undefined) } },
    runtime: { getManifest: () => ({ version: '0.5.9' }) },
    tabs: { query: vi.fn().mockResolvedValue([]) },
  })
  vi.stubGlobal('ResizeObserver', undefined)
  Object.defineProperty(HTMLElement.prototype, 'scrollTo', { configurable: true, value: scrollTo })
  useChineseMessages()
  api.onStatus.mockImplementation((listener) => {
    listener('connected', null, null)
    return () => {}
  })
  const items = titles.map((title, i) => ({ sessionId: `s${i}`, updatedAt: 10 - i, projections: { values: { title } } }))
  api.rpc.mockImplementation(async (method: string) => {
    if (method === 'session/list') return { items }
    if (method === 'session/create') return { sessionId: 'new' }
    return {}
  })
  api.openStream.mockImplementation((method, _args, callback) => {
    if (method === 'workspace/follow') {
      callback({ type: 'baseline', value: { items: [{ title: 'browser-sessions', sessionIds: items.map((s) => s.sessionId) }] } })
    } else if (method === 'session/follow') follow = callback
    return () => {}
  })
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  await act(async () => { root.render(createElement(App)) })
  expect(get('.context-copy strong').textContent).toBe(titles[0])
  Object.defineProperties(get('.messages'), { scrollHeight: { value: 800 }, clientHeight: { value: 200 } })
  scrollTo.mockClear()
  api.rpc.mockClear()
  api.openStream.mockClear()
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  delete (HTMLElement.prototype as Partial<HTMLElement>).scrollTo
  clearMessages()
  vi.unstubAllGlobals()
})

describe('Conversation picker', () => {
  it('filters loaded titles locally, clears, navigates and selects without interrupting IME input', async () => {
    await click('.context-switcher')
    const input = get('[role=combobox]')
    expect(document.activeElement).toBe(input)
    expect(input.getAttribute('aria-controls')).toBe(get('.session-options').id)
    await type('not found')
    expect(get('.session-picker-empty').textContent).toBe(t('session.noMatches'))
    expect(input.hasAttribute('aria-activedescendant')).toBe(false)
    await press('Enter')
    await click('.session-clear')
    expect(document.activeElement).toBe(input)
    expect(container.querySelectorAll('.session-options button')).toHaveLength(3)
    await type(' FIREfox ')
    expect(container.querySelectorAll('.session-options button')).toHaveLength(2)
    await press('ArrowUp')
    expect(document.getElementById(input.getAttribute('aria-activedescendant')!)?.textContent).toBe(titles[2])
    await press('ArrowDown')
    expect(get('.session-options .highlight').textContent).toBe(titles[0])
    await press('ArrowDown')
    await press('Enter', true)
    await press('Escape', true)
    expect(document.activeElement).toBe(input)
    expect(api.rpc).not.toHaveBeenCalled()
    expect(api.openStream).not.toHaveBeenCalled()
    await press('Enter')
    expect(get('.context-copy strong').textContent).toBe(titles[2])
    expect(api.openStream).toHaveBeenCalledTimes(1)
    expect(document.activeElement).toBe(get('.context-switcher'))
    expect(container.querySelector('.session-picker')).toBeNull()
  })

  it('resets search on close, restores focus after Escape and does not steal outside focus', async () => {
    await click('.context-switcher')
    await type('研究')
    expect(get('.session-options .highlight').textContent).toBe(titles[1])
    await press('Escape')
    expect(document.activeElement).toBe(get('.context-switcher'))
    await click('.context-switcher')
    expect(get<HTMLInputElement>('[role=combobox]').value).toBe('')
    await act(async () => get('textarea').focus())
    expect(container.querySelector('.session-picker')).toBeNull()
    expect(document.activeElement).toBe(get('textarea'))
  })
})

describe('New replies while reading history', () => {
  it('signals only live assistant replies, preserves position, and clears on jump or manual return', async () => {
    await scroll(100)
    await act(async () => {
      follow({ type: 'snapshot', records: [{ type: 'event', event: reply }] })
      follow({ type: 'event', event: { type: 'tool/call', data: { name: 'browser_snapshot' } } })
    })
    expect(get('.jump-bottom').textContent).toBe('')
    expect(get('.messages').contains(get('.jump-bottom'))).toBe(false)
    await act(async () => follow({ type: 'event', event: reply }))
    expect(get('.jump-bottom').textContent).toBe(t('msg.newReply'))
    expect(scrollTo).not.toHaveBeenCalled()
    await click('.jump-bottom')
    expect(scrollTo).toHaveBeenCalledWith({ top: 800, behavior: 'instant' })
    expect(container.querySelector('.jump-bottom')).toBeNull()
    await scroll(200)
    expect(get('.jump-bottom').textContent).toBe('')
    await act(async () => follow({ type: 'event', event: reply }))
    await scroll(600)
    await scroll(100)
    expect(get('.jump-bottom').textContent).toBe('')
  })

  it('clears the indicator on switch or creation, ignoring old session events', async () => {
    for (const selector of ['.session-options button:nth-child(2)', '.session-picker-new']) {
      await scroll(50)
      const oldFollow = follow
      await act(async () => follow({ type: 'event', event: reply }))
      expect(get('.jump-bottom').textContent).toBe(t('msg.newReply'))
      await click('.context-switcher')
      await click(selector)
      expect(container.querySelector('.jump-bottom')).toBeNull()
      await scroll(100)
      await act(async () => oldFollow({ type: 'event', event: reply }))
      expect(get('.jump-bottom').textContent).toBe('')
    }
  })
})
