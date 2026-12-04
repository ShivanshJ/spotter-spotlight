import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fsp from 'fs/promises'
import os from 'os'
import path from 'path'
import { extractControls } from './extract'
import {
  NATIVE_PACK,
  composeSemantics,
  defaultSemantics,
  detectSemantics,
  matchFieldRole,
  matchesTag,
  type ComponentSemanticsPack,
} from './semantics'

let dir: string

beforeEach(async () => {
  dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'spotter-semantics-'))
})

afterEach(async () => {
  await fsp.rm(dir, { recursive: true, force: true })
})

describe('semantics packs', () => {
  it('detects installed UI libraries from package.json on top of native', async () => {
    await fsp.writeFile(
      path.join(dir, 'package.json'),
      JSON.stringify({ dependencies: { '@radix-ui/react-dialog': '^1.0.0', '@mui/material': '^6.0.0' } }),
    )
    const detected = detectSemantics(dir)
    expect(matchesTag('Dialog.Trigger', detected.triggers)).toBe(true)
    expect(matchesTag('IconButton', detected.buttons)).toBe(true)
    expect(matchFieldRole('Autocomplete', detected)).toBe('combobox')
    expect(matchesTag('v-btn', detected.buttons)).toBe(false)
    expect(matchesTag('Select.Option', detected.selectOptions)).toBe(false)
  })

  it('detects antd and vue packs from dependencies and devDependencies', async () => {
    await fsp.writeFile(
      path.join(dir, 'package.json'),
      JSON.stringify({ dependencies: { antd: '^5.0.0' }, devDependencies: { vuetify: '^3.0.0' } }),
    )
    const detected = detectSemantics(dir)
    expect(matchesTag('Menu.Item', detected.menuItems)).toBe(true)
    expect(matchesTag('Select.Option', detected.selectOptions)).toBe(true)
    expect(matchesTag('v-btn', detected.buttons)).toBe(true)
    expect(matchFieldRole('v-text-field', detected)).toBe('textbox')
  })

  it('falls back to native pack when package.json is absent', () => {
    const detected = detectSemantics(dir)
    expect(matchesTag('button', detected.buttons)).toBe(true)
    expect(matchesTag('v-btn', detected.buttons)).toBe(false)
  })

  it('supports composing custom packs without touching extraction logic', () => {
    const customPack: ComponentSemanticsPack = {
      name: 'custom',
      buttons: ['ActionPill'],
      fields: [{ match: 'FancyPicker', role: 'combobox' }],
      selectOptions: ['FancyOption'],
    }
    const semantics = composeSemantics([NATIVE_PACK, customPack])
    const controls = extractControls(
      `<ActionPill>Deploy</ActionPill><FancyPicker label="Region"><FancyOption>US</FancyOption><FancyOption>EU</FancyOption></FancyPicker>`,
      undefined,
      semantics,
    )
    expect(controls).toEqual([
      { key: 'deployButton', selector: 'role=button[name="Deploy"]', label: 'Deploy', role: 'button' },
      {
        key: 'regionFancyPicker',
        selector: 'role=combobox[name="Region"]',
        label: 'Region',
        role: 'combobox',
        options: ['US', 'EU'],
      },
    ])
  })

  it('defaultSemantics includes all built-in packs', () => {
    const sem = defaultSemantics()
    expect(matchesTag('DropdownMenu.Item', sem.menuItems)).toBe(true)
    expect(matchesTag('LoadingButton', sem.buttons)).toBe(true)
    expect(matchesTag('Select.Option', sem.selectOptions)).toBe(true)
    expect(matchesTag('v-tab', sem.tabs)).toBe(true)
  })
})
