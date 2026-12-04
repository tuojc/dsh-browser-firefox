import { describe, expect, it } from 'vitest'
import { UNTRUSTED_TAG, wrapUntrustedContent } from '../src/untrusted.ts'

describe('wrapUntrustedContent', () => {
  it('wraps content in a nonce-tagged boundary', () => {
    const wrapped = wrapUntrustedContent('hello page', 1000, 'nonce-1')
    expect(wrapped).toContain(`<${UNTRUSTED_TAG} nonce="nonce-1">`)
    expect(wrapped).toContain(`</${UNTRUSTED_TAG} nonce="nonce-1">`)
    expect(wrapped).toContain('hello page')
  })

  it('keeps the boundary closed even when the body is truncated', () => {
    const wrapped = wrapUntrustedContent('A'.repeat(5000), 200, 'n')
    expect(wrapped.length).toBeLessThanOrEqual(500)
    expect(wrapped).toContain(`</${UNTRUSTED_TAG} nonce="n">`)
    expect(wrapped).toContain('truncated')
  })

  it('uses a fresh nonce by default', () => {
    const a = wrapUntrustedContent('x', 1000)
    const b = wrapUntrustedContent('x', 1000)
    expect(a).not.toBe(b)
  })
})
