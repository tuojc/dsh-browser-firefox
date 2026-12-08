/**
 * 模型选择器数据层：宿主模型目录与 modelSelection 投影的解析（逐字段校验，
 * 不信任流数据），以及错误文案映射。
 *
 * 宿主合同（0.2.3-alpha.4 的 typert.host.js 核实）：
 *  - models/catalog() → ModelCatalog（设置控制器 modelController，无参）
 *  - session/modelCatalog() → ModelCatalog（旧端点：alpha.4 已整条删除，
 *    仅保留为对老宿主的回退；见 MODEL_CATALOG_ENDPOINTS）
 *  - session/selectModel {request:{sessionId, provider, model, reasoningEffort?}} → {selected}（形状未变）
 *  - follow snapshot projections.values.modelSelection: {lastUsed, next}（形状未变）
 *
 * 端点改名而不改结果形状，所以解析器只认字段、不认端点：新版模型条目多了
 * 可选的 `badge`（纯展示数据），这里不解析也不渲染，其他字段照旧。
 *
 * @module
 */

import { PanelRpcError } from './api.ts'
import { t } from './i18n.ts'
import { isRecord } from './json.ts'

export interface ModelReasoningEffortView {
  id: string
  name: string
  description?: string
}

export interface ModelCatalogModelView {
  id: string
  name: string
  description?: string
  reasoning?: { efforts: ModelReasoningEffortView[]; defaultEffort?: string }
}

export interface ModelGroupView {
  id: string
  name: string
  models: ModelCatalogModelView[]
}

export interface ModelCatalogView {
  defaultSelection: ModelSelectionView
  routableProviders: string[]
  groups: ModelGroupView[]
  failures: { id: string; name: string; message: string }[]
}

export interface ModelSelectionView {
  provider: string
  model: string
  reasoningEffort?: string
}

/**
 * Endpoints that answer the model catalog, most preferred first.
 *
 * dsh renamed this endpoint without changing the value shape: `models/catalog`
 * on the settings controller replaced `session/modelCatalog` (deleted outright
 * in 0.2.3-alpha.4, which made every call fail with
 * `gateway/invocation-unavailable`). Trying the new one first and falling back
 * to the old one keeps the panel working against both host lines for the cost
 * of one extra round trip on old hosts.
 */
export const MODEL_CATALOG_ENDPOINTS = ['models/catalog', 'session/modelCatalog'] as const

/** One catalog endpoint. */
export type ModelCatalogEndpoint = typeof MODEL_CATALOG_ENDPOINTS[number]

/** follow 投影的 modelSelection 值。 */
export interface ModelSelectionProjectionView {
  lastUsed: ModelSelectionView | null
  next: ModelSelectionView | null
}

/** 解析一个 ModelSelection（provider/model 必填，reasoningEffort 可选）。 */
export function parseModelSelection(value: unknown): ModelSelectionView | undefined {
  if (!isRecord(value) || typeof value.provider !== 'string' || typeof value.model !== 'string') return undefined
  if (value.reasoningEffort !== undefined && typeof value.reasoningEffort !== 'string') return undefined
  return {
    provider: value.provider,
    model: value.model,
    ...(value.reasoningEffort === undefined ? {} : { reasoningEffort: value.reasoningEffort as string }),
  }
}

/** 当前生效/将生效的选择：next（下一轮用）优先，其次 lastUsed。 */
export function currentSelection(proj: ModelSelectionProjectionView): ModelSelectionView | null {
  return proj.next ?? proj.lastUsed
}

/** 解析 follow snapshot 投影里的 modelSelection。 */
export function parseModelSelectionProjection(value: unknown): ModelSelectionProjectionView | undefined {
  if (!isRecord(value)) return undefined
  let lastUsed: ModelSelectionView | null
  if (value.lastUsed === null) lastUsed = null
  else {
    const parsed = parseModelSelection(value.lastUsed)
    if (parsed === undefined) return undefined
    lastUsed = parsed
  }
  let next: ModelSelectionView | null
  if (value.next === null) next = null
  else {
    const parsed = parseModelSelection(value.next)
    if (parsed === undefined) return undefined
    next = parsed
  }
  return { lastUsed, next }
}

/**
 * 解析模型目录响应（`models/catalog` 或旧的 `session/modelCatalog`，两者形状相同）。
 *
 * 新版每个模型条目多一个可选的 `badge`（纯展示），这里刻意不解析：解析器
 * 只取自己认识的字段，多余字段一律忽略，所以端点改名不需要动这段。
 * @param value - 端点返回值（未校验）。
 * @returns 校验通过的选择器视图，或 undefined（调用方据此报「无法解析」）。
 */
export function parseModelCatalog(value: unknown): ModelCatalogView | undefined {
  if (!isRecord(value)) return undefined
  const defaultSelection = parseModelSelection(value.default)
  if (defaultSelection === undefined) return undefined
  if (!Array.isArray(value.routableProviders) || value.routableProviders.some((p) => typeof p !== 'string')) return undefined
  if (!Array.isArray(value.groups) || !Array.isArray(value.failures)) return undefined

  const groups: ModelGroupView[] = []
  for (const rawGroup of value.groups) {
    if (!isRecord(rawGroup) || typeof rawGroup.id !== 'string' || typeof rawGroup.name !== 'string'
      || !Array.isArray(rawGroup.models)) return undefined
    const models: ModelCatalogModelView[] = []
    for (const rawModel of rawGroup.models) {
      if (!isRecord(rawModel) || typeof rawModel.id !== 'string' || typeof rawModel.name !== 'string') return undefined
      if (rawModel.description !== undefined && typeof rawModel.description !== 'string') return undefined
      let reasoning: ModelCatalogModelView['reasoning']
      if (rawModel.reasoning !== undefined) {
        if (!isRecord(rawModel.reasoning) || !Array.isArray(rawModel.reasoning.efforts)) return undefined
        const efforts: ModelReasoningEffortView[] = []
        for (const rawEffort of rawModel.reasoning.efforts) {
          if (!isRecord(rawEffort) || typeof rawEffort.id !== 'string' || typeof rawEffort.name !== 'string') return undefined
          if (rawEffort.description !== undefined && typeof rawEffort.description !== 'string') return undefined
          efforts.push({
            id: rawEffort.id,
            name: rawEffort.name,
            ...(rawEffort.description === undefined ? {} : { description: rawEffort.description as string }),
          })
        }
        if (rawModel.reasoning.defaultEffort !== undefined && typeof rawModel.reasoning.defaultEffort !== 'string') return undefined
        reasoning = {
          efforts,
          ...(rawModel.reasoning.defaultEffort === undefined ? {} : { defaultEffort: rawModel.reasoning.defaultEffort as string }),
        }
      }
      models.push({
        id: rawModel.id,
        name: rawModel.name,
        ...(rawModel.description === undefined ? {} : { description: rawModel.description as string }),
        ...(reasoning === undefined ? {} : { reasoning }),
      })
    }
    groups.push({ id: rawGroup.id, name: rawGroup.name, models })
  }

  const failures: ModelCatalogView['failures'] = []
  for (const rawFailure of value.failures) {
    if (!isRecord(rawFailure) || typeof rawFailure.id !== 'string'
      || typeof rawFailure.name !== 'string' || typeof rawFailure.message !== 'string') return undefined
    failures.push({ id: rawFailure.id, name: rawFailure.name, message: rawFailure.message })
  }

  return {
    defaultSelection,
    routableProviders: value.routableProviders as string[],
    groups,
    failures,
  }
}

/** 两个选择是否指向同一路由（比较 provider/model/effort）。 */
export function sameSelection(a: ModelSelectionView | null, b: ModelSelectionView | null): boolean {
  if (a === null || b === null) return a === b
  return a.provider === b.provider && a.model === b.model && a.reasoningEffort === b.reasoningEffort
}

/** 在目录中查找模型条目（用于 effort 行与展示名）。 */
export function findCatalogModel(
  catalog: ModelCatalogView | null,
  provider: string,
  model: string,
): ModelCatalogModelView | undefined {
  return catalog?.groups.find((group) => group.id === provider)?.models.find((entry) => entry.id === model)
}

/** selectModel 失败的友好文案。 */
export function modelSelectErrorMessage(cause: unknown): string {
  if (cause instanceof PanelRpcError) {
    if (cause.code === 'session/model-unavailable') {
      const details = cause.details
      const where = typeof details.provider === 'string' && typeof details.model === 'string'
        ? `${details.provider}/${details.model}`
        : t('modelErr.fallbackSelection')
      return t('modelErr.unavailable', [where])
    }
    if (cause.code === 'session/not-found') return t('modelErr.sessionNotFound')
    return cause.message
  }
  return cause instanceof Error ? cause.message : String(cause)
}

/** 芯片上的短展示名：模型 id（目录里找得到则用 name）。 */
export function modelDisplayName(
  catalog: ModelCatalogView | null,
  selection: ModelSelectionView | null,
): string {
  if (selection === null) return t('model.default')
  const entry = findCatalogModel(catalog, selection.provider, selection.model)
  const base = entry?.name ?? selection.model
  return selection.reasoningEffort === undefined ? base : `${base} · ${selection.reasoningEffort}`
}

/** 一次目录拉取的结果：解析后的视图，或首个失败。 */
export interface ModelCatalogFetch {
  /** 解析成功的目录；失败时为 undefined。 */
  catalog?: ModelCatalogView
  /** 实际应答的端点（成功时）；全失败时为 undefined。 */
  endpoint?: ModelCatalogEndpoint
  /** 首个失败（最可能是真实原因：老宿主报旧端点缺失，新宿主报新端点缺失）。 */
  error?: unknown
}

/**
 * 按 {@link MODEL_CATALOG_ENDPOINTS} 顺序拉一次模型目录，返回首个成功或首个失败。
 *
 * 为什么保留首个错误而不是最后一个：端点改名时「另一个端点不存在」的报错会
 * 覆盖掉真正说明问题的那个（`no active Remote method exports this endpoint`），
 * 用户看到的应当是主要原因。响应无法解析也算该端点失败，继续试下一个。
 *
 * @param rpc - 面板的 unary 调用入口。
 * @returns 解析成功时带 `catalog` 与应答端点；全失败时带 `error`。
 */
export async function fetchModelCatalog(
  rpc: (method: string, args?: Record<string, unknown>) => Promise<unknown>,
): Promise<ModelCatalogFetch> {
  let firstError: unknown
  for (const endpoint of MODEL_CATALOG_ENDPOINTS) {
    try {
      // 旧端点要求一个 args 对象；新端点无参，多传一个空对象也无害。
      const parsed = parseModelCatalog(await rpc(endpoint, {}))
      if (parsed !== undefined) return { catalog: parsed, endpoint }
      // 端点在但形状不认识：记下来并继续试下一个。
      firstError ??= new Error('unparsable catalog payload')
    } catch (cause) {
      firstError ??= cause
    }
  }
  return firstError === undefined ? {} : { error: firstError }
}
