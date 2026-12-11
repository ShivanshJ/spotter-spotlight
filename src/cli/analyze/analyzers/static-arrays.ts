// Extracts static controls from top-level/local `const` arrays of simple object literals
// rendered via `.map(...)`, Vue `v-for`, or Svelte `{#each ...}` in the same file.
import { PATH } from '../../../graph/ids'
import { roleSelector } from '../../../graph/selector'
import { matchesTag, type ComponentSemantics } from './semantics'

export type StaticControl = {
  key: string
  selector: string
  label: string
  role: string
  to?: string
  start?: number
}

export type StaticTranslate = (key: string) => string | undefined

export function extractStaticArrayControls(
  content: string,
  semantics: ComponentSemantics,
  translate?: StaticTranslate,
): StaticControl[] {
  const arrays = findStaticArrays(content, translate)
  if (arrays.size === 0) return []
  const out: StaticControl[] = []
  for (const [name, items] of arrays) {
    for (const { body, start } of loopBodiesFor(content, name)) {
      const target = renderTargetOf(body, semantics)
      if (!target || !bodyReferencesItemProps(body, items)) continue
      out.push(...controlsFromItems(items, target, start))
    }
  }
  return out
}

type ArrayItem = {
  label?: string
  path?: string
  props: Set<string>
}

type RenderTarget = {
  role: string
  needsPath: boolean
  usesNavCall: boolean
}

const MAX_ARRAY_CHARS = 20_000
const MAX_ARRAY_ITEMS = 50
const MAX_LABEL = 40
const ARRAY_DECL = /(?:export\s+)?const\s+([A-Za-z_$][\w$]*)(?:\s*:\s*[^=]+?)?\s*=\s*\[/g
const PROP_PAIR = /(?:^|[,{\s])(['"]?)([A-Za-z_$][\w$]*)\1\s*:\s*(?:(['"])([^'"\\]*(?:\\.[^'"\\]*)*)\3|(?:i18n\.|\$|this\.\$)?t\(\s*(['"])([^'"]+)\5(?:\s*,[^)]*)?\))/g
const OPEN_TAG = /<([A-Za-z][\w.-]*)(?=[\s>/<])/g
const NAV_CALL = /(?:\bnavigate|\brouter\.push|\bhistory\.push|(?<![\w.])push)\s*\(/
const EXPLICIT_ROLE = /\brole=['"]([a-z]+)['"]/
const LABEL_PROPS = ['label', 'title', 'name', 'text']
const PATH_PROPS = ['to', 'href', 'path', 'url']

function findStaticArrays(content: string, translate?: StaticTranslate): Map<string, ArrayItem[]> {
  const arrays = new Map<string, ArrayItem[]>()
  for (const m of content.matchAll(ARRAY_DECL)) {
    const name = m[1]
    const bracketIndex = m.index + m[0].length - 1
    const closeIndex = findBalancedEnd(content, bracketIndex, ['[', ']'])
    if (closeIndex === -1) continue
    const items = parseArrayItems(content.slice(bracketIndex + 1, closeIndex), translate)
    if (items.length > 0) arrays.set(name, items)
  }
  return arrays
}

type LoopBody = {
  body: string
  start: number
}

function loopBodiesFor(content: string, name: string): LoopBody[] {
  const bodies: LoopBody[] = []
  const mapRe = new RegExp(String.raw`\b${name}\s*\.\s*map\s*\(`, 'g')
  for (const m of content.matchAll(mapRe)) {
    const parenIndex = m.index + m[0].length - 1
    const closeIndex = findBalancedEnd(content, parenIndex, ['(', ')'])
    if (closeIndex !== -1) bodies.push({ body: content.slice(parenIndex + 1, closeIndex), start: m.index })
  }
  const vForRe = new RegExp(String.raw`<([A-Za-z][\w.-]*)\b[^>]*\bv-for\s*=\s*["'][^"']*\bin\s+${name}\b[^"']*["']`, 'g')
  for (const m of content.matchAll(vForRe)) {
    const close = content.indexOf(`</${m[1]}>`, m.index)
    if (close !== -1 && close - m.index <= 2000) bodies.push({ body: content.slice(m.index, close + m[1].length + 3), start: m.index })
  }
  const eachRe = new RegExp(String.raw`\{#each\s+${name}\b`, 'g')
  for (const m of content.matchAll(eachRe)) {
    const close = content.indexOf('{/each}', m.index)
    if (close !== -1 && close - m.index <= 2000) bodies.push({ body: content.slice(m.index, close), start: m.index })
  }
  return bodies
}

function renderTargetOf(body: string, semantics: ComponentSemantics): RenderTarget | null {
  const tags = [...body.matchAll(OPEN_TAG)].map(m => m[1])
  if (tags.some(t => matchesTag(t, semantics.links))) return { role: 'link', needsPath: true, usesNavCall: false }
  if (tags.some(t => matchesTag(t, semantics.tabs))) return { role: 'tab', needsPath: false, usesNavCall: false }
  if (tags.some(t => matchesTag(t, semantics.menuItems))) return { role: 'menuitem', needsPath: false, usesNavCall: false }
  if (tags.some(t => matchesTag(t, semantics.buttons) || matchesTag(t, semantics.triggers))) {
    return { role: body.match(EXPLICIT_ROLE)?.[1] ?? 'button', needsPath: false, usesNavCall: NAV_CALL.test(body) }
  }
  return null
}

function controlsFromItems(items: readonly ArrayItem[], target: RenderTarget, start: number): StaticControl[] {
  const controls: StaticControl[] = []
  for (const item of items) {
    const label = validLabel(item.label)
    const to = staticPathOf(item.path)
    if (!label) continue
    if (target.needsPath && !to) continue
    const includeTo = Boolean(to && (target.needsPath || target.usesNavCall))
    controls.push({
      key: toCamelCase(`${label} ${target.role}`),
      selector: roleSelector(target.role, label),
      label,
      role: target.role,
      ...(includeTo ? { to } : {}),
      start,
    })
  }
  return controls
}

function parseArrayItems(body: string, translate?: StaticTranslate): ArrayItem[] {
  const items: ArrayItem[] = []
  let i = 0
  while (i < body.length && items.length < MAX_ARRAY_ITEMS) {
    const start = body.indexOf('{', i)
    if (start === -1) break
    const end = findBalancedEnd(body, start, ['{', '}'])
    if (end === -1) break
    const item = parseObjectLiteral(body.slice(start + 1, end), translate)
    if (item) items.push(item)
    i = end + 1
  }
  return items
}

function parseObjectLiteral(raw: string, translate?: StaticTranslate): ArrayItem | null {
  const fields = new Map<string, string>()
  for (const m of raw.matchAll(PROP_PAIR)) {
    const key = m[2]
    const literal = m[4] !== undefined ? unescapeString(m[4]) : undefined
    const translated = m[6] && translate ? translate(m[6])?.trim() : undefined
    const value = literal ?? translated
    if (value && !fields.has(key)) fields.set(key, value)
  }
  const label = LABEL_PROPS.map(k => fields.get(k)).find(Boolean)
  const path = PATH_PROPS.map(k => fields.get(k)).find(Boolean)
  if (!label && !path) return null
  return { label, path, props: new Set(fields.keys()) }
}

function bodyReferencesItemProps(body: string, items: readonly ArrayItem[]): boolean {
  if (!body.includes('{')) return false
  const propNames = new Set(items.flatMap(item => [...item.props]))
  return [...propNames].some(prop => new RegExp(String.raw`\b${prop}\b`).test(body))
}

function findBalancedEnd(src: string, openIndex: number, pair: readonly [string, string]): number {
  const [openCh, closeCh] = pair
  const limit = Math.min(src.length, openIndex + MAX_ARRAY_CHARS)
  let depth = 0
  let quote: string | null = null
  for (let i = openIndex; i < limit; i++) {
    const c = src[i]
    if (quote) {
      if (c === quote && src[i - 1] !== '\\') quote = null
    } else if (c === '"' || c === "'" || c === '`') {
      quote = c
    } else if (c === openCh) {
      depth++
    } else if (c === closeCh) {
      depth--
      if (depth === 0) return i
    }
  }
  return -1
}

function unescapeString(raw: string): string {
  return raw.replace(/\\(['"\\])/g, '$1').trim()
}

function staticPathOf(value: string | undefined): string | undefined {
  if (!value || !value.startsWith('/') || value.includes('${')) return undefined
  const path = value.split(/[?#]/)[0] || '/'
  return PATH.test(path) ? path : undefined
}

function validLabel(value: string | undefined): string | undefined {
  if (!value || value.length > MAX_LABEL || !/[A-Za-z]/.test(value) || /[{}<>]/.test(value)) return undefined
  return value
}

function toCamelCase(str: string): string {
  const words = str.split(/[^A-Za-z0-9]+/).filter(Boolean).map(w => (w === w.toUpperCase() ? w.toLowerCase() : w))
  return words.map((w, n) => (n === 0 ? w.charAt(0).toLowerCase() : w.charAt(0).toUpperCase()) + w.slice(1)).join('')
}
