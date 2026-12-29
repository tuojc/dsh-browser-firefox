/**
 * Background service worker entry: owns the bridge connection, the gateway
 * RPC client, tool dispatch to the active tab, and the panel port service.
 *
 * MV3 survival: the service worker is kept alive by the panel's open port
 * plus a half-minute `alarms` keepalive that re-arms the reconnect loop.
 *
 * Panel port protocol (browser.runtime.connect, name "dsh-panel"):
 *   panel → bg: { type: 'rpc', id, method, args }
 *   panel → bg: { type: 'stream.open', id, method, args }
 *   panel → bg: { type: 'stream.close', id }
 *   panel → bg: { type: 'settings', settings: Partial<Settings> }
 *   panel → bg: { type: 'request-status' }
 *   bg → panel: { type: 'rpc.result', id, ok, value? | error? }
 *   bg → panel: { type: 'stream.frame', id, frame }
 *   bg → panel: { type: 'stream.error', id, message }
 *   bg → panel: { type: 'status', state: BridgeState, caps? }
 *   bg → panel: { type: 'question', frame }  (桥推送的 ask_user_question 帧)
 *
 * @module
 */

import type { BridgeCaps } from 'dsh-browser-firefox/src/protocol.ts'
import { BRIDGE_CONFIG_PATH, BRIDGE_PATH } from 'dsh-browser-firefox/src/protocol.ts'
import { BridgeClient, type BridgeState } from './bridge.ts'
import { BridgeRpcError, createRpc } from './rpc.ts'
import { dispatchToolCall, dispatchAggregatedSnapshot, sendBoundScreenshotClick, snapshotTabAfterNavigation, type ToolCall, type ToolAnswer, type ContentBudget } from './tools.ts'
import { TabSessionManager, type SessionTabState } from './session-state.ts'
import { authorizeByLevel, classifyTool, type PermissionLevel } from './authorization.ts'
import { checkAmoUpdate, type AmoUpdateInfo } from './updates.ts'
import { isPlainLeftClick, waitForTabComplete } from './tab-utils.ts'
import { defaultGroupName, resolveGroupTarget, type GroupRecord, type GroupTarget } from './tab-groups.ts'
import { registerToolbarAction, type SidebarActionApi } from './toolbar.ts'
import { TransientInteractions } from './transient-interactions.ts'
import { t } from '../panel/i18n.ts'
import { isScreenshotViewport, isSupportedScreenshotViewport, sameScreenshotViewport, screenshotCssPoint, type ScreenshotViewport, type RegionMeasurement } from '../content/screenshot-viewport.ts'
import { captureRegion } from './region-capture.ts'
import { PopupObservations } from './popup-observation.ts'

/** User settings persisted in browser.storage.local. */
export interface Settings {
  bridgeUrl: string
  token: string
  /** 权限级别：locked 全拒 / read 只读（默认）/ readwrite 全放行。盾牌菜单单选。 */
  permissionLevel: PermissionLevel
}

const SETTINGS_DEFAULTS: Settings = {
  // 空地址 = 自动探测本机 dsh（零配置）；手动填地址时优先手动。
  bridgeUrl: '',
  token: '',
  permissionLevel: 'read',
}

/**
 * 自动探测的候选端口：dsh web 默认 3080 及常见 --port 覆盖值；14389 历史端口；
 * 43189–43198 是插件的发现信标段（上游 natgurlain/dsh-browser-agent 的做法），
 * 让 Desktop 的临时端口（--port 0）也能被找到。
 */
const DISCOVERY_PORTS = [3080, 3081, 3090, 14389, 43189, 43190, 43191, 43192, 43193, 43194, 43195, 43196, 43197, 43198]
const LEGACY_LOCAL_URL = 'ws://127.0.0.1:3080'

/** 探测本机 dsh 的桥地址：fetch /ext/bridge-config 直到成功。 */
async function discoverBridge(): Promise<string | undefined> {
  for (const port of DISCOVERY_PORTS) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/ext/bridge-config`, {
        signal: AbortSignal.timeout(1_500),
      })
      if (!response.ok) continue
      const body = await response.json() as { wsUrl?: unknown }
      if (typeof body.wsUrl === 'string' && body.wsUrl.startsWith('ws://')) return body.wsUrl
    } catch {
      // 该端口没有 dsh 或未挂桥：试下一个。
    }
  }
  return undefined
}

/** Avoid opening a noisy loopback WebSocket until the local bridge responds. */
async function probeBridge(url: string): Promise<boolean> {
  try {
    const target = new URL(url)
    if (target.hostname !== '127.0.0.1') return true
    target.protocol = target.protocol === 'wss:' ? 'https:' : 'http:'
    target.pathname = BRIDGE_CONFIG_PATH
    target.search = ''
    target.hash = ''
    const response = await fetch(target, { signal: AbortSignal.timeout(1_500) })
    if (!response.ok) return false
    const body = await response.json() as { wsUrl?: unknown }
    return typeof body.wsUrl === 'string' && body.wsUrl.startsWith('ws://')
  } catch {
    return false
  }
}

const STORAGE_KEY = 'dshSettings'

let settings: Settings = { ...SETTINGS_DEFAULTS }
let caps: BridgeCaps | null = null
/** 对端插件版本（hello.ok 带回；0.4.6+，旧插件为 undefined）。 */
let pluginVersion: string | undefined
let bridge: BridgeClient | null = null
let rpc: ReturnType<typeof createRpc> | null = null
/** AMO 上的更新版本（有更新时置位，随 status 广播给面板）。 */
let amoUpdate: AmoUpdateInfo | undefined
const panelPorts = new Set<chrome.runtime.Port>()
/** 挂起的宿主交互推送缓存（问答 + 审批）：侧边栏后开也能重放卡片。 */
const transientInteractions = new TransientInteractions()

// AMO 更新检查：启动一次；失败静默（未上架/离线都不影响功能）。
void checkAmoUpdate(browser.runtime.getManifest().version).then((info) => {
  if (info !== undefined) {
    amoUpdate = info
    broadcastStatus()
  }
})

async function loadSettings(): Promise<Settings> {
  const stored = await browser.storage.local.get(STORAGE_KEY)
  const raw = (stored[STORAGE_KEY] as (Partial<Settings> & { pageActions?: string; autoReads?: boolean }) | undefined) ?? {}
  const loaded = { ...SETTINGS_DEFAULTS, ...raw }
  // 旧版迁移：无 permissionLevel 时从旧键推导（pageActions:auto→读写；其余→只读）。
  if (raw.permissionLevel === undefined) {
    loaded.permissionLevel = raw.pageActions === 'auto' ? 'readwrite' : 'read'
  }
  delete (loaded as Record<string, unknown>).pageActions
  delete (loaded as Record<string, unknown>).autoReads
  delete (loaded as Record<string, unknown>).trustedSessions
  delete (loaded as Record<string, unknown>).trustedOrigins
  delete (loaded as Record<string, unknown>).sharePageContent
  if (loaded.bridgeUrl === LEGACY_LOCAL_URL || loaded.bridgeUrl === `${LEGACY_LOCAL_URL}/`) {
    loaded.bridgeUrl = ''
    await browser.storage.local.set({ [STORAGE_KEY]: loaded })
  }
  return loaded
}

async function persistSettings(next: Partial<Settings>): Promise<void> {
  settings = { ...settings, ...next }
  await browser.storage.local.set({ [STORAGE_KEY]: settings })
}

/** postMessage 到 panel port；失败（已断开）时立即从集合移除，避免后续再发。 */
function postToPort(port: chrome.runtime.Port, message: unknown): void {
  try {
    port.postMessage(message)
  } catch {
    panelPorts.delete(port)
  }
}

function broadcastStatus(): void {
  const payload = {
    type: 'status',
    state: bridge?.state ?? ('stopped' as BridgeState),
    caps,
    update: amoUpdate ?? null,
    pluginVersion: pluginVersion ?? null,
  }
  for (const port of [...panelPorts]) postToPort(port, payload)
}

/** Forward permission at the settings event, not after a sidebar React render. */
function syncPermissionLevel(level: PermissionLevel): void {
  if (rpc === null || bridge === null || !bridge.connected) return
  void rpc.request('bridge/permissionChanged', { level }).catch((error: unknown) => {
    console.warn('[dsh-browser] permission sync failed:', error)
  })
}

/** 面板流订阅 → 拥有它的 port（stream.frame/stream.error 按此路由回面板）。 */
const streamOwners = new Map<string, chrome.runtime.Port>()

/** 桥换代（新 socket）：旧订阅已被插件 abort，清路由表面板会在重连后重新订阅。 */
function dropAllStreams(): void {
  streamOwners.clear()
  // A socket generation change invalidates every in-flight tool call: the
  // plugin rejects its own pending entries on replaceConnection, and a late
  // tool.cancel for an old id must not touch a new generation.
  for (const entry of inflightToolCalls.values()) entry.abort()
  inflightToolCalls.clear()
}

/** 把协商的快照预算下发到所有 http(s) 标签页的 content script（配置生效）。 */
async function pushBudgetToTabs(negotiated: BridgeCaps): Promise<void> {
  const tabs = await browser.tabs.query({ url: ['http://*/*', 'https://*/*'] })
  await Promise.all(tabs.map(async (tab) => {
    if (tab.id === undefined) return
    try {
      await browser.tabs.sendMessage(tab.id, {
        type: 'DSH_BUDGET',
        budget: { maxItems: negotiated.maxInteractiveItems, maxChars: negotiated.snapshotMaxChars },
      })
    } catch {
      // 页面尚未注入 content script：下一次快照仍用默认预算，可接受。
    }
  }))
}

/** Per-session tab state (working tab / group / tab stack). */
const tabSessions = new TabSessionManager()

/**
 * A readable label for a page the extension cannot act on.
 *
 * "not http/https" is accurate but says nothing about what the user should do;
 * naming the scheme makes the cause obvious (a browser-internal page is not a
 * permission problem and switching to readwrite will not help).
 * @param url - the tab's URL.
 * @returns a short description such as `浏览器内部页（about:）`.
 */
function describePageKind(url: string): string {
  if (url.startsWith('about:')) return '浏览器内部页（about:）'
  if (url.startsWith('moz-extension:')) return '扩展页面（moz-extension:）'
  if (url.startsWith('file:')) return '本地文件（file:）'
  if (url.startsWith('view-source:')) return '源码视图（view-source:）'
  return url === '' ? '空白页' : `非网页地址（${url.split(':')[0] ?? '未知'}）`
}

/** Color palette cycled per new group (Firefox tabGroups.ColorEnum). */
const GROUP_COLORS: chrome.tabGroups.ColorEnum[] = ['blue', 'green', 'red', 'purple', 'yellow', 'orange', 'pink', 'cyan', 'grey']
let groupColorIndex = 0

/** 校验 http/https URL，非法返回 undefined。 */
function safeHttpUrl(raw: string): URL | undefined {
  try {
    const parsed = new URL(raw)
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed : undefined
  } catch {
    return undefined
  }
}

async function applyGroupTarget(
  tab: chrome.tabs.Tab,
  session: SessionTabState,
  target: GroupTarget,
): Promise<GroupRecord | undefined> {
  if (tab.id === undefined || target.kind === 'none') return session.groupById(tab.groupId)
  const tabId = tab.id
  if (target.kind === 'existing') {
    const groupId = await browser.tabs.group({ tabIds: [tabId], groupId: target.group.id })
    return session.groupById(groupId)
  }
  const groupId = await browser.tabs.group({ tabIds: [tabId], createProperties: { windowId: tab.windowId } })
  const group = { id: groupId, name: target.name }
  session.addGroup(group)
  const color = GROUP_COLORS[groupColorIndex++ % GROUP_COLORS.length]
  try {
    await browser.tabGroups.update(groupId, { color, title: target.name })
  } catch (error) { console.warn('[dsh-browser] tab group color/title failed:', error) }
  return session.groupById(groupId)
}

function formatGroup(group: GroupRecord | undefined): string {
  return group === undefined ? '（未分组）' : `（组：${group.name} [${group.id}]）`
}

function groupTargetForTabs(
  session: SessionTabState,
  tabs: chrome.tabs.Tab[],
  workingTabId: number | undefined,
  request: unknown,
  fallbackName: string,
): GroupTarget {
  const live = new Set(tabs.map((tab) => tab.groupId))
  const workingGroupId = tabs.find((tab) => tab.id === workingTabId)?.groupId
  return resolveGroupTarget(request, session.groups.filter((group) => live.has(group.id)), fallbackName, workingGroupId)
}

type OpenedTab = { tab: chrome.tabs.Tab; group?: GroupRecord; reused: boolean }
const pendingTabOpens = new WeakMap<SessionTabState, Promise<OpenedTab>>()

/** Resolve grouping before deduplication. Serialize only the opens for this session, not page load/snapshot. */
function openGroupedTab(
  session: SessionTabState,
  url: URL,
  request: unknown,
  title: string | undefined,
  groupEnabled: boolean,
  dedupe: boolean,
): Promise<OpenedTab> {
  const prior = pendingTabOpens.get(session)
  const pending = (prior === undefined ? Promise.resolve() : prior.catch(() => {})).then(async () => {
    const fallbackName = title?.trim() || defaultGroupName(url.href)
    const workingTabId = session.workingTabId
    const tabs = groupEnabled && session.groups.length > 0 ? await browser.tabs.query({}) : []
    let target = groupEnabled ? groupTargetForTabs(session, tabs, workingTabId, request, fallbackName) : { kind: 'none' } as const
    const groupId = target.kind === 'existing' ? target.group.id : undefined
    const groupMember = groupId === undefined ? undefined : tabs.find((tab) => tab.groupId === groupId)
    if (dedupe && target.kind === 'existing') {
      const group = target.group
      const existing = tabs.find((tab) => tab.id !== undefined && tab.groupId === group.id && isSamePage(tab.url, url))
      if (existing?.id !== undefined) {
        session.useTab(existing.id)
        return { tab: existing, group, reused: true }
      }
    }
    // A group belongs to a Firefox window; open in that window without stealing focus.
    const tab = await browser.tabs.create({ url: url.href, active: false, windowId: groupMember?.windowId })
    if (tab.id !== undefined) session.useTab(tab.id, true)
    let group: GroupRecord | undefined
    try {
      try {
        group = await applyGroupTarget(tab, session, target)
      } catch (error) {
        if (target.kind !== 'existing') throw error
        const staleGroupId = target.group.id
        const liveTabs = await browser.tabs.query({})
        if (liveTabs.some((entry) => entry.groupId === staleGroupId)) throw error
        // Firefox destroyed the target between the query and the group call.
        // Re-resolve the original intent; do not delete a still-live group on a transient error.
        session.forgetGroup(staleGroupId)
        target = groupTargetForTabs(session, liveTabs, workingTabId, request, fallbackName)
        group = await applyGroupTarget(tab, session, target)
      }
    } catch (error) {
      console.warn('[dsh-browser] tab group failed (tab 仍已创建，仅未分组):', error)
      group = session.groupById(tab.groupId)
    }
    return { tab, group, reused: false }
  })
  pendingTabOpens.set(session, pending)
  const clear = () => { if (pendingTabOpens.get(session) === pending) pendingTabOpens.delete(session) }
  void pending.then(clear, clear)
  return pending
}

const SCREENSHOT_POINT_TTL_MS = 120_000
const screenshotBySession = new WeakMap<SessionTabState, {
  screenshotId: string
  workingRevision: number
  targetId?: number
  viewport?: ScreenshotViewport
  capturedAt?: number
}>()

async function screenshotViewportOf(tabId: number): Promise<ScreenshotViewport | undefined> {
  const answer = await dispatchToolCall({ id: 'screenshot-viewport', name: 'browser_screenshot', args: {} }, undefined, tabId, 0, 'DSH_VIEWPORT')
  const viewport = (answer.result as { viewport?: unknown } | undefined)?.viewport
  return answer.ok && isScreenshotViewport(viewport) ? viewport : undefined
}

/** Capture the working tab and bind optional point coordinates to its exact viewport. */
async function screenshotAction(session: SessionTabState, call: ToolCall): Promise<ToolAnswer> {
  const { region } = call.args
  if (region !== undefined && (typeof region !== 'string' || !region.trim() || call.args.fullPage === true)) {
    return { ok: false, error: { code: 'bad-args', message: 'region 需要非空 CSS 选择器，不能与 fullPage 同用。' } }
  }
  const record: NonNullable<ReturnType<typeof screenshotBySession.get>> = {
    screenshotId: crypto.randomUUID(), workingRevision: session.workingTabRevision,
  }
  screenshotBySession.set(session, record)
  const targetId = session.workingTabId
    ?? (await browser.tabs.query({ active: true, lastFocusedWindow: true }))[0]?.id
  if (targetId === undefined) {
    return { ok: false, error: { code: 'no-active-tab', message: '没有可截图的标签页' } }
  }
  try {
    if (region !== undefined) {
      const valid = () => screenshotBySession.get(session) === record && session.workingTabRevision === record.workingRevision
        && !call.signal?.aborted && (call.expiresAt === undefined || Date.now() < call.expiresAt)
      const measure = async () => {
        const answer = await dispatchToolCall(call, undefined, targetId, 0, 'DSH_REGION')
        const measurement = (answer.result as { measurement?: RegionMeasurement } | undefined)?.measurement
        if (!answer.ok || !measurement) throw new Error(answer.error?.message ?? '未取得区域位置，请更新或重载扩展。')
        return measurement
      }
      return { ok: true, result: await captureRegion(targetId, measure, valid) }
    }
    const before = await screenshotViewportOf(targetId).catch(() => undefined)
    // captureTab 是 Firefox 特有 API（可截后台 tab），@types/chrome 未收录，用类型断言。
    const capture = browser.tabs as unknown as { captureTab: (tabId: number) => Promise<string> }
    const dataUrl = await capture.captureTab(targetId)
    const match = /^data:(image\/[a-z]+);base64,(.+)$/.exec(dataUrl)
    if (match === null || match[1] === undefined || match[2] === undefined) {
      return { ok: false, error: { code: 'action-failed', message: '截图结果不是可识别的图像 data URL' } }
    }
    const after = before === undefined ? undefined : await screenshotViewportOf(targetId).catch(() => undefined)
    let point: { screenshotId: string; tabId: number; width: number; height: number } | undefined
    if (before !== undefined && after !== undefined && sameScreenshotViewport(before, after)
      && isSupportedScreenshotViewport(after) && screenshotBySession.get(session) === record
      && session.workingTabRevision === record.workingRevision) {
      record.targetId = targetId
      record.viewport = after
      record.capturedAt = Date.now()
      point = { screenshotId: record.screenshotId, tabId: targetId, width: after.width, height: after.height }
    }
    return { ok: true, result: { mediaType: match[1], data: match[2], ...(point === undefined ? {} : { point }) } }
  } catch (error) {
    return { ok: false, error: { code: 'action-failed', message: `截图失败: ${error instanceof Error ? error.message : String(error)}` } }
  }
}

/** browser_navigate：在选定的组里复用同页，或后台新开标签页。 */
async function navigateAction(call: ToolCall, session: SessionTabState, groupEnabled: boolean, title?: string, budget?: ContentBudget): Promise<ToolAnswer> {
  const url = typeof call.args.url === 'string' ? call.args.url : ''
  const parsed = safeHttpUrl(url)
  if (parsed === undefined) {
    return { ok: false, error: { code: 'bad-args', message: url === '' ? 'url 不能为空' : `仅支持 http/https 地址: ${url}` } }
  }
  const { tab, group, reused } = await openGroupedTab(session, parsed, call.args.group, title, groupEnabled, true)
  let text = `${reused ? '已切换到已有标签页' : '已在后台新标签页打开'} [${tab.id}] ${parsed.href}${formatGroup(group)}`
  if (reused) return { ok: true, result: { text } }
  // 新建并等待加载完成（紧接着的 snapshot 需要完整 DOM），自动附新页快照。
  if (tab.id !== undefined) {
    await waitForTabComplete(tab.id)
    const snapshot = await snapshotTabAfterNavigation(tab.id, budget)
    if (snapshot !== undefined) text += `\n\n${snapshot}`
  }
  return { ok: true, result: { text } }
}

/** A fragment change alone doesn't make a different page for navigate deduplication. */
function isSamePage(url: string | undefined, target: URL): boolean {
  const page = url === undefined ? undefined : safeHttpUrl(url)
  return page !== undefined && page.origin === target.origin && page.pathname === target.pathname && page.search === target.search
}

const popupObservations = new PopupObservations()
const activeClicks = new Map<number, { count: number; exclusive: boolean }>()
// Firefox can report the same child via tabs.onCreated and webNavigation.
const observedChildren = new Map<number, { sourceId: number; until: number }>()
type NewTabResult = { status: 'opened'; tabId: number; group?: GroupRecord } | { status: 'none' | 'ambiguous' | 'cancelled' }

function withNewTabResult(answer: ToolAnswer, newTab: NewTabResult, note = ''): ToolAnswer {
  if (!answer.ok) return answer
  const base = (answer.result as { text?: string } | undefined)?.text ?? ''
  return { ok: true, result: { text: `${base}${note === '' ? '' : `\n${note}`}`, newTab } }
}

/** browser_click resolves a target once and optionally verifies a native popup. */
async function clickAction(call: ToolCall, budget: ContentBudget | undefined, session: SessionTabState, signal: AbortSignal, expiresAt?: number): Promise<ToolAnswer> {
  if (call.args.expectNewTab !== undefined && typeof call.args.expectNewTab !== 'boolean') {
    return { ok: false, error: { code: 'bad-args', message: 'expectNewTab 必须为布尔值。' } }
  }
  // 快照编号来自工作 tab：优先在工作 tab 上解析目标元素，失效时回退活动 tab。
  const workingTabId = session.workingTabId
  const workingRevision = session.workingTabRevision
  let tab = workingTabId === undefined
    ? undefined
    : await browser.tabs.get(workingTabId).catch(() => undefined)
  if (workingTabId !== undefined && tab === undefined) {
    // The snapshot's indices came from the now-closed working tab; resolving
    // them in a different tab could open an unrelated link.
    return { ok: false, error: { code: 'no-active-tab', message: '工作标签页已关闭，请重新 browser_snapshot' } }
  }
  if (tab === undefined) {
    tab = (await browser.tabs.query({ active: true, lastFocusedWindow: true }))[0]
  }
  if (tab?.id === undefined) {
    return { ok: false, error: { code: 'no-active-tab', message: '没有活动的标签页可操作' } }
  }
  const source = tab as chrome.tabs.Tab & { id: number }
  const expecting = call.args.expectNewTab === true
  if (expecting && call.args.waitFor !== undefined) {
    return { ok: false, error: { code: 'bad-args', message: 'waitFor 只能验证当前文档，不能与 expectNewTab 同用，未派发。' } }
  }
  const pending = activeClicks.get(source.id)
  if (pending !== undefined && (pending.exclusive || expecting)) {
    return { ok: false, error: { code: 'action-failed', message: '同一标签已有点击正在处理；本次未点击。' } }
  }
  const lease = pending ?? { count: 0, exclusive: expecting }
  lease.count++
  activeClicks.set(source.id, lease)
  const isValid = () => !signal.aborted && session.workingTabRevision === workingRevision
  try {
    return await dispatchClick(call, budget, session, source, signal, isValid, expiresAt)
  } finally {
    if (--lease.count === 0) activeClicks.delete(source.id)
  }
}

async function dispatchClick(
  call: ToolCall, budget: ContentBudget | undefined, session: SessionTabState,
  tab: chrome.tabs.Tab & { id: number }, signal: AbortSignal, isValid: () => boolean, expiresAt?: number,
): Promise<ToolAnswer> {
  const changed: ToolAnswer = { ok: false, error: { code: 'action-failed', message: '工作页已变化或调用已取消，本次未点击。' } }
  const verifyDispatch = async (dispatch: () => Promise<ToolAnswer>): Promise<ToolAnswer> => {
    if (!isValid()) return changed
    if (call.args.expectNewTab !== true) return dispatch()
    // Leave a little room to send the result back before the bridge timeout.
    const timeoutMs = expiresAt === undefined ? 2_000 : Math.min(2_000, expiresAt - Date.now() - 100)
    if (timeoutMs <= 0) return { ok: false, error: { code: 'timeout', message: '调用剩余时间不足，本次未点击。' } }
    const observation = popupObservations.start(tab.id, { signal, isValid, timeoutMs })
    if (observation.status === 'busy') return { ok: false, error: { code: 'action-failed', message: '此标签已有新页观察，本次未点击。' } }
    try {
      const answer = await dispatch()
      if (!answer.ok) return answer
      const observed = await observation.result
      if (observed.status === 'opened' && isValid()) {
        const child = await browser.tabs.get(observed.tabId).catch(() => undefined)
        const liveSource = await browser.tabs.get(tab.id).catch(() => undefined)
        if (child !== undefined && liveSource !== undefined && isValid()) {
          const group = await inheritOpenedTab(session, liveSource, child)
          return withNewTabResult(answer, { status: 'opened', tabId: observed.tabId, ...(group === undefined ? {} : { group }) },
            `观察到来源标签 [${tab.id}] 打开新标签 [${observed.tabId}]${formatGroup(group)}。请验证是否加载了目标页面。`)
        }
      }
      const status = !isValid() || observed.status === 'cancelled' ? 'cancelled' : observed.status === 'ambiguous' ? 'ambiguous' : 'none'
      const note = status === 'ambiguous' ? '观察到多个派生标签，未自动切换。' : status === 'cancelled' ? '来源页变化或观察已取消，未确认新标签。' : '未观察到仍存在的新标签；不代表浏览器一定拦截。'
      return withNewTabResult(answer, { status }, `${note}先核对现有结果；如仍未打开，优先尝试可确认的其他入口或已知地址。`)
    } finally { observation.cancel() }
  }

  if (call.args.screenshotPoint !== undefined) {
    const { screenshotPoint: point, index, selector, x, y, frame } = call.args
    if (typeof point !== 'object' || point === null || Array.isArray(point)
      || [index, selector, x, y].some((value) => value !== undefined) || (frame !== undefined && frame !== 0)) {
      return { ok: false, error: { code: 'bad-args', message: 'screenshotPoint 必须单独用于主帧，不能与 index、selector、x/y 或子帧混用。' } }
    }
    const request = point as { screenshotId?: unknown; x?: unknown; y?: unknown }
    const capture = screenshotBySession.get(session)
    if (capture?.viewport === undefined || typeof request.screenshotId !== 'string' || capture.screenshotId !== request.screenshotId
      || capture.targetId !== tab.id || capture.capturedAt === undefined || Date.now() - capture.capturedAt >= SCREENSHOT_POINT_TTL_MS
      || session.workingTabRevision !== capture.workingRevision) {
      return { ok: false, error: { code: 'action-failed', message: '截图已过期、已使用或不对应当前工作标签页，未执行点击。请重新截图。' } }
    }
    if (screenshotCssPoint(capture.viewport, request.x, request.y) === undefined) {
      return { ok: false, error: { code: 'bad-args', message: '截图坐标 x/y 必须是原图宽、高各自的比例，在 [0, 1) 内。' } }
    }
    return verifyDispatch(() => {
      screenshotBySession.delete(session)
      return sendBoundScreenshotClick(tab.id, { ...call, args: { ...call.args, viewport: capture.viewport } })
    })
  }
  if (!isValid()) return changed
  if (isPlainLeftClick(call.args)) {
    const checked = await dispatchToolCall(call, budget, tab.id, call.args.frame, 'DSH_RESOLVE_ELEMENT')
    if (!checked.ok) return checked
    const resolved = checked.result as { href?: unknown; text?: unknown } | undefined
    const href = typeof resolved?.href === 'string' ? safeHttpUrl(resolved.href) : undefined
    if (href !== undefined) {
      if (call.args.waitFor !== undefined) {
        return { ok: false, error: { code: 'bad-args', message: '此链接会在新标签页打开，不能用 waitFor 验证。未派发，请改用 expectNewTab。' } }
      }
      if (!isValid()) return changed
      const opened = await browser.tabs.create({ url: href.href, active: false, windowId: tab.windowId })
      const group = await inheritOpenedTab(session, tab, opened, isValid())
      const target = typeof resolved?.text === 'string' && resolved.text !== '' ? `（${resolved.text}）` : ''
      let text = `已在后台新标签页打开 ${href.href}${target}。${formatGroup(group)}`
      if (opened.id !== undefined) {
        await waitForTabComplete(opened.id)
        const snapshot = await snapshotTabAfterNavigation(opened.id, budget)
        if (snapshot !== undefined) text += `\n\n${snapshot}`
      }
      const answer = { ok: true, result: { text } }
      return call.args.expectNewTab !== true ? answer : opened.id === undefined
        ? withNewTabResult(answer, { status: 'none' }, '未取得新标签 ID，无法确认打开结果。')
        : withNewTabResult(answer, { status: 'opened', tabId: opened.id, ...(group === undefined ? {} : { group }) }, `新标签 [${opened.id}] 已创建，请验证目标页面。`)
    }
  }
  return verifyDispatch(() => dispatchToolCall(call, budget, tab.id, call.args.frame))
}

/** browser_back：栈中有上一个 tab 时切回，栈底退化到页面 history.back()。 */
async function backAction(call: ToolCall, budget: ContentBudget | undefined, state: SessionTabState): Promise<ToolAnswer> {
  const idx = state.tabStack.lastIndexOf(state.workingTabId ?? -1)
  if (idx > 0) {
    state.workingTabId = state.tabStack[idx - 1]
    let text = '已回到上一个标签页'
    if (state.workingTabId !== undefined) {
      const snapshot = await snapshotTabAfterNavigation(state.workingTabId, budget)
      if (snapshot !== undefined) text += `\n\n${snapshot}`
    }
    return { ok: true, result: { text } }
  }
  return dispatchToolCall(call, budget, state.workingTabId)
}

/** browser_list_tabs：列出本会话拥有的标签页和各任务组。 */
async function listTabsAction(state: SessionTabState): Promise<ToolAnswer> {
  const tabs = await browser.tabs.query({})
  const hasLiveGroups = tabs.some((tab) => state.groupById(tab.groupId) !== undefined)
  const items = tabs
    // 尚无会话组时保留查看全部标签页的入口；列出不等于拥有。
    .filter((t) => !hasLiveGroups || state.ownsTab(t.id, t.groupId) || t.id === state.workingTabId)
    .map((t) => {
      const mark = t.id === state.workingTabId ? ' *' : ''
      const group = state.groupById(t.groupId)
      const grouping = group !== undefined ? formatGroup(group)
        : t.groupId !== undefined && t.groupId >= 0 ? `（外部分组 [${t.groupId}]）`
          : t.id !== undefined && (state.openedTabs.has(t.id) || t.id === state.workingTabId) ? formatGroup(undefined) : ''
      return `[${t.id}]${mark} ${t.title ?? '(无标题)'} ${t.url ?? ''}${grouping}`
    })
  return { ok: true, result: { text: items.length > 0 ? items.join('\n') : '(无标签页)' } }
}

/** browser_open_tab：后台打开并归组，等待加载完成后返回 tab id（不带快照，按需再 follow/navigate）。 */
async function openTabAction(call: ToolCall, session: SessionTabState, groupEnabled: boolean, title?: string): Promise<ToolAnswer> {
  const url = typeof call.args.url === 'string' ? call.args.url : ''
  const parsed = safeHttpUrl(url)
  if (parsed === undefined) {
    return { ok: false, error: { code: 'bad-args', message: url === '' ? 'url 不能为空' : `仅支持 http/https 地址: ${url}` } }
  }
  const { tab, group } = await openGroupedTab(session, parsed, call.args.group, title, groupEnabled, false)
  if (tab.id !== undefined) await waitForTabComplete(tab.id)
  return { ok: true, result: { text: `已打开标签页 [${tab.id}] ${parsed.href}${formatGroup(group)}` } }
}

/** browser_follow_tab：把会话工作 tab 切到指定 id（不动用户的分组）。 */
async function followTabAction(call: ToolCall, state: SessionTabState): Promise<ToolAnswer> {
  const tabId = call.args.tabId
  if (typeof tabId !== 'number' || !Number.isInteger(tabId)) {
    return { ok: false, error: { code: 'bad-args', message: 'tabId 必须是整数' } }
  }
  const tab = await browser.tabs.get(tabId).catch(() => undefined)
  if (tab === undefined) {
    return { ok: false, error: { code: 'no-active-tab', message: `标签页 ${tabId} 不存在` } }
  }
  if (!/^https?:\/\//.test(tab.url ?? '')) {
    // 与「权限不足」区分开：这条是页面类型不支持，改权限级别也解决不了。
    return {
      ok: false,
      error: {
        code: 'unsupported-page',
        message: `标签页 ${tabId} 是 ${describePageKind(tab.url ?? '')}，浏览器扩展不能在该类页面注入内容脚本；请先切到一个普通网页。`,
      },
    }
  }
  state.useTab(tabId)
  return { ok: true, result: { text: `工作标签页已切换到 [${tabId}] ${tab.title ?? ''} ${tab.url ?? ''}` } }
}

/** browser_close_tab：只允许关闭本会话打开/归入本组的 tab（用户的 tab 拒绝）。 */
async function closeTabAction(call: ToolCall, state: SessionTabState): Promise<ToolAnswer> {
  const tabId = typeof call.args.tabId === 'number' ? call.args.tabId : state.workingTabId
  if (tabId === undefined) {
    return { ok: false, error: { code: 'no-active-tab', message: '没有可关闭的标签页' } }
  }
  const tab = await browser.tabs.get(tabId).catch(() => undefined)
  if (tab === undefined) {
    return { ok: false, error: { code: 'no-active-tab', message: `标签页 ${tabId} 不存在` } }
  }
  if (!state.ownsTab(tabId, tab.groupId)) {
    return { ok: false, error: { code: 'approval-denied', message: `标签页 ${tabId} 不属于本会话，拒绝关闭用户自己的标签页` } }
  }
  await browser.tabs.remove(tabId)
  return { ok: true, result: { text: `已关闭标签页 [${tabId}]` } }
}

/** In-flight tool calls that a bridge tool.cancel can still withdraw. */
const inflightToolCalls = new Map<string, AbortController>()

/** Route one tool.call frame to the active tab and answer over the bridge. */
function routeToolCall(call: ToolCall, expiresAt: number | undefined, sessionId: string | undefined, title: string | undefined): void {
  if (bridge === null) return
  // 到达时已过期的调用直接拒绝：不再执行任何页面动作。
  if (expiresAt !== undefined && Date.now() > expiresAt) {
    bridge.send({ t: 'tool.result', id: call.id, ok: false, error: { code: 'timeout', message: '调用到达时已过期，未执行' } })
    return
  }
  const state = new AbortController()
  inflightToolCalls.set(call.id, state)
  const session = tabSessions.ensure(sessionId)
  const budget = caps === null
    ? undefined
    : { maxItems: caps.maxInteractiveItems, maxChars: caps.snapshotMaxChars }
  const sendAnswer = (answer: ToolAnswer): void => {
    const socket = bridge
    if (socket === null) return
    if (answer.ok) {
      socket.send({ t: 'tool.result', id: call.id, ok: true, result: answer.result })
    } else {
      socket.send({ t: 'tool.result', id: call.id, ok: false, error: answer.error! })
    }
  }
  void Promise.resolve(authorizeToolCall(call)).then(async (authorized) => {
    if (!authorized.ok) return authorized.answer
    if (state.signal.aborted) return { ok: false as const, error: { code: 'cancelled' as const, message: '审批期间调用已取消' } }
    return executeToolCall({ ...call, signal: state.signal, expiresAt }, session, sessionId !== undefined, title, budget, state.signal, expiresAt)
  }).then((answer) => {
    // 调用方已超时/取消（server 已 tool.cancel 并在本地结算）：
    // 迟到的结果直接丢弃，过期动作不能被记为成功。
    if (state.signal.aborted) return
    sendAnswer(answer)
  }).catch((error: unknown) => {
    // executeToolCall/authorizeToolCall may throw (tab removed, tabs.group
    // rejected, webNavigation failure). Without this handler the promise
    // rejects unobserved and the host waits the full tool timeout while the
    // inflight entry leaks forever.
    if (!state.signal.aborted) {
      sendAnswer({ ok: false, error: { code: 'internal', message: `浏览器动作失败: ${error instanceof Error ? error.message : String(error)}` } })
    }
  }).finally(() => {
    if (inflightToolCalls.get(call.id) === state) inflightToolCalls.delete(call.id)
  })
}

/** 授权闸口：按权限级别直接放行或拒绝（无逐条询问）。 */
function authorizeToolCall(
  call: ToolCall,
): { ok: true } | { ok: false; answer: ToolAnswer } {
  const kind = classifyTool(call.name, call.args)
  const outcome = authorizeByLevel(settings.permissionLevel, kind)
  if (outcome.type === 'allow') return { ok: true }
  return { ok: false, answer: { ok: false, error: { code: 'approval-denied', message: outcome.reason } } }
}

/** 执行已通过审批的工具调用。 */
async function executeToolCall(call: ToolCall, session: SessionTabState, groupEnabled: boolean, title: string | undefined, budget: ContentBudget | undefined, signal: AbortSignal, expiresAt?: number): Promise<ToolAnswer> {
  if (call.name === 'browser_navigate') {
    return navigateAction(call, session, groupEnabled, title, budget)
  } else if (call.name === 'browser_click') {
    return clickAction(call, budget, session, signal, expiresAt)
  } else if (call.name === 'browser_screenshot') {
    return screenshotAction(session, call)
  } else if (call.name === 'browser_back') {
    return backAction(call, budget, session)
  } else if (call.name === 'browser_list_tabs') {
    return listTabsAction(session)
  } else if (call.name === 'browser_open_tab') {
    return openTabAction(call, session, groupEnabled, title)
  } else if (call.name === 'browser_follow_tab') {
    return followTabAction(call, session)
  } else if (call.name === 'browser_close_tab') {
    return closeTabAction(call, session)
  } else if (call.name === 'browser_snapshot') {
    // iframe 聚合：主帧 80% 预算，子帧按需注入后各分一份，结果附在主帧快照后。
    return dispatchAggregatedSnapshot(call, budget, session.workingTabId)
  }
  // iframe 内元素操作：args.frame 可以是编号，也可以是 iframe 的 URL 片段。
  return dispatchToolCall(call, budget, session.workingTabId, call.args.frame)
}

/** (Re)start the bridge with the current settings. 零配置：地址留空时自动探测；回环连接无需 token。 */
async function startBridge(): Promise<void> {
  let url = settings.bridgeUrl
  if (url === '') {
    url = await discoverBridge() ?? LEGACY_LOCAL_URL // Firefox: fetch 自动发现受 CORS 限制，失败时回退默认地址（WebSocket 本身不受 CORS 限制）
  }
  if (url === '') {
    bridge?.stop()
    bridge = null
    rpc = null
    broadcastStatus()
    return
  }
  // 手动填的地址常只有主机部分（如 ws://127.0.0.1:3080）；桥路径是协议
  // 常量，缺省时自动补全，避免连到根路径失败。
  try {
    const parsed = new URL(url)
    if (parsed.pathname === '' || parsed.pathname === '/') parsed.pathname = BRIDGE_PATH
    url = parsed.toString()
  } catch {
    // 非法 URL 原样交给 WebSocket 构造函数报错。
  }
  if (bridge === null) {
    const client = new BridgeClient({
      onStateChange: (next) => {
        // 每次新 socket（connecting）旧订阅即死；清表，面板侧重连后重订。
        // 挂起的问题同样失效（插件会把瀑布委托给下一个 answerer）。
        if (next !== 'connected') {
          dropAllStreams()
          transientInteractions.clear()
          pluginVersion = undefined
        }
        broadcastStatus()
      },
      onFrame: (frame) => {
        if (frame.t === 'stream.frame' || frame.t === 'stream.error') {
          const owner = streamOwners.get(frame.id)
          if (owner !== undefined) {
            postToPort(owner, frame.t === 'stream.frame'
              ? { type: 'stream.frame', id: frame.id, frame: frame.frame }
              : { type: 'stream.error', id: frame.id, message: frame.message })
          }
          if (frame.t === 'stream.error') streamOwners.delete(frame.id)
        } else if (frame.t === 'question.requested' || frame.t === 'question.resolved') {
          // ask_user_question：缓存（供后开的侧边栏重放）+ 广播给所有面板。
          transientInteractions.ingest(frame)
          for (const panel of panelPorts) postToPort(panel, { type: 'question', frame })
        } else if (frame.t === 'approval.requested' || frame.t === 'approval.resolved') {
          // 宿主审批（申请权限）：同样缓存 + 广播。
          transientInteractions.ingest(frame)
          for (const panel of panelPorts) postToPort(panel, { type: 'approval', frame })
        } else if (frame.t === 'tool.call') routeToolCall(frame, frame.expiresAt, frame.sessionId, frame.title)
        else if (frame.t === 'tool.cancel') {
          const entry = inflightToolCalls.get(frame.id)
          entry?.abort()
        }
        // rpc.result is settled by the rpc facade (wrapped below).
      },
      onHelloOk: (negotiated, version) => {
        caps = negotiated
        pluginVersion = version
        broadcastStatus()
        void pushBudgetToTabs(negotiated)
        syncPermissionLevel(settings.permissionLevel)
      },
    }, probeBridge)
    bridge = client
    rpc = createRpc(client)
  }
  bridge.start(url, settings.token)
}

/** Remote RPC with a helpful error when the bridge is down. */
async function gatewayRpc(method: string, args: Record<string, unknown>): Promise<unknown> {
  if (rpc === null || bridge === null || !bridge.connected) {
    throw new Error(t('bg.notConnected'))
  }
  return rpc.request(method, args)
}

// ---- Panel ports ----

browser.runtime.onConnect.addListener((port) => {
  if (port.name !== 'dsh-panel') return
  const wasEmpty = panelPorts.size === 0
  panelPorts.add(port)
  if (bridge === null) void startBridge()
  if (wasEmpty) bridge?.notifyPanelPresence(true)
  try { port.postMessage({ type: 'status', state: bridge?.state ?? ('stopped' as BridgeState), caps }) } catch { /* port closed */ }
  port.onMessage.addListener((message: unknown) => {
    if (typeof message !== 'object' || message === null) return
    const msg = message as { type?: string }
    switch (msg.type) {
      case 'rpc': {
        const rpcMsg = message as { id: string; method: string; args?: Record<string, unknown> }
        void gatewayRpc(rpcMsg.method, rpcMsg.args ?? {}).then(
          (value) => {
            // 面板回答了问题：回执到达即可以从重放缓存中移除。
            if (rpcMsg.method === 'bridge/approvalDecision') {
              const args = rpcMsg.args ?? {}
              if (typeof args.sessionId === 'string' && typeof args.approvalId === 'string') {
                transientInteractions.settleApproval(args.sessionId, args.approvalId)
              }
            } else if (rpcMsg.method === 'bridge/questionAnswer') {
              const args = rpcMsg.args ?? {}
              if (typeof args.sessionId === 'string' && typeof args.questionId === 'string') {
                transientInteractions.settleQuestion(args.sessionId, args.questionId)
              }
            }
            try { port.postMessage({ type: 'rpc.result', id: rpcMsg.id, ok: true, value }) } catch { /* port closed */ }
          },
          (error: unknown) => {
            // 保留 Remote 失败的 code/details（附件错误的 reason 靠它映射文案）。
            const failure = error instanceof BridgeRpcError
              ? { code: error.code, message: error.message, details: error.details }
              : { code: 'bridge-unavailable', message: error instanceof Error ? error.message : String(error) }
            try {
              port.postMessage({ type: 'rpc.result', id: rpcMsg.id, ok: false, error: failure })
            } catch { /* port closed */ }
          },
        )
        break
      }
      case 'stream.open': {
        const openMsg = message as { id: string; method: string; args?: Record<string, unknown> }
        if (bridge === null || !bridge.connected) {
          postToPort(port, { type: 'stream.error', id: openMsg.id, message: t('bg.notConnected') })
          break
        }
        streamOwners.set(openMsg.id, port)
        const sent = bridge.send({ t: 'stream.open', id: openMsg.id, method: openMsg.method, args: openMsg.args ?? {} })
        if (!sent) {
          streamOwners.delete(openMsg.id)
          postToPort(port, { type: 'stream.error', id: openMsg.id, message: 'bridge socket closed before stream dispatch' })
        }
        break
      }
      case 'stream.close': {
        const closeMsg = message as { id: string }
        streamOwners.delete(closeMsg.id)
        if (bridge !== null && bridge.connected) bridge.send({ t: 'stream.close', id: closeMsg.id })
        break
      }
      case 'settings': {
        const settingsMsg = message as { settings: Partial<Settings> }
        // 只有连接参数变化才重启桥；权限级别热更新不打断会话。
        const reconnects = settingsMsg.settings.bridgeUrl !== undefined || settingsMsg.settings.token !== undefined
        void persistSettings(settingsMsg.settings).then(async () => {
          if (reconnects) await startBridge()
          broadcastStatus()
        })
        if (settingsMsg.settings.permissionLevel !== undefined) {
          syncPermissionLevel(settingsMsg.settings.permissionLevel)
        }
        break
      }
      case 'request-status':
        broadcastStatus()
        // 面板（重）打开：重放仍挂起的 ask_user_question 推送。
        for (const frame of transientInteractions.replay()) {
          postToPort(port, { type: frame.t.startsWith('approval') ? 'approval' : 'question', frame })
        }
        break
    }
  })
  port.onDisconnect.addListener(() => {
    panelPorts.delete(port)
    if (panelPorts.size === 0) bridge?.notifyPanelPresence(false)
    // 面板关闭：它名下的流订阅全部收回。
    for (const [id, owner] of [...streamOwners]) {
      if (owner !== port) continue
      streamOwners.delete(id)
      if (bridge !== null && bridge.connected) bridge.send({ t: 'stream.close', id })
    }
  })
})

// ---- Tab follow & group ----
/** Adopt a verified new tab without guessing a group or stealing an existing tab. */
async function inheritOpenedTab(
  session: SessionTabState,
  source: chrome.tabs.Tab,
  opened: chrome.tabs.Tab,
  follow = true,
): Promise<GroupRecord | undefined> {
  if (opened.id === undefined) return undefined
  session.openedTabs.add(opened.id)
  if (follow) session.useTab(opened.id)
  const inherited = session.groupById(source.groupId)
  const existing = session.groupById(opened.groupId)
  if (inherited === undefined || inherited.id === opened.groupId || source.windowId !== opened.windowId) return existing
  try {
    return await applyGroupTarget(opened, session, { kind: 'existing', group: inherited })
  } catch {
    return existing
  }
}

function followCreatedTab(sourceId: number, tabId: number): void {
  const now = Date.now()
  for (const [childId, record] of observedChildren) if (record.until <= now) observedChildren.delete(childId)
  if (observedChildren.has(tabId)) return
  // This bounds correlation to the declared source and the click's observation
  // window. While it owns the outcome, don't independently follow a candidate.
  if (popupObservations.observe(sourceId, tabId)) {
    observedChildren.set(tabId, { sourceId, until: now + 10_000 })
    if (observedChildren.size > 64) observedChildren.delete(observedChildren.keys().next().value!)
    return
  }
  const current = tabSessions.current()
  const currentMatches = current.workingTabId === sourceId
  const candidates = (currentMatches ? [current] : tabSessions.workingSessions(sourceId))
    .map((session) => ({ session, revision: session.workingTabRevision }))
  if (candidates.length === 0) return
  // If the opening tab just became the session's working tab, first allow its
  // own grouping to complete. Do not delay unrelated sessions.
  void Promise.all(candidates.map(({ session }) => pendingTabOpens.get(session)?.catch(() => {}))).then(async () => {
    const [source, child] = await Promise.all([
      browser.tabs.get(sourceId),
      browser.tabs.get(tabId),
    ])
    const matches = currentMatches ? candidates : candidates.filter(({ session }) => session.ownsTab(sourceId, source.groupId))
    if (matches.length !== 1) return
    const { session, revision } = matches[0]
    // The source captured from the creation event still governs this child's
    // grouping. A newer working-tab decision must not be overwritten, though.
    if (!session.openedTabs.has(tabId)) {
      await inheritOpenedTab(session, source, child, session.workingTabRevision === revision)
    }
  }).catch(() => {})
}

browser.tabs.onCreated.addListener((tab) => {
  if (tab.id !== undefined && tab.openerTabId !== undefined) followCreatedTab(tab.openerTabId, tab.id)
})
// Firefox may omit openerTabId from the initial tabs.onCreated notification.
// webNavigation supplies the verified source; mere temporal proximity to an
// activation is never evidence that a user tab came from the working tab.
browser.webNavigation.onCreatedNavigationTarget.addListener(({ sourceTabId, tabId }) => {
  followCreatedTab(sourceTabId, tabId)
})

// tab 关闭时清理：所有 session 的栈剔除死 id、工作 tab 引用置空。
browser.tabs.onRemoved.addListener((tabId) => {
  popupObservations.cancelSource(tabId)
  observedChildren.delete(tabId)
  tabSessions.removeTab(tabId)
})
browser.tabGroups?.onRemoved?.addListener(({ id }) => { tabSessions.removeGroup(id) })

let activationSequence = 0
browser.tabs.onActivated.addListener((activeInfo) => {
  const sequence = ++activationSequence
  const session = tabSessions.current()
  const revision = session.workingTabRevision
  if (activeInfo.tabId === session.workingTabId) return
  void browser.tabs.get(activeInfo.tabId).then((tab) => {
    const observed = observedChildren.get(activeInfo.tabId)
    if (sequence !== activationSequence || session.workingTabRevision !== revision
      || (observed !== undefined && activeClicks.get(observed.sourceId)?.exclusive === true)) return
    // Manual activation only changes the pointer. Never regroup the activated tab.
    if (/^https?:\/\//.test(tab.url ?? '') && session.ownsTab(activeInfo.tabId, tab.groupId)) {
      session.useTab(activeInfo.tabId)
    }
  }).catch(() => {})
})

// ---- Keepalive ----
// Firefox MV3 的 background 是 event page，空闲 45-90 秒后会卸载（WebSocket 断开）。
// 用 3 个错峰的 alarms（每 20 秒一个）持续重置 idle timer，保持 background 常驻、桥常连。
// SW 若在启动后 40 秒内被杀，后两个 alarm 的 setTimeout 来不及注册——onAlarm 里自愈补齐，
// 用 when 保留错峰相位（同时创建会同相触发，60s 间隔 > 30s idle 阈值，保活失效）。

/** 补齐缺失的 keepalive alarm，when 保留原设计的 20s 错峰。 */
async function ensureKeepaliveAlarms(): Promise<void> {
  const existing = new Set((await browser.alarms.getAll()).map((a) => a.name))
  if (!existing.has('keepalive-1')) browser.alarms.create('keepalive-1', { when: Date.now() + 20_000, periodInMinutes: 1 })
  if (!existing.has('keepalive-2')) browser.alarms.create('keepalive-2', { when: Date.now() + 40_000, periodInMinutes: 1 })
}

browser.alarms.create('keepalive-0', { periodInMinutes: 1 })
setTimeout(() => { browser.alarms.create('keepalive-1', { periodInMinutes: 1 }) }, 20_000)
setTimeout(() => { browser.alarms.create('keepalive-2', { periodInMinutes: 1 }) }, 40_000)
browser.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === 'bridge-keepalive' || alarm.name?.startsWith('keepalive-')) {
    void ensureKeepaliveAlarms()
    if (bridge === null || bridge.state === 'reconnecting' || bridge.state === 'stopped') void startBridge()
  }
})

// ---- Toolbar action → sidebar ----
// Firefox 的顶部工具栏 action 图标默认无任何点击行为：不注册 onClicked 的话，
// 安装后顶部图标只是摆设，只有 sidebar_action 侧边栏入口能打开面板。
// 这里注册 action.onClicked → sidebarAction.toggle()，让顶部图标也能打开/收起侧边栏。
// sidebarAction 是 Firefox 专有 API（@types/chrome 未收录），用窄化类型接入。
registerToolbarAction(
  browser.action,
  (browser as unknown as { sidebarAction: SidebarActionApi }).sidebarAction,
)

// ---- Boot ----

// Firefox: 用 sidebar_action 打开侧边栏面板（无 sidePanel API）；顶部工具栏图标也在此处接入。
console.log('[dsh-browser] background script booting, bridgeUrl default:', SETTINGS_DEFAULTS.bridgeUrl)

void loadSettings().then(async (loaded) => {
  settings = loaded
  await startBridge()
}).catch((error) => {
  console.error('[dsh-browser] boot failed:', error)
})
