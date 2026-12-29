// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { isSensitiveField, maskValue } from '../src/content/privacy.ts'

describe('isSensitiveField', () => {
  it('flags password inputs', () => {
    const input = document.createElement('input')
    input.type = 'password'
    expect(isSensitiveField(input)).toBe(true)
  })

  it('flags credit-card autocomplete fields', () => {
    const input = document.createElement('input')
    input.autocomplete = 'cc-number'
    expect(isSensitiveField(input)).toBe(true)
    const credit = document.createElement('input')
    ;(credit as { autocomplete: string }).autocomplete = 'credit-card'
    expect(isSensitiveField(credit)).toBe(true)
  })

  it('flags current/new password and one-time-code autocomplete fields', () => {
    for (const ac of ['current-password', 'new-password', 'one-time-code']) {
      const input = document.createElement('input')
      input.setAttribute('autocomplete', ac)
      expect(isSensitiveField(input)).toBe(true)
    }
  })

  it('flags fields whose <label> text names a secret', () => {
    const wrapper = document.createElement('div')
    const label = document.createElement('label')
    label.textContent = '支付密码'
    const input = document.createElement('input')
    input.id = 'f2'
    label.appendChild(input)
    wrapper.appendChild(label)
    document.body.appendChild(wrapper)
    expect(isSensitiveField(input)).toBe(true)
    wrapper.remove()
  })

  it('flags fields named like secrets', () => {
    for (const id of ['password', 'cardNumber', 'cvv2', 'credit_card', 'token_secret']) {
      const input = document.createElement('input')
      input.id = id
      expect(isSensitiveField(input)).toBe(true)
    }
  })

  it('resolves sensitive labels in the field’s own shadow tree, not the document', () => {
    document.body.innerHTML = '<span id="name">普通标签</span><x-form></x-form>'
    const shadow = document.querySelector('x-form')!.attachShadow({ mode: 'open' })
    shadow.innerHTML = '<span id="name">支付密码</span><input aria-labelledby="name">'
    expect(isSensitiveField(shadow.querySelector('input')!)).toBe(true)
  })

  it('leaves ordinary fields alone', () => {
    const input = document.createElement('input')
    input.id = 'email'
    expect(isSensitiveField(input)).toBe(false)
    expect(isSensitiveField(document.createElement('textarea'))).toBe(false)
  })
})

describe('maskValue', () => {
  it('masks non-empty values and keeps empty values empty', () => {
    expect(maskValue('hunter2')).toBe('••••')
    expect(maskValue('')).toBe('')
  })
})
