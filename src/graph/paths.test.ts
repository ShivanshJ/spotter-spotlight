import { describe, it, expect } from 'vitest'
import { currentPathname } from './paths'
import { readConformanceJson } from '../test-helpers/conformance'

describe('currentPathname', () => {
  it.each(readConformanceJson<[string, string][]>('pathname-cases.json'))('reads %j as %j', (url, expected) => {
    expect(currentPathname(url)).toBe(expected)
  })
})
