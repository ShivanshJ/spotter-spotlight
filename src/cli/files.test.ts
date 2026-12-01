import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { ancestorsToRepoRoot, appendLines, findRepoRoot, hasDependency, readJson, readText, walkFiles } from './files'
import { listWithMore } from './util'

let root: string

function write(file: string, content = ''): void {
  const full = path.join(root, file)
  fs.mkdirSync(path.dirname(full), { recursive: true })
  fs.writeFileSync(full, content)
}

beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'spotter-files-')) })
afterEach(() => fs.rmSync(root, { recursive: true, force: true }))

describe('walkFiles', () => {
  it('skips dependency, build and hidden folders, and respects depth and limits', () => {
    write('a.ts'); write('src/b.ts'); write('src/deep/c.ts')
    write('node_modules/x.ts'); write('dist/y.ts'); write('.cache/z.ts')
    const rel = (files: string[]) => files.map(f => path.relative(root, f))
    expect(rel(walkFiles(root))).toEqual(['a.ts', 'src/b.ts', 'src/deep/c.ts'])
    expect(rel(walkFiles(root, { maxDepth: 1 }))).toEqual(['a.ts', 'src/b.ts'])
    expect(rel(walkFiles(root, { limit: 2 }))).toEqual(['a.ts', 'src/b.ts'])
    expect(rel(walkFiles(root, { skipDirs: new Set(), include: f => f.includes('dist') }))).toEqual(['dist/y.ts'])
  })
})

describe('reading', () => {
  it('returns empty values instead of throwing', () => {
    expect(readText(path.join(root, 'missing'))).toBe('')
    write('big.txt', 'x'.repeat(10))
    expect(readText(path.join(root, 'big.txt'), 5)).toBe('')
    write('bad.json', '{')
    expect(readJson(path.join(root, 'bad.json'))).toBeUndefined()
  })

  it('checks dependencies and devDependencies', () => {
    write('package.json', JSON.stringify({ dependencies: { next: '1' }, devDependencies: { vitest: '1' } }))
    expect(hasDependency(root, 'next')).toBe(true)
    expect(hasDependency(root, 'react-router', 'vitest')).toBe(true)
    expect(hasDependency(root, 'vue-router')).toBe(false)
    expect(hasDependency(path.join(root, 'nope'), 'next')).toBe(false)
  })
})

describe('repo root', () => {
  it('walks up to the nearest .git folder', () => {
    fs.mkdirSync(path.join(root, '.git'))
    const app = path.join(root, 'apps', 'web')
    fs.mkdirSync(app, { recursive: true })
    expect(findRepoRoot(app)).toBe(root)
    expect(ancestorsToRepoRoot(app)).toEqual([app, path.join(root, 'apps'), root])
  })
})

describe('appendLines', () => {
  it('adds a newline before appending when the file lacks one', () => {
    const file = path.join(root, '.gitignore')
    appendLines(file, ['a'])
    fs.appendFileSync(file, 'b')
    appendLines(file, ['c', 'd'])
    expect(fs.readFileSync(file, 'utf-8')).toBe('a\nb\nc\nd\n')
  })
})

describe('listWithMore', () => {
  it('names the first few and counts the rest', () => {
    expect(listWithMore(['a', 'b'], 3)).toBe('a, b')
    expect(listWithMore(['a', 'b', 'c', 'd', 'e'], 2)).toBe('a, b and 3 more')
  })
})
