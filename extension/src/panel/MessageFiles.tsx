/** Compact cards for verbatim files uploaded to DSH; contents stay in DSH. */

import { t } from './i18n.ts'
import type { FileAttachmentRefView } from './attachments.ts'

function size(bytes: number | undefined): string {
  if (bytes === undefined) return ''
  if (bytes >= 1024 * 1024) return `${Math.round(bytes / 1024 / 1024 * 10) / 10} MB`
  return `${Math.ceil(bytes / 1024)} KB`
}

export function MessageFiles({ files, align }: {
  files: readonly FileAttachmentRefView[]
  align: 'start' | 'end'
}): React.JSX.Element {
  return (
    <div className={`message-files ${align}`} aria-label={t('msg.filesAria')}>
      {files.map((file) => (
        <span className="message-file" key={file.attachmentId} title={file.name}>
          <span className="message-file-glyph" aria-hidden="true">📄</span>
          <span className="message-file-name">{file.name}</span>
          {file.bytes !== undefined && <span className="message-file-size">{size(file.bytes)}</span>}
        </span>
      ))}
    </div>
  )
}
