/**
 * Pure conversation-rendering logic: maps session events (live and history)
 * to display rows. Kept framework-free so the wire shapes are unit-tested
 * against the REAL SessionEvent contract: `{ type, seq, time, data }` — the
 * payload always lives in `data`, never on the event root.
 *
 * @module
 */

import type { QuestionItem, QuestionOption, ServerFrame } from 'dsh-browser-firefox/src/protocol.ts'
import { t, type MessageKey } from './i18n.ts'
import { fileRefsFromBlocks, imageRefsFromBlocks, type FileAttachmentRefView, type ImageAttachmentRefView } from './attachments.ts'
import { isRecord } from './json.ts'

/** One rendered conversation row. */
export interface Row {
  seq: number
  kind: 'user' | 'assistant' | 'tool' | 'info'
  text: string
  /** Durable image attachments on this message (rendered by MessageImages). */
  images?: ImageAttachmentRefView[]
  /** Verbatim files uploaded to DSH (rendered as compact cards). */
  files?: FileAttachmentRefView[]
  status?: 'running' | 'complete'
}

/** Minimal view of a SessionEvent (payload in `data`). */
export interface SessionEventView {
  type: string
  data?: {
    content?: unknown
    message?: { content?: unknown }
    name?: string
    arguments?: unknown
  }
}

/**
 * session/follow stream frame (only the fields the panel uses). The opening
 * `snapshot` carries the history window as records (`{type:'event'}` raw
 * events and `{type:'chunks'}` packed assistant deltas — the panel maps both
 * to their `event`); later `event` frames are live appends.
 */
export interface SessionFollowFrameView {
  type: 'snapshot' | 'event'
  records?: { type: string; event: SessionEventView }[]
  hasMore?: boolean
  event?: SessionEventView
  /** Snapshot-only host projections (imageLimits / modelSelection etc.). */
  projections?: {
    asOfSeq?: number
    values?: {
      imageLimits?: unknown
      modelSelection?: unknown
    }
  }
}

/** Extract model-visible text from content blocks (defensive: unknown block shapes degrade to markers). */
export function textFromBlocks(blocks: unknown): string {
  if (!Array.isArray(blocks)) return String(blocks ?? '')
  const parts: string[] = []
  for (const block of blocks) {
    if (typeof block !== 'object' || block === null) continue
    const b = block as { type?: string; text?: unknown }
    if (b.type === 'text' && typeof b.text === 'string') parts.push(b.text)
  }
  return parts.join('\n')
}

/** Map one session event to a row (user/assistant only; tools handled separately). */
export function rowFromEvent(event: SessionEventView): Row | null {
  switch (event.type) {
    case 'user/message': {
      // dsh 每轮把运行时常量上下文作为 source.kind='plugin' 的 user/message
      // 记入日志（如 <system-reminder> 注入内容）——它们不是用户消息，
      // 渲染会污染对话流，必须跳过。
      const source = (event.data as { source?: { kind?: string } } | undefined)?.source
      if (source?.kind !== 'user') return null
      const text = textFromBlocks(event.data?.content)
      const images = imageRefsFromBlocks(event.data?.content)
      const files = fileRefsFromBlocks(event.data?.content)
      // 纯图片消息（无文本）也要渲染图片行。
      if (text.trim() === '' && images.length === 0 && files.length === 0) return null
      return {
        seq: 0,
        kind: 'user',
        text,
        ...(images.length > 0 ? { images } : {}),
        ...(files.length > 0 ? { files } : {}),
      }
    }
    case 'assistant/message': {
      // 工具调用也会产生 assistant/message，但其 content 可能只有 tool_use
      // 等非文本块。不要为这种中间事件渲染一个空的 AI 气泡。
      const text = textFromBlocks(event.data?.message?.content)
      const images = imageRefsFromBlocks(event.data?.message?.content)
      const files = fileRefsFromBlocks(event.data?.message?.content)
      if (text.trim() === '' && images.length === 0 && files.length === 0) return null
      return {
        seq: 0,
        kind: 'assistant',
        text,
        ...(images.length > 0 ? { images } : {}),
        ...(files.length > 0 ? { files } : {}),
      }
    }
    default:
      return null
  }
}

/** 已知浏览器工具的界面标签键（未知工具直接显示原始工具名）。 */
const TOOL_LABEL_KEYS: Record<string, MessageKey> = {
  browser_snapshot: 'tool.browser_snapshot',
  browser_click: 'tool.browser_click',
  browser_hover: 'tool.browser_hover',
  browser_drag: 'tool.browser_drag',
  browser_type: 'tool.browser_type',
  browser_press: 'tool.browser_press',
  browser_scroll: 'tool.browser_scroll',
  browser_scroll_into_view: 'tool.browser_scroll_into_view',
  browser_navigate: 'tool.browser_navigate',
  browser_back: 'tool.browser_back',
  browser_forward: 'tool.browser_forward',
  browser_reload: 'tool.browser_reload',
  browser_get_text: 'tool.browser_get_text',
  browser_wait: 'tool.browser_wait',
  browser_screenshot: 'tool.browser_screenshot',
  browser_open_tab: 'tool.browser_open_tab',
  browser_close_tab: 'tool.browser_close_tab',
  browser_follow_tab: 'tool.browser_follow_tab',
  browser_list_tabs: 'tool.browser_list_tabs',
}

/** 工具名的界面标签；未知工具回退原始名（模型给的名字本身就有信息量）。 */
function toolLabel(name: string): string {
  const key = TOOL_LABEL_KEYS[name]
  return key === undefined ? name : t(key)
}

// ---- ask_user_question 桥帧（question.requested / question.resolved） ----
// 线类型（QuestionItem/QuestionOption）直接复用插件协议模块，避免两处字段漂移。

export type { QuestionItem, QuestionOption }

/** Pending interaction belonging to one dsh session. */
export interface PendingQuestion {
  questionId: string
  sessionId: string
  questions: QuestionItem[]
}

/** Identity carried by question.resolved; both fields must match before clearing UI. */
export interface ResolvedQuestion {
  questionId: string
  sessionId: string
}

/** One pending host approval (a hooked tool call / permission ask) in a dsh session. */
export interface PendingApproval {
  approvalId: string
  sessionId: string
  toolName: string
  callId?: string
  reason?: string
}

/** Identity carried by approval.resolved; both fields must match before clearing UI. */
export interface ResolvedApproval {
  approvalId: string
  sessionId: string
}

/** Either pending interaction kind (the sidebar renders one card at a time). */
export type PendingInteraction = PendingQuestion | PendingApproval

/** Either resolved-interaction identity (the `*.resolved` push form). */
export type ResolvedInteraction = ResolvedQuestion | ResolvedApproval

/** Parse a bridge push frame into a pending approval (null when not one / malformed). */
export function pendingApprovalFromFrame(frame: ServerFrame): PendingApproval | null {
  if (frame.t !== 'approval.requested') return null
  if (frame.toolName.length === 0) return null
  return {
    approvalId: frame.id,
    sessionId: frame.sessionId,
    toolName: frame.toolName,
    ...(frame.callId === undefined ? {} : { callId: frame.callId }),
    ...(frame.reason === undefined ? {} : { reason: frame.reason }),
  }
}

/** Parse a bridge push frame into a resolved approval (null when not one). */
export function resolvedApprovalFromFrame(frame: ServerFrame): ResolvedApproval | null {
  if (frame.t !== 'approval.resolved') return null
  return { approvalId: frame.id, sessionId: frame.sessionId }
}

/** Parse a bridge push frame into a pending question (null when not one / malformed). */
export function pendingQuestionFromFrame(frame: ServerFrame): PendingQuestion | null {
  if (frame.t !== 'question.requested') return null
  if (frame.questions.length === 0) return null
  const questions: QuestionItem[] = []
  for (const value of frame.questions) {
    const question = parseQuestionItem(value)
    if (question === null) return null
    questions.push(question)
  }
  return { questionId: frame.id, sessionId: frame.sessionId, questions }
}

/** Parse a bridge push frame into a resolved question (null when not one). */
export function resolvedQuestionFromFrame(frame: ServerFrame): ResolvedQuestion | null {
  if (frame.t !== 'question.resolved') return null
  return { questionId: frame.id, sessionId: frame.sessionId }
}

function parseQuestionItem(value: unknown): QuestionItem | null {
  if (!isRecord(value) || typeof value.id !== 'string' || typeof value.question !== 'string') return null
  if (value.header !== undefined && typeof value.header !== 'string') return null
  if (value.detail !== undefined && typeof value.detail !== 'string') return null
  if (value.multiSelect !== undefined && typeof value.multiSelect !== 'boolean') return null
  let options: QuestionOption[] | undefined
  if (value.options !== undefined) {
    if (!Array.isArray(value.options)) return null
    options = []
    for (const rawOption of value.options) {
      if (!isRecord(rawOption) || typeof rawOption.label !== 'string') return null
      if (rawOption.description !== undefined && typeof rawOption.description !== 'string') return null
      options.push({
        label: rawOption.label,
        ...(rawOption.description === undefined ? {} : { description: rawOption.description }),
      })
    }
  }
  return {
    id: value.id,
    question: value.question,
    ...(value.header === undefined ? {} : { header: value.header as string }),
    ...(value.detail === undefined ? {} : { detail: value.detail as string }),
    ...(options === undefined ? {} : { options }),
    ...(value.multiSelect === undefined ? {} : { multiSelect: value.multiSelect as boolean }),
  }
}

/** 工具调用的友好展示名：带 index 参数时附上（如「点击元素 #7」）。 */
export function toolSummary(name: string, argsJson: unknown): string {
  let summary = toolLabel(name)
  try {
    // tool/call 的 arguments 是 JSON 字符串；tool/code-dispatch 的 arguments 是对象。
    const args = typeof argsJson === 'string' ? JSON.parse(argsJson) : argsJson
    if (typeof args === 'object' && args !== null && 'index' in args) {
      summary += ` #${String((args as { index?: unknown }).index)}`
    }
  } catch {
    // 模型参数不可解析：只显示工具名。
  }
  return summary
}

/** live 行上限：每个事件都整体复制数组，长会话的累计成本是 O(n²)；封顶后回到线性。 */
const MAX_LIVE_ROWS = 500

/** live 合并：若最后一行是工具行则并入（连续工具调用不刷屏），否则新增一行。 */
export function appendLiveRow(rows: Row[], kind: Row['kind'], text: string, seq: number, images?: Row['images'], files?: Row['files']): Row[] {
  const capped = rows.length >= MAX_LIVE_ROWS ? rows.slice(rows.length - MAX_LIVE_ROWS + 1) : rows
  if (kind === 'tool') {
    const last = capped[capped.length - 1]
    if (last?.kind === 'tool') {
      return [...capped.slice(0, -1), { seq, kind: 'tool', text: `${last.text} → ${text}`, status: 'running' }]
    }
    return [...capped, { seq, kind, text, status: 'running' }]
  }
  return [...capped, {
    seq,
    kind,
    text,
    ...(images !== undefined && images.length > 0 ? { images } : {}),
    ...(files !== undefined && files.length > 0 ? { files } : {}),
  }]
}

/** 标记最后一行工具调用已完成（并入，不新增行）。 */
export function completeLastTool(rows: Row[], seq: number): Row[] {
  const last = rows[rows.length - 1]
  if (last?.kind === 'tool') {
    return [...rows.slice(0, -1), { ...last, seq, status: 'complete' }]
  }
  return rows
}

/** 历史渲染：连续工具调用归并成一行（tool/call..result 不逐条刷屏；超 3 个折叠计数）。
 * run_code 只是模型包裹浏览器操作的外壳，真实操作名来自随后的 tool/code-dispatch-start。 */
export function mergeHistoryRows(events: SessionEventView[], nextSeq: () => number): Row[] {
  const rows: Row[] = []
  let pendingTool: { items: string[] } | null = null
  let lastCallRunCode = false
  const flushTool = (): void => {
    if (pendingTool === null) return
    const items = pendingTool.items.length === 0 ? [t('tool.runCode')] : pendingTool.items
    const shown = items.slice(0, 3)
    const label = items.length > shown.length
      ? t('tool.andMore', [shown.join(' → '), String(items.length)])
      : shown.join(' → ')
    rows.push({ seq: nextSeq(), kind: 'tool', text: label, status: 'complete' })
    pendingTool = null
  }
  for (const ev of events) {
    if (ev.type === 'tool/call') {
      const name = ev.data?.name ?? 'tool'
      if (pendingTool === null) pendingTool = { items: [] }
      if (name === 'run_code') {
        // 内层页面操作由 tool/code-dispatch-start 提供；这里不记「run_code」。
        lastCallRunCode = true
      } else {
        pendingTool.items.push(toolSummary(name, ev.data?.arguments))
        lastCallRunCode = false
      }
      continue
    }
    if (ev.type === 'tool/code-dispatch-start') {
      if (pendingTool === null) pendingTool = { items: [] }
      pendingTool.items.push(toolSummary(ev.data?.name ?? 'tool', ev.data?.arguments))
      lastCallRunCode = false // 已有内层操作，不再算「纯代码」
      continue
    }
    if (ev.type === 'tool/code-dispatch') continue
    if (ev.type === 'tool/result') {
      if (lastCallRunCode) {
        // 纯代码 run_code（无内层页面操作）：补一行「执行代码」（连续纯代码去重）。
        if (pendingTool === null) pendingTool = { items: [] }
        if (pendingTool.items[pendingTool.items.length - 1] !== t('tool.runCode')) pendingTool.items.push(t('tool.runCode'))
        lastCallRunCode = false
      }
      continue
    }
    const row = rowFromEvent(ev)
    if (row !== null) {
      // 只有真实 user/assistant 文本行才结束当前工具组；step/start、step/end、
      // turn/start、无文本的 assistant/message（reasoning+tool-call）等噪音事件
      // 不落盘、不打断「连续页面操作合并成一个框」。
      flushTool()
      rows.push({ ...row, seq: nextSeq() })
    }
  }
  flushTool()
  return rows
}
