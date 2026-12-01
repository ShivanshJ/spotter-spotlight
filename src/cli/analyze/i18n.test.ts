import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { loadTranslations, namespacesIn, translatorFor } from './i18n'

let root: string

function write(file: string, content: unknown): void {
  const full = path.join(root, file)
  fs.mkdirSync(path.dirname(full), { recursive: true })
  fs.writeFileSync(full, typeof content === 'string' ? content : JSON.stringify(content))
}

beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'spotter-i18n-')) })
afterEach(() => fs.rmSync(root, { recursive: true, force: true }))

describe('loadTranslations', () => {
  it('reads i18next namespace folders and prefers English', () => {
    write('public/locales/en/billing.json', { changePlan: 'Change plan', nested: { cancel: 'Cancel plan' } })
    write('public/locales/en/common.json', { save: 'Save' })
    write('public/locales/fr/billing.json', { changePlan: 'Changer de forfait' })
    write('node_modules/pkg/locales/en.json', { save: 'Wrong' })
    const t = loadTranslations(root)!
    expect(t.locale).toBe('en')
    expect(t.count).toBe(3)
    expect(t.lookup('billing:changePlan')).toBe('Change plan')
    expect(t.lookup('nested.cancel', ['billing'])).toBe('Cancel plan')
    expect(t.lookup('save')).toBe('Save')
    expect(t.lookup('changePlan')).toBe('Change plan')
  })

  it('reads one file per locale, with next-intl namespaces and a requested locale', () => {
    write('messages/en.json', { Billing: { changePlan: 'Change plan' } })
    write('messages/de.json', { Billing: { changePlan: 'Tarif ändern' } })
    expect(loadTranslations(root)!.lookup('changePlan', ['Billing'])).toBe('Change plan')
    expect(loadTranslations(root, 'de')!.lookup('Billing.changePlan')).toBe('Tarif ändern')
    expect(loadTranslations(root, 'ja')).toBeNull()
  })

  it('skips strings with placeholders and ignores folders that are not locales', () => {
    write('src/i18n/en-US.json', { hello: 'Hello {{name}}', ok: 'OK' })
    write('src/i18n/lib/helpers.json', { x: 'not a locale' })
    const t = loadTranslations(root)!
    expect(t.locale).toBe('en-us')
    expect(t.lookup('hello')).toBeUndefined()
    expect(t.lookup('ok')).toBe('OK')
    expect(t.lookup('x')).toBeUndefined()
  })

  it('returns null when the app has no translation files', () => {
    write('src/data/en.json', { a: 'b' })
    expect(loadTranslations(root)).toBeNull()
  })
})

describe('namespacesIn', () => {
  it('reads namespaces and key prefixes from hooks', () => {
    const src = `const { t } = useTranslation(['billing', 'common'], { keyPrefix: 'page' }); const t2 = useTranslations('Nav')`
    expect(namespacesIn(src)).toEqual({ namespaces: ['billing', 'common', 'Nav'], prefixes: ['page'] })
  })

  it('binds a file\'s namespaces into its translator', () => {
    write('locales/en/billing.json', { page: { title: 'Billing' } })
    const translate = translatorFor(loadTranslations(root), `useTranslation('billing', { keyPrefix: 'page' })`)!
    expect(translate('title')).toBe('Billing')
  })
})
