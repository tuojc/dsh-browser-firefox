/**
 * Side panel application: chat with the local dsh agent, plus a settings
 * view. Renders conversation from session history and live session events;
 * browser actions are driven by the model through the bridge tools (the panel
 * only shows tool activity cards).
 *
 * @module
 */

import { memo, useEffect, useMemo, useRef, useState } from 'react'
import { t, type MessageKey } from './i18n.ts'
import { droppedFiles, isFileDrag } from './file-drop.ts'
import { BRIDGE_PEER_VERSION_RANGE, type BridgeCaps } from 'dsh-browser-firefox/src/protocol.ts'
import { sessionFollowArgs } from 'dsh-browser-firefox/src/session-follow.ts'
import type { BridgeState } from '../background/bridge.ts'
import { connectPanel, PanelRpcError, type PanelApi, type PanelSettings } from './api.ts'
import {
  assertImageBudget,
  DEFAULT_IMAGE_LIMITS,
  MAX_ATTACHMENTS_PER_MESSAGE,
  parseImageAttachmentLimits,
  readDraft,
  readFileBase64,
  toImageContent,
  type Draft,
  type DraftFile,
  type DraftImage,
  type ImageAttachmentLimits,
} from './attachments.ts'
import { MessageFiles } from './MessageFiles.tsx'
import { MessageImages } from './MessageImages.tsx'
import { ModelPicker } from './ModelPicker.tsx'
import { SessionPicker } from './SessionPicker.tsx'
import {
  currentSelection,
  fetchModelCatalog,
  modelSelectErrorMessage,
  parseModelSelectionProjection,
  type ModelCatalogView,
  type ModelSelectionView,
} from './models.ts'
import { ApprovalCard } from './ApprovalCard.tsx'
import { approvalReceiptReason, type ApprovalDecision } from './approvals.ts'
import { QuestionCard } from './QuestionCard.tsx'
import {
  questionReceiptReason,
  removePending,
  upsertPending,
} from './pending-interactions.ts'
import { pluginVersionLabel, versionMismatch } from './version-check.ts'
import type { QuestionAnswer } from './questions.ts'
import { permissionLevelHint, permissionLevelShort, type PermissionLevel } from './permissions.ts'
import { renderMarkdown } from './markdown.ts'
import whaleUrl from '../../assets/icons/deepseek-256.png'

/** One rendered conversation row. */
import {
  appendLiveRow,
  completeLastTool,
  mergeHistoryRows,
  pendingApprovalFromFrame,
  pendingQuestionFromFrame,
  resolvedApprovalFromFrame,
  resolvedQuestionFromFrame,
  rowFromEvent,
  toolSummary,
  type PendingApproval,
  type PendingQuestion,
  type Row,
  type SessionFollowFrameView,
} from './events.ts'

const STATE_LABEL_KEY: Record<BridgeState, MessageKey> = {
  connected: 'state.connected',
  connecting: 'state.connecting',
  reconnecting: 'state.reconnecting',
  stopped: 'state.stopped',
  unauthorized: 'state.unauthorized',
}

function PaperclipIcon(): React.JSX.Element {
  return (
    <svg viewBox="0 0 20 20" aria-hidden="true">
      <path d="M13.8 4.2 8.1 9.9a2.1 2.1 0 0 0 3 3l5.3-5.4a3.8 3.8 0 1 0-5.4-5.3L5.2 7.9a5.4 5.4 0 0 0 7.6 7.6l4.9-4.8" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

function ShieldIcon(): React.JSX.Element {
  return (
    <svg viewBox="0 0 20 20" aria-hidden="true">
      <path d="M10 2.6 4.4 4.7v4.5c0 3.5 2.3 6.6 5.6 8.2 3.3-1.6 5.6-4.7 5.6-8.2V4.7L10 2.6Z" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" />
      <path d="M7.4 9.8l1.9 1.9 3.4-3.5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

function SettingsIcon(): React.JSX.Element {
  return (
    <svg viewBox="0 0 20 20" aria-hidden="true">
      <path d="M10 7.35A2.65 2.65 0 1 0 10 12.65 2.65 2.65 0 0 0 10 7.35Z" />
      <path d="M16.15 11.2a6.4 6.4 0 0 0 0-2.4l1.18-.91-1.5-2.6-1.4.57a6.3 6.3 0 0 0-2.08-1.2L12.15 3h-3l-.2 1.66a6.3 6.3 0 0 0-2.08 1.2l-1.4-.57-1.5 2.6 1.18.91a6.4 6.4 0 0 0 0 2.4l-1.18.91 1.5 2.6 1.4-.57a6.3 6.3 0 0 0 2.08 1.2l.2 1.66h3l.2-1.66a6.3 6.3 0 0 0 2.08-1.2l1.4.57 1.5-2.6-1.18-.91Z" />
    </svg>
  )
}

function PageIcon(): React.JSX.Element {
  return (
    <svg viewBox="0 0 20 20" aria-hidden="true">
      <path d="M5.25 2.75h6.1l3.4 3.4v11.1h-9.5V2.75Z" />
      <path d="M11.25 2.9v3.35h3.35M7.7 10h4.6M7.7 13h4.6" />
    </svg>
  )
}

function SendIcon(): React.JSX.Element {
  return (
    <svg viewBox="0 0 20 20" aria-hidden="true">
      <path d="M10 15.5v-11M5.5 9 10 4.5 14.5 9" />
    </svg>
  )
}

function SwapIcon(): React.JSX.Element {
  return (
    <svg viewBox="0 0 20 20" aria-hidden="true">
      <path d="M6.5 5h8l-2.6-2.6M13.5 15h-8l2.6 2.6" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

function DownIcon(): React.JSX.Element {
  return (
    <svg viewBox="0 0 20 20" aria-hidden="true">
      <path d="M10 4.5v11M5.5 11.25 10 15.75 14.5 11.25" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

function BackIcon(): React.JSX.Element {
  return (
    <svg viewBox="0 0 20 20" aria-hidden="true">
      <path d="m12.5 4.5-5.5 5.5 5.5 5.5" />
    </svg>
  )
}

/**
 * One conversation row body. Memoized: rows are immutable (append/merge copy
 * the array but reuse row objects), so markdown is re-parsed only when a
 * row's text actually changes — typing must not re-render every message.
 */
function CopyIcon(): React.JSX.Element {
  return (
    <svg viewBox="0 0 20 20" aria-hidden="true">
      <rect x="7" y="7" width="9.5" height="10.5" rx="2" fill="none" stroke="currentColor" strokeWidth="1.5" />
      <path d="M4.5 12.5V4.8a2 2 0 0 1 2-2h6.2" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
    </svg>
  )
}

/** 用户消息上的复制按钮：点击复制原文，短暂显示对勾反馈。 */
function CopyButton({ text }: { text: string }): React.JSX.Element {
  const [copied, setCopied] = useState(false)
  const timerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(() => () => { if (timerRef.current !== undefined) clearTimeout(timerRef.current) }, [])
  async function copy(): Promise<void> {
    try {
      await navigator.clipboard.writeText(text)
    } catch {
      // clipboard API 被拒时退回 execCommand（老内核/权限受限场景）。
      const ta = document.createElement('textarea')
      ta.value = text
      document.body.appendChild(ta)
      ta.select()
      document.execCommand('copy')
      ta.remove()
    }
    setCopied(true)
    if (timerRef.current !== undefined) clearTimeout(timerRef.current)
    timerRef.current = setTimeout(() => setCopied(false), 1_200)
  }
  return (
    <button className="copy-btn" onClick={() => void copy()} aria-label={t('msg.copy')} title={copied ? t('msg.copied') : t('msg.copyShort')}>
      {copied ? '✓' : <CopyIcon />}
    </button>
  )
}

const MessageBody = memo(function MessageBody({ row }: { row: Row }): React.JSX.Element {
  if (row.kind === 'user' || row.kind === 'assistant') {
    return <div className="body md" dangerouslySetInnerHTML={{ __html: renderMarkdown(row.text) }} />
  }
  return <pre>{row.text}</pre>
})

const ToolActivity = memo(function ToolActivity({ row }: { row: Row }): React.JSX.Element {
  const running = row.status === 'running'
  return (
    <div className={`tool-activity ${running ? 'running' : 'complete'}`} role="status">
      <span className="tool-copy">
        <span className="tool-label">{t('tool.sectionLabel')}</span>
        <span className="tool-summary">{row.text}</span>
      </span>
      <span className="tool-state" aria-label={running ? t('tool.runningAria') : t('tool.doneAria')}>
        {running ? t('tool.running') : t('tool.done')}
      </span>
    </div>
  )
})

import { applyWorkspaceFrame, pickCurrentSession, rememberSessionContext, resolveBrowserSessions, sessionContextKey, type SessionListItem, type SessionView, type WorkspaceFollowFrameView, type WorkspaceView } from './sessions.ts'
import { progressLabel } from './progress.ts'
import { isAtBottom } from './scroll.ts'

export function App(): React.JSX.Element {
  const [api] = useState<PanelApi>(() => connectPanel())
  const [state, setState] = useState<BridgeState>('stopped')
  const [caps, setCaps] = useState<BridgeCaps | null>(null)
  const [settings, setSettings] = useState<PanelSettings | null>(null)
  const [workspaces, setWorkspaces] = useState<WorkspaceView[]>([])
  const [sessionViews, setSessionViews] = useState<SessionView[]>([])
  /** 本会话内新建、尚未出现在 session/list 里的会话（deferred：首个 prompt 才落库）。 */
  const [localNew, setLocalNew] = useState<SessionListItem[]>([])
  const [workspaceReady, setWorkspaceReady] = useState(false)
  const [sessionsLoaded, setSessionsLoaded] = useState(false)
  const [currentSessionId, setCurrentSessionId] = useState<string | null>(null)
  const [sessionPickerOpen, setSessionPickerOpen] = useState(false)
  const [hostPermission, setHostPermission] = useState<boolean | null>(null)
  const [showJump, setShowJump] = useState(false)
  const [newReply, setNewReply] = useState(false)
  const [rows, setRows] = useState<Row[]>([])
  const [input, setInput] = useState('')
  const [busy, setBusy] = useState(false)
  const [working, setWorking] = useState(false)
  const [showSettings, setShowSettings] = useState(false)
  const [error, setError] = useState<string | null>(null)
  /** 待审批的工具调用队列。 */
  /** 待决的标签交接询问。 */
  const seqRef = useRef(0)
  const sessionRef = useRef<string | null>(null)
  const scrollRef = useRef<HTMLDivElement | null>(null)
  const bodyRef = useRef<HTMLDivElement | null>(null)
  const switcherRef = useRef<HTMLButtonElement | null>(null)
  const stickToBottomRef = useRef(true)
  /** 当前会话的 session/follow 订阅关闭函数。 */
  const followCloseRef = useRef<(() => void) | null>(null)
  /** 当前会话的 follow 流是否已死（provisional 会话未物化 / 流失败）。 */
  const followDeadRef = useRef(false)

  const nextSeq = (): number => { seqRef.current += 1; return seqRef.current }

  /** 面板会话列表 = 本地新建（未落库） ∪ browser-sessions 工作区里的宿主会话。 */
  const sessions = useMemo(() => {
    const listed = resolveBrowserSessions(workspaces, sessionViews)
    const known = new Set(listed.map((s) => s.sessionId))
    return [...localNew.filter((s) => !known.has(s.sessionId)), ...listed]
  }, [workspaces, sessionViews, localNew])

  // Firefox MV3：host 权限是可选权限，读取页面前需已授予。
  useEffect(() => {
    void browser.permissions.contains({ origins: ['<all_urls>'] }).then(setHostPermission).catch(() => setHostPermission(null))
  }, [])

  async function grantHostPermission(): Promise<void> {
    try {
      const granted = await browser.permissions.request({ origins: ['<all_urls>'] })
      setHostPermission(granted)
    } catch (error) {
      console.error('[dsh-browser] host permission request failed:', error)
    }
  }

  // Settings: seed from storage, then let the panel own the form.
  useEffect(() => {
    void browser.storage.local.get('dshSettings').then((stored) => {
      const raw = stored.dshSettings as (Partial<PanelSettings> & { pageActions?: string }) | undefined
      setSettings({
        bridgeUrl: raw?.bridgeUrl ?? '',
        token: raw?.token ?? '',
        // 与 background loadSettings 相同的旧版推导：无级别键时 pageActions:auto→读写。
        permissionLevel: raw?.permissionLevel ?? (raw?.pageActions === 'auto' ? 'readwrite' : 'read'),
      })
    })
  }, [])


  /** 待发送的附件草稿（图片/文本）。 */
  const [drafts, setDrafts] = useState<Draft[]>([])
  const draftsRef = useRef<Draft[]>([])
  const pendingAttachments = useRef(0)
  const [readingAttachments, setReadingAttachments] = useState(false)
  const [draggingFiles, setDraggingFiles] = useState(false)
  const dragDepth = useRef(0)

  function resetFileDrag(): void {
    dragDepth.current = 0
    setDraggingFiles(false)
  }

  useEffect(() => {
    window.addEventListener('blur', resetFileDrag)
    window.addEventListener('dragend', resetFileDrag)
    return () => {
      window.removeEventListener('blur', resetFileDrag)
      window.removeEventListener('dragend', resetFileDrag)
    }
  }, [])
  const [imageError, setImageError] = useState<string | null>(null)
  /** 宿主下发的图片限制（session/follow snapshot 投影；未到时用本地默认）。 */
  const [imageLimits, setImageLimits] = useState<ImageAttachmentLimits>(DEFAULT_IMAGE_LIMITS)
  /** 桥推送的待回答问题（全部会话；渲染时按当前会话过滤）。 */
  const [questions, setQuestions] = useState<PendingQuestion[]>([])
  /** 正在提交回答的问题 id（按钮防抖/禁用）。 */
  const [questionBusy, setQuestionBusy] = useState<string | null>(null)
  /** 桥推送的待审批（宿主申请权限；全部会话，渲染时按当前会话过滤）。 */
  const [approvals, setApprovals] = useState<PendingApproval[]>([])
  /** 正在提交决策的审批 id。 */
  const [approvalBusy, setApprovalBusy] = useState<string | null>(null)
  /** 模型目录（bridge 生成级缓存；connected 后拉取）。 */
  const [modelCatalog, setModelCatalog] = useState<ModelCatalogView | null>(null)
  const [modelCatalogError, setModelCatalogError] = useState<string | null>(null)
  /** 当前会话的模型选择（follow 投影或 deferred 会话的乐观 pending 值）。 */
  const [modelSelection, setModelSelection] = useState<ModelSelectionView | null>(null)
  /** deferred 会话未物化时暂存的选择，首个 prompt 成功后补发。 */
  const pendingModelRef = useRef<ModelSelectionView | null>(null)
  const [modelBusy, setModelBusy] = useState(false)
  /** 对端插件版本（status 广播；0.4.6+）。 */
  const [pluginVersion, setPluginVersion] = useState<string | null>(null)
  /** 扩展自身版本（manifest）。 */
  const extensionVersion = useMemo(() => browser.runtime.getManifest().version, [])
  /** 盾牌审批浮层开关。 */
  const [permMenuOpen, setPermMenuOpen] = useState(false)

  /** 拖放、粘贴和选择文件共用入口，解析前同步预留名额。 */
  async function addAttachmentFiles(files: Iterable<File>): Promise<void> {
    setImageError(null)
    const candidates = [...files]
    // 已有草稿和正在读取的文件都占用名额，避免并发入口先解析再丢弃。
    const availableSlots = Math.max(0, MAX_ATTACHMENTS_PER_MESSAGE - draftsRef.current.length - pendingAttachments.current)
    if (candidates.length > availableSlots) {
      setImageError(t('err.tooManyAttachments', [String(MAX_ATTACHMENTS_PER_MESSAGE)]))
    }
    const accepted = candidates.slice(0, availableSlots)
    pendingAttachments.current += accepted.length
    setReadingAttachments(pendingAttachments.current > 0)
    for (const file of accepted) {
      try {
        const draft = await readDraft(file, imageLimits)
        const next = ((prev: Draft[]) => {
          if (prev.length >= MAX_ATTACHMENTS_PER_MESSAGE) {
            setImageError(t('err.tooManyAttachments', [String(MAX_ATTACHMENTS_PER_MESSAGE)]))
            return prev
          }
          if (draft.kind === 'image') {
            try {
              assertImageBudget(
                prev.filter((d): d is DraftImage => d.kind === 'image'),
                [draft],
                imageLimits,
              )
            } catch (cause) {
              setImageError(cause instanceof Error ? cause.message : t('err.attachmentLimit'))
              return prev
            }
          }
          return [...prev, draft]
        })(draftsRef.current)
        draftsRef.current = next
        setDrafts(next)
      } catch (cause) {
        setImageError(cause instanceof Error ? cause.message : t('err.attachmentRead'))
      } finally {
        pendingAttachments.current -= 1
        setReadingAttachments(pendingAttachments.current > 0)
      }
    }
  }

  /** 权限级别快选：立即持久化（不重启桥，见 background settings 处理）。 */
  function applyPermissionLevel(level: PermissionLevel): void {
    setSettings((prev) => prev === null ? prev : { ...prev, permissionLevel: level })
    api.updateSettings({ permissionLevel: level })
  }

  /** AMO 上的新版本（有可更新时置位）。 */
  const [update, setUpdate] = useState<{ version: string; url: string } | null>(null)

  // 断线重连/设置变更会重置连接；每次进入 connected 或 stopped 都推进 epoch，
  // 驱动会话列表重载与流重订（follow 流是连接代的，重连后必须重开）。
  const [sessionEpoch, setSessionEpoch] = useState(0)
  const lastStateRef = useRef<BridgeState | null>(null)
  useEffect(() => {
    const offStatus = api.onStatus((next, nextCaps, nextPluginVersion) => {
      setState(next)
      setCaps(nextCaps)
      setPluginVersion(nextPluginVersion)
      const previous = lastStateRef.current
      lastStateRef.current = next
      if (next === previous) return
      if (next !== 'connected') {
        // 桥一断开，插件就把未结算的问答/审批委托给 dsh web；本地卡片再也
        // 不可能被受理，留着只会让人点到必然失败的动作。
        clearQuestions()
        clearApprovals()
      }
      if (next === 'connected') {
        setSessionEpoch((epoch) => epoch + 1)
        void loadModelCatalog()
      } else if (previous !== null && next === 'stopped') {
        followCloseRef.current?.()
        followCloseRef.current = null
        sessionRef.current = null
        resetReadingPosition()
        setRows([])
        setWorking(false)
        setWorkspaceReady(false)
        setSessionsLoaded(false)
        clearQuestions()
        clearApprovals()
        setModelCatalog(null)
        setModelCatalogError(null)
        setModelSelection(null)
        pendingModelRef.current = null
        setSessionEpoch((epoch) => epoch + 1)
      }
    })
    const offUpdate = api.onUpdateAvailable(setUpdate)
    const offQuestion = api.onQuestion((frame) => { onQuestionFrame(frame) })
    const offApproval = api.onApproval((frame) => { onApprovalFrame(frame) })
    api.requestStatus()
    return () => { offStatus(); offUpdate(); offQuestion(); offApproval() }
  }, [api])

  /** 桥推送的问答帧：requested 入列（广播，含重放），resolved 移除。 */
  function onQuestionFrame(frame: Parameters<typeof pendingQuestionFromFrame>[0]): void {
    const pending = pendingQuestionFromFrame(frame)
    if (pending !== null) {
      setQuestions((prev) => upsertPending(prev, pending))
      return
    }
    const resolved = resolvedQuestionFromFrame(frame)
    if (resolved !== null) {
      setQuestions((prev) => removePending(prev, resolved))
    }
  }

  function clearQuestions(): void {
    setQuestions([])
    setQuestionBusy(null)
  }

  /** 桥推送的审批帧：requested 入列（广播，含重放），resolved 移除。 */
  function onApprovalFrame(frame: Parameters<typeof pendingApprovalFromFrame>[0]): void {
    const pending = pendingApprovalFromFrame(frame)
    if (pending !== null) {
      setApprovals((prev) => upsertPending(prev, pending))
      return
    }
    const resolved = resolvedApprovalFromFrame(frame)
    if (resolved !== null) {
      setApprovals((prev) => removePending(prev, resolved))
    }
  }

  function clearApprovals(): void {
    setApprovals([])
    setApprovalBusy(null)
  }

  /** 提交审批决策：rpc 上行到插件的 bridge/approvalDecision，按回执结算卡片。 */
  async function decideApproval(target: PendingApproval, decision: ApprovalDecision): Promise<void> {
    setApprovalBusy(target.approvalId)
    try {
      const receipt = await api.rpc('bridge/approvalDecision', {
        approvalId: target.approvalId,
        sessionId: target.sessionId,
        decision,
      })
      const disposition = approvalReceiptReason(receipt)
      if (disposition === 'accepted') {
        setApprovals((prev) => removePending(prev, target))
      } else if (disposition === 'not-pending') {
        setError(t('err.approvalStale'))
        setApprovals((prev) => removePending(prev, target))
      } else {
        setError(t('err.approvalRejected'))
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t('err.approvalFailed'))
    } finally {
      setApprovalBusy(null)
    }
  }

  /**
   * 拉取宿主模型目录（bridge 生成级；失败可经 picker 重试）。
   *
   * 端点按 `models/catalog` → `session/modelCatalog` 顺序回退：dsh 0.2.3-alpha.4
   * 把这条端点从 session 命名空间搬到了设置控制器，结果形状没变，只换了名字。
   */
  async function loadModelCatalog(): Promise<void> {
    setModelCatalogError(null)
    try {
      const fetched = await fetchModelCatalog((method, args) => api.rpc(method, args))
      if (fetched.catalog === undefined) {
        const cause = fetched.error
        throw cause instanceof Error ? cause : new Error(t('err.catalogUnparsable'))
      }
      setModelCatalog(fetched.catalog)
    } catch (cause) {
      setModelCatalog(null)
      setModelCatalogError(cause instanceof Error ? cause.message : t('err.catalogFailed'))
    }
  }

  /**
   * 应用模型选择：selectModel 按会话生效。deferred 会话未物化时宿主报
   * session/not-found —— 本地乐观显示并暂存，首个 prompt 成功后补发。
   */
  async function applyModelSelection(selection: ModelSelectionView): Promise<void> {
    const id = sessionRef.current
    if (id === null || modelBusy) return
    setModelBusy(true)
    try {
      await api.rpc('session/selectModel', {
        request: {
          sessionId: id,
          provider: selection.provider,
          model: selection.model,
          ...(selection.reasoningEffort === undefined ? {} : { reasoningEffort: selection.reasoningEffort }),
        },
      })
      pendingModelRef.current = null
      setModelSelection(selection)
    } catch (cause) {
      if (cause instanceof PanelRpcError && cause.code === 'session/not-found') {
        pendingModelRef.current = selection
        setModelSelection(selection)
      } else {
        setError(modelSelectErrorMessage(cause))
      }
    } finally {
      setModelBusy(false)
    }
  }

  /** 首个 prompt 物化 deferred 会话后，补发暂存的模型选择。 */
  async function flushPendingModel(): Promise<void> {
    const pending = pendingModelRef.current
    const id = sessionRef.current
    if (pending === null || id === null) return
    pendingModelRef.current = null
    try {
      await api.rpc('session/selectModel', {
        request: {
          sessionId: id,
          provider: pending.provider,
          model: pending.model,
          ...(pending.reasoningEffort === undefined ? {} : { reasoningEffort: pending.reasoningEffort }),
        },
      })
    } catch (cause) {
      setError(modelSelectErrorMessage(cause))
    }
  }

  /** 提交回答：rpc 上行到插件的 bridge/questionAnswer，按回执结算卡片。 */
  async function answerQuestion(target: PendingQuestion, answers: QuestionAnswer[]): Promise<void> {
    setQuestionBusy(target.questionId)
    try {
      const receipt = await api.rpc('bridge/questionAnswer', {
        questionId: target.questionId,
        sessionId: target.sessionId,
        answer: { answers },
      })
      const disposition = questionReceiptReason(receipt)
      if (disposition === 'accepted') {
        setQuestions((prev) => removePending(prev, target))
      } else if (disposition === 'not-pending') {
        setError(t('err.questionStale'))
        setQuestions((prev) => removePending(prev, target))
      } else {
        setError(t('err.questionRejected'))
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t('err.answerFailed'))
    } finally {
      setQuestionBusy(null)
    }
  }

  /** 放弃回答：通知插件拒绝该瀑布（模型会看到「用户放弃回答」）。 */
  async function dismissQuestion(target: PendingQuestion): Promise<void> {
    setQuestionBusy(target.questionId)
    try {
      await api.rpc('bridge/questionAnswer', {
        questionId: target.questionId,
        sessionId: target.sessionId,
        decline: true,
      })
    } catch {
      // 桥已断开时问题在宿主侧已被委托/作废，本地直接移除即可。
    } finally {
      setQuestions((prev) => removePending(prev, target))
      setQuestionBusy(null)
    }
  }

  /**
   * 带重试的流订阅：首帧到达即视为健康（重置重试）；连续失败 5 次后放弃
   * （onFatalError）。provisional 会话的 session/follow 在物化前必然失败，
   * 首个 prompt 成功后由 send() 主动重开。
   */
  function subscribeWithRetry(
    method: string,
    args: object,
    onFrame: (frame: unknown) => void,
    onFatalError: (message: string) => void,
  ): () => void {
    let closed = false
    let retries = 0
    let closeCurrent: (() => void) | null = null
    let timer: ReturnType<typeof setTimeout> | undefined
    const open = (): void => {
      if (closed) return
      closeCurrent = api.openStream(method, args,
        (frame) => { retries = 0; onFrame(frame) },
        (message) => {
          if (closed) return
          retries += 1
          if (retries > 5) { onFatalError(message); return }
          timer = setTimeout(open, 1_000)
        })
    }
    open()
    return () => {
      closed = true
      if (timer !== undefined) clearTimeout(timer)
      closeCurrent?.()
    }
  }

  // workspace 列表：连上后订阅 workspace/follow，本地折 baseline/upsert/remove/order。
  useEffect(() => {
    if (state !== 'connected') return
    const close = subscribeWithRetry('workspace/follow', {},
      (frame) => {
        const f = frame as WorkspaceFollowFrameView
        setWorkspaces((prev) => applyWorkspaceFrame(prev, f))
        if (f.type === 'baseline') setWorkspaceReady(true)
      },
      (message) => { setError(`workspace/follow: ${message}`) })
    return close
    // subscribeWithRetry 每次渲染重建，但它只在挂载时调用；依赖只认连接代。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state, sessionEpoch])

  // 会话列表：连上后拉 session/list（args 键是 `_request`）。
  useEffect(() => {
    if (state !== 'connected') return
    let stale = false
    api.rpc<{ items: SessionView[] }>('session/list', { _request: {} })
      .then((result) => {
        if (stale) return
        setSessionViews(result.items)
        setSessionsLoaded(true)
      })
      .catch((cause: unknown) => { if (!stale) setError(cause instanceof Error ? cause.message : String(cause)) })
    return () => { stale = true }
  }, [state, sessionEpoch])

  // 自动选择当前会话：列表数据（baseline + session/list）齐备后每个 epoch 选一次。
  const pickedEpochRef = useRef(-1)
  useEffect(() => {
    if (state !== 'connected' || !workspaceReady || !sessionsLoaded) return
    if (pickedEpochRef.current === sessionEpoch) return
    pickedEpochRef.current = sessionEpoch
    void (async () => {
      const persisted = await restorePersistedSessionId()
      const current = pickCurrentSession(sessions, persisted)
      if (current !== null) {
        selectSession(current.sessionId)
      } else {
        sessionRef.current = null
        resetReadingPosition()
        setRows([])
        setCurrentSessionId(null)
      }
    })()
    // selectSession/sessions 的重建不触发重选：epoch 守卫只认连接代。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state, sessionEpoch, workspaceReady, sessionsLoaded, sessions])

  // 会话历史与实时事件：session/follow 的首帧 snapshot 渲染历史，后续
  // event 帧实时追加；流无缺口，turn/end 不再需要 history 对账。
  function onFollowFrame(sessionId: string, frame: unknown): void {
    if (sessionRef.current !== sessionId) return
    const f = frame as SessionFollowFrameView
    if (f.type === 'snapshot') {
      followDeadRef.current = false
      // 宿主权威图片限制随 snapshot 投影下发；到达后替换本地默认值。
      const limits = parseImageAttachmentLimits(f.projections?.values?.imageLimits)
      if (limits !== undefined) setImageLimits(limits)
      // 模型选择投影（next ?? lastUsed）；deferred 会话的乐观 pending 值优先。
      const modelProj = parseModelSelectionProjection(f.projections?.values?.modelSelection)
      if (modelProj !== undefined && pendingModelRef.current === null) {
        setModelSelection(currentSelection(modelProj))
      }
      setRows(mergeHistoryRows((f.records ?? []).map((record) => record.event), nextSeq))
      return
    }
    const event = f.event
    if (f.type !== 'event' || event === undefined) return
    if (event.type === 'turn/start') {
      setWorking(true)
      return
    }
    const row = rowFromEvent(event)
    if (row !== null) {
      setRows((prev) => appendLiveRow(prev, row.kind, row.text, nextSeq(), row.images, row.files))
      if (row.kind === 'assistant') {
        setWorking(false)
        if (!stickToBottomRef.current) setNewReply(true)
      }
      return
    }
    if (event.type === 'tool/call') {
      setWorking(true)
      const name = event.data?.name ?? 'tool'
      if (name === 'run_code') return // 内层页面操作由 tool/code-dispatch-start 提供
      const summary = toolSummary(name, event.data?.arguments)
      setRows((prev) => appendLiveRow(prev, 'tool', summary, nextSeq()))
      return
    }
    if (event.type === 'tool/code-dispatch-start') {
      // run_code 内部的真实页面操作（browser_navigate / browser_snapshot …）。
      setWorking(true)
      const summary = toolSummary(event.data?.name ?? 'tool', event.data?.arguments)
      setRows((prev) => appendLiveRow(prev, 'tool', summary, nextSeq()))
      return
    }
    if (event.type === 'tool/result') {
      // 运行中的工具行标记完成；纯代码 run_code（无内层操作）补一行「执行代码」（连续纯代码去重）。
      setRows((prev) => {
        const last = prev[prev.length - 1]
        if (last?.kind === 'tool' && last.status === 'running') return completeLastTool(prev, nextSeq())
        if (last?.kind === 'tool' && last.text.endsWith(t('tool.runCode'))) return prev
        return completeLastTool(appendLiveRow(prev, 'tool', t('tool.runCode'), nextSeq()), nextSeq())
      })
      return
    }
    if (event.type === 'turn/end') {
      setWorking(false)
    }
  }

  /** 打开（或重开）当前会话的 session/follow 订阅。 */
  function openFollow(id: string): void {
    followCloseRef.current?.()
    followDeadRef.current = false
    followCloseRef.current = subscribeWithRetry('session/follow',
      sessionFollowArgs(id),
      (frame) => { onFollowFrame(id, frame) },
      (message) => {
        // 重试耗尽：标记为死（首个 prompt 成功后 send() 会重开）。
        followDeadRef.current = true
        console.warn('[dsh-browser] session/follow failed:', message)
      })
  }

  // 断线重连后：当前会话的 follow 是旧连接代的，必须重开。
  useEffect(() => {
    if (state !== 'connected') return
    const id = sessionRef.current
    if (id === null) return
    openFollow(id)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state, sessionEpoch])

  /** 切换当前会话并打开其 follow 流（snapshot 即历史）。 */
  function selectSession(id: string): void {
    if (sessionRef.current !== id) resetReadingPosition()
    sessionRef.current = id
    setCurrentSessionId(id)
    void persistSessionId(id)
    setRows([])
    setWorking(false)
    // 模型选择是按会话的：切走后由新会话的 snapshot 投影刷新。
    setModelSelection(null)
    pendingModelRef.current = null
    openFollow(id)
  }

  /** 在 browser-sessions 新建一个会话并置为当前（deferred 到首次 prompt）。 */
  async function createSession(): Promise<void> {
    try {
      const created = await api.rpc<{ sessionId: string }>('session/create', { request: {} })
      resetReadingPosition()
      sessionRef.current = created.sessionId
      setCurrentSessionId(created.sessionId)
      setRows([])
      setWorking(false)
      setModelSelection(null)
      pendingModelRef.current = null
      void persistSessionId(created.sessionId)
      setLocalNew((prev) => [{ sessionId: created.sessionId, title: t('session.newTitle'), updatedAt: Date.now() }, ...prev])
      setSessionPickerOpen(false)
      // provisional 会话的 follow 必然先失败几次（物化前），重试足够覆盖到首个 prompt。
      openFollow(created.sessionId)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    }
  }

  const lastRowText = rows[rows.length - 1]?.text

  // Auto-scroll to the newest row, but only while the user is already at the
  // bottom — scrolling up to read history must not yank the view back down.
  useEffect(() => {
    if (!stickToBottomRef.current) return
    const el = scrollRef.current
    if (el === null) return
    // 用 'instant' 而非 'auto'：'.messages' 是 scroll-behavior:smooth，
    // 'auto' 会跟随平滑动画导致内容持续流入时滚动条滞后、到不了最底部。
    el.scrollTo({ top: el.scrollHeight, behavior: 'instant' })
  }, [rows, working, lastRowText])

  // 兜底：内容高度变化（新增行/换行回排/异步加载）时若仍贴底，则重新钉到最底部。
  useEffect(() => {
    const el = scrollRef.current
    if (el === null || typeof ResizeObserver === 'undefined') return
    const body = bodyRef.current
    if (body === null) return
    const observer = new ResizeObserver(() => {
      if (!stickToBottomRef.current) return
      el.scrollTo({ top: el.scrollHeight, behavior: 'instant' })
    })
    observer.observe(body)
    return () => observer.disconnect()
  }, [])

  // 审批浮层：点击外部或按 Escape 关闭。
  const permAnchorRef = useRef<HTMLDivElement | null>(null)
  const permMenuRef = useRef<HTMLDivElement | null>(null)
  useEffect(() => {
    if (!permMenuOpen) return
    const onPointerDown = (e: PointerEvent): void => {
      const target = e.target as Node
      if (permAnchorRef.current?.contains(target) === true) return
      if (permMenuRef.current?.contains(target) === true) return
      setPermMenuOpen(false)
    }
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setPermMenuOpen(false)
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [permMenuOpen])

  function onMessagesScroll(): void {
    const el = scrollRef.current
    if (el === null) return
    const atBottom = isAtBottom(el.scrollTop, el.scrollHeight, el.clientHeight)
    stickToBottomRef.current = atBottom
    setShowJump(!atBottom)
    if (atBottom) setNewReply(false)
  }

  function jumpToBottom(): void {
    const el = scrollRef.current
    if (el === null) return
    el.scrollTo({ top: el.scrollHeight, behavior: 'instant' })
    resetReadingPosition()
  }

  function resetReadingPosition(): void {
    stickToBottomRef.current = true
    setShowJump(false)
    setNewReply(false)
  }

  function dismissPicker(): void {
    setSessionPickerOpen(false)
    switcherRef.current?.focus()
  }

  // Close on pointer or keyboard focus outside, without moving focus back from the user's new target.
  useEffect(() => {
    if (!sessionPickerOpen) return
    const onOutside = (e: Event): void => {
      if (e.target instanceof Element && e.target.closest('.session-picker, .context-switcher') === null) setSessionPickerOpen(false)
    }
    const onKey = (e: KeyboardEvent): void => {
      if (!e.isComposing && e.key === 'Escape') dismissPicker()
    }
    document.addEventListener('pointerdown', onOutside)
    document.addEventListener('focusin', onOutside)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('pointerdown', onOutside)
      document.removeEventListener('focusin', onOutside)
      document.removeEventListener('keydown', onKey)
    }
  }, [sessionPickerOpen])

  /** 当前窗口活动 tab 的页面上下文键（侧边栏是按窗口的）。 */
  async function currentContextKey(): Promise<string | null> {
    try {
      const [tab] = await browser.tabs.query({ active: true, currentWindow: true })
      return sessionContextKey(tab?.windowId, tab?.url)
    } catch {
      return null
    }
  }

  async function restorePersistedSessionId(): Promise<string | null> {
    try {
      // 页面上下文优先：同一窗口同一站点重开侧边栏回到对应会话；否则全局上次会话。
      const context = await currentContextKey()
      if (context !== null) {
        const stored = await browser.storage.local.get('dshPanelSessionContexts')
        const map = stored.dshPanelSessionContexts as Record<string, unknown> | undefined
        const id = map?.[context]
        if (typeof id === 'string' && id !== '') return id
      }
      const stored = await browser.storage.local.get('dshPanelSessionId')
      const id = stored.dshPanelSessionId
      return typeof id === 'string' && id !== '' ? id : null
    } catch {
      return null
    }
  }

  function persistSessionId(id: string): void {
    void browser.storage.local.set({ dshPanelSessionId: id }).catch(() => {})
    void (async () => {
      const context = await currentContextKey()
      if (context === null) return
      const stored = await browser.storage.local.get('dshPanelSessionContexts')
      const map = (stored.dshPanelSessionContexts as Record<string, string> | undefined) ?? {}
      await browser.storage.local.set({ dshPanelSessionContexts: rememberSessionContext(map, context, id) })
    })().catch(() => {})
  }

  const sendingRef = useRef(false)
  async function send(textOverride?: string): Promise<void> {
    const rawText = (textOverride ?? input).trim()
    const pending = drafts
    // busy state 是异步的：连续回车可能都通过 state 检查——用 ref 同步锁。
    if ((rawText === '' && pending.length === 0) || busy || sendingRef.current || pendingAttachments.current > 0 || sessionRef.current === null) return
    sendingRef.current = true
    setBusy(true)
    setWorking(true)
    setError(null)
    // 图片走多模态块；其他文件先上传给 DSH，再以 receipt 引用原文件。
    const fileAttachments = pending.filter((d): d is DraftFile => d.kind === 'file')
    const imageAttachments = pending.filter((d): d is Extract<Draft, { kind: 'image' }> => d.kind === 'image')
    // 不渲染乐观行：live user/message 事件即时回显，避免同一消息出现两行。
    let staging = true
    try {
      const staged: { receiptId: string }[] = []
      for (const draft of fileAttachments) {
        const data = await readFileBase64(draft.file)
        staged.push(await api.rpc<{ receiptId: string }>('bridge/stageFile', {
          request: { sessionId: sessionRef.current, name: draft.file.name, data },
        }))
      }
      staging = false
      await api.rpc('session/prompt', {
        request: {
          sessionId: sessionRef.current,
          requestId: crypto.randomUUID(),
          mode: 'queue',
          content: [
            ...imageAttachments.map(toImageContent),
            ...staged.map((value) => ({ type: 'file' as const, receiptId: value.receiptId })),
            { type: 'text', text: rawText },
          ],
        },
      })
      setInput('')
      setDrafts([])
      draftsRef.current = []
      // 首个 prompt 会物化 deferred 会话：若此前的 follow 已死（物化前必然
      // 失败），现在重开即可拿到含该消息的 snapshot 与后续 live 帧。
      if (followDeadRef.current && sessionRef.current !== null) openFollow(sessionRef.current)
      // deferred 会话物化后补发暂存的模型选择。
      await flushPendingModel()
    } catch (cause) {
      setError(staging
        ? t('att.uploadFailed', [cause instanceof Error ? cause.message : String(cause)])
        : cause instanceof Error ? cause.message : String(cause))
      setWorking(false)
    } finally {
      setBusy(false)
      sendingRef.current = false
    }
  }

  /** 终止当前回合（session/cancel），并把面板恢复为可输入。 */
  async function cancelTurn(): Promise<void> {
    const id = sessionRef.current
    if (id === null) return
    try {
      await api.rpc('session/cancel', { request: { sessionId: id } })
    } catch (error) {
      console.error('[dsh-browser] session/cancel failed:', error)
    } finally {
      setWorking(false)
      setBusy(false)
    }
  }

  function saveSettings(): void {
    if (settings === null) return
    api.updateSettings(settings)
    setShowSettings(false)
  }

  // 状态栏只显示连接状态；快照上限是技术细节，在设置页说明（见 hint）。
  const statusText = useMemo(() => t(STATE_LABEL_KEY[state]), [state])
  const currentSessionTitle = useMemo(() => {
    if (currentSessionId === null) return null
    return sessions.find((s) => s.sessionId === currentSessionId)?.title ?? t('session.newTitle')
  }, [sessions, currentSessionId])

  /** 当前会话的待回答问题（渲染 QuestionCard；其余会话的入列等待切换）。 */
  const question = useMemo(
    () => questions.find((candidate) => candidate.sessionId === currentSessionId) ?? null,
    [questions, currentSessionId],
  )

  /** 当前会话的待审批。 */
  const approval = useMemo(
    () => approvals.find((candidate) => candidate.sessionId === currentSessionId) ?? null,
    [approvals, currentSessionId],
  )

  /** 当前会话的待处理总数（一次只显示一张卡，多出来的给计数提示）。 */
  const sameSessionPendingCount = useMemo(() => {
    let total = 0
    for (const candidate of questions) {
      if (candidate.sessionId === currentSessionId) total += 1
    }
    for (const candidate of approvals) {
      if (candidate.sessionId === currentSessionId) total += 1
    }
    return total
  }, [questions, approvals, currentSessionId])

  /** 其它会话的待处理交互：给一条可切换的提示，避免卡片「看不见」。 */
  const otherSessionPending = useMemo(() => {
    const ids = new Set<string>()
    for (const candidate of questions) {
      if (candidate.sessionId !== currentSessionId) ids.add(candidate.sessionId)
    }
    for (const candidate of approvals) {
      if (candidate.sessionId !== currentSessionId) ids.add(candidate.sessionId)
    }
    return [...ids]
  }, [questions, approvals, currentSessionId])

  if (showSettings) {
    return (
      <div className="settings">
        <div className="settings-heading">
          <button className="icon-button" onClick={() => setShowSettings(false)} aria-label={t('settings.back')}><BackIcon /></button>
          <div>
            <span className="eyebrow">{t('settings.eyebrow')}</span>
            <h1>{t('settings.title')}</h1>
          </div>
        </div>
        <div className="settings-panel">
          <label>
            <span>{t('settings.bridgeLabel')}</span>
            <small>{t('settings.bridgeHint')}</small>
            <input
              value={settings?.bridgeUrl ?? ''}
              onChange={(e) => setSettings((prev) => prev === null ? prev : { ...prev, bridgeUrl: e.target.value })}
              placeholder={t('settings.bridgePlaceholder')}
            />
          </label>
          <label>
            <span>Token</span>
            <small>{t('settings.tokenHint')}</small>
            <input
              type="password"
              value={settings?.token ?? ''}
              onChange={(e) => setSettings((prev) => prev === null ? prev : { ...prev, token: e.target.value })}
              placeholder={t('settings.tokenPlaceholder')}
            />
          </label>
        </div>
        <div className="settings-versions">
          <span className="eyebrow">{t('settings.versionEyebrow')}</span>
          <dl>
            <div>
              <dt>{t('settings.extensionVersion')}</dt>
              <dd>{extensionVersion}</dd>
            </div>
            <div>
              <dt>{t('settings.pluginVersion')}</dt>
              <dd>{pluginVersionLabel(pluginVersion, state)}</dd>
            </div>
          </dl>
          <p className="hint">{t('settings.versionCompatibility', [BRIDGE_PEER_VERSION_RANGE])}</p>
          {versionMismatch(extensionVersion, pluginVersion) && (
            <p className="settings-warning" role="alert">
              {t('settings.versionMismatch')}
            </p>
          )}
          {update !== null && (
            <p className="settings-note">
              {t('settings.updateAvailable', [update.version])}
              <button className="secondary" onClick={() => { void browser.tabs.create({ url: update.url }) }}>{t('settings.view')}</button>
            </p>
          )}
        </div>
        <div className="settings-actions">
          <button className="primary" onClick={saveSettings}>{t('settings.save')}</button>
          <button className="secondary" onClick={() => setShowSettings(false)}>{t('settings.cancel')}</button>
        </div>
        <p className="hint">{t('settings.snapshotHint', [String(caps?.snapshotMaxChars ?? 12000)])}</p>
      </div>
    )
  }

  return (
    <div className="app"
      onDragOver={(e) => { if (isFileDrag(e.dataTransfer)) { e.preventDefault(); e.dataTransfer.dropEffect = 'none' } }}
      onDrop={(e) => { if (isFileDrag(e.dataTransfer)) { e.preventDefault(); resetFileDrag() } }}
    >
      <header className="topbar">
        <div className="brand">
          <span className="brand-mark"><img src={whaleUrl} alt="" /></span>
          <span className="brand-copy"><strong>{t('brand.name')}</strong><small>{t('brand.tagline')}</small></span>
        </div>
        <span className="connection" role="status"><span className={`dot ${state}`} />{statusText}</span>
        <button className="icon-button" onClick={() => setShowSettings(true)} aria-label={t('header.settingsAria')} title={t('header.settings')}><SettingsIcon /></button>
      </header>
      {state === 'unauthorized' && (
        <div className="auth-banner" role="alert">
          {t('banner.tokenRequired')}
          <button className="secondary" onClick={() => setShowSettings(true)}>{t('banner.openSettings')}</button>
        </div>
      )}
      {update !== null && (
        <div className="auth-banner update-banner" role="status">
          {t('settings.updateAvailable', [update.version])}
          <button className="secondary" onClick={() => { void browser.tabs.create({ url: update.url }) }}>{t('banner.viewUpdate')}</button>
          <button className="chip-close" onClick={() => setUpdate(null)} aria-label={t('banner.dismissUpdate')}>×</button>
        </div>
      )}
      {versionMismatch(extensionVersion, pluginVersion) && (
        <div className="auth-banner mismatch-banner" role="alert">
          {t('banner.versionMismatch', [pluginVersion ?? '', extensionVersion, BRIDGE_PEER_VERSION_RANGE])}
        </div>
      )}
      {hostPermission === false && (
        <div className="auth-banner permission-banner" role="alert">
          {t('banner.hostPermission')}
          <button className="secondary" onClick={() => { void grantHostPermission() }}>{t('banner.grant')}</button>
        </div>
      )}
      <section className="context-card" aria-label={t('session.cardAria')}>
        <span className="context-icon"><PageIcon /></span>
        <span className="context-copy">
          <small>{t('session.current')}</small>
          <strong title={currentSessionTitle ?? undefined}>{currentSessionTitle ?? t('session.none')}</strong>
        </span>
        <ModelPicker
          catalog={modelCatalog}
          catalogError={modelCatalogError}
          selection={modelSelection}
          busy={modelBusy}
          disabled={state !== 'connected' || currentSessionId === null}
          onSelect={(selection) => { void applyModelSelection(selection) }}
          onRetry={() => { void loadModelCatalog() }}
        />
        <button ref={switcherRef} className="context-switcher" onClick={() => setSessionPickerOpen((v) => !v)}
          aria-haspopup="dialog" aria-expanded={sessionPickerOpen} aria-label={t('session.switch')} title={t('session.switch')}>
          <SwapIcon />
        </button>
        {sessionPickerOpen && (
          <SessionPicker sessions={sessions} currentId={currentSessionId}
            onCreate={() => { dismissPicker(); void createSession() }}
            onSelect={(id) => { dismissPicker(); if (id !== currentSessionId) selectSession(id) }} />
        )}
      </section>
      <div className="messages-pane">
        <div className="messages" ref={scrollRef} onScroll={onMessagesScroll}>
        <div className="messages-body" ref={bodyRef}>
        {rows.length === 0 && !working && (
          <div className="empty">
            <span className="empty-logo"><img src={whaleUrl} alt="" /></span>
            <div>
              <h1>{sessionRef.current === null ? t('empty.titleIdle') : t('empty.titleReady')}</h1>
              <p>{t('empty.body')}</p>
            </div>
            {sessionRef.current === null && (
              <button disabled={state !== 'connected'} onClick={() => { void createSession() }}>
                {t('empty.newChat')}
              </button>
            )}
          </div>
        )}
        {rows.map((row) => (
          <div key={row.seq} className={`row ${row.kind}`}>
            {row.kind === 'assistant' && <span className="assistant-avatar"><img src={whaleUrl} alt={t('msg.assistantAlt')} /></span>}
            {row.kind === 'tool' ? <ToolActivity row={row} /> : <MessageBody row={row} />}
            {(row.kind === 'user' || row.kind === 'assistant')
              && row.images !== undefined && row.images.length > 0 && currentSessionId !== null && (
              <MessageImages
                images={row.images}
                sessionId={currentSessionId}
                api={api}
                align={row.kind === 'user' ? 'end' : 'start'}
              />
            )}
            {row.files !== undefined && row.files.length > 0 && (
              <MessageFiles files={row.files} align={row.kind === 'user' ? 'end' : 'start'} />
            )}
            {row.kind === 'user' && <CopyButton text={row.text} />}
          </div>
        ))}
        {working && question === null && (
          <div className="ai-progress" role="status" aria-label={t('progress.workingAria')}>
            <span className="assistant-avatar"><img src={whaleUrl} alt="" /></span>
            <span className="progress-dots" aria-hidden="true"><i /><i /><i /></span>
            <span>{progressLabel(rows)}</span>
          </div>
        )}
        </div>
        </div>
        {showJump && (
          <button className={`jump-bottom${newReply ? ' has-reply' : ''}`} onClick={jumpToBottom}
            aria-label={newReply ? `${t('msg.newReply')} · ${t('msg.jumpBottom')}` : t('msg.jumpBottom')} title={t('msg.jumpBottom')}>
            <span role="status">{newReply ? t('msg.newReply') : null}</span><DownIcon />
          </button>
        )}
      </div>
      {sameSessionPendingCount > 1 && (
        <div className="pending-elsewhere" role="status">
          {t('pending.remaining', [String(sameSessionPendingCount - 1)])}
        </div>
      )}
      {approval !== null && (
        <ApprovalCard
          key={`${approval.sessionId}:${approval.approvalId}`}
          approval={approval}
          submitting={approvalBusy === approval.approvalId}
          onDecide={(decision) => { void decideApproval(approval, decision) }}
        />
      )}
      {otherSessionPending.length > 0 && (
        <div className="auth-banner pending-elsewhere" role="status">
          {t('pending.otherSessions', [String(otherSessionPending.length)])}
          <button className="secondary" onClick={() => selectSession(otherSessionPending[0] as string)}>{t('pending.go')}</button>
        </div>
      )}
      {question !== null && (
        <QuestionCard
          key={`${question.sessionId}:${question.questionId}`}
          question={question}
          submitting={questionBusy === question.questionId}
          onAnswer={(answers) => { void answerQuestion(question, answers) }}
          onDismiss={() => { void dismissQuestion(question) }}
        />
      )}
      {error !== null && <div className="error" role="alert">{error}</div>}
      <footer className="composer">
        <div className={`composer-box${draggingFiles ? ' file-drag-active' : ''}`}
          onDragEnter={(e) => {
            if (!isFileDrag(e.dataTransfer)) return
            e.preventDefault()
            dragDepth.current += 1
            setDraggingFiles(true)
          }}
          onDragOver={(e) => {
            if (!isFileDrag(e.dataTransfer)) return
            e.preventDefault()
            e.stopPropagation()
            e.dataTransfer.dropEffect = 'copy'
          }}
          onDragLeave={() => {
            dragDepth.current = Math.max(0, dragDepth.current - 1)
            if (dragDepth.current === 0) setDraggingFiles(false)
          }}
          onDrop={(e) => {
            if (!isFileDrag(e.dataTransfer)) return
            e.preventDefault()
            e.stopPropagation()
            resetFileDrag()
            const result = droppedFiles(e.dataTransfer)
            if (result.files.length > 0) void addAttachmentFiles(result.files)
            if (result.unsupported) setImageError(t('err.unsupportedDrop'))
          }}
        >
          {draggingFiles && <div className="file-drop-hint">{t('composer.dropFiles')}</div>}
          {drafts.length > 0 && (
            <div className="image-chips">
              {drafts.map((draft) => (
                <span key={draft.id} className={draft.kind === 'image' ? 'image-chip' : 'file-chip'}>
                  {draft.kind === 'image'
                    ? <img src={`data:${draft.mediaType};base64,${draft.data}`} alt={draft.name ?? t('draft.imageAlt')} />
                    : <span className="file-chip-name" title={draft.name}>📄 {draft.name}</span>}
                  <button className="chip-close" onClick={() => {
                    draftsRef.current = draftsRef.current.filter((d) => d.id !== draft.id)
                    setDrafts(draftsRef.current)
                  }} aria-label={t('draft.remove')}>×</button>
                </span>
              ))}
            </div>
          )}
          {imageError !== null && <div className="image-error" role="alert">{imageError}</div>}
          <textarea
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              // isComposing：输入法组词中的回车是确认选字，不是发送。
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault()
                void send()
              }
            }}
            onPaste={(e) => {
              const files = [...e.clipboardData.files]
              if (files.length > 0) {
                e.preventDefault()
                void addAttachmentFiles(files)
              }
            }}
            placeholder={state === 'connected' ? t('composer.placeholderConnected') : t('composer.placeholderOffline')}
            disabled={state !== 'connected'}
            rows={2}
          />
          <div className="composer-actions">
            <span role="status">{readingAttachments ? t('composer.readingAttachments') : t('composer.hint')}</span>
            <div className="composer-buttons">
              <label className="icon-button" aria-label={t('composer.addAttachment')} title={t('composer.addAttachmentTitle')}>
                <PaperclipIcon />
                <input type="file" multiple hidden
                  onChange={(e) => {
                    const files = [...(e.target.files ?? [])]
                    e.target.value = ''
                    void addAttachmentFiles(files)
                  }} />
              </label>
              <div className="attach-anchor" ref={permAnchorRef}>
                <button
                  className="icon-button perm-shield"
                  data-level={settings?.permissionLevel ?? 'read'}
                  onClick={() => setPermMenuOpen((v) => !v)}
                  aria-haspopup="menu"
                  aria-expanded={permMenuOpen}
                  aria-label={t('composer.permissionAria')}
                  title={permissionLevelShort(settings?.permissionLevel ?? 'read')}
                >
                  <ShieldIcon />
                </button>
              </div>
              {working ? (
                <button className="stop" onClick={() => { void cancelTurn() }} aria-label={t('composer.stop')} title={t('composer.stopTitle')}>■</button>
              ) : (
                <button onClick={() => void send()} disabled={state !== 'connected' || busy || readingAttachments || (input.trim() === '' && drafts.length === 0)} aria-label={t('composer.send')}><SendIcon /></button>
              )}
            </div>
          </div>
        </div>
        {permMenuOpen && (
          <div className="perm-menu" role="menu" aria-label={t('composer.permissionAria')} ref={permMenuRef}>
            <div className="perm-menu-title">{t('perm.menuTitle')}</div>
            {(['locked', 'read', 'readwrite'] as PermissionLevel[]).map((level) => {
              const active = (settings?.permissionLevel ?? 'read') === level
              return (
                <button
                  key={level}
                  className={`perm-option${active ? ' active' : ''}`}
                  role="menuitemradio"
                  aria-checked={active}
                  onClick={() => { applyPermissionLevel(level); setPermMenuOpen(false) }}
                >
                  <span className="perm-option-check" aria-hidden="true">{active ? '✓' : ''}</span>
                  <span className="perm-option-text">
                    <strong>{permissionLevelShort(level)}</strong>
                    <small>{permissionLevelHint(level)}</small>
                  </span>
                </button>
              )
            })}
          </div>
        )}
      </footer>
    </div>
  )
}
