import fs from 'fs'
import path from 'path'

export type Question = {
  query: string
  expect?: string
  action?: string
  url?: string
  prefilled?: boolean
}

const DECLINE = /^(none|unhandled|n\/a|-)$/i
export const PREFILLED = 'prefilled'

export function isDecline(value: string | undefined): boolean {
  return !!value && DECLINE.test(value)
}

export function parseCsv(text: string): string[][] {
  const rows: string[][] = []
  let row: string[] = []
  let field = ''
  let quoted = false
  const src = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text
  for (let i = 0; i < src.length; i++) {
    const c = src[i]
    if (quoted) {
      if (c === '"' && src[i + 1] === '"') { field += '"'; i++ }
      else if (c === '"') quoted = false
      else field += c
    } else if (c === '"' && field === '') {
      quoted = true
    } else if (c === ',') {
      row.push(field); field = ''
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && src[i + 1] === '\n') i++
      row.push(field); field = ''
      if (row.some(f => f.trim())) rows.push(row)
      row = []
    } else {
      field += c
    }
  }
  row.push(field)
  if (row.some(f => f.trim())) rows.push(row)
  return rows
}

export function csvField(value: string | undefined): string {
  const v = value ?? ''
  return /[",\n\r]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v
}

function clean(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const v = value.trim()
  return v ? v : undefined
}

function toQuestion(record: Record<string, unknown>): Question | null {
  const query = clean(record.query) ?? clean(record.question)
  if (!query) return null
  const expect = clean(record.expect) ?? clean(record.expected)
  const action = clean(record.action)
  const url = clean(record.url) ?? clean(record.from)
  const prefilled = clean(record.review)?.toLowerCase() === PREFILLED
  return { query, ...(expect ? { expect } : {}), ...(action ? { action } : {}), ...(url ? { url } : {}), ...(prefilled ? { prefilled } : {}) }
}

export function parseQuestions(text: string, file: string): Question[] {
  const ext = path.extname(file).toLowerCase()
  let records: Record<string, unknown>[]
  if (ext === '.csv') {
    const [header, ...rows] = parseCsv(text)
    if (!header) return []
    const columns = header.map(h => h.trim().toLowerCase())
    if (!columns.includes('query') && !columns.includes('question')) {
      throw new Error(`${file}: the first row must be a header with a "query" column (and optionally expect, action, url)`)
    }
    records = rows.map(r => Object.fromEntries(columns.map((c, i) => [c, r[i] ?? ''])))
  } else if (ext === '.json') {
    const parsed = JSON.parse(text) as unknown
    records = Array.isArray(parsed) ? parsed as Record<string, unknown>[] : []
  } else {
    records = text.split('\n').filter(l => l.trim()).flatMap(l => {
      try { return [JSON.parse(l) as Record<string, unknown>] } catch { return [] }
    })
  }
  return records.map(toQuestion).filter((q): q is Question => q !== null)
}

export function readQuestionsFile(file: string): Question[] {
  if (!fs.existsSync(file)) throw new Error(`${file} not found`)
  const questions = parseQuestions(fs.readFileSync(file, 'utf-8'), file)
  if (questions.length === 0) throw new Error(`${file} has no questions. Each row needs a "query".`)
  return questions
}
