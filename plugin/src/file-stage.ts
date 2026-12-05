/**
 * Plugin-local file staging for browser attachments.
 *
 * The extension sends one base64 file over the authenticated bridge; this
 * module validates the envelope and hands the verbatim bytes to the host's
 * `fileUploads` service. No parsing happens here: DSH receives a durable file
 * reference and its own tools decide how to read or render the document.
 *
 * @module
 */

import { MAX_FILE_ATTACHMENT_BYTES } from './protocol.ts'

/** The part of the host file-upload service this endpoint needs. */
export interface HostFileUploads {
  uploadStream(input: {
    sessionId: string
    data: AsyncIterable<Uint8Array>
    signal?: AbortSignal
    name?: string
  }): Promise<{ receiptId: string; file: { name: string; bytes: number } }>
}

/** One staged file receipt returned to the extension. */
export interface StagedBridgeFile {
  receiptId: string
  name: string
  bytes: number
}

/** A user-correctable staging failure. */
export class StageFileError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'StageFileError'
  }
}

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined
}

function decodeBase64(data: string): Uint8Array {
  if (data === '') throw new StageFileError('attachment is empty')
  if (data.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(data)) {
    throw new StageFileError('attachment data is not canonical base64')
  }
  const bytes = Buffer.from(data, 'base64')
  if (bytes.length === 0) throw new StageFileError('attachment is empty')
  if (bytes.length > MAX_FILE_ATTACHMENT_BYTES) {
    throw new StageFileError(`attachment exceeds the ${MAX_FILE_ATTACHMENT_BYTES}-byte limit`)
  }
  return bytes
}

/**
 * Validate one `bridge/stageFile` request and stage its exact bytes.
 * @param args - bridge arguments `{request:{sessionId,name,data}}`.
 * @param signal - connection lifetime signal.
 * @param uploads - host file-upload service, if mounted.
 */
export async function stageBridgeFile(
  args: Record<string, unknown>,
  signal: AbortSignal,
  uploads: HostFileUploads | undefined,
): Promise<StagedBridgeFile> {
  if (uploads === undefined) throw new StageFileError('host file uploads are unavailable')
  const request = record(args.request)
  if (request === undefined) throw new StageFileError('attachment request is missing')
  const sessionId = request.sessionId
  const name = request.name
  const data = request.data
  if (typeof sessionId !== 'string' || sessionId === '') throw new StageFileError('sessionId is missing')
  if (typeof name !== 'string' || name.trim() === '' || name.length > 255) {
    throw new StageFileError('attachment name is invalid')
  }
  if (typeof data !== 'string') throw new StageFileError('attachment data is missing')
  const bytes = decodeBase64(data)
  const stored = await uploads.uploadStream({
    sessionId,
    name: name.trim(),
    data: (async function* chunks() { yield bytes })(),
    signal,
  })
  return { receiptId: stored.receiptId, name: stored.file.name, bytes: stored.file.bytes }
}
