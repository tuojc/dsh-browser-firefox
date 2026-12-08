// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import {
  accessibleName,
  collectInteractive,
  collectInteractiveWithStats,
  isVisible,
  mainText,
  pageText,
  truncate,
} from '../src/content/extract.ts'

describe('truncate', () => {
  it('cuts over-budget text and reports the cut count', () => {
    expect(truncate('abc', 5)).toEqual({ text: 'abc', truncated: 0 })
    const result = truncate('abcdefgh', 4)
    expect(result.text).toBe('abcd…')
    expect(result.truncated).toBe(4)
  })
})

describe('isVisible', () => {
  it('treats display:none and visibility:hidden as hidden', () => {
    const hidden = document.createElement('button')
    hidden.style.display = 'none'
    document.body.appendChild(hidden)
    expect(isVisible(hidden)).toBe(false)

    const invisible = document.createElement('button')
    invisible.style.visibility = 'hidden'
    document.body.appendChild(invisible)
    expect(isVisible(invisible)).toBe(false)

    const visible = document.createElement('button')
    visible.textContent = 'ok'
    document.body.appendChild(visible)
    expect(isVisible(visible)).toBe(true)
  })
})

describe('accessibleName', () => {
  it('prefers aria-label over everything else', () => {
    const button = document.createElement('button')
    button.setAttribute('aria-label', '关闭')
    button.textContent = 'X'
    expect(accessibleName(button)).toBe('关闭')
  })

  it('resolves label[for] for inputs', () => {
    const input = document.createElement('input')
    input.id = 'email'
    const label = document.createElement('label')
    label.htmlFor = 'email'
    label.textContent = '邮箱地址'
    document.body.append(label, input)
    expect(accessibleName(input)).toBe('邮箱地址')
  })

  it('falls back to own text, then to no name at all', () => {
    const button = document.createElement('button')
    button.textContent = '  提交  '
    expect(accessibleName(button)).toBe('提交')
    // 无名元素返回空串而不是标签名：`div "div"` 这种条目只会占满清单，
    // 模型既记不住也没法判断该点哪个。
    const span = document.createElement('span')
    expect(accessibleName(span)).toBe('')
  })
})

describe('collectInteractive', () => {
  it('collects interactive elements in document order, skipping hidden ones', () => {
    document.body.innerHTML = `
      <a href="/a">A</a>
      <button style="display:none">Hidden</button>
      <input type="text" />
      <button>B</button>
    `
    const elements = collectInteractive(document)
    expect(elements.map((el) => el.tagName.toLowerCase())).toEqual(['a', 'input', 'button'])
  })

  it('drops anonymous generic containers and counts them', () => {
    // 飞牛桌面上的图标是 cursor:pointer 的无名 div：它们是候选，但没有名字
    // 就没有可点性可言，以前会被渲染成 `div "div"`。
    document.body.innerHTML = `
      <div style="cursor:pointer"></div>
      <div class="icon" style="cursor:pointer"></div>
      <span style="cursor:pointer"></span>
      <button>真的按钮</button>
    `
    const scan = collectInteractiveWithStats(document)
    expect(scan.elements.map((el) => el.textContent)).toEqual(['真的按钮'])
    expect(scan.droppedUnnamed).toBeGreaterThan(0)
  })

  it('drops a generic container that only wraps a block of text', () => {
    document.body.innerHTML = `
      <div id="row" style="cursor:pointer">${'很长的表格行文本'.repeat(40)}</div>
      <button>按钮</button>
    `
    const scan = collectInteractiveWithStats(document)
    // 有名字但只是承载一大段文本的布局盒子：剪掉，让真正的控件说话。
    expect(scan.elements.map((el) => el.tagName.toLowerCase())).toEqual(['button'])
    expect(scan.droppedContainers).toBe(1)
  })

  it('skips a pointer container that only wraps an inventoried control', () => {
    document.body.innerHTML = '<div id="wrap"><button>里面</button></div>'
    const wrap = document.querySelector('#wrap') as HTMLElement
    wrap.style.cursor = 'pointer'
    wrap.setAttribute('title', '外层')
    const scan = collectInteractiveWithStats(document)
    // 同一个目标只保留一个编号（内层 button），外层容器不重复入册。
    expect(scan.elements).toHaveLength(1)
    expect(scan.elements[0]?.tagName.toLowerCase()).toBe('button')
  })

  it('finds controls inside open shadow roots', () => {
    document.body.innerHTML = '<x-panel></x-panel>'
    const host = document.querySelector('x-panel') as HTMLElement
    host.attachShadow({ mode: 'open' }).innerHTML = '<button>影子按钮</button>'
    const scan = collectInteractiveWithStats(document)
    expect(scan.elements.map((el) => el.textContent)).toContain('影子按钮')
  })

  it('skips aria-hidden and inert subtrees', () => {
    document.body.innerHTML = `
      <div aria-hidden="true"><button>隐藏面板</button></div>
      <div inert><button>惰性面板</button></div>
      <button>可见</button>
    `
    const scan = collectInteractiveWithStats(document)
    expect(scan.elements.map((el) => el.textContent)).toEqual(['可见'])
  })
})

describe('accessibleName for icon-only containers', () => {
  it('reads a label from a nested svg title, img alt, or child aria-label', () => {
    document.body.innerHTML = `
      <div id="a"><svg><title>文件管理</title></svg></div>
      <div id="b"><img alt="回收站" /></div>
      <div id="c"><span aria-label="系统设置"></span></div>
    `
    expect(accessibleName(document.querySelector('#a') as Element)).toBe('文件管理')
    expect(accessibleName(document.querySelector('#b') as Element)).toBe('回收站')
    expect(accessibleName(document.querySelector('#c') as Element)).toBe('系统设置')
  })

  it('falls back to the title attribute', () => {
    const div = document.createElement('div')
    div.title = '拖我'
    expect(accessibleName(div)).toBe('拖我')
  })
})

describe('accessibleName last-resort fallbacks', () => {
  it('names an icon-only link from its nested image alt', () => {
    document.body.innerHTML = `<a id="l" href="/video/BV1pB15zkET9"><img alt="封面：某视频" /></a>`
    expect(accessibleName(document.querySelector('#l') as Element)).toBe('封面：某视频')
  })

  it('names an icon-only link from its svg title', () => {
    document.body.innerHTML = `<a id="l" href="/x"><svg><title>收藏</title></svg></a>`
    expect(accessibleName(document.querySelector('#l') as Element)).toBe('收藏')
  })

  it('falls back to the href tail so a bare link is still distinguishable', () => {
    // B 站与 AstroCollab 里大量 `link "a"`：没有文字、没有图片，只剩 href。
    document.body.innerHTML = '<a id="l" href="/video/BV1pB15zkET9?spm=1">a</a>'
    expect(accessibleName(document.querySelector('#l') as Element)).toBe('BV1pB15zkET9')
  })

  it('ignores a query string and a trailing slash when taking the tail', () => {
    document.body.innerHTML = '<a id="l" href="/space/12345/?tab=video">a</a>'
    expect(accessibleName(document.querySelector('#l') as Element)).toBe('12345')
  })

  it('still returns empty for an anchor with nothing usable', () => {
    document.body.innerHTML = '<a id="l" href="/">a</a>'
    expect(accessibleName(document.querySelector('#l') as Element)).toBe('')
  })
})

describe('pageText with shadow content', () => {
  it('includes text held inside open shadow roots', () => {
    document.body.innerHTML = '<x-win></x-win>'
    const host = document.querySelector('x-win') as HTMLElement
    host.attachShadow({ mode: 'open' }).innerHTML = '<p>窗口里的正文</p>'
    expect(pageText(document.body)).toContain('窗口里的正文')
  })
})

describe('mainText', () => {
  it('prefers article content over the rest of the page', () => {
    document.body.innerHTML = `
      <nav>导航垃圾文字重复重复重复</nav>
      <article><h1>标题</h1><p>第一段正文内容。</p><p>第二段正文内容。</p></article>
    `
    const text = mainText(document)
    expect(text).toContain('第一段正文内容')
    expect(text).not.toContain('导航垃圾')
  })

  it('falls back to body text without an article', () => {
    document.body.innerHTML = '<div>只有一段话的页面。</div>'
    expect(mainText(document)).toContain('只有一段话的页面')
  })
})
