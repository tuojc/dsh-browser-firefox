// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { droppedFiles, isFileDrag } from '../src/panel/file-drop.ts'

describe('file drag payloads', () => {
  it('recognizes file drags before files become readable', () => {
    expect(isFileDrag({ types: ['Files'] })).toBe(true)
    expect(isFileDrag({ types: ['text/plain', 'text/uri-list'] })).toBe(false)
  })

  it('reads files in order from the drop payload', () => {
    const files = [new File(['a'], 'a.txt'), new File(['b'], 'b.pptx')]
    const data = { items: [], files } as unknown as DataTransfer
    expect(droppedFiles(data)).toEqual({ files, unsupported: false })
  })

  it('skips directories while retaining readable files', () => {
    const file = new File(['a'], 'a.txt')
    const data = {
      items: [
        { kind: 'file', webkitGetAsEntry: () => ({ isDirectory: true }), getAsFile: () => new File([], 'folder') },
        { kind: 'file', getAsFile: () => file },
        { kind: 'string', getAsFile: () => null },
      ], files: [],
    } as unknown as DataTransfer
    expect(droppedFiles(data)).toEqual({ files: [file], unsupported: true })
  })

  it('reports empty or unreadable file drops', () => {
    expect(droppedFiles({ items: [], files: [] } as unknown as DataTransfer).unsupported).toBe(true)
    expect(droppedFiles({ items: [{ kind: 'file', getAsFile: () => null }], files: [] } as unknown as DataTransfer).unsupported).toBe(true)
  })
})
