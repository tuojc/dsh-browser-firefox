/**
 * 附件相关错误的展示文案：本地校验错误（ImageInputError）已带中文消息；
 * 宿主权威拒绝走 Remote 错误的 details.reason 词表（alpha 线的错误码是
 * session/attachment-invalid）。
 *
 * @module
 */

import { PanelRpcError } from './api.ts'
import { t } from './i18n.ts'
import { ImageInputError, type ImageAttachmentLimits } from './attachments.ts'
import { isRecord } from './json.ts'

function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${Math.round(bytes / (1024 * 1024) * 10) / 10}MB`
  return `${Math.ceil(bytes / 1024)}KB`
}

/** 附件发送/校验失败的友好文案（本地错误直接透传消息，宿主错误按 reason 映射）。 */
export function imageErrorMessage(cause: unknown, limits?: ImageAttachmentLimits): string {
  if (cause instanceof ImageInputError) return cause.message

  // alpha 线：session/attachment-invalid；保留 attachment-error 以兼容上游词表。
  if (!(cause instanceof PanelRpcError)
    || (cause.code !== 'session/attachment-invalid' && cause.code !== 'attachment-error')) {
    return cause instanceof Error ? cause.message : String(cause)
  }
  const reason = isRecord(cause.details) && typeof cause.details.reason === 'string'
    ? cause.details.reason
    : undefined
  if (reason === undefined) return cause.message

  switch (reason) {
    case 'MODEL_DOES_NOT_SUPPORT_IMAGES':
      return t('imgErr.model')
    case 'SUBAGENT_IMAGE_UNSUPPORTED':
      return t('imgErr.subagent')
    case 'INVALID_IMAGE':
    case 'IMAGE_TYPE_MISMATCH':
    case 'UNSUPPORTED_IMAGE_TYPE':
      return t('imgErr.invalid')
    case 'TOO_MANY_IMAGES':
      return limits !== undefined ? t('imgErr.tooMany', [String(limits.maxImagesPerMessage)]) : t('imgErr.tooManyGeneric')
    case 'IMAGE_TOO_LARGE':
      return limits !== undefined ? t('imgErr.tooLarge', [formatBytes(limits.maxImageBytes)]) : t('imgErr.tooLargeGeneric')
    case 'IMAGES_TOO_LARGE':
      return limits !== undefined ? t('imgErr.totalTooLarge', [formatBytes(limits.maxMessageImageBytes)]) : t('imgErr.totalTooLargeGeneric')
    case 'IMAGE_DIMENSION_TOO_LARGE':
      return limits !== undefined ? t('imgErr.dimension', [String(limits.maxImageDimension)]) : t('imgErr.dimensionGeneric')
    case 'IMAGE_TOO_MANY_PIXELS':
      return limits !== undefined ? t('imgErr.pixels', [String(limits.maxImagePixels)]) : t('imgErr.pixelsGeneric')
  }
  return t('imgErr.failed', [String(reason)])
}
