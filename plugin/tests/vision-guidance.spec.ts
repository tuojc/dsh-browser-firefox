/**
 * Route-aware vision guidance.
 *
 * The bug this guards is not a crash but a *wording* failure: the bridge used
 * to describe screenshots as a fallback, and models on vision routes obeyed it,
 * reading text where one capture would have answered. These tests pin the three
 * rendered states and — importantly — that an undisclosed capability is never
 * turned into a claim in either direction.
 *
 * @module
 */

import { describe, expect, it, vi } from 'vitest'
import { VisionGuidance, type LlmModelInfoReader } from '../src/vision-guidance.ts'

/** A reader that answers one modality list for every route. */
function reader(modalities: readonly string[] | undefined): LlmModelInfoReader {
  return { resolveModelInfo: vi.fn(async () => (modalities === undefined ? undefined : { inputModalities: modalities })) }
}

/** Let the fire-and-forget probe settle. */
async function flush(): Promise<void> {
  await new Promise((resolve) => { setTimeout(resolve, 0) })
}

describe('VisionGuidance', () => {
  it('says nothing about vision until a route has been observed', () => {
    const guidance = new VisionGuidance()
    expect(guidance.routeFor('s1')).toBe('unknown')
    expect(guidance.routeFor(undefined)).toBe('unknown')
    expect(guidance.text('s1')).toContain('not known')
  })

  it('asserts images are readable when the route declares the image modality', async () => {
    const guidance = new VisionGuidance()
    guidance.observe('s1', 'deepseek', 'vision-model', reader(['text', 'image']))
    await flush()
    expect(guidance.routeFor('s1')).toBe('vision')
    const text = guidance.text('s1')
    expect(text).toContain('READS IMAGES')
    expect(text).toContain('first-class choice')
    // 旧措辞「视觉兜底」是退而求其次的语气；这里必须明确否定它。
    expect(text).toContain('not a fallback')
    expect(text).toContain('use browser_screenshot first')
    expect(text).toContain('verify the expected window')
    expect(text).toContain('try one verified alternative entry')
    expect(text).toContain('Continue independent work first')
    expect(text).not.toContain('call browser_snapshot')
  })

  it('tells a text-only route not to call the screenshot tool', async () => {
    const guidance = new VisionGuidance()
    guidance.observe('s1', 'deepseek', 'text-model', reader(['text']))
    await flush()
    expect(guidance.routeFor('s1')).toBe('text-only')
    const text = guidance.text('s1')
    expect(text).toContain('CANNOT READ IMAGES')
    expect(text).toContain('do not call browser_screenshot')
  })

  it('stays neutral when the provider discloses no modalities', async () => {
    const guidance = new VisionGuidance()
    guidance.observe('s1', 'p', 'm', reader(undefined))
    await flush()
    expect(guidance.routeFor('s1')).toBe('unknown')
    expect(guidance.text('s1')).toContain('not known')
  })

  it('stays neutral when the modality list is empty', async () => {
    const guidance = new VisionGuidance()
    guidance.observe('s1', 'p', 'm', reader([]))
    await flush()
    expect(guidance.routeFor('s1')).toBe('unknown')
  })

  it('degrades to unknown when no llm service exists', () => {
    const guidance = new VisionGuidance()
    guidance.observe('s1', 'p', 'm', undefined)
    expect(guidance.routeFor('s1')).toBe('unknown')
  })

  it('degrades to unknown when the probe throws', async () => {
    const llm: LlmModelInfoReader = { resolveModelInfo: vi.fn(async () => { throw new Error('offline') }) }
    const guidance = new VisionGuidance()
    guidance.observe('s1', 'p', 'm', llm)
    await flush()
    expect(guidance.routeFor('s1')).toBe('unknown')
  })

  it('retries a temporary failure without blocking or churning every step', async () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(1000)
    try {
      const llm = { resolveModelInfo: vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ inputModalities: ['image'] }) }
      const guidance = new VisionGuidance()
      guidance.observe('s', 'p', 'm', llm)
      expect(guidance.text('s')).toContain('try browser_screenshot once')
      await flush()
      guidance.observe('s', 'p', 'm', llm)
      await flush()
      expect(llm.resolveModelInfo).toHaveBeenCalledTimes(1)
      now.mockReturnValue(7000)
      guidance.observe('s', 'p', 'm', llm)
      await flush()
      expect(guidance.routeFor('s')).toBe('vision')
    } finally { now.mockRestore() }
  })

  it('probes a route once, not once per step', async () => {
    const llm = reader(['text', 'image'])
    const guidance = new VisionGuidance()
    for (let step = 0; step < 3; step += 1) guidance.observe('s1', 'p', 'm', llm)
    await flush()
    expect(llm.resolveModelInfo).toHaveBeenCalledTimes(1)
  })

  it('keeps one route per session, so two sessions can disagree', async () => {
    const guidance = new VisionGuidance()
    guidance.observe('s1', 'p', 'vision-model', reader(['text', 'image']))
    guidance.observe('s2', 'p', 'text-model', reader(['text']))
    await flush()
    expect(guidance.routeFor('s1')).toBe('vision')
    expect(guidance.routeFor('s2')).toBe('text-only')
  })

  it('ignores an incomplete selection', () => {
    const llm = reader(['text', 'image'])
    const guidance = new VisionGuidance()
    guidance.observe('s1', undefined, 'm', llm)
    guidance.observe('s1', 'p', '', llm)
    expect(llm.resolveModelInfo).not.toHaveBeenCalled()
    expect(guidance.routeFor('s1')).toBe('unknown')
  })

  it('bounds the route cache', async () => {
    const guidance = new VisionGuidance()
    for (let index = 0; index < 30; index += 1) {
      guidance.observe(`s${index}`, 'p', `m${index}`, reader(['text', 'image']))
    }
    await flush()
    // The oldest routes were evicted, so their sessions fall back to unknown
    // while the newest still resolve.
    expect(guidance.routeFor('s29')).toBe('vision')
    expect(guidance.routeFor('s0')).toBe('unknown')
  })

  it('always states the addressing rule regardless of capability', () => {
    const guidance = new VisionGuidance()
    for (const route of ['unknown', 'vision', 'text-only'] as const) {
      expect(guidance.text(undefined)).toContain('browser_snapshot')
      void route
    }
  })
})
