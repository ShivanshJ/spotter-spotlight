// A control is something a user can click or change on a page, with a selector the widget can find.
// Selectors are CSS (`[data-testid="x"]`, `[aria-label="x"]`, `#x`) or, for buttons whose only
// handle is their visible text, `role=button[name="Upgrade plan"]`, which the widget resolves by
// accessible role and name. `to` is the static path a control navigates to; `reveals` marks a control
// that opens more UI (a dialog, menu or panel) instead of doing the job itself, and `opens` names the
// dialog surface it opens. Fields (`textbox`, `combobox`, `spinbutton`, `checkbox`) carry what a form
// action needs: `required`, and a select's `options`. `submit` marks the button that submits its form.
import { inline } from '../../../agent/text'
import { PATH } from '../../../graph/ids'
import { roleSelector } from '../../../graph/selector'

export type Control = {
  key: string
  selector: string
  label: string
  role?: string
  to?: string
  reveals?: boolean
  opens?: string
  submit?: boolean
  required?: boolean
  options?: string[]
}

// A form's controls by key.
export type Form = { submit: string; fields: string[] }

type JsxElement = {
  tag: string
  attrs: Map<string, string>
  text: string
  source: string  // the raw text between the tag name and `>`, handlers included
  keys: Map<string, string>  // attribute (or "#text" for the children) -> translation key
  start: number  // where `<` is in the file
  end: number  // just past the opening tag's `>`
}

export type Translate = (key: string) => string | undefined

const TEXT_KEY = '#text'
const T_CALL = String.raw`(?:i18n\.|\$|this\.\$)?t\(\s*(?<q>['"\x60])([^'"\x60]+)\k<q>\s*(?:,[^)]*)?\)`
const JSX_T = new RegExp(String.raw`^\{\s*` + T_CALL + String.raw`\s*\}$`)
const VUE_T = new RegExp(String.raw`^\{\{\s*` + T_CALL + String.raw`\s*\}\}$`)
const BARE_T = new RegExp('^' + T_CALL + '$')
const FORMAT_MESSAGE = /^\{\s*\w+\.formatMessage\(\s*\{\s*id:\s*(['"])([^'"]+)\1[^}]*\}[^)]*\)\s*\}$/
const MESSAGE_COMPONENT = /<(FormattedMessage|Trans)\b[^>]*?\b(?:id|i18nKey)=\s*\{?\s*(['"])([^'"]+)\2/

const BUTTON_TAG = /^(button|[A-Z]\w*Button|Button)$/
const MENU_ITEM_TAG = /^([A-Z]\w*)?MenuItem$/
const TAB_TAG = /^(Tab|TabsTrigger)$/
const LINK_TAG = /^(a|Link|NavLink|RouterLink|router-link)$/
const TRIGGER_TAG = /(Dialog|Modal|Sheet|Popover|Drawer|Menu)Trigger$/
// Router navigation only: `items.push('/tmp')` is an array, not a route change.
const NAVIGATE_CALL = /(?:\bnavigate|\brouter\.push|\bhistory\.push|(?<![\w.])push)\(\s*['"`](\/[^'"`]*)['"`]/
// A call that sets (or toggles) the named state to true: `setInviteOpen(true)`, `setShowFilters(!showFilters)`, `setOpen(o => !o)`.
function openSetter(name: string): RegExp {
  return new RegExp(String.raw`\bset${name}\(\s*(?:true\b|!|\w+\s*=>\s*!)`)
}
// Any open, show or visible state; not `setOpenedAt(true)`.
const OPEN_SETTER = openSetter(String.raw`(?:Is)?(?:\w*(?:Open|Show|Visible|Expanded)|Show\w*)`)
const TEMPLATE_HOLE = '${'
const MAX_LABEL = 40
const CSS_ID = /^[A-Za-z][\w-]*$/

// Native fields, and components whose tag says they are one (TextField, MetricSelect, TermsCheckbox); other
// component libraries' fields are not chased. Input types Spotter can't fill (radio, file, date) are left out.
const FIELD_TAG = /^(input|textarea|select|[A-Z]\w*(?:Input|Field|Select|Checkbox))$/
const INPUT_ROLES: Record<string, string> = {
  text: 'textbox', email: 'textbox', search: 'textbox', tel: 'textbox', url: 'textbox', number: 'spinbutton', checkbox: 'checkbox',
}
const FIELD_ROLES = new Set(Object.values(INPUT_ROLES).concat('combobox'))
// `required`, `required={true}`, `required="required"`; not `required={false}`.
const REQUIRED = /(?:^|\s)required(?=[\s/=]|$)(?!\s*=\s*\{\s*false)/

type Navigation = { to?: string; href?: string; reveals?: boolean }

function staticPath(value: string | undefined): string | undefined {
  if (!value || !value.startsWith('/')) return undefined
  const path = value.split(/[?#]/)[0] || '/'
  return PATH.test(path) ? path : undefined
}

function linkTarget(el: JsxElement): Navigation | undefined {
  if (!LINK_TAG.test(el.tag)) return undefined
  const href = el.attrs.get('to') ?? el.attrs.get('href')
  const to = staticPath(href)
  return to ? { to, href } : undefined
}

function navigatedTo(source: string): string | undefined {
  const target = NAVIGATE_CALL.exec(source)?.[1]
  return target?.includes(TEMPLATE_HOLE) ? undefined : staticPath(target)
}

function navigationOf(el: JsxElement): Navigation {
  const link = linkTarget(el)
  if (link) return link
  const called = navigatedTo(el.source)
  if (called) return { to: called }
  return TRIGGER_TAG.test(el.tag) || OPEN_SETTER.test(el.source) ? { reveals: true } : {}
}

function roleOf(el: JsxElement, nav: Navigation): string | undefined {
  const explicit = el.attrs.get('role')
  if (explicit) return explicit
  const tag = el.tag
  if (nav.href) return 'link'
  if (BUTTON_TAG.test(tag) || TRIGGER_TAG.test(tag)) return 'button'
  if (MENU_ITEM_TAG.test(tag)) return 'menuitem'
  if (TAB_TAG.test(tag)) return 'tab'
  return undefined
}

type Attributes = { attrs: Map<string, string>; keys: Map<string, string>; source: string; end: number; selfClosing: boolean }

function readAttributes(src: string, start: number): Attributes {
  const attrs = new Map<string, string>()
  let i = start
  let depth = 0
  let quote: string | null = null
  let top = ''
  for (; i < src.length; i++) {
    const c = src[i]
    if (quote) {
      if (c === quote && src[i - 1] !== '\\') quote = null
    } else if (c === '"' || c === "'" || (c === '`' && depth > 0)) {
      quote = c
    } else if (c === '{') {
      depth++
    } else if (c === '}') {
      depth--
    } else if (c === '>' && depth === 0) {
      break
    }
    if (depth === 0 && c !== '}') top += c
  }
  const keys = new Map<string, string>()
  for (const m of top.matchAll(/(:|v-bind:)?([\w-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
    const value = m[3] ?? m[4] ?? ''
    const key = m[1] ? BARE_T.exec(value.trim())?.[2] : undefined
    if (key) keys.set(m[2], key)
    else if (!m[1]) attrs.set(m[2], value)
  }
  const inner = src.slice(start, i)
  for (const m of inner.matchAll(/([\w-]+)\s*=\s*\{\s*(["'])([^"'{}]*)\2\s*\}/g)) {
    if (!attrs.has(m[1])) attrs.set(m[1], m[3])
  }
  for (const m of inner.matchAll(new RegExp(String.raw`([\w-]+)\s*=\s*\{\s*` + T_CALL + String.raw`\s*\}`, 'g'))) {
    if (!attrs.has(m[1])) keys.set(m[1], m[3])
  }
  return { attrs, keys, source: inner, end: i, selfClosing: src[i - 1] === '/' }
}

// The text of some JSX with its tags taken out.
function stripTags(jsx: string): string {
  return inline(jsx.replace(/<[^>]*>/g, ' '))
}

function textKeyOf(inner: string): string | undefined {
  const component = MESSAGE_COMPONENT.exec(inner)
  if (component && stripTags(inner).length <= 40) return component[3]
  const bare = inner.replace(/<[^>{}]*\/>/g, ' ').replace(/<\/?[A-Za-z][^>{}]*>/g, ' ').trim()
  return (JSX_T.exec(bare) ?? VUE_T.exec(bare))?.[2] ?? FORMAT_MESSAGE.exec(bare)?.[2]
}

function innerText(src: string, from: number, tag: string): { text: string; key?: string } {
  const close = src.indexOf(`</${tag}`, from)
  if (close === -1 || close - from > 400) return { text: '' }
  const inner = src.slice(from, close)
  if (inner.includes('{') || /<(FormattedMessage|Trans)\b/.test(inner)) return { text: '', key: textKeyOf(inner) }
  return { text: stripTags(inner) }
}

function jsxElements(src: string): JsxElement[] {
  const elements: JsxElement[] = []
  const open = /<([A-Za-z][\w.-]*)(?=[\s>/])/g
  let m: RegExpExecArray | null
  while ((m = open.exec(src))) {
    const tag = m[1]
    const { attrs, keys, source, end, selfClosing } = readAttributes(src, m.index + m[0].length)
    const { text, key } = selfClosing ? { text: '' } : innerText(src, end + 1, tag)
    if (key) keys.set(TEXT_KEY, key)
    if (attrs.size > 0 || keys.size > 0 || text || FIELD_TAG.test(tag)) elements.push({ tag, attrs, text, source, keys, start: m.index, end: end + 1 })
    open.lastIndex = Math.max(open.lastIndex, m.index + m[0].length)
  }
  return elements
}

function translated(el: JsxElement, translate: Translate | undefined): JsxElement {
  if (!translate || el.keys.size === 0) return el
  const attrs = new Map(el.attrs)
  let text = el.text
  for (const [name, key] of el.keys) {
    const value = translate(key)?.trim()
    if (!value || /[{}<]/.test(value)) continue
    if (name === TEXT_KEY) text ||= value
    else if (!attrs.has(name)) attrs.set(name, value)
  }
  return { ...el, attrs, text }
}

function cssString(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')
}

// A form's submit button: type="submit", or a plain <button> with no type in a file with a <form>, which submits by default.
function isSubmit(el: JsxElement, inForm: boolean): boolean {
  const type = el.attrs.get('type')
  return type === 'submit' || (inForm && el.tag === 'button' && !type)
}

function controlOf(el: JsxElement, inForm: boolean): Control | null {
  const nav = navigationOf(el)
  const handle = handleOf(el, nav)
  if (!handle) return null
  return {
    ...handle,
    ...(nav.to ? { to: nav.to } : {}),
    ...(nav.reveals ? { reveals: true } : {}),
    ...(isSubmit(el, inForm) ? { submit: true } : {}),
  }
}

function testIdOf(el: JsxElement): { attr: string; value: string } | undefined {
  const attr = ['data-testid', 'data-test-id', 'data-cy'].find(name => el.attrs.has(name))
  return attr ? { attr, value: el.attrs.get(attr)! } : undefined
}

function fieldRole(el: JsxElement): string | undefined {
  if (!FIELD_TAG.test(el.tag)) return undefined
  if (el.tag === 'textarea') return 'textbox'
  if (/select$/i.test(el.tag)) return 'combobox'
  if (el.tag.endsWith('Checkbox')) return 'checkbox'
  return INPUT_ROLES[el.attrs.get('type') ?? 'text']
}

function plainText(jsx: string): string | undefined {
  const text = stripTags(jsx)
  return text && text.length <= MAX_LABEL && !/[{}<>]/.test(text) ? text : undefined
}

// `<label>Name <input/></label>`: the label's text around the field, leaving out a select's options.
function wrappingLabel(src: string, field: JsxElement): string | undefined {
  const open = src.lastIndexOf('<label', field.start)
  const close = src.indexOf('</label>', open)
  if (open === -1 || close < field.start) return undefined
  const fieldClose = src.indexOf(`</${field.tag}>`, field.end)
  const after = fieldClose !== -1 && fieldClose < close ? fieldClose + field.tag.length + 3 : field.end
  return plainText(src.slice(src.indexOf('>', open) + 1, field.start) + ' ' + src.slice(after, close))
}

// `<label htmlFor="threshold">Threshold</label>`: label text by the id it names.
function labelsByFor(elements: JsxElement[]): Map<string, string> {
  const byFor = new Map<string, string>()
  for (const el of elements) {
    const target = el.attrs.get('htmlFor') ?? el.attrs.get('for')
    if (el.tag === 'label' && target && el.text) byFor.set(target, el.text)
  }
  return byFor
}

// A select's options by their text, which is what a user says ("CPU").
function optionsOf(src: string, el: JsxElement): string[] {
  const close = el.tag === 'select' ? src.indexOf('</select>', el.end) : -1
  if (close === -1) return []
  return [...src.slice(el.end, close).matchAll(/<option\b[^>]*>([^<{]+)<\/option>/g)].map(m => m[1].trim()).filter(Boolean)
}

type FieldContext = { src: string; labelsByFor: Map<string, string> }

// In the order the widget reads a field's accessible name: aria-label, its <label>, the label prop a component
// renders as one, then placeholder.
function fieldLabel(el: JsxElement, context: FieldContext): string | undefined {
  return el.attrs.get('aria-label') || wrappingLabel(context.src, el) || context.labelsByFor.get(el.attrs.get('id') ?? '') ||
    el.attrs.get('label') || el.attrs.get('placeholder')
}

// A role selector on the label, unless a test id, aria-label or id names the field; with no label, the name attribute finds it.
function fieldSelector(el: JsxElement, role: string, label: string | undefined): string | undefined {
  const named = namedSelector(el)
  const name = el.attrs.get('name')
  if (named) return named.selector
  if (label) return roleSelector(role, label)
  return name ? `[name="${cssString(name)}"]` : undefined
}

function fieldOf(el: JsxElement, role: string, context: FieldContext): Control | null {
  const label = fieldLabel(el, context)
  const selector = fieldSelector(el, role, label)
  const shown = label || el.attrs.get('name') || el.attrs.get('id') || testIdOf(el)?.value
  if (!selector || !shown) return null
  const options = optionsOf(context.src, el)
  return {
    key: toCamelCase(`${shown} ${el.tag}`),
    selector,
    label: shown,
    role,
    ...(el.attrs.has('required') || REQUIRED.test(el.source) ? { required: true } : {}),
    ...(options.length ? { options } : {}),
  }
}

// A link's role selector survives a router basename and hash routing; its raw href is the last resort.
// The handles that name a control whatever its text: a test id, then aria-label, then an id that is safe in CSS.
function namedSelector(el: JsxElement): { handle: string; selector: string } | undefined {
  const testId = testIdOf(el)
  const ariaLabel = el.attrs.get('aria-label')
  const id = el.attrs.get('id')
  if (testId) return { handle: testId.value, selector: `[${testId.attr}="${cssString(testId.value)}"]` }
  if (ariaLabel) return { handle: ariaLabel, selector: `[aria-label="${cssString(ariaLabel)}"]` }
  if (id && CSS_ID.test(id)) return { handle: id, selector: `#${id}` }
  return undefined
}

// An id alone names a control only when it has a role or text the user can see.
function handleOf(el: JsxElement, nav: Navigation): Control | null {
  const role = roleOf(el, nav)
  const named = namedSelector(el)
  const text = el.text.length <= MAX_LABEL && /[A-Za-z]/.test(el.text) ? el.text : ''
  const label = el.attrs.get('aria-label') || text || testIdOf(el)?.value || el.attrs.get('id') || ''
  const base = { label, ...(role ? { role } : {}) }

  if (named && (!named.selector.startsWith('#') || role || text)) return { key: toCamelCase(named.handle), selector: named.selector, ...base }
  if (role && text) return { key: toCamelCase(`${text} ${role}`), selector: roleSelector(role, text), ...base }
  if (nav.href && nav.to) return { key: toCamelCase(`${nav.to} link`), selector: `a[href="${cssString(nav.href)}"]`, label: nav.to, role: 'link' }
  return null
}

export function extractControls(content: string, translate?: Translate): Control[] {
  const elements = jsxElements(content).map(el => translated(el, translate))
  const context = { src: content, labelsByFor: labelsByFor(elements) }
  const inForm = /<form\b/.test(content)
  const byKey = new Map<string, Control>()
  for (const el of elements) {
    const role = fieldRole(el)
    const control = role ? fieldOf(el, role, context) : controlOf(el, inForm)
    if (control && control.key && !byKey.has(control.key)) byKey.set(control.key, control)
  }
  return [...byKey.values()]
}

// One file's controls are a form when they hold fields and exactly one submit button; a file with several submits
// (a wizard, separate forms side by side) is left out rather than guessed at.
export function formOf(controls: Control[]): Form | null {
  const fields = controls.filter(c => FIELD_ROLES.has(c.role ?? '')).map(c => c.key)
  const submits = controls.filter(c => c.submit)
  return fields.length && submits.length === 1 ? { submit: submits[0].key, fields } : null
}

// `{ruleOpen && <RuleDialog/>}` or `<RuleDialog open={ruleOpen}/>` shows the component while `ruleOpen` is true, and the
// control whose handler calls `setRuleOpen(true)` opens it. Returns that control's key.
export function dialogOpener(content: string, component: string, translate?: Translate): string | undefined {
  const guard = new RegExp(String.raw`\{\s*(\w+)\s*&&\s*<${component}\b`).exec(content)
  const prop = new RegExp(String.raw`<${component}\b[^>]*?\b(?:open|isOpen|show|visible)=\{\s*(\w+)\s*\}`).exec(content)
  const state = (guard ?? prop)?.[1]
  if (!state) return undefined
  const setter = openSetter(state.charAt(0).toUpperCase() + state.slice(1))
  const opener = jsxElements(content).find(el => setter.test(el.source))
  return opener ? controlOf(translated(opener, translate), false)?.key : undefined
}

export function extractPageTitle(content: string): string | undefined {
  const metadataMatch = content.match(/title:\s*["']([^"']+)["']/)
  if (metadataMatch) return metadataMatch[1]
  const titleTagMatch = content.match(/<title>([^<]+)<\/title>/)
  if (titleTagMatch) return titleTagMatch[1]
  return undefined
}

function toCamelCase(str: string): string {
  return str
    .replace(/[^A-Za-z0-9]+(.)?/g, (_, c: string | undefined) => (c ? c.toUpperCase() : ''))
    .replace(/^(.)/, (_, c) => c.toLowerCase())
}
