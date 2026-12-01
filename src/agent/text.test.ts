import { describe, it, expect } from 'vitest'
import { cutText, inline, trimText } from './text'

describe('trimText', () => {
  it('strips only space, tab, CR and LF at both ends', () => {
    expect(trimText(' \t\r\n a b \n')).toBe('a b')
    expect(trimText(' a﻿')).toBe(' a﻿')
  })
  it('handles long runs of inner spaces', () => {
    const text = 'a' + ' '.repeat(200_000) + 'a'
    expect(trimText(text)).toBe(text)
  })
  it('returns an empty string for whitespace only', () => {
    expect(trimText(' \n\t')).toBe('')
  })
})

describe('inline', () => {
  it('collapses runs and trims', () => {
    expect(inline('  a \n\n b\t')).toBe('a b')
  })
})

describe('cutText', () => {
  it('keeps the first max code points', () => {
    expect(cutText('abcdef', 3)).toBe('abc')
    expect(cutText('abc', 3)).toBe('abc')
    expect(cutText('ab', 3)).toBe('ab')
  })
  it('never splits an emoji', () => {
    expect(cutText('aa😀bb', 3)).toBe('aa😀')
    expect(cutText('aa😀bb', 2)).toBe('aa')
  })
})
