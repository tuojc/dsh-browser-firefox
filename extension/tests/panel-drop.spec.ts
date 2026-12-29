// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { App } from '../src/panel/App.tsx'
import { readDraft, type Draft } from '../src/panel/attachments.ts'
import { t } from '../src/panel/i18n.ts'
import { clearMessages, useChineseMessages } from './helpers/zh-messages.ts'

const api = vi.hoisted(() => ({
  rpc: vi.fn(),
  onStatus: vi.fn(),
  onUpdateAvailable: vi.fn(() => () => {}),
  onQuestion: vi.fn(() => () => {}),
  onApproval: vi.fn(() => () => {}),
  requestStatus: vi.fn(),
  openStream: vi.fn(() => () => {}),
  updateSettings: vi.fn(),
}))

vi.mock('../src/panel/api.ts', async (original) => ({
  ...await original<typeof import('../src/panel/api.ts')>(),
  connectPanel: () => api,
}))
vi.mock('../src/panel/attachments.ts', async (original) => ({
  ...await original<typeof import('../src/panel/attachments.ts')>(),
  readDraft: vi.fn(),
}))

let root: Root
let container: HTMLDivElement

function element<T extends Element = HTMLElement>(selector: string): T {
  const found = container.querySelector<T>(selector)
  expect(found, selector).not.toBeNull()
  return found!
}

function textDraft(file: File): Draft {
  return { kind: 'file', id: file.name, name: file.name, file }
}

function file(name: string): File {
  return new File(['attachment text'], name, { type: 'text/plain' })
}

// jsdom has no DataTransfer/DragEvent implementation. Supply their browser
// payload shape, but dispatch real bubbling/cancelable events through React DOM.
function transfer(files: File[] = [], types = ['Files']): DataTransfer {
  return { files, types, items: [], dropEffect: 'none' } as unknown as DataTransfer
}

function dispatchDrag(target: Element, type: string, dataTransfer: DataTransfer): Event {
  const event = new Event(type, { bubbles: true, cancelable: true })
  Object.defineProperty(event, 'dataTransfer', { value: dataTransfer })
  target.dispatchEvent(event)
  return event
}

function sendButton(): HTMLButtonElement {
  return element<HTMLButtonElement>(`button[aria-label="${t('composer.send')}"]`)
}

beforeEach(async () => {
  vi.clearAllMocks()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('browser', {
    permissions: { contains: vi.fn().mockResolvedValue(true) },
    storage: { local: { get: vi.fn().mockResolvedValue({}), set: vi.fn().mockResolvedValue(undefined) } },
    runtime: { getManifest: () => ({ version: '0.5.5.1' }) },
    tabs: { query: vi.fn().mockResolvedValue([]) },
  })
  vi.stubGlobal('ResizeObserver', undefined)
  Object.defineProperty(HTMLElement.prototype, 'scrollTo', { configurable: true, value: vi.fn() })
  useChineseMessages()
  api.onStatus.mockImplementation((listener) => {
    listener('connected', null, null)
    return () => {}
  })
  api.rpc.mockImplementation(async (method: string) => {
    if (method === 'session/list') return { items: [] }
    if (method === 'session/create') return { sessionId: 'drop-test-session' }
    if (method === 'bridge/stageFile') return { receiptId: 'receipt-test' }
    return {}
  })
  vi.mocked(readDraft).mockReset().mockImplementation(async (input) => textDraft(input))
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  await act(async () => { root.render(createElement(App)) })
  expect(element<HTMLTextAreaElement>('textarea').disabled).toBe(false)
  await act(async () => { element<HTMLButtonElement>('.empty button').click() })
  expect(api.rpc).toHaveBeenCalledWith('session/create', { request: {} })
  api.rpc.mockClear()
})

afterEach(async () => {
  await act(async () => { root.unmount() })
  container.remove()
  delete (HTMLElement.prototype as Partial<HTMLElement>).scrollTo
  clearMessages()
  vi.unstubAllGlobals()
})

describe('App composer file drag/drop', () => {
  it('persists permission changes for the background to forward without a UI-side RPC', async () => {
    await act(async () => {
      element<HTMLButtonElement>(`button[aria-label="${t('composer.permissionAria')}"]`).click()
      await Promise.resolve()
    })
    const options = [...container.querySelectorAll<HTMLButtonElement>('.perm-option')]
    expect(options).toHaveLength(3)
    await act(async () => {
      options[2]!.click()
      await Promise.resolve()
    })
    expect(api.updateSettings).toHaveBeenCalledWith({ permissionLevel: 'readwrite' })
    expect(api.rpc).not.toHaveBeenCalledWith('bridge/permissionChanged', expect.anything())
  })

  it('recognizes protected file hover, preserves highlight across children, and reads a dropped file into a removable card', async () => {
    const composer = element('.composer-box')
    const textarea = element('textarea')
    const hover = transfer() // Files is present but protected-mode files is empty.
    await act(async () => {
      expect(dispatchDrag(composer, 'dragenter', hover).defaultPrevented).toBe(true)
      expect(dispatchDrag(textarea, 'dragover', hover).defaultPrevented).toBe(true)
    })
    expect(hover.dropEffect).toBe('copy')
    expect(composer.classList.contains('file-drag-active')).toBe(true)
    expect(element('.file-drop-hint').textContent).toBe(t('composer.dropFiles'))
    await act(async () => {
      dispatchDrag(textarea, 'dragenter', hover)
      dispatchDrag(composer, 'dragleave', hover)
    })
    expect(composer.classList.contains('file-drag-active')).toBe(true)

    const document = file('notes.txt')
    await act(async () => {
      expect(dispatchDrag(textarea, 'drop', transfer([document])).defaultPrevented).toBe(true)
    })
    expect(readDraft).toHaveBeenCalledExactlyOnceWith(document, expect.any(Object))
    expect(element('.file-chip-name').textContent).toContain('notes.txt')
    expect(composer.classList.contains('file-drag-active')).toBe(false)
    expect(container.querySelector('.file-drop-hint')).toBeNull()
    await act(async () => { element<HTMLButtonElement>('.chip-close').click() })
    expect(container.querySelector('.file-chip')).toBeNull()
  })

  it('leaves plain text and URL drag/drop defaults untouched', async () => {
    for (const target of [element('textarea'), element('.messages')]) {
      for (const type of ['dragenter', 'dragover', 'drop']) {
        await act(async () => {
          expect(dispatchDrag(target, type, transfer([], ['text/plain', 'text/uri-list'])).defaultPrevented).toBe(false)
        })
      }
    }
    expect(container.querySelector('.file-drop-hint')).toBeNull()
    expect(readDraft).not.toHaveBeenCalled()
  })

  it('prevents file navigation outside the composer without importing the file', async () => {
    await act(async () => {
      dispatchDrag(element('.composer-box'), 'dragenter', transfer())
    })
    await act(async () => {
      const outside = element('.messages')
      expect(dispatchDrag(outside, 'dragover', transfer()).defaultPrevented).toBe(true)
      expect(dispatchDrag(outside, 'drop', transfer([file('outside.txt')])).defaultPrevented).toBe(true)
    })
    expect(readDraft).not.toHaveBeenCalled()
    expect(container.querySelector('.file-drop-hint')).toBeNull()
  })

  it('clears abandoned hover feedback on window blur and dragend', async () => {
    for (const type of ['blur', 'dragend']) {
      await act(async () => { dispatchDrag(element('.composer-box'), 'dragenter', transfer()) })
      expect(container.querySelector('.file-drop-hint')).not.toBeNull()
      await act(async () => { window.dispatchEvent(new Event(type)) })
      expect(container.querySelector('.file-drop-hint')).toBeNull()
    }
  })

  it('reports a failed read, releases its reservation, and accepts subsequent files', async () => {
    vi.mocked(readDraft).mockRejectedValueOnce(new Error('Cannot parse this document'))
    await act(async () => {
      dispatchDrag(element('.composer-box'), 'drop', transfer([file('broken.txt')]))
    })
    expect(element('[role=alert]').textContent).toBe('Cannot parse this document')
    expect(element('.composer-actions [role=status]').textContent).toBe(t('composer.hint'))
    await act(async () => {
      dispatchDrag(element('.composer-box'), 'drop', transfer(['a', 'b', 'c', 'd'].map((name) => file(`${name}.txt`))))
    })
    expect(readDraft).toHaveBeenCalledTimes(5)
    expect(container.querySelectorAll('.file-chip')).toHaveLength(4)
    expect(container.querySelector('[role=alert]')).toBeNull()
    expect(sendButton().disabled).toBe(false)
  })

  it('retains file drafts when DSH staging fails', async () => {
    api.rpc.mockImplementation(async (method: string) => {
      if (method === 'bridge/stageFile') throw new Error('host unavailable')
      return {}
    })
    await act(async () => {
      dispatchDrag(element('.composer-box'), 'drop', transfer([file('keep.pdf')]))
    })
    expect(container.querySelectorAll('.file-chip')).toHaveLength(1)
    await act(async () => {
      sendButton().click()
      await new Promise((resolve) => setTimeout(resolve, 80))
    })
    expect(element('[role=alert]').textContent).toContain(t('att.uploadFailed', ['host unavailable']))
    expect(container.querySelectorAll('.file-chip')).toHaveLength(1)
    expect(api.rpc.mock.calls.some(([method]) => method === 'session/prompt')).toBe(false)
  })

  it('reserves at most four slots across overlapping drops, paste and picker and blocks button/Enter sends until all reads finish', async () => {
    const pending: Array<{ file: File; resolve: (draft: Draft) => void }> = []
    vi.mocked(readDraft).mockImplementation((input) => new Promise((resolve) => { pending.push({ file: input, resolve }) }))
    const composer = element('.composer-box')
    const textarea = element('textarea')
    await act(async () => {
      dispatchDrag(composer, 'drop', transfer([file('one.txt'), file('two.txt')]))
      dispatchDrag(composer, 'drop', transfer([file('three.txt')]))
      const paste = new Event('paste', { bubbles: true, cancelable: true })
      Object.defineProperty(paste, 'clipboardData', { value: transfer([file('four.txt')]) })
      textarea.dispatchEvent(paste)
      expect(paste.defaultPrevented).toBe(true)
      const picker = element<HTMLInputElement>('input[type=file]')
      Object.defineProperty(picker, 'files', { configurable: true, value: [file('overflow.txt')] })
      picker.dispatchEvent(new Event('change', { bubbles: true }))
    })
    expect(readDraft).toHaveBeenCalledTimes(3) // second file in the first batch is queued.
    expect(element('[role=alert]').textContent).toBe(t('err.tooManyAttachments', ['4']))
    expect(sendButton().disabled).toBe(true)
    expect(element('.composer-actions [role=status]').textContent).toBe(t('composer.readingAttachments'))

    // Make a draft available while other reads are pending: empty-input guards
    // must not accidentally make the send-blocking assertion pass.
    await act(async () => { pending[0]!.resolve(textDraft(pending[0]!.file)) })
    expect(container.querySelectorAll('.file-chip')).toHaveLength(1)
    expect(readDraft).toHaveBeenCalledTimes(4)
    await act(async () => {
      sendButton().click()
      textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
      dispatchDrag(composer, 'drop', transfer([file('also-overflow.txt')]))
    })
    expect(api.rpc.mock.calls.some(([method]) => method === 'session/prompt' || method === 'session/create')).toBe(false)
    expect(readDraft).toHaveBeenCalledTimes(4)
    expect(sendButton().disabled).toBe(true)

    await act(async () => {
      for (const item of pending.slice(1)) item.resolve(textDraft(item.file))
    })
    expect(container.querySelectorAll('.file-chip')).toHaveLength(4)
    expect(sendButton().disabled).toBe(false)
    expect(element('.composer-actions [role=status]').textContent).toBe(t('composer.hint'))
    await act(async () => {
      sendButton().click()
      await new Promise((resolve) => setTimeout(resolve, 50))
    })
    expect(api.rpc.mock.calls.filter(([method]) => method === 'session/prompt')).toHaveLength(1)
    const prompt = api.rpc.mock.calls.find(([method]) => method === 'session/prompt')?.[1] as {
      request: { content: Array<{ type: string; receiptId?: string; text?: string }> }
    }
    expect(prompt.request.content).toContainEqual({ type: 'file', receiptId: 'receipt-test' })
    expect(prompt.request.content.find((part) => part.type === 'text')?.text).toBe('')
    expect(api.rpc.mock.calls.filter(([method]) => method === 'bridge/stageFile')).toHaveLength(4)
  })
})
