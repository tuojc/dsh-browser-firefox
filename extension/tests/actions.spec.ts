// @vitest-environment jsdom
/**
 * Content-script actions: clicks that actually reach a desktop UI, occlusion
 * refusal, hover, drag, container-aware scrolling, conditional waits, and
 * modifier keys.
 *
 * jsdom has no layout engine and no `elementFromPoint`, so each test stubs
 * exactly the capability under test. That keeps the assertions about *our*
 * decisions (which element, which container, which events) rather than about
 * jsdom's rendering.
 *
 * @module
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ActionError, resetDeltaState, resolveClickLink, runAction } from '../src/content/actions.ts'
import { ElementIds } from '../src/content/ids.ts'
import type { SnapshotBudget } from '../src/content/snapshot.ts'

const BUDGET: SnapshotBudget = { maxItems: 50, maxForms: 10, maxChars: 4_000 }

/** Fresh context per test (element ids are per content-script lifetime). */
function context() {
  return { ids: new ElementIds(), budget: BUDGET }
}

/** Install a hit-test that always answers `el`. */
function hitTest(el: Element | null): void {
  ;(document as unknown as Record<string, unknown>).elementFromPoint = () => el
}

/** Take a snapshot first so the element ids exist. */
async function prime(ctx: ReturnType<typeof context>): Promise<void> {
  await runAction('browser_snapshot', {}, ctx)
}

/** Record the event types a node sees. */
function record(el: EventTarget): string[] {
  const seen: string[] = []
  for (const type of [
    'pointerdown', 'pointerup', 'mousedown', 'mouseup', 'click', 'dblclick', 'contextmenu',
    'pointerover', 'pointerenter', 'mousemove',
  ]) {
    el.addEventListener(type, () => { seen.push(type) })
  }
  return seen
}

beforeEach(() => {
  resetDeltaState()
  document.body.innerHTML = ''
})

afterEach(() => {
  delete (document as unknown as Record<string, unknown>).elementFromPoint
  vi.restoreAllMocks()
})

describe('browser_click', () => {
  it('dispatches a synthetic pointer sequence instead of a bare click()', async () => {
    document.body.innerHTML = '<button id="b">保存</button>'
    const button = document.querySelector('#b') as HTMLElement
    const seen = record(button)
    let bareClicks = 0
    button.addEventListener('click', () => { bareClicks += 1 })
    const ctx = context()
    await prime(ctx)
    // Find the assigned index for the button.
    const index = ctx.ids.indexOf(button)
    expect(index).toBeDefined()
    hitTest(button)
    const result = await runAction('browser_click', { index }, ctx)
    expect(result.text).toContain('已点击')
    expect(seen).toContain('pointerdown')
    expect(seen).toContain('mousedown')
    expect(seen).toContain('pointerup')
    expect(bareClicks).toBe(1)
  })

  it('refuses to click through another window and reports it as occluded', async () => {
    document.body.innerHTML = '<button id="target">目标</button><div id="cover">上层窗口</div>'
    const target = document.querySelector('#target') as HTMLElement
    const cover = document.querySelector('#cover') as HTMLElement
    const ctx = context()
    await prime(ctx)
    const index = ctx.ids.indexOf(target)
    hitTest(cover)
    const error = await runAction('browser_click', { index }, ctx).catch((cause: unknown) => cause)
    expect(error).toBeInstanceOf(ActionError)
    expect((error as ActionError).code).toBe('occluded')
    expect((error as ActionError).message).toContain('上层窗口')
  })

  it('dispatches from the verified descendant, reports context, and does not mark events trusted', async () => {
    document.body.innerHTML = '<li><h2>Second App</h2><button><span>Open now</span></button></li>'
    const button = document.querySelector('button')!
    const span = document.querySelector('span')!
    const events: Event[] = []
    button.addEventListener('pointerdown', (event) => events.push(event))
    button.addEventListener('click', (event) => events.push(event))
    hitTest(span)
    const result = await runAction('browser_click', { selector: 'button', expectedTarget: ' Open\n now ' }, context())
    expect(events.map((event) => [event.target, event.isTrusted])).toEqual([[span, false], [span, false]])
    expect(result.text).toContain('<button> "Open now" ← 卡片"Second App"')
    expect(result.text).toContain('命中 <span>')
  })

  it('requires an exact label or context for each locator, without falling back to a guess', async () => {
    document.body.innerHTML = '<li><h2>Client A</h2><button>Open item</button></li>'
    const button = document.querySelector('button')!
    const seen = record(button)
    const ctx = context()
    await prime(ctx)
    hitTest(button)
    for (const locator of [{ index: ctx.ids.indexOf(button) }, { selector: 'button' }, { x: 10, y: 10 }]) {
      await expect(runAction('browser_click', { ...locator, expectedTarget: 'Open' }, ctx))
        .rejects.toMatchObject({ code: 'action-failed', message: expect.stringContaining('Client A') })
    }
    expect(seen).toEqual([])
    await expect(runAction('browser_click', { x: 10, y: 10, expectedTarget: '卡片"Client A"' }, ctx))
      .resolves.toMatchObject({ text: expect.stringContaining('Client A') })
    expect(seen.filter((type) => type === 'click')).toHaveLength(1)
  })

  it('does not dispatch for an ancestor hit, a null hit, or without hit-testing', async () => {
    document.body.innerHTML = '<button>Hidden</button>'
    const button = document.querySelector('button')!
    const seen = record(button)
    hitTest(document.body)
    await expect(runAction('browser_click', { selector: 'button' }, context())).rejects.toMatchObject({ code: 'occluded' })
    hitTest(null)
    await expect(runAction('browser_click', { selector: 'button' }, context())).rejects.toMatchObject({ code: 'action-failed' })
    delete (document as unknown as Record<string, unknown>).elementFromPoint
    await expect(runAction('browser_click', { selector: 'button' }, context())).rejects.toMatchObject({ code: 'action-failed' })
    expect(seen).toEqual([])
  })

  it('rejects iframe hits for screenshot-bound coordinates', async () => {
    document.body.innerHTML = '<iframe></iframe>'
    const frame = document.querySelector('iframe')!
    const seen = record(frame)
    hitTest(frame)
    await expect(runAction('browser_click', { screenshotBound: true, x: 10, y: 10 }, context()))
      .rejects.toMatchObject({ code: 'action-failed', message: expect.stringContaining('iframe') })
    expect(seen).toEqual([])
  })

  it('right click opens a context menu and does not fire click', async () => {
    document.body.innerHTML = '<button id="b">菜单</button>'
    const button = document.querySelector('#b') as HTMLElement
    const seen = record(button)
    hitTest(button)
    const result = await runAction('browser_click', { x: 10, y: 10, button: 'right' }, context())
    expect(result.text).toContain('右键菜单')
    expect(seen).toContain('contextmenu')
    expect(seen).not.toContain('click')
  })

  it('double click presses twice with increasing detail before dblclick', async () => {
    document.body.innerHTML = '<div id="b">打开</div>'
    const el = document.querySelector('#b') as HTMLElement
    const seen: [string, number][] = []
    for (const type of ['mousedown', 'click', 'dblclick']) {
      el.addEventListener(type, (event) => seen.push([type, (event as MouseEvent).detail]))
    }
    hitTest(el)
    const result = await runAction('browser_click', { x: 10, y: 10, clickCount: 2 }, context())
    expect(result.text).toContain('双击')
    expect(seen).toEqual([['mousedown', 1], ['click', 1], ['mousedown', 2], ['click', 2], ['dblclick', 2]])
  })

  it.each(['detached', 'covered', 'different descendant'])('stops after the first click when it is %s', async (change) => {
    document.body.innerHTML = '<div id="target"><span>First</span><span>Second</span></div><div id="cover">Cover</div>'
    const target = document.querySelector('#target')!
    const first = target.firstElementChild!
    const seen = record(target)
    hitTest(first)
    first.addEventListener('click', () => queueMicrotask(() => {
      if (change === 'detached') target.remove()
      else if (change === 'covered') hitTest(document.querySelector('#cover'))
      else hitTest(target.lastElementChild)
    }))
    const result = await runAction('browser_click', { selector: '#target', clickCount: 2 }, context())
    expect(result.text).toContain('已取消第二次点击')
    expect(seen.filter((type) => type === 'pointerdown' || type === 'click' || type === 'dblclick'))
      .toEqual(['pointerdown', 'click'])
  })

  it('resolves a checked link for background opening only for a plain left click', async () => {
    document.body.innerHTML = '<a id="link" href="https://example.com/x">示例</a>'
    const link = document.querySelector('#link') as HTMLAnchorElement
    const ctx = context()
    await prime(ctx)
    const index = ctx.ids.indexOf(link)
    hitTest(link)
    const seen = record(link)
    expect(resolveClickLink({ index }, ctx)).toMatchObject({ href: link.href, text: expect.stringContaining('示例') })
    expect(resolveClickLink({ index, modifiers: ['Ctrl'] }, ctx).href).toBeUndefined()
    expect(seen).toEqual([])
    link.addEventListener('click', (event) => event.preventDefault())
    const modified = await runAction('browser_click', { index, modifiers: ['Ctrl'] }, ctx)
    expect(modified.text).toContain('已点击')
    expect(seen).toContain('pointerdown')
  })

  it('lets fragment controls and anchors used as buttons receive the page action', async () => {
    document.body.innerHTML = '<a id="fragment" href="#">菜单</a><a id="button" role="button" href="https://example.com/x">影视</a>'
    const ctx = context()
    for (const id of ['fragment', 'button']) {
      const target = document.querySelector(`#${id}`)!
      hitTest(target)
      const clicked = vi.fn((event: Event) => event.preventDefault())
      target.addEventListener('click', clicked)
      expect(resolveClickLink({ selector: `#${id}` }, ctx).href).toBeUndefined()
      await runAction('browser_click', { selector: `#${id}` }, ctx)
      expect(clicked).toHaveBeenCalledOnce()
    }
  })

  it('rejects an unknown modifier instead of silently ignoring it', async () => {
    document.body.innerHTML = '<button id="b">x</button>'
    const error = await runAction('browser_click', { selector: '#b', modifiers: ['Hyper'] }, context())
      .catch((cause: unknown) => cause)
    expect((error as ActionError).code).toBe('bad-args')
  })

  it('requires one of index, selector, or x/y', async () => {
    const error = await runAction('browser_click', {}, context()).catch((cause: unknown) => cause)
    expect((error as ActionError).code).toBe('bad-args')
  })

  it('rejects conflicting locators and invalid match indices instead of choosing another target', async () => {
    document.body.innerHTML = '<button>Open</button>'
    const button = document.querySelector('button')!
    const seen = record(button)
    hitTest(button)
    for (const args of [{ selector: 'button', x: 2, y: 2 }, { selector: 'button', index: -1 }]) {
      await expect(runAction('browser_click', args, context())).rejects.toMatchObject({ code: 'bad-args' })
    }
    expect(seen).toEqual([])
  })

  it('reports a disabled button instead of clicking it', async () => {
    document.body.innerHTML = '<button id="b" disabled>禁用</button>'
    const button = document.querySelector('#b') as HTMLButtonElement
    const ctx = context()
    await prime(ctx)
    const index = ctx.ids.indexOf(button)
    const error = await runAction('browser_click', { index }, ctx).catch((cause: unknown) => cause)
    expect((error as ActionError).message).toContain('禁用')
  })

  it('resolves a shadow-DOM control through >>> and clicks it', async () => {
    document.body.innerHTML = '<app-win></app-win>'
    const host = document.querySelector('app-win') as HTMLElement
    const shadow = host.attachShadow({ mode: 'open' })
    shadow.innerHTML = '<div class="bar"><button id="min">最小化</button></div>'
    const button = shadow.querySelector('#min') as HTMLElement
    const seen = record(button)
    hitTest(button)
    const result = await runAction('browser_click', { selector: 'app-win >>> .bar button' }, context())
    expect(result.text).toContain('已点击')
    expect(seen).toContain('click')
  })
})

describe('browser_hover', () => {
  it('sends over/enter/move but never presses a button', async () => {
    document.body.innerHTML = '<div id="icon">文件管理</div>'
    const icon = document.querySelector('#icon') as HTMLElement
    const seen = record(icon)
    hitTest(icon)
    const result = await runAction('browser_hover', { x: 5, y: 5 }, context())
    expect(result.text).toContain('已悬停')
    expect(seen).toContain('pointerover')
    expect(seen).toContain('mousemove')
    expect(seen).not.toContain('pointerdown')
    expect(seen).not.toContain('mousedown')
  })
})

describe('browser_drag', () => {
  it('drags from one element to another with interpolated moves', async () => {
    document.body.innerHTML = '<div id="handle">标题栏</div><div id="slot">目标</div>'
    const handle = document.querySelector('#handle') as HTMLElement
    document.querySelector('#slot') as HTMLElement
    const seen = record(handle)
    hitTest(handle)
    const result = await runAction(
      'browser_drag',
      { from: { selector: '#handle' }, to: { x: 200, y: 120 }, steps: 3 },
      context(),
    )
    expect(result.text).toContain('已拖拽')
    expect(result.text).toContain('3 个移动事件')
    expect(result.text).toContain('HTML5')
    expect(seen.filter((type) => type === 'mousemove').length).toBe(3)
    expect(seen).toContain('mouseup')
  })

  it('requires both endpoints', async () => {
    const error = await runAction('browser_drag', { from: { x: 1, y: 1 } }, context())
      .catch((cause: unknown) => cause)
    expect((error as ActionError).code).toBe('bad-args')
  })
})

describe('browser_scroll', () => {
  /** Give an element real overflow metrics (jsdom has no layout). */
  function scrollable(el: Element, scrollHeight = 1_000, clientHeight = 200): void {
    Object.defineProperty(el, 'scrollHeight', { configurable: true, value: scrollHeight })
    Object.defineProperty(el, 'clientHeight', { configurable: true, value: clientHeight })
    el.scrollTo = ((options: ScrollToOptions) => {
      if (options.top !== undefined) (el as HTMLElement).scrollTop = options.top
    }) as Element['scrollTo']
    el.scrollBy = ((options: ScrollToOptions) => {
      (el as HTMLElement).scrollTop += options.top ?? 0
    }) as Element['scrollBy']
  }

  it('scrolls the overflowing container under the pointer, not the window', async () => {
    document.body.innerHTML = '<div id="win"><div id="list"><p>行</p></div></div>'
    const win = document.querySelector('#win') as HTMLElement
    const list = document.querySelector('#list') as HTMLElement
    win.style.overflowY = 'auto'
    scrollable(win)
    scrollable(list, 200, 200)
    const windowSpy = vi.fn()
    window.scrollBy = windowSpy as unknown as typeof window.scrollBy
    hitTest(list)
    const result = await runAction('browser_scroll', { direction: 'down', amount: 100 }, context())
    expect(result.text).toContain('div')
    expect(win.scrollTop).toBe(100)
    expect(windowSpy).not.toHaveBeenCalled()
  })

  it('forces the document with container=page', async () => {
    document.body.innerHTML = '<div id="win"><p>x</p></div>'
    const win = document.querySelector('#win') as HTMLElement
    // jsdom exposes no scrollingElement; the document element stands in.
    const root = document.documentElement
    win.style.overflowY = 'auto'
    scrollable(win)
    scrollable(root)
    window.scrollBy = ((options: ScrollToOptions) => {
      root.scrollTop += options.top ?? 0
    }) as typeof window.scrollBy
    const result = await runAction('browser_scroll', { direction: 'down', amount: 50, container: 'page' }, context())
    expect(result.text).toContain('整页')
  })

  it('picks the largest scrollable area with container=largest', async () => {
    // 窗口套窗口：auto 依赖指针位置，模型不知道该指哪儿。
    document.body.innerHTML = `
      <div id="small" style="overflow-y:auto"><p>小面板</p></div>
      <div id="big" style="overflow-y:auto"><p>大面板</p></div>
    `
    const small = document.querySelector('#small') as HTMLElement
    const big = document.querySelector('#big') as HTMLElement
    scrollable(small, 400, 100)   // 可滚面积 40k
    scrollable(big, 2_000, 600)   // 可滚面积 1.2M
    const result = await runAction('browser_scroll', { direction: 'down', amount: 100, container: 'largest' }, context())
    expect(result.text).toContain('大面板')
    expect(big.scrollTop).toBe(100)
    expect(small.scrollTop).toBe(0)
  })

  it('rejects an unknown container mode', async () => {
    const error = await runAction('browser_scroll', { direction: 'down', container: 'biggest' }, context())
      .catch((cause: unknown) => cause)
    expect((error as ActionError).code).toBe('bad-args')
    expect((error as ActionError).message).toContain('largest')
  })

  it('rejects container=element without a selector', async () => {
    const error = await runAction('browser_scroll', { direction: 'down', container: 'element' }, context())
      .catch((cause: unknown) => cause)
    expect((error as ActionError).code).toBe('bad-args')
  })

  it('reports when a named container cannot scroll', async () => {
    document.body.innerHTML = '<div id="flat">x</div>'
    const error = await runAction(
      'browser_scroll',
      { direction: 'down', container: 'element', selector: '#flat' },
      context(),
    ).catch((cause: unknown) => cause)
    expect((error as ActionError).message).toContain('不是可滚动容器')
  })

  it('says so when the container is already at the end', async () => {
    document.body.innerHTML = '<div id="win"><p>x</p></div>'
    const win = document.querySelector('#win') as HTMLElement
    win.style.overflowY = 'auto'
    scrollable(win)
    win.scrollBy = (() => {}) as Element['scrollBy']
    hitTest(win)
    const result = await runAction('browser_scroll', { direction: 'down', amount: 100 }, context())
    expect(result.text).toContain('未移动')
  })
})

describe('browser_scroll_into_view', () => {
  function rect(top: number): DOMRect {
    return {
      x: 10, y: top, left: 10, top, right: 210, bottom: top + 200,
      width: 200, height: 200, toJSON: () => ({}),
    } as DOMRect
  }

  it('scrolls an arbitrary target through its ancestors and reports viewport geometry', async () => {
    document.body.innerHTML = '<div class="scrolling-container"><img id="target" alt="推导图"></div>'
    const target = document.querySelector('#target') as HTMLElement
    let current = rect(900)
    vi.spyOn(target, 'getBoundingClientRect').mockImplementation(() => current)
    const scroll = vi.fn(() => { current = rect(100) })
    target.scrollIntoView = scroll

    const result = await runAction('browser_scroll_into_view', { selector: '#target' }, context())
    expect(scroll).toHaveBeenCalledWith({ block: 'center', inline: 'nearest', behavior: 'instant' })
    expect(result.text).toContain('100%')
    expect(result.text).toContain('#target')
    expect(result.text).toContain('几何位置')
  })

  it('selects among duplicate matches by CSS ordinal and forwards block', async () => {
    document.body.innerHTML = '<img class="target"><img class="target">'
    const targets = [...document.querySelectorAll<HTMLElement>('.target')]
    const spies = targets.map((target) => {
      vi.spyOn(target, 'getBoundingClientRect').mockReturnValue(rect(100))
      const spy = vi.fn()
      target.scrollIntoView = spy
      return spy
    })
    await runAction('browser_scroll_into_view', { selector: '.target', index: 1, block: 'start' }, context())
    expect(spies[0]).not.toHaveBeenCalled()
    expect(spies[1]).toHaveBeenCalledWith({ block: 'start', inline: 'nearest', behavior: 'instant' })
  })

  it('reports missing matches and rejects invalid ordinals', async () => {
    document.body.innerHTML = '<img class="target">'
    const missing = await runAction('browser_scroll_into_view', { selector: '.target', index: 2 }, context())
      .catch((cause: unknown) => cause)
    expect((missing as ActionError).message).toContain('共匹配 1 个元素')
    const invalid = await runAction('browser_scroll_into_view', { selector: '.target', index: -1 }, context())
      .catch((cause: unknown) => cause)
    expect((invalid as ActionError).code).toBe('bad-args')
  })

  it('does not claim a zero-sized target is visible', async () => {
    document.body.innerHTML = '<img id="target">'
    const target = document.querySelector('#target') as HTMLElement
    const empty = rect(0)
    Object.defineProperties(empty, {
      width: { value: 0 }, height: { value: 0 }, right: { value: 10 }, bottom: { value: 0 },
    })
    vi.spyOn(target, 'getBoundingClientRect').mockReturnValue(empty)
    const scroll = vi.fn()
    target.scrollIntoView = scroll
    const error = await runAction('browser_scroll_into_view', { selector: '#target' }, context())
      .catch((cause: unknown) => cause)
    expect((error as ActionError).message).toContain('没有布局尺寸')
    expect(scroll).not.toHaveBeenCalled()
  })
})

describe('browser_wait', () => {
  it('keeps the legacy stability behavior without a selector', async () => {
    const result = await runAction('browser_wait', {}, context())
    expect(result.text).toContain('页面已稳定')
  })

  it('waits for an element to appear', async () => {
    setTimeout(() => {
      const el = document.createElement('div')
      el.id = 'late'
      el.textContent = '加载完成'
      document.body.append(el)
    }, 30)
    const result = await runAction(
      'browser_wait',
      { selector: '#late', state: 'visible', timeoutMs: 2_000 },
      context(),
    )
    expect(result.text).toContain('变为 visible')
  })

  it('waits for an element to disappear', async () => {
    document.body.innerHTML = '<div id="spinner">加载中</div>'
    setTimeout(() => { document.querySelector('#spinner')?.remove() }, 30)
    const result = await runAction(
      'browser_wait',
      { selector: '#spinner', state: 'detached', timeoutMs: 2_000 },
      context(),
    )
    expect(result.text).toContain('变为 detached')
  })

  it('times out with a clear message and a present/absent verdict', async () => {
    const error = await runAction(
      'browser_wait',
      { selector: '#never', state: 'visible', timeoutMs: 250 },
      context(),
    ).catch((cause: unknown) => cause)
    expect((error as ActionError).code).toBe('action-failed')
    expect((error as ActionError).message).toContain('超时')
    expect((error as ActionError).message).toContain('不存在')
  })

  it('rejects an unknown state', async () => {
    const error = await runAction('browser_wait', { selector: '#x', state: 'blinking' }, context())
      .catch((cause: unknown) => cause)
    expect((error as ActionError).code).toBe('bad-args')
  })
})

describe('browser_get_text', () => {
  it('reports the per-selector hit count when nothing matches', async () => {
    document.body.innerHTML = '<div id="app">应用</div>'
    const result = await runAction(
      'browser_get_text',
      { selector: '.weekly-list, .popular-container, #missing' },
      context(),
    )
    // 「未找到元素」原来分不清「选择器写错」和「这些写法都不在页面上」。
    expect(result.text).toContain('.weekly-list → 0')
    expect(result.text).toContain('.popular-container → 0')
    expect(result.text).toContain('#missing → 0')
  })

  it('uses the first selector that matches and shows the counts', async () => {
    document.body.innerHTML = '<div class="a">第一段</div><div class="b">第二段</div>'
    const result = await runAction('browser_get_text', { selector: '.missing, .b, .a' }, context())
    expect(result.text).toContain('第二段')
    expect(result.text).not.toContain('第一段')
  })

  it('does not split commas inside :is() or :not()', async () => {
    document.body.innerHTML = '<p class="x">段落</p>'
    const result = await runAction('browser_get_text', { selector: ':is(p, div).x' }, context())
    expect(result.text).toContain('段落')
  })

  it('flags an invalid selector instead of throwing', async () => {
    document.body.innerHTML = '<p>x</p>'
    const result = await runAction('browser_get_text', { selector: 'p:::' }, context())
    expect(result.text).toContain('语法无效')
  })

  it('collapses adjacent duplicate lines with dedupe', async () => {
    document.body.innerHTML = `<div id="w">${Array.from({ length: 5 }, () => '<p>该内容被广告拦截插件屏蔽</p>').join('')}</div>`
    const result = await runAction('browser_get_text', { selector: '#w', dedupe: true }, context())
    expect(result.text).toContain('（×5）')
    expect(result.text.match(/广告拦截/g)?.length).toBe(1)
  })

  it('keeps repeats when dedupe is off', async () => {
    document.body.innerHTML = '<div id="w"><p>重复</p><p>重复</p></div>'
    const result = await runAction('browser_get_text', { selector: '#w' }, context())
    expect(result.text).not.toContain('（×')
  })
})

describe('browser_evaluate querySelectorAll', () => {
  it('reports the total when the list is truncated', async () => {
    document.body.innerHTML = Array.from({ length: 60 }, (_, i) => `<a href="/v/${i}">项${i}</a>`).join('')
    const result = await runAction('browser_evaluate', { action: 'querySelectorAll', selector: 'a' }, context())
    // 静默只给前 50 条会让模型以为「就这么多」。
    expect(result.text).toContain('共 60 个匹配，显示前 50 个')
    expect(result.text).toContain('项0')
    expect(result.text).not.toContain('项59')
  })

  it('states the total without a truncation note when everything fits', async () => {
    document.body.innerHTML = '<a href="/v/1">一</a><a href="/v/2">二</a>'
    const result = await runAction('browser_evaluate', { action: 'querySelectorAll', selector: 'a' }, context())
    expect(result.text).toContain('共 2 个匹配')
    expect(result.text).not.toContain('显示前')
  })

  it('uses the same shadow selector order and guarded dispatch for evaluate click', async () => {
    document.body.innerHTML = '<button class="open">Light</button><div id="host"></div>'
    const shadow = document.querySelector('#host')!.attachShadow({ mode: 'open' })
    shadow.innerHTML = '<li><h2>One</h2><button class="open">Open</button></li><li><h2>Two</h2><button class="open">Open</button></li>'
    const [first, second] = shadow.querySelectorAll('button')
    const firstSeen = record(first!)
    const secondSeen = record(second!)
    const ctx = context()
    const selector = '#host >>> .open'
    const result = await runAction('browser_evaluate', { action: 'querySelectorAll', selector }, ctx)
    expect(result.text).toContain('[0] <button> "Open" ← 卡片"One"\n[1] <button> "Open" ← 卡片"Two"')
    hitTest(first!)
    await expect(runAction('browser_evaluate', { action: 'click', selector, index: 1 }, ctx))
      .rejects.toMatchObject({ code: 'occluded' })
    hitTest(second!)
    await expect(runAction('browser_evaluate', { action: 'click', selector, index: 1 }, ctx))
      .resolves.toMatchObject({ text: expect.stringContaining('卡片"Two"') })
    expect(firstSeen).toEqual([])
    expect(secondSeen).toContain('pointerdown')
  })
})

describe('browser_press', () => {
  it('sends modifier flags and reports the combination', async () => {
    document.body.innerHTML = '<input id="field" />'
    const field = document.querySelector('#field') as HTMLInputElement
    field.focus()
    const seen: KeyboardEvent[] = []
    field.addEventListener('keydown', (event) => { seen.push(event) })
    const result = await runAction('browser_press', { key: 's', modifiers: ['Ctrl'] }, context())
    expect(result.text).toContain('Ctrl+s')
    expect(seen[0]?.ctrlKey).toBe(true)
  })

  it('accepts an empty modifier list', async () => {
    const result = await runAction('browser_press', { key: 'Escape', modifiers: [] }, context())
    expect(result.text).toContain('Escape')
  })
})
