// Declarative component semantics packs so UI libraries and template languages can be added
// without changing control extraction logic.
import path from 'path'
import { readJson } from '../../files'

export type TagMatcher = string | RegExp

export type FieldRole = 'textbox' | 'spinbutton' | 'combobox' | 'checkbox' | 'radio' | 'switch' | 'input'

export type FieldRule = { match: TagMatcher; role: FieldRole }

export type ComponentSemanticsPack = {
  name: string
  links?: readonly TagMatcher[]
  buttons?: readonly TagMatcher[]
  menuItems?: readonly TagMatcher[]
  tabs?: readonly TagMatcher[]
  triggers?: readonly TagMatcher[]
  fields?: readonly FieldRule[]
  selectOptions?: readonly TagMatcher[]
  dialogContainers?: readonly TagMatcher[]
  dialogTriggers?: readonly TagMatcher[]
}

export type ComponentSemantics = {
  links: readonly TagMatcher[]
  buttons: readonly TagMatcher[]
  menuItems: readonly TagMatcher[]
  tabs: readonly TagMatcher[]
  triggers: readonly TagMatcher[]
  fields: readonly FieldRule[]
  selectOptions: readonly TagMatcher[]
  dialogContainers: readonly TagMatcher[]
  dialogTriggers: readonly TagMatcher[]
}

export const NATIVE_PACK: ComponentSemanticsPack = {
  name: 'native',
  links: ['a', 'Link', 'NavLink', 'RouterLink', 'router-link'],
  buttons: ['button', 'Button', /^[A-Z]\w*Button$/],
  menuItems: ['MenuItem', /^[A-Z]\w*MenuItem$/],
  tabs: ['Tab', 'TabsTrigger'],
  triggers: [/(?:Dialog|Modal|Sheet|Popover|Drawer|Menu)Trigger$/],
  fields: [
    { match: 'input', role: 'input' },
    { match: 'textarea', role: 'textbox' },
    { match: 'select', role: 'combobox' },
    { match: /^[A-Z]\w*Select$/, role: 'combobox' },
    { match: /^[A-Z]\w*Checkbox$/, role: 'checkbox' },
    { match: /^[A-Z]\w*Switch$/, role: 'switch' },
    { match: /^[A-Z]\w*Radio$/, role: 'radio' },
    { match: /^[A-Z]\w*(?:Input|Field|DatePicker)$/, role: 'textbox' },
  ],
  selectOptions: ['option'],
  dialogContainers: ['Dialog', 'Modal', 'Sheet', 'Drawer', 'AlertDialog', 'Popover'],
  dialogTriggers: [/(?:Dialog|Modal|Sheet|Popover|Drawer)Trigger$/],
}

export const RADIX_PACK: ComponentSemanticsPack = {
  name: 'radix',
  menuItems: ['DropdownMenu.Item', 'DropdownMenuItem', 'ContextMenu.Item', 'ContextMenuItem'],
  tabs: ['Tabs.Trigger', 'TabsTrigger'],
  triggers: [
    'Dialog.Trigger',
    'DialogTrigger',
    'AlertDialog.Trigger',
    'AlertDialogTrigger',
    'Sheet.Trigger',
    'SheetTrigger',
    'Popover.Trigger',
    'PopoverTrigger',
    'Drawer.Trigger',
    'DrawerTrigger',
    'DropdownMenu.Trigger',
    'DropdownMenuTrigger',
  ],
  fields: [
    { match: 'Select', role: 'combobox' },
    { match: 'Select.Root', role: 'combobox' },
    { match: 'Select.Trigger', role: 'combobox' },
    { match: 'SelectTrigger', role: 'combobox' },
    { match: 'Switch', role: 'switch' },
    { match: 'Switch.Root', role: 'switch' },
    { match: 'RadioGroupItem', role: 'radio' },
    { match: 'RadioGroup.Item', role: 'radio' },
    { match: 'Checkbox', role: 'checkbox' },
    { match: 'Checkbox.Root', role: 'checkbox' },
  ],
  selectOptions: ['Select.Item', 'SelectItem'],
  dialogContainers: ['Dialog.Root', 'AlertDialog.Root', 'Sheet.Root', 'Drawer.Root', 'Popover.Root'],
  dialogTriggers: ['Dialog.Trigger', 'AlertDialog.Trigger', 'Sheet.Trigger', 'Popover.Trigger', 'Drawer.Trigger'],
}

export const MUI_PACK: ComponentSemanticsPack = {
  name: 'mui',
  buttons: ['IconButton', 'LoadingButton', 'ListItemButton', 'ToggleButton', 'Fab'],
  menuItems: ['MenuItem'],
  tabs: ['Tab'],
  fields: [
    { match: 'TextField', role: 'textbox' },
    { match: 'Select', role: 'combobox' },
    { match: 'Autocomplete', role: 'combobox' },
    { match: 'Switch', role: 'switch' },
    { match: 'Checkbox', role: 'checkbox' },
    { match: 'Radio', role: 'radio' },
  ],
  selectOptions: ['MenuItem'],
}

export const ANTD_PACK: ComponentSemanticsPack = {
  name: 'antd',
  buttons: ['Button'],
  menuItems: ['Menu.Item'],
  fields: [
    { match: 'Input', role: 'textbox' },
    { match: 'Input.TextArea', role: 'textbox' },
    { match: 'Input.Search', role: 'textbox' },
    { match: 'Input.Password', role: 'textbox' },
    { match: 'InputNumber', role: 'spinbutton' },
    { match: 'Select', role: 'combobox' },
    { match: 'Switch', role: 'switch' },
    { match: 'Checkbox', role: 'checkbox' },
    { match: 'Radio', role: 'radio' },
    { match: 'Radio.Button', role: 'radio' },
    { match: 'DatePicker', role: 'textbox' },
  ],
  selectOptions: ['Select.Option'],
}

export const VUE_PACK: ComponentSemanticsPack = {
  name: 'vue',
  links: ['router-link', 'RouterLink'],
  buttons: ['v-btn'],
  tabs: ['v-tab'],
  fields: [
    { match: 'v-text-field', role: 'textbox' },
    { match: 'v-textarea', role: 'textbox' },
    { match: 'v-select', role: 'combobox' },
    { match: 'v-autocomplete', role: 'combobox' },
    { match: 'v-combobox', role: 'combobox' },
    { match: 'v-checkbox', role: 'checkbox' },
    { match: 'v-switch', role: 'switch' },
    { match: 'v-radio', role: 'radio' },
  ],
}

export const BUILTIN_PACKS: readonly ComponentSemanticsPack[] = [
  NATIVE_PACK,
  RADIX_PACK,
  MUI_PACK,
  ANTD_PACK,
  VUE_PACK,
]

type DependencyDetector = { pack: ComponentSemanticsPack; matches: (dep: string) => boolean }

const DEPENDENCY_DETECTORS: readonly DependencyDetector[] = [
  { pack: RADIX_PACK, matches: dep => dep.startsWith('@radix-ui/') || dep === 'radix-ui' },
  { pack: MUI_PACK, matches: dep => dep.startsWith('@mui/') || dep.startsWith('@material-ui/') },
  { pack: ANTD_PACK, matches: dep => dep === 'antd' || dep.startsWith('@ant-design/') },
  { pack: VUE_PACK, matches: dep => dep === 'vue' || dep === 'vuetify' || dep === 'vue-router' || dep === 'nuxt' },
]

export function matchesTag(tag: string, matchers: readonly TagMatcher[]): boolean {
  return matchers.some(m => (typeof m === 'string' ? m === tag : m.test(tag)))
}

export function matchFieldRole(tag: string, semantics: ComponentSemantics): FieldRole | undefined {
  return semantics.fields.find(rule => (typeof rule.match === 'string' ? rule.match === tag : rule.match.test(tag)))?.role
}

function dedupeMatchers(lists: readonly (readonly TagMatcher[] | undefined)[]): TagMatcher[] {
  const seen = new Set<string>()
  const out: TagMatcher[] = []
  for (const list of lists) {
    if (!list) continue
    for (const matcher of list) {
      const key = typeof matcher === 'string' ? `s:${matcher}` : `r:${matcher.source}/${matcher.flags}`
      if (seen.has(key)) continue
      seen.add(key)
      out.push(matcher)
    }
  }
  return out
}

function dedupeFields(packs: readonly ComponentSemanticsPack[]): FieldRule[] {
  const seen = new Set<string>()
  const out: FieldRule[] = []
  for (const pack of packs) {
    if (!pack.fields) continue
    for (const rule of pack.fields) {
      const key = typeof rule.match === 'string' ? `s:${rule.match}` : `r:${rule.match.source}/${rule.match.flags}`
      if (seen.has(key)) continue
      seen.add(key)
      out.push(rule)
    }
  }
  return out
}

export function composeSemantics(packs: readonly ComponentSemanticsPack[]): ComponentSemantics {
  return {
    links: dedupeMatchers(packs.map(p => p.links)),
    buttons: dedupeMatchers(packs.map(p => p.buttons)),
    menuItems: dedupeMatchers(packs.map(p => p.menuItems)),
    tabs: dedupeMatchers(packs.map(p => p.tabs)),
    triggers: dedupeMatchers(packs.map(p => p.triggers)),
    fields: dedupeFields(packs),
    selectOptions: dedupeMatchers(packs.map(p => p.selectOptions)),
    dialogContainers: dedupeMatchers(packs.map(p => p.dialogContainers)),
    dialogTriggers: dedupeMatchers(packs.map(p => p.dialogTriggers)),
  }
}

const DEFAULT_SEMANTICS = composeSemantics(BUILTIN_PACKS)

export function defaultSemantics(): ComponentSemantics {
  return DEFAULT_SEMANTICS
}

type PackageJson = {
  dependencies?: Record<string, string>
  devDependencies?: Record<string, string>
  peerDependencies?: Record<string, string>
}

export function detectSemantics(rootDir: string): ComponentSemantics {
  const pkg = readJson(path.join(rootDir, 'package.json')) as PackageJson | undefined
  if (!pkg) return composeSemantics([NATIVE_PACK])
  const deps = Object.keys({ ...pkg.dependencies, ...pkg.devDependencies, ...pkg.peerDependencies })
  const detected = DEPENDENCY_DETECTORS.filter(d => deps.some(d.matches)).map(d => d.pack)
  return composeSemantics([NATIVE_PACK, ...detected])
}
