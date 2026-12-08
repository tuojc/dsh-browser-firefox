// @vitest-environment jsdom
/**
 * Grouping as a model decision.
 *
 * The rule these tests pin: tabs the agent's own clicking produced inherit the
 * current group and make no judgement; only a deliberate open states whether it
 * continues the group, starts a new one, or returns to a named one. Earlier
 * versions derived the group from the URL, which split `t.bilibili.com` from
 * `bilibili.com` while no suffix rule could know whether a second host belonged
 * to the same task.
 *
 * @module
 */

import { describe, expect, it } from 'vitest'
import { defaultGroupName, resolveGroupTarget, type GroupRecord } from '../src/background/tab-groups.ts'

const BILI: GroupRecord = { id: 100, name: 'bilibili.com' }
const FN: GroupRecord = { id: 200, name: 'fnOS' }

describe('resolveGroupTarget', () => {
  it('uses the working tab’s owned group before falling back to the newest live one', () => {
    expect(resolveGroupTarget(undefined, [BILI, FN], 'x.com', BILI.id)).toEqual({ kind: 'existing', group: BILI })
    expect(resolveGroupTarget(' current ', [BILI, FN], 'x.com', BILI.id)).toEqual({ kind: 'existing', group: BILI })
    expect(resolveGroupTarget(undefined, [BILI, FN], 'x.com')).toEqual({ kind: 'existing', group: FN })
    expect(resolveGroupTarget('current', [BILI], 'x.com', 999)).toEqual({ kind: 'existing', group: BILI })
  })

  it('creates the first group when the session has none', () => {
    expect(resolveGroupTarget(undefined, [], 'bilibili.com')).toEqual({ kind: 'create', name: 'bilibili.com' })
    expect(resolveGroupTarget('current', [], 'bilibili.com')).toEqual({ kind: 'create', name: 'bilibili.com' })
  })

  it('starts a separate group on an explicit new', () => {
    // 同站点也可能是另一件事：模型用 'new' 明确表态。
    expect(resolveGroupTarget('new', [BILI], 'bilibili.com')).toEqual({ kind: 'create', name: 'bilibili.com' })
  })

  it('reuses a group by the name the model gave it', () => {
    expect(resolveGroupTarget('bilibili.com', [BILI, FN], 'x.com')).toEqual({ kind: 'existing', group: BILI })
    expect(resolveGroupTarget('  fnOS  ', [BILI, FN], 'x.com')).toEqual({ kind: 'existing', group: FN })
  })

  it('handles repeated labels from explicit new without overriding the working group', () => {
    const newer = { ...BILI, id: 300 }
    expect(resolveGroupTarget(BILI.name, [BILI, newer], 'x.com', BILI.id)).toEqual({ kind: 'existing', group: BILI })
    expect(resolveGroupTarget(BILI.name, [BILI, newer], 'x.com')).toEqual({ kind: 'existing', group: newer })
  })

  it('creates a named group on first use', () => {
    expect(resolveGroupTarget('arxiv', [BILI], 'x.com')).toEqual({ kind: 'create', name: 'arxiv' })
  })

  it('leaves the tab ungrouped for an unusable request', () => {
    expect(resolveGroupTarget('', [BILI], 'x.com')).toEqual({ kind: 'none' })
    expect(resolveGroupTarget(null, [BILI], 'x.com')).toEqual({ kind: 'existing', group: BILI })
    expect(resolveGroupTarget(42, [BILI], 'x.com')).toEqual({ kind: 'none' })
  })
})

describe('defaultGroupName', () => {
  it('uses the host as a label, dropping www', () => {
    expect(defaultGroupName('https://www.bilibili.com/video/x')).toBe('bilibili.com')
    expect(defaultGroupName('http://192.168.1.109:5666/')).toBe('192.168.1.109:5666')
  })

  it('keeps a subdomain, because the label is only a label', () => {
    // 名字只影响 tab 条上显示什么，不影响分组判断。
    expect(defaultGroupName('https://t.bilibili.com/')).toBe('t.bilibili.com')
  })

  it('falls back to dsh for an unparsable URL', () => {
    expect(defaultGroupName('not a url')).toBe('dsh')
  })
})
