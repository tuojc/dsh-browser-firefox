// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { ElementIds } from '../src/content/ids.ts'
import { buildSnapshot, renderSnapshot, type SnapshotBudget } from '../src/content/snapshot.ts'

const BUDGET: SnapshotBudget = { maxItems: 10, maxForms: 5, maxChars: 4_000 }

describe('buildSnapshot', () => {
  it('renders title, url, interactive inventory and masked form values', () => {
    document.body.innerHTML = `
      <h1>示例页</h1>
      <a href="/login">登录</a>
      <button>提交</button>
      <input id="email" type="email" value="user@example.com" />
      <input id="pass" type="password" value="hunter2" />
    `
    const ids = new ElementIds()
    const view = buildSnapshot(ids, { budget: BUDGET }, null)
    expect(view.version).toBe(1)
    expect(view.url).toBe('http://localhost:3000/')
    expect(view.items.length).toBeGreaterThanOrEqual(3)
    const text = renderSnapshot(view, false)
    expect(text).toContain('登录')
    expect(text).toContain('user@example.com')
    // 敏感但**有值**：明说已填写，且原值绝不出现。
    expect(text).toContain('值="(已填写，已隐藏)"')
    expect(text).not.toContain('hunter2')
  })

  it('does not claim an empty password field has a value', () => {
    // 这条是真实的自动化事故：空密码框曾被渲染成 值="••••"，模型据此
    // 以为密码已填，直接去点登录，然后卡在「按钮 disabled」上。
    document.body.innerHTML = `
      <input id="user" type="text" placeholder="用户名" />
      <input id="pass" type="password" placeholder="密码" />
    `
    const ids = new ElementIds()
    const view = buildSnapshot(ids, { budget: BUDGET }, null)
    const text = renderSnapshot(view, false)
    expect(text).toContain('值=""')
    expect(text).not.toContain('(已填写，已隐藏)')
    // 占位提示单独输出，不能冒充成值。
    expect(text).toContain('占位="密码"')
  })

  it('separates filled from masked for a sensitive field with content', () => {
    document.body.innerHTML = '<input id="pass" type="password" value="s3cret" placeholder="密码" />'
    const ids = new ElementIds()
    const view = buildSnapshot(ids, { budget: BUDGET }, null)
    const [field] = view.forms
    expect(field?.masked).toBe(true)
    expect(field?.filled).toBe(true)
    expect(field?.placeholder).toBe('密码')
    expect(JSON.stringify(view.forms)).not.toContain('s3cret')
  })

  it('reports an empty non-sensitive field as empty, not as masked', () => {
    document.body.innerHTML = '<input id="q" type="text" placeholder="搜索" />'
    const ids = new ElementIds()
    const view = buildSnapshot(ids, { budget: BUDGET }, null)
    const [field] = view.forms
    expect(field?.masked).toBe(false)
    expect(field?.filled).toBe(false)
    expect(renderSnapshot(view, false)).toContain('值=""')
  })

  it('increments versions and keeps element ids stable', () => {
    document.body.innerHTML = '<button>甲</button><button>乙</button>'
    const ids = new ElementIds()
    const first = buildSnapshot(ids, { budget: BUDGET }, null)
    const second = buildSnapshot(ids, { budget: BUDGET }, first)
    expect(second.version).toBe(2)
    const firstItems = new Map(first.items.map((item) => [item.name, item.index]))
    for (const item of second.items) {
      if (firstItems.has(item.name)) expect(item.index).toBe(firstItems.get(item.name))
    }
  })

  it('delta mode reports only changed and removed ids', () => {
    document.body.innerHTML = '<button id="a">甲</button><button id="b">乙</button>'
    const ids = new ElementIds()
    const first = buildSnapshot(ids, { delta: true, budget: BUDGET }, null)
    expect(first.changed).toEqual([])

    const a = document.getElementById('a')!
    const bIndex = ids.indexOf(document.getElementById('b')!)!
    a.textContent = '甲已改名'
    const second = buildSnapshot(ids, { delta: true, budget: BUDGET }, first)
    expect(second.changed).toContain(ids.indexOf(a))
    expect(second.changed).not.toContain(bIndex)

    document.getElementById('b')!.remove()
    const third = buildSnapshot(ids, { delta: true, budget: BUDGET }, second)
    expect(third.removed).toContain(bIndex)
  })

  it('caps inventory by budget and reports drops', () => {
    document.body.innerHTML = Array.from({ length: 25 }, (_, i) => `<button>按钮${i}</button>`).join('')
    const ids = new ElementIds()
    const view = buildSnapshot(ids, { budget: { ...BUDGET, maxItems: 10 }, region: undefined, delta: false }, null)
    expect(view.items.length).toBe(10)
    expect(view.truncated.itemsDropped).toBe(15)
  })

  it('truncates main content at the budget', () => {
    document.body.innerHTML = `<article><p>${'长'.repeat(5_000)}</p></article>`
    const ids = new ElementIds()
    const view = buildSnapshot(ids, { budget: { ...BUDGET, maxChars: 2_000 }, delta: false, region: undefined }, null)
    expect(view.main.length).toBeLessThanOrEqual(1_001)
    expect(view.truncated.mainChars).toBeGreaterThan(3_000)
  })

  it('supports region-scoped snapshots', () => {
    document.body.innerHTML = `
      <div id="sidebar">侧边栏内容</div>
      <div id="content">主体内容区</div>
    `
    const ids = new ElementIds()
    const view = buildSnapshot(ids, { region: '#content', budget: BUDGET }, null)
    expect(view.main).toContain('主体内容区')
    expect(view.main).not.toContain('侧边栏内容')
  })

  it('attaches the owning card to each button in a grid', () => {
    // 飞牛应用中心的真实形态：卡片 + 右下角按钮，按钮文字重复。
    document.body.innerHTML = `
      <div class="card"><span class="title">轻阅读</span><button>更新</button></div>
      <div class="card"><span class="title">相册</span><button>卸载</button></div>
    `
    const ids = new ElementIds()
    const text = renderSnapshot(buildSnapshot(ids, { budget: BUDGET }, null), false)
    expect(text).toContain('button "更新" ← 卡片"轻阅读"')
    expect(text).toContain('button "卸载" ← 卡片"相册"')
  })

  it('renders an unnamed control explicitly instead of inventing a name', () => {
    document.body.innerHTML = '<button></button>'
    const ids = new ElementIds()
    const view = buildSnapshot(ids, { budget: BUDGET }, null)
    const text = renderSnapshot(view, false)
    expect(text).toContain('(未命名)')
    // 不再出现 `button "button"` 这种把标签名当名字的条目。
    expect(text).not.toContain('"button"')
  })

  it('reports pruned containers in the budget notes', () => {
    document.body.innerHTML = Array.from(
      { length: 3 },
      () => '<div style="cursor:pointer"></div>',
    ).join('') + '<button>唯一按钮</button>'
    const ids = new ElementIds()
    const view = buildSnapshot(ids, { budget: BUDGET }, null)
    expect(view.items).toHaveLength(1)
    expect(view.truncated.unnamedDropped).toBeGreaterThan(0)
    expect(renderSnapshot(view, false)).toContain('没有名字的容器')
  })

  it('resolves a region inside an open shadow root', () => {
    document.body.innerHTML = '<x-shell></x-shell>'
    const host = document.querySelector('x-shell') as HTMLElement
    host.attachShadow({ mode: 'open' }).innerHTML = '<div id="inner">影子区域正文</div>'
    const ids = new ElementIds()
    const view = buildSnapshot(ids, { region: '#inner', budget: BUDGET }, null)
    expect(view.main).toContain('影子区域正文')
  })
})
