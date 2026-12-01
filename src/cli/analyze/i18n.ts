// Reads translation files so `{t('billing.changePlan')}` resolves to "Change plan". Layouts, under
// a folder named locales, lang, i18n, translations, messages, intl or l10n:
//   one file per locale     locales/en.json, messages/en-US.json (next-intl, vue-i18n)
//   one folder per locale   public/locales/en/billing.json (i18next namespaces)
import path from 'path'
import { readJson, walkFiles } from '../files'

export type Translations = {
  locale: string
  files: string[]
  count: number
  lookup(key: string, namespaces?: string[], prefixes?: string[]): string | undefined
}

const LOCALE_DIR = /^(locales?|lang|langs|languages|i18n|translations?|messages|intl|l10n)$/i
const LOCALE_TAG = /^[a-z]{2}([-_]([A-Za-z]{2}|[A-Za-z]{4}|\d{3}))?$/
const DEFAULT_NAMESPACES = ['translation', 'common', 'default', 'app', 'messages', 'global']
const MAX_DEPTH = 7
const MAX_FILES = 400

type LocaleFile = { file: string; locale: string; namespace: string }

function normalizeTag(tag: string): string {
  return tag.replace('_', '-').toLowerCase()
}

function localeFileOf(rootDir: string, file: string): LocaleFile | null {
  const dirs = path.relative(rootDir, file).split(path.sep).slice(0, -1)
  const localeDirAt = dirs.findIndex(dir => LOCALE_DIR.test(dir))
  if (localeDirAt < 0) return null
  const stem = path.basename(file, '.json')
  const parent = dirs[dirs.length - 1]
  if (dirs.length - 1 > localeDirAt && LOCALE_TAG.test(parent)) return { file, locale: normalizeTag(parent), namespace: stem }
  if (LOCALE_TAG.test(stem)) return { file, locale: normalizeTag(stem), namespace: '' }
  return null
}

function findLocaleFiles(rootDir: string): LocaleFile[] {
  return walkFiles(rootDir, { maxDepth: MAX_DEPTH, include: file => file.endsWith('.json') && !!localeFileOf(rootDir, file), limit: MAX_FILES })
    .map(file => localeFileOf(rootDir, file)!)
}

function flatten(value: unknown, prefix: string, out: Map<string, string>): void {
  if (typeof value === 'string') {
    if (prefix) out.set(prefix, value)
    return
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) flatten(v, prefix ? `${prefix}.${k}` : k, out)
}

function pickLocale(found: LocaleFile[], requested?: string): string | null {
  const locales = [...new Set(found.map(f => f.locale))]
  if (locales.length === 0) return null
  if (requested) return locales.find(l => l === normalizeTag(requested)) ?? null
  const counts = new Map(locales.map(l => [l, found.filter(f => f.locale === l).length]))
  return locales.find(l => l === 'en')
    ?? locales.filter(l => l.startsWith('en-')).sort((a, b) => (a === 'en-us' ? -1 : b === 'en-us' ? 1 : 0))[0]
    ?? locales.sort((a, b) => counts.get(b)! - counts.get(a)!)[0]
}

function usable(text: string | undefined): string | undefined {
  if (!text) return undefined
  const t = text.trim()
  return t && !/\{|<|%[sd]/.test(t) ? t : undefined
}

export function loadTranslations(rootDir: string, requested?: string): Translations | null {
  const found = findLocaleFiles(rootDir)
  const locale = pickLocale(found, requested)
  if (!locale) return null

  const byNamespace = new Map<string, Map<string, string>>()
  const files: string[] = []
  for (const f of found.filter(x => x.locale === locale)) {
    const json = readJson(f.file)
    if (json === undefined) continue
    const map = byNamespace.get(f.namespace) ?? new Map<string, string>()
    flatten(json, '', map)
    byNamespace.set(f.namespace, map)
    files.push(f.file)
  }
  const count = [...byNamespace.values()].reduce((n, m) => n + m.size, 0)
  if (count === 0) return null

  const inNamespace = (ns: string, key: string) => byNamespace.get(ns)?.get(key)
  const lookupOne = (key: string, namespaces: string[]): string | undefined => {
    const colon = key.indexOf(':')
    if (colon > 0) return inNamespace(key.slice(0, colon), key.slice(colon + 1))
    const direct = inNamespace('', key)
    if (direct !== undefined) return direct
    for (const ns of [...namespaces, ...DEFAULT_NAMESPACES]) {
      const hit = inNamespace(ns, key) ?? inNamespace('', `${ns}.${key}`)
      if (hit !== undefined) return hit
    }
    const anywhere = [...byNamespace.values()].map(m => m.get(key)).filter((v): v is string => v !== undefined)
    return anywhere.length === 1 ? anywhere[0] : undefined
  }

  return {
    locale,
    files,
    count,
    lookup(key, namespaces = [], prefixes = []) {
      for (const prefix of prefixes) {
        const hit = usable(lookupOne(`${prefix}.${key}`, namespaces))
        if (hit) return hit
      }
      return usable(lookupOne(key, namespaces))
    },
  }
}

export function namespacesIn(content: string): { namespaces: string[]; prefixes: string[] } {
  const namespaces = new Set<string>()
  const hooks = /\b(?:useTranslation|withTranslation|useTranslations|getTranslations|getFixedT)\(\s*(\[[^\]]*\]|['"][^'"]+['"]|\{[^}]*namespace:\s*['"][^'"]+['"][^}]*\})/g
  for (const m of content.matchAll(hooks)) {
    for (const s of m[1].matchAll(/['"]([^'"]+)['"]/g)) if (!/^(namespace|locale)$/.test(s[1])) namespaces.add(s[1])
  }
  const prefixes = [...content.matchAll(/keyPrefix:\s*['"]([^'"]+)['"]/g)].map(m => m[1])
  return { namespaces: [...namespaces], prefixes }
}

export function translatorFor(translations: Translations | null, content: string): ((key: string) => string | undefined) | undefined {
  if (!translations) return undefined
  const { namespaces, prefixes } = namespacesIn(content)
  return key => translations.lookup(key, namespaces, prefixes)
}
