/**
 * 附件草稿：图片走宿主多模态块，其他文件原样上传给 DSH 并生成 file
 * content 块。扩展不再读取或解析文档正文。
 *
 * 纯校验逻辑不依赖 DOM；readDraftImage 用 FileReader/Image，文件草稿只
 * 保留原始 File（panel 侧调用）。
 *
 * @module
 */

import { isRecord } from './json.ts'
import { t } from './i18n.ts'
import { MAX_FILE_ATTACHMENT_BYTES } from 'dsh-browser-firefox/src/protocol.ts'

export const IMAGE_MEDIA_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'] as const
export type ImageMediaType = typeof IMAGE_MEDIA_TYPES[number]

/**
 * 宿主下发的权威图片限制（session/follow snapshot 的
 * projections.values.imageLimits）。未拿到投影前用本地默认值。
 */
export interface ImageAttachmentLimits {
  maxImageBytes: number
  maxImagesPerMessage: number
  maxMessageImageBytes: number
  maxImagePixels: number
  maxImageDimension: number
  mediaTypes: readonly ImageMediaType[]
}

/** 本地默认限制（宿主投影未到达时使用；比宿主默认值更保守）。 */
export const DEFAULT_IMAGE_LIMITS: ImageAttachmentLimits = {
  maxImageBytes: 5 * 1024 * 1024,
  maxImagesPerMessage: 4,
  maxMessageImageBytes: 20 * 1024 * 1024,
  maxImagePixels: 64_000_000,
  maxImageDimension: 8_000,
  mediaTypes: IMAGE_MEDIA_TYPES,
}

/** 每条消息的附件合计上限（图片+文本，本地 UX 限制）。 */
export const MAX_ATTACHMENTS_PER_MESSAGE = 4
/** 历史消息里图片块的持久化引用（session/attachment 回读字节）。 */
export interface ImageAttachmentRefView {
  attachmentId: string
  mediaType?: string
  bytes?: number
  width?: number
  height?: number
  name?: string
}

/** 历史消息里文件块的持久化引用（只显示文件名和大小）。 */
export interface FileAttachmentRefView {
  attachmentId: string
  name: string
  bytes?: number
}

export interface DraftImage {
  kind: 'image'
  id: string
  mediaType: ImageMediaType
  /** base64（不含 data: 前缀）。 */
  data: string
  bytes: number
  width: number
  height: number
  name?: string
}

export interface DraftFile {
  kind: 'file'
  id: string
  name: string
  /** 原始文件，发送时交给 DSH；不读取正文。 */
  file: File
}

export type Draft = DraftImage | DraftFile

export class ImageInputError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ImageInputError'
  }
}

/** 校验媒体类型与字节数（尺寸在 decode 后校验）。limits 缺省用本地默认。 */
export function validateImageBasics(mediaType: string, bytes: number, limits: ImageAttachmentLimits = DEFAULT_IMAGE_LIMITS): asserts mediaType is ImageMediaType {
  if (!limits.mediaTypes.includes(mediaType as ImageMediaType)) {
    throw new ImageInputError(t('att.unsupportedImage', [mediaType]))
  }
  if (bytes > limits.maxImageBytes) {
    throw new ImageInputError(t('att.imageTooLarge', [formatBytes(limits.maxImageBytes)]))
  }
}

/** decode 后的尺寸与像素校验。 */
export function validateImageDimensions(width: number, height: number, limits: ImageAttachmentLimits = DEFAULT_IMAGE_LIMITS): void {
  if (width > limits.maxImageDimension || height > limits.maxImageDimension) {
    throw new ImageInputError(t('att.imageDimension', [String(width), String(height), String(limits.maxImageDimension)]))
  }
  if (width * height > limits.maxImagePixels) {
    throw new ImageInputError(t('att.imagePixels', [String(width), String(height)]))
  }
}

/** 消息级预算：图片张数与聚合字节（随宿主投影收紧/放宽）。 */
export function assertImageBudget(
  current: readonly DraftImage[],
  adding: readonly DraftImage[],
  limits: ImageAttachmentLimits = DEFAULT_IMAGE_LIMITS,
): void {
  if (current.length + adding.length > limits.maxImagesPerMessage) {
    throw new ImageInputError(t('att.tooManyImages', [String(limits.maxImagesPerMessage)]))
  }
  const total = [...current, ...adding].reduce((sum, image) => sum + image.bytes, 0)
  if (total > limits.maxMessageImageBytes) {
    throw new ImageInputError(t('att.imagesTotalTooLarge', [formatBytes(limits.maxMessageImageBytes)]))
  }
}

function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${Math.round(bytes / (1024 * 1024) * 10) / 10}MB`
  return `${Math.ceil(bytes / 1024)}KB`
}

/** 从 File 读取图片草稿（dataURL → base64 + 尺寸）。 */
export async function readDraftImage(file: File, limits: ImageAttachmentLimits = DEFAULT_IMAGE_LIMITS): Promise<DraftImage> {
  validateImageBasics(file.type, file.size, limits)
  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => { reject(new ImageInputError(t('att.imageReadFailed'))) }
    reader.readAsDataURL(file)
  })
  const comma = dataUrl.indexOf(',')
  if (comma === -1) throw new ImageInputError(t('att.imageEncodeFailed'))
  const { width, height } = await new Promise<{ width: number; height: number }>((resolve, reject) => {
    const img = new Image()
    img.onload = () => resolve({ width: img.naturalWidth, height: img.naturalHeight })
    img.onerror = () => { reject(new ImageInputError(t('att.imageDecodeFailed'))) }
    img.src = dataUrl
  })
  validateImageDimensions(width, height, limits)
  return {
    kind: 'image',
    id: crypto.randomUUID(),
    mediaType: file.type,
    data: dataUrl.slice(comma + 1),
    bytes: file.size,
    width,
    height,
    ...(file.name !== '' ? { name: file.name } : {}),
  }
}

/** 非图片附件只保留原始 File，发送时上传给 DSH。 */
export function readDraftFile(file: File): DraftFile {
  if (file.size > MAX_FILE_ATTACHMENT_BYTES) {
    throw new ImageInputError(t('att.documentTooLarge', [formatBytes(MAX_FILE_ATTACHMENT_BYTES)]))
  }
  return {
    kind: 'file',
    id: crypto.randomUUID(),
    name: file.name === '' ? t('att.unnamedFile') : file.name,
    file,
  }
}

/** 图片草稿转 prompt image content 块。 */
export function toImageContent(draft: DraftImage): { type: 'image'; mediaType: ImageMediaType; data: string; name?: string } {
  return {
    type: 'image',
    mediaType: draft.mediaType,
    data: draft.data,
    ...(draft.name !== undefined ? { name: draft.name } : {}),
  }
}

/** 读取原始文件字节为 base64；发送时交给插件暂存，不在扩展内解析。 */
export function readFileBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      const value = String(reader.result)
      const comma = value.indexOf(',')
      if (comma === -1) reject(new ImageInputError(t('att.fileReadFailed')))
      else resolve(value.slice(comma + 1))
    }
    reader.onerror = () => { reject(new ImageInputError(t('att.fileReadFailed'))) }
    reader.readAsDataURL(file)
  })
}

/** 把一个 File 读成草稿（图片内联，其他文件保留原样等待上传）。 */
export async function readDraft(file: File, limits: ImageAttachmentLimits = DEFAULT_IMAGE_LIMITS): Promise<Draft> {
  if ((IMAGE_MEDIA_TYPES as readonly string[]).includes(file.type)) return readDraftImage(file, limits)
  return readDraftFile(file)
}

// ---- 宿主投影与历史图片 ----


function isPositiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
}

function isImageMediaType(value: unknown): value is ImageMediaType {
  return typeof value === 'string' && (IMAGE_MEDIA_TYPES as readonly string[]).includes(value)
}

/** 解析宿主下发的 imageLimits 投影（不信任流数据，逐字段校验）。 */
export function parseImageAttachmentLimits(value: unknown): ImageAttachmentLimits | undefined {
  if (!isRecord(value)
    || !isPositiveInteger(value.maxImageBytes)
    || !isPositiveInteger(value.maxImagesPerMessage)
    || !isPositiveInteger(value.maxMessageImageBytes)
    || !isPositiveInteger(value.maxImagePixels)
    || !isPositiveInteger(value.maxImageDimension)
    || !Array.isArray(value.mediaTypes)
    || value.mediaTypes.length === 0
    || !value.mediaTypes.every(isImageMediaType)) return undefined
  return {
    maxImageBytes: value.maxImageBytes,
    maxImagesPerMessage: value.maxImagesPerMessage,
    maxMessageImageBytes: value.maxMessageImageBytes,
    maxImagePixels: value.maxImagePixels,
    maxImageDimension: value.maxImageDimension,
    mediaTypes: [...new Set(value.mediaTypes)],
  }
}

/** 解析内容块里的持久化图片引用（attachmentId 必需，其余字段宽松）。 */
export function parseImageAttachmentRef(value: unknown): ImageAttachmentRefView | undefined {
  if (!isRecord(value) || typeof value.attachmentId !== 'string' || value.attachmentId === '') return undefined
  if (value.mediaType !== undefined && typeof value.mediaType !== 'string') return undefined
  if (value.bytes !== undefined && !isPositiveInteger(value.bytes)) return undefined
  if (value.width !== undefined && !isPositiveInteger(value.width)) return undefined
  if (value.height !== undefined && !isPositiveInteger(value.height)) return undefined
  if (value.name !== undefined && typeof value.name !== 'string') return undefined
  return {
    attachmentId: value.attachmentId,
    ...(value.mediaType === undefined ? {} : { mediaType: value.mediaType as string }),
    ...(value.bytes === undefined ? {} : { bytes: value.bytes as number }),
    ...(value.width === undefined ? {} : { width: value.width as number }),
    ...(value.height === undefined ? {} : { height: value.height as number }),
    ...(value.name === undefined ? {} : { name: value.name as string }),
  }
}

/** 从消息内容块中提取全部图片引用（历史渲染用）。 */
export function imageRefsFromBlocks(blocks: unknown): ImageAttachmentRefView[] {
  if (!Array.isArray(blocks)) return []
  const images: ImageAttachmentRefView[] = []
  for (const block of blocks) {
    if (!isRecord(block) || block.type !== 'image') continue
    const attachment = parseImageAttachmentRef(block.attachment)
    if (attachment !== undefined) images.push(attachment)
  }
  return images
}

/** 提取历史消息里的 file 块；只信任字符串 id/name 和有限字节数。 */
export function fileRefsFromBlocks(blocks: unknown): FileAttachmentRefView[] {
  if (!Array.isArray(blocks)) return []
  const files: FileAttachmentRefView[] = []
  for (const block of blocks) {
    if (!isRecord(block) || block.type !== 'file') continue
    const attachment = block.attachment
    if (!isRecord(attachment) || typeof attachment.attachmentId !== 'string' || typeof attachment.name !== 'string') continue
    files.push({
      attachmentId: attachment.attachmentId,
      name: attachment.name,
      ...(isPositiveInteger(attachment.bytes) ? { bytes: attachment.bytes } : {}),
    })
  }
  return files
}

/** 校验 session/attachment 响应后再放进 img src（防串图/防注入）。 */
export function attachmentResponseDataUrl(value: unknown, expected: ImageAttachmentRefView): string | undefined {
  if (!isRecord(value) || typeof value.data !== 'string' || !/^[A-Za-z0-9+/]*={0,2}$/.test(value.data)) return undefined
  const attachment = parseImageAttachmentRef(value.attachment)
  if (attachment === undefined || attachment.attachmentId !== expected.attachmentId) return undefined
  const mediaType = attachment.mediaType ?? expected.mediaType ?? 'image/png'
  return `data:${mediaType};base64,${value.data}`
}
