import { describe, expect, it, vi } from 'vitest'
import { MAX_FILE_ATTACHMENT_BYTES } from '../src/protocol.ts'
import { StageFileError, stageBridgeFile, type HostFileUploads } from '../src/file-stage.ts'

function fixtureUploads(): { uploads: HostFileUploads; upload: ReturnType<typeof vi.fn>; received: Uint8Array[] } {
  const received: Uint8Array[] = []
  const upload = vi.fn(async ({ data }: { data: AsyncIterable<Uint8Array> }) => {
    for await (const chunk of data) received.push(chunk)
    return {
      receiptId: 'receipt-1',
      file: { name: 'report.docx', bytes: Buffer.concat(received).length },
    }
  })
  return { upload, received, uploads: { uploadStream: upload } as unknown as HostFileUploads }
}

const signal = new AbortController().signal

describe('bridge file staging', () => {
  it('decodes canonical base64 and stages the exact bytes', async () => {
    const { uploads, upload, received } = fixtureUploads()
    const value = await stageBridgeFile({
      request: { sessionId: 'session-1', name: ' report.docx ', data: Buffer.from('hello').toString('base64') },
    }, signal, uploads)
    expect(value).toEqual({ receiptId: 'receipt-1', name: 'report.docx', bytes: 5 })
    const call = upload.mock.calls[0]![0] as {
      sessionId: string
      name: string
      signal: AbortSignal
      data: AsyncIterable<Uint8Array>
    }
    expect(call.sessionId).toBe('session-1')
    expect(call.name).toBe('report.docx')
    expect(call.signal).toBe(signal)
    expect(Buffer.concat(received).toString()).toBe('hello')
  })

  it('rejects missing host service, sessions, names, and data', async () => {
    await expect(stageBridgeFile({ request: { sessionId: 's', name: 'a', data: 'YQ==' } }, signal, undefined))
      .rejects.toBeInstanceOf(StageFileError)
    const { uploads } = fixtureUploads()
    await expect(stageBridgeFile({}, signal, uploads)).rejects.toThrow('request is missing')
    await expect(stageBridgeFile({ request: { name: 'a', data: 'YQ==' } }, signal, uploads)).rejects.toThrow('sessionId')
    await expect(stageBridgeFile({ request: { sessionId: 's', name: '', data: 'YQ==' } }, signal, uploads)).rejects.toThrow('name')
    await expect(stageBridgeFile({ request: { sessionId: 's', name: 'a', data: 1 } }, signal, uploads)).rejects.toThrow('data')
  })

  it('rejects non-canonical base64 and empty files', async () => {
    const { uploads } = fixtureUploads()
    for (const data of ['', 'YQ', 'YQ===', 'Y Q==', '-_==']) {
      await expect(stageBridgeFile({ request: { sessionId: 's', name: 'a', data } }, signal, uploads))
        .rejects.toBeInstanceOf(StageFileError)
    }
    await expect(stageBridgeFile({ request: { sessionId: 's', name: 'a', data: Buffer.alloc(0).toString('base64') } }, signal, uploads))
      .rejects.toThrow('empty')
  })

  it('rejects files above the shared size cap before staging', async () => {
    const { uploads, upload } = fixtureUploads()
    const data = Buffer.alloc(MAX_FILE_ATTACHMENT_BYTES + 1).toString('base64')
    await expect(stageBridgeFile({ request: { sessionId: 's', name: 'a', data } }, signal, uploads))
      .rejects.toThrow('exceeds')
    expect(upload).not.toHaveBeenCalled()
  })
})
