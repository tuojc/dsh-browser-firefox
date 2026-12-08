// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { PanelRpcError } from '../src/panel/api.ts'
import {
  currentSelection,
  fetchModelCatalog,
  findCatalogModel,
  modelDisplayName,
  modelSelectErrorMessage,
  parseModelCatalog,
  parseModelSelection,
  parseModelSelectionProjection,
  sameSelection,
  type ModelCatalogView,
} from '../src/panel/models.ts'
import { clearMessages, useChineseMessages } from './helpers/zh-messages.ts'

const CATALOG_JSON = {
  default: { provider: 'deepseek', model: 'deepseek-chat' },
  routableProviders: ['deepseek'],
  groups: [
    {
      id: 'deepseek',
      name: 'DeepSeek',
      models: [
        { id: 'deepseek-chat', name: 'DeepSeek Chat', description: '通用对话' },
        {
          id: 'deepseek-reasoner', name: 'DeepSeek Reasoner',
          reasoning: { efforts: [{ id: 'low', name: '低' }, { id: 'high', name: '高' }], defaultEffort: 'low' },
        },
      ],
    },
    { id: 'openai', name: 'OpenAI', models: [{ id: 'gpt-5', name: 'GPT-5' }] },
  ],
  failures: [{ id: 'anthropic', name: 'Anthropic', message: '未配置密钥' }],
}

beforeEach(useChineseMessages)
afterEach(() => { clearMessages() })

describe('parseModelCatalog', () => {
  it('parses the host catalog shape', () => {
    const catalog = parseModelCatalog(CATALOG_JSON)
    expect(catalog).toBeDefined()
    expect(catalog!.defaultSelection).toEqual({ provider: 'deepseek', model: 'deepseek-chat' })
    expect(catalog!.groups).toHaveLength(2)
    expect(catalog!.groups[0]!.models[1]!.reasoning?.efforts).toHaveLength(2)
    expect(catalog!.groups[0]!.models[1]!.reasoning?.defaultEffort).toBe('low')
    expect(catalog!.failures[0]).toEqual({ id: 'anthropic', name: 'Anthropic', message: '未配置密钥' })
  })

  it('rejects malformed catalogs', () => {
    expect(parseModelCatalog(null)).toBeUndefined()
    expect(parseModelCatalog({ ...CATALOG_JSON, default: { provider: 'x' } })).toBeUndefined()
    expect(parseModelCatalog({ ...CATALOG_JSON, routableProviders: [1] })).toBeUndefined()
    expect(parseModelCatalog({ ...CATALOG_JSON, groups: [{ id: 'g', name: 'G', models: [{ id: 1, name: 'm' }] }] })).toBeUndefined()
    expect(parseModelCatalog({ ...CATALOG_JSON, failures: [{ id: 'x' }] })).toBeUndefined()
  })
})

describe('parseModelSelectionProjection / currentSelection', () => {
  it('prefers next over lastUsed', () => {
    const proj = parseModelSelectionProjection({
      lastUsed: { provider: 'a', model: 'm1' },
      next: { provider: 'b', model: 'm2', reasoningEffort: 'high' },
    })
    expect(proj).toBeDefined()
    expect(currentSelection(proj!)).toEqual({ provider: 'b', model: 'm2', reasoningEffort: 'high' })
    expect(currentSelection(parseModelSelectionProjection({ lastUsed: { provider: 'a', model: 'm1' }, next: null })!))
      .toEqual({ provider: 'a', model: 'm1' })
    expect(currentSelection(parseModelSelectionProjection({ lastUsed: null, next: null })!)).toBeNull()
  })

  it('rejects malformed projections', () => {
    expect(parseModelSelectionProjection(null)).toBeUndefined()
    expect(parseModelSelectionProjection({ lastUsed: { provider: 'a' }, next: null })).toBeUndefined()
    expect(parseModelSelectionProjection({ lastUsed: null })).toBeUndefined()
    expect(parseModelSelectionProjection({ lastUsed: null, next: { provider: 'a', model: 'm', reasoningEffort: 1 } })).toBeUndefined()
  })
})

describe('selection helpers', () => {
  const catalog = parseModelCatalog(CATALOG_JSON) as ModelCatalogView

  it('sameSelection compares provider/model/effort', () => {
    expect(sameSelection({ provider: 'a', model: 'm' }, { provider: 'a', model: 'm' })).toBe(true)
    expect(sameSelection({ provider: 'a', model: 'm' }, { provider: 'a', model: 'm', reasoningEffort: 'low' })).toBe(false)
    expect(sameSelection(null, null)).toBe(true)
    expect(sameSelection(null, { provider: 'a', model: 'm' })).toBe(false)
  })

  it('findCatalogModel looks up entries', () => {
    expect(findCatalogModel(catalog, 'deepseek', 'deepseek-reasoner')?.name).toBe('DeepSeek Reasoner')
    expect(findCatalogModel(catalog, 'deepseek', 'nope')).toBeUndefined()
    expect(findCatalogModel(null, 'deepseek', 'deepseek-chat')).toBeUndefined()
  })

  it('modelDisplayName prefers catalog names and annotates effort', () => {
    expect(modelDisplayName(catalog, { provider: 'deepseek', model: 'deepseek-chat' })).toBe('DeepSeek Chat')
    expect(modelDisplayName(catalog, { provider: 'deepseek', model: 'deepseek-reasoner', reasoningEffort: 'high' }))
      .toBe('DeepSeek Reasoner · high')
    expect(modelDisplayName(catalog, { provider: 'x', model: 'unknown' })).toBe('unknown')
    expect(modelDisplayName(catalog, null)).toBe('默认模型')
  })
})

describe('parseModelSelection', () => {
  it('requires provider and model strings', () => {
    expect(parseModelSelection({ provider: 'a', model: 'm', reasoningEffort: 'low' }))
      .toEqual({ provider: 'a', model: 'm', reasoningEffort: 'low' })
    expect(parseModelSelection({ provider: 'a' })).toBeUndefined()
    expect(parseModelSelection('nope')).toBeUndefined()
  })
})

describe('modelSelectErrorMessage', () => {
  it('maps host failures to readable copy', () => {
    expect(modelSelectErrorMessage(new PanelRpcError('session/model-unavailable', 'x', { provider: 'openai', model: 'gpt-5' })))
      .toContain('openai/gpt-5')
    expect(modelSelectErrorMessage(new PanelRpcError('session/not-found', 'x', {})))
      .toContain('首条消息')
    expect(modelSelectErrorMessage(new PanelRpcError('gateway/internal', 'boom', {}))).toBe('boom')
    expect(modelSelectErrorMessage(new Error('plain'))).toBe('plain')
    expect(modelSelectErrorMessage('str')).toBe('str')
  })
})

describe('permission short labels', () => {
  it('covers every level with a short label', async () => {
    const { permissionLevelHint, permissionLevelLabel, permissionLevelShort } = await import('../src/panel/permissions.ts')
    const { setMessageSource } = await import('../src/panel/i18n.ts')
    setMessageSource({
      getMessage: (key) => ({
        'permission.locked': 'Locked (hands off)',
        'permission.read': 'Read-only (do not act)',
        'permission.readwrite': 'Read-write (all allowed)',
        'permission.locked.short': 'Locked',
        'permission.read.short': 'Read-only',
        'permission.readwrite.short': 'Read-write',
        'permission.locked.hint': 'Chat only.',
        'permission.read.hint': 'Reads allowed.',
        'permission.readwrite.hint': 'Everything allowed.',
      } as Record<string, string>)[key] ?? '',
    })
    try {
      for (const level of ['locked', 'read', 'readwrite'] as const) {
        expect(permissionLevelShort(level).length).toBeGreaterThan(0)
        expect(permissionLevelLabel(level)).toContain(permissionLevelShort(level))
        expect(permissionLevelHint(level).length).toBeGreaterThan(0)
      }
    } finally {
      setMessageSource(undefined)
    }
  })
})

describe('fetchModelCatalog endpoint fallback', () => {
  const OK = CATALOG_JSON

  /** rpc stub: answers per endpoint, throwing for the ones listed as missing. */
  function rpcStub(answers: Record<string, unknown>): {
    calls: string[]
    rpc: (method: string, args?: Record<string, unknown>) => Promise<unknown>
  } {
    const calls: string[] = []
    return {
      calls,
      rpc: async (method: string) => {
        calls.push(method)
        if (!(method in answers)) throw new PanelRpcError('gateway/invocation-unavailable', 'no active Remote method exports this endpoint', {})
        return answers[method]
      },
    }
  }

  it('prefers the current models/catalog endpoint', async () => {
    const { calls, rpc } = rpcStub({ 'models/catalog': OK, 'session/modelCatalog': OK })
    const fetched = await fetchModelCatalog(rpc)
    // 新宿主一次就中，不该再白发一次旧端点。
    expect(calls).toEqual(['models/catalog'])
    expect(fetched.endpoint).toBe('models/catalog')
    expect(fetched.catalog?.groups).toHaveLength(2)
    expect(fetched.error).toBeUndefined()
  })

  it('falls back to the legacy session/modelCatalog endpoint', async () => {
    const { calls, rpc } = rpcStub({ 'session/modelCatalog': OK })
    const fetched = await fetchModelCatalog(rpc)
    expect(calls).toEqual(['models/catalog', 'session/modelCatalog'])
    expect(fetched.endpoint).toBe('session/modelCatalog')
    expect(fetched.catalog?.defaultSelection).toEqual({ provider: 'deepseek', model: 'deepseek-chat' })
  })

  it('keeps the first failure, which is the one naming the real cause', async () => {
    const { rpc } = rpcStub({})
    const fetched = await fetchModelCatalog(rpc)
    expect(fetched.catalog).toBeUndefined()
    // 两个端点都不存在时，用户该看到的是「这个端点没有被导出」，而不是第二个连带错误。
    expect((fetched.error as Error).message).toContain('no active Remote method')
  })

  it('treats an unparsable payload as that endpoint failing and tries the next', async () => {
    const { calls, rpc } = rpcStub({ 'models/catalog': { nonsense: true }, 'session/modelCatalog': OK })
    const fetched = await fetchModelCatalog(rpc)
    expect(calls).toEqual(['models/catalog', 'session/modelCatalog'])
    expect(fetched.endpoint).toBe('session/modelCatalog')
  })

  it('reports a failure when both endpoints answer unparsable payloads', async () => {
    const { rpc } = rpcStub({ 'models/catalog': null, 'session/modelCatalog': {} })
    const fetched = await fetchModelCatalog(rpc)
    expect(fetched.catalog).toBeUndefined()
    expect(fetched.error).toBeInstanceOf(Error)
  })
})

describe('parseModelCatalog with the current catalog shape', () => {
  it('ignores the new optional badge field instead of rejecting the catalog', () => {
    const withBadge = {
      ...CATALOG_JSON,
      groups: [
        {
          id: 'deepseek',
          name: 'DeepSeek',
          models: [
            {
              id: 'deepseek-chat',
              name: 'DeepSeek Chat',
              // 新版多出的纯展示字段：解析器不认它，也不该因此失败。
              badge: { text: { en: 'Night discount', zh: '夜间折扣' }, tone: 'success' },
            },
          ],
        },
      ],
    }
    const catalog = parseModelCatalog(withBadge)
    expect(catalog).toBeDefined()
    expect(catalog?.groups[0]?.models[0]?.id).toBe('deepseek-chat')
  })
})
