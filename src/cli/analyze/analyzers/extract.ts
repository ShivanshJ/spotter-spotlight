// A control is something a user can click or change on a page, with a selector the widget can find.
// Selectors are CSS (`[data-testid="x"]`, `[aria-label="x"]`, `#x`) or, for buttons whose only
// handle is their visible text, `role=button[name="Upgrade plan"]`, which the widget resolves by
// accessible role and name. `to` is the static path a control navigates to; `reveals` marks a control
// that opens more UI (a dialog, menu or panel) instead of doing the job itself, and `opens` names the
// dialog surface it opens. Fields (`textbox`, `combobox`, `spinbutton`, `checkbox`, `radio`, `switch`)
// carry what a form action needs: `required`, and a select's `options`. `submit` marks the button that
// submits its form.
import { inline } from '../../../agent/text'
import { PATH, snakeCase } from '../../../graph/ids'
import { roleSelector } from '../../../graph/selector'
import { AS_CHILD_ATTR, findDialogOpener, isModalOpenerCall, openSetter } from './modals'
import {
  defaultSemantics,
  matchFieldRole,
  matchesTag,
  type ComponentSemantics,
} from './semantics'
import { extractStaticArrayControls } from './static-arrays'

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

// An inline conditional dropdown, menu or popover rendered behind boolean open state in the same file.
export type InlinePopover = { name: string; opener: string; controlKeys: string[] }

type PositionedControl = { control: Control; start: number }

type JsxElement = {
  tag: string
  attrs: Map<string, string>
  text: string
  source: string
  keys: Map<string, string>
  start: number
  end: number
  selfClosing: boolean
}

export type Translate = (key: string) => string | undefined

const TEXT_KEY = '#text'
const T_CALL = String.raw`(?:i18n\.|\$|this\.\$)?t\(\s*(?<q>['"\x60])([^'"\x60]+)\k<q>\s*(?:,[^)]*)?\)`
const JSX_T = new RegExp(String.raw`^\{\s*` + T_CALL + String.raw`\s*\}$`)
const VUE_T = new RegExp(String.raw`^\{\{\s*` + T_CALL + String.raw`\s*\}\}$`)
const BARE_T = new RegExp('^' + T_CALL + '$')
const FORMAT_MESSAGE = /^\{\s*\w+\.formatMessage\(\s*\{\s*id:\s*(['"])([^'"]+)\1[^}]*\}[^)]*\)\s*\}$/
const MESSAGE_COMPONENT = /<(FormattedMessage|Trans)\b[^>]*?\b(?:id|i18nKey)=\s*\{?\s*(['"])([^'"]+)\2/

// Router navigation only: `items.push('/tmp')` is an array, not a route change.
const NAVIGATE_CALL = /(?:\bnavigate|\brouter\.push|\bhistory\.push|(?<![\w.])push)\(\s*['"`](\/[^'"`]*)['"`]/
const TEMPLATE_HOLE = '${'
const MAX_LABEL = 40
const MAX_TYPE_ARG_SCAN = 500
const CSS_ID = /^[A-Za-z][\w-]*$/
const V_FOR_ATTR = /\bv-for\s*=/

const INPUT_ROLES: Record<string, string> = {
  text: 'textbox',
  email: 'textbox',
  search: 'textbox',
  tel: 'textbox',
  url: 'textbox',
  date: 'textbox',
  number: 'spinbutton',
  checkbox: 'checkbox',
  radio: 'radio',
}
const FIELD_ROLES = new Set([...Object.values(INPUT_ROLES), 'combobox', 'switch'])
// `required`, `required={true}`, `required="required"`; not `required={false}`.
const REQUIRED = /(?:^|\s)required(?=[\s/=]|$)(?!\s*=\s*\{\s*false)/

type Navigation = { to?: string; href?: string; reveals?: boolean }

function staticPath(value: string | undefined): string | undefined {
  if (!value || !value.startsWith('/')) return undefined
  const path = value.split(/[?#]/)[0] || '/'
  return PATH.test(path) ? path : undefined
}

function linkTarget(el: JsxElement, semantics: ComponentSemantics): Navigation | undefined {
  if (!matchesTag(el.tag, semantics.links)) return undefined
  const href = el.attrs.get('to') ?? el.attrs.get('href')
  const to = staticPath(href)
  return to ? { to, href } : undefined
}

function navigatedTo(source: string): string | undefined {
  const target = NAVIGATE_CALL.exec(source)?.[1]
  return target?.includes(TEMPLATE_HOLE) ? undefined : staticPath(target)
}

function navigationOf(el: JsxElement, semantics: ComponentSemantics): Navigation {
  const link = linkTarget(el, semantics)
  if (link) return link
  const called = navigatedTo(el.source)
  if (called) return { to: called }
  return matchesTag(el.tag, semantics.triggers) || isModalOpenerCall(el.source) ? { reveals: true } : {}
}

function roleOf(el: JsxElement, nav: Navigation, semantics: ComponentSemantics): string | undefined {
  const explicit = el.attrs.get('role')
  if (explicit) return explicit
  if (nav.href) return 'link'
  if (matchesTag(el.tag, semantics.buttons) || matchesTag(el.tag, semantics.triggers)) return 'button'
  if (matchesTag(el.tag, semantics.menuItems)) return 'menuitem'
  if (matchesTag(el.tag, semantics.tabs)) return 'tab'
  return undefined
}

type Attributes = {
  attrs: Map<string, string>
  keys: Map<string, string>
  source: string
  attrStart: number
  end: number
  selfClosing: boolean
}

// Skips balanced TypeScript generic type arguments on JSX tags like `<Select<PlanOption> label="Plan">`.
function skipTypeArgs(src: string, start: number): number {
  if (src[start] !== '<') return start
  const limit = Math.min(src.length, start + MAX_TYPE_ARG_SCAN)
  let depth = 0
  let quote: string | null = null
  for (let i = start; i < limit; i++) {
    const c = src[i]
    if (quote) {
      if (c === quote && src[i - 1] !== '\\') quote = null
    } else if (c === '"' || c === "'" || c === '`') {
      quote = c
    } else if (c === '<') {
      depth++
    } else if (c === '>' && src[i - 1] !== '=') {
      depth--
      if (depth === 0) return i + 1 < src.length && /[\s>/]/.test(src[i + 1]) ? i + 1 : start
    }
  }
  return start
}

function readAttributes(src: string, start: number): Attributes {
  const attrStart = skipTypeArgs(src, start)
  const attrs = new Map<string, string>()
  let i = attrStart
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
  const inner = src.slice(attrStart, i)
  for (const m of inner.matchAll(/([\w-]+)\s*=\s*\{\s*(["'])([^"'{}]*)\2\s*\}/g)) {
    if (!attrs.has(m[1])) attrs.set(m[1], m[3])
  }
  for (const m of inner.matchAll(new RegExp(String.raw`([\w-]+)\s*=\s*\{\s*` + T_CALL + String.raw`\s*\}`, 'g'))) {
    if (!attrs.has(m[1])) keys.set(m[1], m[3])
  }
  return { attrs, keys, source: inner, attrStart, end: i, selfClosing: src[i - 1] === '/' }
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

function isInterestingTag(tag: string, semantics: ComponentSemantics): boolean {
  return Boolean(matchFieldRole(tag, semantics)) ||
    matchesTag(tag, semantics.dialogContainers) ||
    matchesTag(tag, semantics.triggers)
}

function jsxElements(src: string, semantics: ComponentSemantics): JsxElement[] {
  const elements: JsxElement[] = []
  const open = /<([A-Za-z][\w.-]*)(?=[\s>/<])/g
  let m: RegExpExecArray | null
  while ((m = open.exec(src))) {
    const tag = m[1]
    const { attrs, keys, source, attrStart, end, selfClosing } = readAttributes(src, m.index + m[0].length)
    const { text, key } = selfClosing ? { text: '' } : innerText(src, end + 1, tag)
    if (key) keys.set(TEXT_KEY, key)
    if (attrs.size > 0 || keys.size > 0 || text || isInterestingTag(tag, semantics)) {
      elements.push({ tag, attrs, text, source, keys, start: m.index, end: end + 1, selfClosing })
    }
    open.lastIndex = Math.max(open.lastIndex, attrStart)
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

type ControlContext = {
  inForm: boolean
  semantics: ComponentSemantics
  forcedReveals?: Set<JsxElement>
}

function controlOf(el: JsxElement, ctx: ControlContext): Control | null {
  const nav = navigationOf(el, ctx.semantics)
  const handle = handleOf(el, nav, ctx.semantics)
  if (!handle) return null
  const reveals = nav.reveals || ctx.forcedReveals?.has(el)
  return {
    ...handle,
    ...(nav.to ? { to: nav.to } : {}),
    ...(reveals ? { reveals: true } : {}),
    ...(isSubmit(el, ctx.inForm) ? { submit: true } : {}),
  }
}

function testIdOf(el: JsxElement): { attr: string; value: string } | undefined {
  const attr = ['data-testid', 'data-test-id', 'data-cy'].find(name => el.attrs.has(name))
  return attr ? { attr, value: el.attrs.get(attr)! } : undefined
}

function fieldRole(el: JsxElement, semantics: ComponentSemantics): string | undefined {
  const matched = matchFieldRole(el.tag, semantics)
  if (!matched) return undefined
  if (matched === 'input') return INPUT_ROLES[el.attrs.get('type') ?? 'text']
  return matched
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

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function closingTagIndex(src: string, tag: string, from: number): number {
  const escaped = escapeRegex(tag)
  const re = new RegExp(String.raw`<(\/?)${escaped}(?=[\s>/<])`, 'g')
  re.lastIndex = from
  let depth = 1
  let m: RegExpExecArray | null
  while ((m = re.exec(src))) {
    if (m[1] === '/') {
      depth--
      if (depth === 0) return m.index
    } else {
      const end = src.indexOf('>', m.index)
      if (end !== -1 && src[end - 1] !== '/') depth++
    }
  }
  return -1
}

type FieldContext = {
  src: string
  elements: readonly JsxElement[]
  labelsByFor: Map<string, string>
  semantics: ComponentSemantics
  consumedOptions: Set<JsxElement>
}

function collectOptionsInRange(start: number, end: number, context: FieldContext): string[] {
  const values: string[] = []
  for (const el of context.elements) {
    if (el.start < start || el.start >= end) continue
    if (!matchesTag(el.tag, context.semantics.selectOptions)) continue
    context.consumedOptions.add(el)
    if (el.text) values.push(el.text)
  }
  return values
}

function enclosingSelectRange(el: JsxElement, context: FieldContext): [number, number] | undefined {
  let range: [number, number] | undefined
  for (const parent of context.elements) {
    if (parent.start >= el.start || parent.selfClosing) continue
    if (matchFieldRole(parent.tag, context.semantics) !== 'combobox' || /Trigger$/.test(parent.tag)) continue
    const close = closingTagIndex(context.src, parent.tag, parent.end)
    if (close !== -1 && close > el.start) range = [parent.end, close]
  }
  return range
}

// A select's options by their text, supporting native <option> and custom select item tags.
function optionsOf(el: JsxElement, role: string, context: FieldContext): string[] {
  if (role !== 'combobox') return []
  const close = el.selfClosing ? -1 : closingTagIndex(context.src, el.tag, el.end)
  const direct = close !== -1 ? collectOptionsInRange(el.end, close, context) : []
  if (direct.length > 0) return direct
  const enclosing = enclosingSelectRange(el, context)
  return enclosing ? collectOptionsInRange(enclosing[0], enclosing[1], context) : []
}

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
  const options = optionsOf(el, role, context)
  return {
    key: toCamelCase(`${shown} ${el.tag}`),
    selector,
    label: shown,
    role,
    ...(el.attrs.has('required') || REQUIRED.test(el.source) ? { required: true } : {}),
    ...(options.length ? { options } : {}),
  }
}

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

// A link's role selector survives a router basename and hash routing; its raw href is the last resort.
// An id alone names a control only when it has a role or text the user can see.
function handleOf(el: JsxElement, nav: Navigation, semantics: ComponentSemantics): Control | null {
  const role = roleOf(el, nav, semantics)
  const named = namedSelector(el)
  const text = el.text.length <= MAX_LABEL && /[A-Za-z]/.test(el.text) ? el.text : ''
  const label = el.attrs.get('aria-label') || text || testIdOf(el)?.value || el.attrs.get('id') || ''
  const base = { label, ...(role ? { role } : {}) }

  if (named && (!named.selector.startsWith('#') || role || text)) return { key: toCamelCase(named.handle), selector: named.selector, ...base }
  if (role && text) return { key: toCamelCase(`${text} ${role}`), selector: roleSelector(role, text), ...base }
  if (nav.href && nav.to) return { key: toCamelCase(`${nav.to} link`), selector: `a[href="${cssString(nav.href)}"]`, label: nav.to, role: 'link' }
  return null
}

const INLINE_CONDITIONAL = /\{\s*(\w+)\s*&&\s*\(/g
const POPOVER_STATE = /^(?:show|is|open)|(?:Open|Show|Visible|Dropdown|Menu|Popover|Panel|Drawer|Modal|Sheet|Dialog)$/i

function findBalancedParen(src: string, openIndex: number): number {
  let depth = 0
  let quote: string | null = null
  let comment: '//' | '/*' | null = null
  for (let i = openIndex; i < src.length; i++) {
    const c = src[i]
    const next = src[i + 1]
    if (comment === '//') {
      if (c === '\n') comment = null
    } else if (comment === '/*') {
      if (c === '*' && next === '/') {
        comment = null
        i++
      }
    } else if (quote) {
      if (c === '\\') i++
      else if (c === quote) quote = null
    } else if (c === '/' && next === '/' && src[i - 1] !== ':') {
      comment = '//'
      i++
    } else if (c === '/' && next === '*') {
      comment = '/*'
      i++
    } else if (c === '"' || c === '`' || (c === "'" && !(i > 0 && /[A-Za-z0-9]/.test(src[i - 1])))) {
      quote = c
    } else if (c === '(') {
      depth++
    } else if (c === ')') {
      depth--
      if (depth === 0) return i
    }
  }
  return -1
}

function findEachEnd(src: string, start: number): number {
  const re = /\{(#each\b|\/each\})/g
  re.lastIndex = start
  let depth = 0
  let m: RegExpExecArray | null
  while ((m = re.exec(src))) {
    if (m[1].startsWith('#')) {
      depth++
    } else {
      depth--
      if (depth === 0) return m.index + m[0].length
    }
  }
  return -1
}

function loopRanges(src: string, elements: readonly JsxElement[]): Array<readonly [number, number]> {
  const ranges: Array<readonly [number, number]> = []
  for (const m of src.matchAll(/\.map\s*\(/g)) {
    const end = findBalancedParen(src, m.index + m[0].length - 1)
    if (end !== -1) ranges.push([m.index, end])
  }
  for (const el of elements) {
    if (!V_FOR_ATTR.test(el.source)) continue
    const close = el.selfClosing ? el.end : closingTagIndex(src, el.tag, el.end)
    ranges.push([el.start, close !== -1 ? close : el.end])
  }
  for (const m of src.matchAll(/\{#each\b/g)) {
    const end = findEachEnd(src, m.index)
    if (end !== -1) ranges.push([m.index, end])
  }
  return ranges
}

function isInLoop(pos: number, ranges: readonly (readonly [number, number])[]): boolean {
  return ranges.some(([start, end]) => pos >= start && pos < end)
}

function resolveAsChildTriggers(
  src: string,
  elements: readonly JsxElement[],
  semantics: ComponentSemantics,
): { skipped: Set<JsxElement>; forcedReveals: Set<JsxElement> } {
  const skipped = new Set<JsxElement>()
  const forcedReveals = new Set<JsxElement>()
  for (const el of elements) {
    if (el.selfClosing || !matchesTag(el.tag, semantics.triggers) || !AS_CHILD_ATTR.test(el.source)) continue
    const close = closingTagIndex(src, el.tag, el.end)
    if (close === -1) continue
    const child = elements.find(inner => inner.start >= el.end && inner.start < close)
    if (!child) continue
    skipped.add(el)
    forcedReveals.add(child)
  }
  return { skipped, forcedReveals }
}

function isUniqueHandleSelector(selector: string): boolean {
  return selector.startsWith('#') || selector.startsWith('[data-')
}

function dropAmbiguousDuplicates(candidates: readonly PositionedControl[]): PositionedControl[] {
  const roleLabelCounts = new Map<string, number>()
  const selectorCounts = new Map<string, number>()
  for (const { control: c } of candidates) {
    if (c.role && c.label) {
      const k = `${c.role}\0${c.label}`
      roleLabelCounts.set(k, (roleLabelCounts.get(k) ?? 0) + 1)
    }
    selectorCounts.set(c.selector, (selectorCounts.get(c.selector) ?? 0) + 1)
  }
  const byKey = new Map<string, PositionedControl>()
  for (const item of candidates) {
    const c = item.control
    const duplicateRoleLabel = Boolean(c.role && c.label && (roleLabelCounts.get(`${c.role}\0${c.label}`) ?? 0) > 1)
    const ambiguousRole = duplicateRoleLabel && c.selector.startsWith('role=')
    const ambiguousAria = duplicateRoleLabel && c.selector.startsWith('[aria-label=') && (selectorCounts.get(c.selector) ?? 0) > 1
    if (ambiguousRole || ambiguousAria) continue
    if (c.key && !byKey.has(c.key)) byKey.set(c.key, item)
  }
  return [...byKey.values()]
}

function extractPositionedControls(
  content: string,
  translate?: Translate,
  semantics: ComponentSemantics = defaultSemantics(),
): PositionedControl[] {
  const elements = jsxElements(content, semantics).map(el => translated(el, translate))
  const consumedOptions = new Set<JsxElement>()
  const fieldCtx: FieldContext = { src: content, elements, labelsByFor: labelsByFor(elements), semantics, consumedOptions }
  const { skipped, forcedReveals } = resolveAsChildTriggers(content, elements, semantics)
  const controlCtx: ControlContext = { inForm: /<form\b/.test(content), semantics, forcedReveals }
  const loops = loopRanges(content, elements)
  const candidates: PositionedControl[] = []

  for (const el of elements) {
    if (skipped.has(el) || consumedOptions.has(el)) continue
    const role = fieldRole(el, semantics)
    const control = role ? fieldOf(el, role, fieldCtx) : controlOf(el, controlCtx)
    if (!control) continue
    if (isInLoop(el.start, loops) && !isUniqueHandleSelector(control.selector)) continue
    candidates.push({ control, start: el.start })
  }

  for (const { start, ...control } of extractStaticArrayControls(content, semantics, translate)) {
    candidates.push({ control, start: start ?? -1 })
  }
  return dropAmbiguousDuplicates(candidates)
}

export function extractControls(
  content: string,
  translate?: Translate,
  semantics: ComponentSemantics = defaultSemantics(),
): Control[] {
  return extractPositionedControls(content, translate, semantics).map(p => p.control)
}

function popoverName(state: string): string {
  const stripped = state.replace(/^(?:show|is)(?=[A-Z_])/, '').replace(/(?:Open|Visible)$/, '')
  return snakeCase(stripped) || snakeCase(state) || 'popover'
}

// Finds inline `{showMenu && (...)}` blocks toggled by an opener control in the same file,
// grouping the controls rendered inside each block so they can form an opened surface.
export function extractInlinePopovers(
  content: string,
  translate?: Translate,
  semantics: ComponentSemantics = defaultSemantics(),
): InlinePopover[] {
  const elements = jsxElements(content, semantics)
  const positioned = extractPositionedControls(content, translate, semantics)
  const knownKeys = new Set(positioned.map(p => p.control.key))
  const popovers: InlinePopover[] = []
  const seenOpeners = new Set<string>()
  const claimedKeys = new Set<string>()

  for (const m of content.matchAll(INLINE_CONDITIONAL)) {
    const state = m[1]
    if (!POPOVER_STATE.test(state)) continue
    const openParenIndex = m.index + m[0].length - 1
    const closeParenIndex = findBalancedParen(content, openParenIndex)
    if (closeParenIndex === -1) continue
    const blockStart = m.index
    const blockEnd = closeParenIndex
    const setter = openSetter(state.charAt(0).toUpperCase() + state.slice(1))
    const openerEl = elements.find(el => (el.start < blockStart || el.start > blockEnd) && setter.test(el.source))
    if (!openerEl) continue
    const openerKey = controlOf(translated(openerEl, translate), { inForm: false, semantics })?.key
    if (!openerKey || !knownKeys.has(openerKey) || seenOpeners.has(openerKey)) continue
    const controlKeys = positioned
      .filter(p => p.start > openParenIndex && p.start < closeParenIndex && p.control.key !== openerKey && !claimedKeys.has(p.control.key))
      .map(p => p.control.key)
    if (controlKeys.length === 0) continue
    seenOpeners.add(openerKey)
    for (const key of controlKeys) claimedKeys.add(key)
    popovers.push({ name: popoverName(state), opener: openerKey, controlKeys })
  }
  return popovers
}

// One file's controls are a form when they hold fields and exactly one submit button; a file with several submits
// (a wizard, separate forms side by side) is left out rather than guessed at.
export function formOf(controls: Control[]): Form | null {
  const fields = controls.filter(c => FIELD_ROLES.has(c.role ?? '')).map(c => c.key)
  const submits = controls.filter(c => c.submit)
  return fields.length && submits.length === 1 ? { submit: submits[0].key, fields } : null
}

// Finds the control that opens `<component />` via boolean open state, store/URL modal state,
// or a compound-component trigger (`<Dialog><DialogTrigger>...<component /></Dialog>`).
export function dialogOpener(content: string, component: string, translate?: Translate): string | undefined {
  const semantics = defaultSemantics()
  const elements = jsxElements(content, semantics)
  const opener = findDialogOpener({ content, elements, component, semantics })
  return opener ? controlOf(translated(opener, translate), { inForm: false, semantics })?.key : undefined
}

export function extractPageTitle(content: string): string | undefined {
  const metadataMatch = content.match(/title:\s*["']([^"']+)["']/)
  if (metadataMatch) return metadataMatch[1]
  const titleTagMatch = content.match(/<title>([^<]+)<\/title>/)
  if (titleTagMatch) return titleTagMatch[1]
  return undefined
}

// An all-caps word ("CONNECT") is lowercased first, or the camelCase would be split letter by letter when it is made snake_case.
function toCamelCase(str: string): string {
  const words = str.split(/[^A-Za-z0-9]+/).filter(Boolean).map(w => (w === w.toUpperCase() ? w.toLowerCase() : w))
  return words.map((w, n) => (n === 0 ? w.charAt(0).toLowerCase() : w.charAt(0).toUpperCase()) + w.slice(1)).join('')
}
