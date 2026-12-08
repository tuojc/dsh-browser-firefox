// @vitest-environment jsdom
/**
 * Card-context hints.
 *
 * The failure this prevents: fnOS's app center renders 「更新 / 卸载 / 打开」
 * once per app card, and a flat button inventory gave the model no way to tell
 * which app each belonged to — it had to fall back to a screenshot. The hint
 * names the owning card so text alone suffices.
 *
 * The tests also pin the two deliberate limits (upward only, stop at page
 * furniture), because "attach the nearest ancestor's text" without them
 * degenerates into repeating the page title on every element.
 *
 * @module
 */

import { describe, expect, it } from 'vitest'
import { contextOf } from '../src/content/context.ts'

/** Render HTML and return a queried element. */
function mount<T extends Element = HTMLElement>(html: string, selector: string): T {
  document.body.innerHTML = html
  const el = document.querySelector(selector)
  if (el === null) throw new Error(`missing ${selector}`)
  return el as T
}

describe('contextOf', () => {
  it('names the card containing the button', () => {
    const button = mount(`
      <div class="app-card">
        <div class="app-name">轻阅读</div>
        <button>更新</button>
      </div>
    `, 'button')
    expect(contextOf(button)).toBe('卡片"轻阅读"')
  })

  it('prefers a heading over a class hint', () => {
    const button = mount(`
      <div class="card">
        <h3>轻阅读</h3>
        <span class="title">别的标题</span>
        <button>卸载</button>
      </div>
    `, 'button')
    expect(contextOf(button)).toBe('卡片"轻阅读"')
  })

  it('distinguishes sibling cards of the same shape', () => {
    document.body.innerHTML = `
      <div class="card"><span class="title">轻阅读</span><button id="a">更新</button></div>
      <div class="card"><span class="title">相册</span><button id="b">更新</button></div>
    `
    expect(contextOf(document.querySelector('#a') as Element)).toBe('卡片"轻阅读"')
    expect(contextOf(document.querySelector('#b') as Element)).toBe('卡片"相册"')
  })

  it('accepts role=listitem and <li> as record containers', () => {
    const li = mount(`
      <ul><li><span class="title">第一条</span><button>打开</button></li></ul>
    `, 'button')
    expect(contextOf(li)).toBe('卡片"第一条"')

    document.body.innerHTML = `
      <div role="listitem"><span class="title">第二条</span><button id="b">打开</button></div>
    `
    expect(contextOf(document.querySelector('#b') as Element)).toBe('卡片"第二条"')
  })

  it('falls back to the container text without duplicating the button label', () => {
    const button = mount(`
      <div class="cell">来自：百度网盘<button>下载</button></div>
    `, 'button')
    // 不能变成「来自：百度网盘下载」——按钮自己的字不算卡片标题。
    expect(contextOf(button)).toBe('卡片"来自：百度网盘"')
  })

  it('stops at page furniture instead of repeating the page title', () => {
    const button = mount(`
      <article>
        <h1>页面级标题</h1>
        <div><button>提交</button></div>
      </article>
    `, 'button')
    // article 是页面家具，不该把整页标题挂到每个按钮上。
    expect(contextOf(button)).toBeUndefined()
  })

  it('returns undefined for a bare button with no record container', () => {
    const button = mount('<div><button>提交</button></div>', 'button')
    expect(contextOf(button)).toBeUndefined()
  })

  it('ignores a class hint on the asking element itself', () => {
    const button = mount('<div><button class="card-title">保存</button></div>', 'button')
    expect(contextOf(button)).toBeUndefined()
  })

  it('caps the label length', () => {
    document.body.innerHTML = `
      <div class="card"><span class="title">${'很长的应用名'.repeat(30)}</span><button id="b">打开</button></div>
    `
    const context = contextOf(document.querySelector('#b') as Element)
    expect(context).toBeDefined()
    // 卡片"…" 里的名字部分最多 40 字符。
    expect(context!.length).toBeLessThanOrEqual(48)
  })
})
