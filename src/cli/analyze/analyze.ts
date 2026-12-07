import path from 'path'
import { detectAnalyzer } from './analyzers/registry'
import { extractRoutes, type RouteFileSpec } from './analyzers/route-config'
import { enrichApis, enrichRoutes, enrichSurface, type EnrichOptions, type SurfaceNotes } from './enrich'
import { inspectApp, SourceReader, surfaceSelectorsOn, type AppScan, type InspectedRoute, type SurfaceScan } from './page-inspect'
import { loadTranslations, type Translations } from './i18n'
import { nameVerdict, ruleVerdict } from './navigable'
import { isSharedSurface, SHELL_ID, writeGraph, type PageDraft, type WriteResult } from './config-writer'
import { isGenerated } from './elements'
import { writeMapPreview } from './preview'
import { listWithMore, plural, relativeTo } from '../util'
import { displayPath } from '../command'
import { DEFAULT_MODEL, type LLMConfig } from '../../llm/client'
import type { DiscoveredRoute } from './analyzers/types'
import type { Graph } from '../../graph/schema'

export type AnalyzeOptions = {
  rootDir: string
  outputPath: string
  llmConfig: LLMConfig | null
  routeFiles?: RouteFileSpec[]
  exclude?: string[]
  dryRun?: boolean
  json?: boolean
  locale?: string
  openapi?: string
  preview?: boolean
  client?: EnrichOptions['client']
}

type Discovery = { framework: string | null; routes: DiscoveredRoute[] }

const NO_FRAMEWORK = 'Supported: Next.js, React Router, Vue Router.\n' +
  'Run this from your frontend package, or pass the files that define your routes: --routes <file>'

function isExcluded(routePath: string, exclude: string[]): boolean {
  return exclude.some(prefix => {
    const p = prefix.replace(/\/+$/, '') || '/'
    return routePath === p || routePath.startsWith(p === '/' ? '/' : p + '/')
  })
}

// A surface (the shell, a shared side nav) already offers its controls on every page it covers, so a page's copy is dropped.
export function withoutSurfaceControls(pages: InspectedRoute[], surfaces: SurfaceScan[]): InspectedRoute[] {
  if (surfaces.length === 0) return pages
  return pages.map(p => {
    const offered = surfaceSelectorsOn(p.path, surfaces)
    return { ...p, controls: p.controls.filter(c => !offered.has(c.selector)) }
  })
}

// The surfaces on pages; a dialog is shown only through its opener.
function surfacesOf(scan: AppScan): SurfaceScan[] {
  return [...(scan.shell ? [scan.shell] : []), ...scan.shared.filter(s => s.on)]
}

// The surfaces made from components a few pages share, as the summary names them: ", 3 in 1 shared surface (left_nav)".
function sharedSurfacesNote(graph: Graph): string {
  const shared = graph.surfaces.filter(isSharedSurface)
  if (shared.length === 0) return ''
  const controls = shared.reduce((n, s) => n + s.elements.length, 0)
  return `, ${controls} in ${plural(shared.length, 'shared surface')} (${listWithMore(shared.map(s => s.id), 3)})`
}

function hiddenReason(route: InspectedRoute): string | undefined {
  return (ruleVerdict(route) ?? nameVerdict(route.path))?.hiddenReason
}

class AnalyzeRun {
  private readonly reader = new SourceReader()

  constructor(private readonly options: AnalyzeOptions) {}

  async run(): Promise<InspectedRoute[]> {
    const { framework, routes } = this.excludeRoutes(await this.discover())
    const translations = this.readTranslations()
    const scan = inspectApp(routes, this.options.rootDir, { reader: this.reader, translations, openapi: this.options.openapi })
    const pages = withoutSurfaceControls(scan.pages, surfacesOf(scan))
    if (this.options.dryRun) {
      this.printDryRun(framework, { ...scan, pages }, translations)
      return pages
    }
    const result = await this.enrichAndWrite({ ...scan, pages })
    this.printSummary(result)
    if (this.options.preview) {
      const previewFile = await writeMapPreview(result.graph, this.options.outputPath)
      this.log(`✓ Preview written to ${displayPath(previewFile)}`)
    }
    return pages
  }

  private log(message: string): void {
    if (!this.options.json) console.log(message)
  }

  private rel(file: string): string {
    return relativeTo(this.options.rootDir, file)
  }

  private async discover(): Promise<Discovery> {
    const { rootDir, routeFiles } = this.options
    const analyzer = detectAnalyzer(rootDir)
    if (analyzer) this.log(`✓ Detected: ${analyzer.name}`)
    if (routeFiles?.length) {
      return { framework: analyzer?.name ?? null, routes: extractRoutes(routeFiles.map(s => ({ ...s, explicit: true })), rootDir) }
    }
    if (!analyzer) throw new Error(`No supported framework detected in ${rootDir}.\n${NO_FRAMEWORK}`)
    return { framework: analyzer.name, routes: await analyzer.analyze(rootDir) }
  }

  private excludeRoutes({ framework, routes }: Discovery): Discovery {
    const kept = routes.filter(r => !isExcluded(r.path, this.options.exclude ?? []))
    const sources = [...new Set(kept.flatMap(r => (r.sourceFile ? [this.rel(r.sourceFile)] : [])))]
    const excluded = routes.length - kept.length
    this.log(`✓ Found ${plural(kept.length, 'route')}` +
      (sources.length ? ` in ${listWithMore(sources, 3)}` : '') +
      (excluded ? ` (${excluded} excluded)` : ''))
    if (kept.length === 0) {
      this.log('\nNo routes found. If your routes live somewhere unusual, name the file(s):\n' +
        '  spotter-sdk analyze --routes src/router.tsx --routes src/admin/routes.tsx@/admin')
    }
    return { framework, routes: kept }
  }

  private readTranslations(): Translations | null {
    const { locale, rootDir } = this.options
    if (locale === 'none') return null
    const translations = loadTranslations(rootDir, locale)
    if (translations) {
      const dirs = [...new Set(translations.files.map(f => this.rel(path.dirname(f))))]
      this.log(`✓ Read ${plural(translations.count, 'translated string')} (${translations.locale}) from ${listWithMore(dirs, 2)}`)
    } else if (locale) {
      this.log(`! No "${locale}" translation files found; button labels from t('...') calls are skipped`)
    }
    return translations
  }

  private printDryRun(framework: string | null, scan: AppScan, translations: Translations | null): void {
    const { pages, shell, shared, apis } = scan
    if (this.options.json) {
      console.log(JSON.stringify({
        framework,
        locale: translations?.locale ?? null,
        routes: pages.map(r => ({
          path: r.path,
          sourceFile: r.sourceFile ? this.rel(r.sourceFile) : undefined,
          componentFile: this.rel(r.componentFile),
          files: r.files.map(f => this.rel(f)),
          hidden: hiddenReason(r),
          controls: r.controls,
        })),
        shell: shell ? { pages: shell.pages, controls: shell.controls } : null,
        shared: shared.map(s => ({ main: this.rel(s.main), pages: s.pages, controls: s.controls })),
        apis: apis.map(a => ({
          method: a.method,
          url: a.url,
          pathParams: a.pathParams,
          queryParams: a.queryParams,
          bodyParams: a.bodyParams,
          pages: a.pages,
          sourceFile: this.rel(a.sourceFile),
        })),
      }, null, 2))
      return
    }
    for (const r of pages) {
      const hidden = hiddenReason(r)
      console.log(`  ${r.path.padEnd(32)} ${this.rel(r.componentFile)}${hidden ? `   [hidden: ${hidden}]` : ''}`)
    }
    if (apis.length > 0) {
      console.log(`\nAPI endpoints (${apis.length}):`)
      for (const a of apis) console.log(`  ${a.method.padEnd(7)} ${a.url.padEnd(36)} ${this.rel(a.sourceFile)}`)
    }
    console.log('\n(dry run: nothing written)')
  }

  private async enrichAndWrite(scan: AppScan): Promise<WriteResult> {
    const { llmConfig, rootDir, client, outputPath } = this.options
    const { pages, shell, shared, apis } = scan
    if (llmConfig && pages.length) this.log(`  Reading pages with ${llmConfig.model ?? DEFAULT_MODEL}...`)
    const { insights, failures, accessDenied } = await enrichRoutes(pages, llmConfig, { rootDir, reader: this.reader, client })
    if (failures.length) {
      this.log(`! The model failed on ${plural(failures.length, 'page')}: ${failures[0].error}`)
      this.log('  Those pages got placeholder descriptions. Check your key, SPOTTER_LLM_BASE_URL and SPOTTER_LLM_MODEL, then re-run.')
    }
    const drafts: PageDraft[] = pages.map(r => ({ ...r, ...insights.get(r.path)! }))
    const surfaceConfig = accessDenied ? null : llmConfig
    const [apiResult, shellNotes, ...sharedNotes] = await Promise.all([
      enrichApis(apis, surfaceConfig, { rootDir, reader: this.reader, client }),
      shell && this.enrichSurface(shell, { name: 'the app shell', llmConfig: surfaceConfig }),
      ...shared.map(s => this.enrichSurface(s, { name: this.rel(s.main), llmConfig: surfaceConfig })),
    ])
    if (apiResult.error) this.log(`! The model failed on API actions: ${apiResult.error}`)
    const shellDraft = shell && { ...shell, ...shellNotes! }
    const sharedDrafts = shared.map((s, n) => ({ ...s, ...sharedNotes[n]! }))
    return writeGraph(drafts, { outputPath, rootDir, shell: shellDraft, shared: sharedDrafts, apiActions: apiResult.actions })
  }

  // `name` says which surface failed, in the warning.
  private async enrichSurface(surface: SurfaceScan, call: { name: string; llmConfig: LLMConfig | null }): Promise<SurfaceNotes> {
    const { rootDir, client } = this.options
    const { notes, error } = await enrichSurface(surface, call.llmConfig, { rootDir, reader: this.reader, client })
    if (error) this.log(`! The model failed on ${call.name}: ${error}`)
    return notes
  }

  private printSummary({ graph, newActions }: WriteResult): void {
    const hidden = graph.pages.filter(p => p.hidden === true)
    this.log(`✓ ${plural(graph.pages.length - hidden.length, 'page')}, ${hidden.length} hidden`)
    if (hidden.length) {
      const width = Math.min(32, Math.max(...hidden.map(p => p.path.length)))
      for (const p of hidden) this.log(`    ${p.path.padEnd(width)}  ${p.hiddenReason ?? ''}`)
    }
    const onPages = graph.pages.reduce((n, p) => n + (p.elements?.length ?? 0), 0)
    const inShell = graph.surfaces.find(s => s.id === SHELL_ID)?.elements.length ?? 0
    this.log(`✓ ${plural(onPages, 'control')} on pages, ${inShell} shared (app shell)${sharedSurfacesNote(graph)}`)
    const apis = graph.actions.filter(a => a.run === 'request').length
    const clicks = graph.actions.filter(a => a.run === 'click').length
    const forms = graph.actions.filter(a => a.run === 'form').length
    this.log(`✓ ${plural(apis, 'API action')}, ${plural(clicks, 'click action')}, ${plural(forms, 'form action')} (${newActions} new)`)
    if (hidden.length) this.log('  Hidden pages stay in the config with "hidden": true. Set it to false to show one.')
    const rulesOnly = !this.options.llmConfig
    this.log(`✓ Written to ${displayPath(this.options.outputPath)}${rulesOnly ? ' (rules only)' : ''}`)
    if (rulesOnly && graph.pages.some(isGenerated)) {
      this.log('  Descriptions are placeholders. Add an LLM key and re-run to fill them in.')
    }
  }
}

export function analyze(options: AnalyzeOptions): Promise<InspectedRoute[]> {
  return new AnalyzeRun(options).run()
}
