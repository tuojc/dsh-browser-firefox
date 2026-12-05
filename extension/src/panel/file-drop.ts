/** 文件拖动在悬停阶段通常没有 files，只能通过类型判断。 */
export function isFileDrag(data: Pick<DataTransfer, 'types'>): boolean {
  return Array.from(data.types).includes('Files')
}

/** 放下时同步读取文件；文件夹不递归展开，也不作为空文件解析。 */
export function droppedFiles(data: DataTransfer): { files: File[]; unsupported: boolean } {
  const items = Array.from(data.items ?? []).filter((item) => item.kind === 'file')
  if (items.length === 0) {
    const files = Array.from(data.files)
    return { files, unsupported: files.length === 0 }
  }
  const files: File[] = []
  let unsupported = false
  for (const item of items) {
    const entry = item.webkitGetAsEntry?.()
    const file = entry?.isDirectory ? null : item.getAsFile()
    if (file) files.push(file)
    else unsupported = true
  }
  return { files, unsupported }
}
