import { describe, it, expect } from 'vitest'
import { parseGraph } from '../graph/load'
import { readConformanceJson } from '../test-helpers/conformance'

describe('upgrade conformance', () => {
  it('upgrades config.json to config-upgraded.json', () => {
    expect(parseGraph(readConformanceJson('config.json'))).toEqual(readConformanceJson('config-upgraded.json'))
  })
})
