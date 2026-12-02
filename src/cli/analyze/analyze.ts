import path from 'path'
import { detectAnalyzer } from './analyzers/registry'
import { extractRoutes, type RouteFileSpec } from './analyzers/route-config'
import { enrichRoutes, isPlaceholderDescription, type EnrichOptions } from './enrich'
import { inspectApp, SourceReader, type InspectedRoute } from './page-inspect'
import { loadTranslations, type Translations } from './i18n'
import { nameVerdict, ruleVerdict } from './navigable'
import { writeConfig, type RouteWithDescription } from './config-writer'
import { listWithMore, plural, relativeTo } from '../util'
import { displayPath } from '../command'
import { DEFAULT_MODEL, type LLMConfig } from '../../llm/client'
import type { DiscoveredRoute } from './analyzers/types'
import type { SpotterConfig } from '../../types'

export type AnalyzeOptions = {
  rootDir: string
  outputPath: string
  llmConfig: LLMConfig | null
  routeFiles?: RouteFileSpec[]
  exclude?: string[]
  dryRun?: boolean
  json?: boolean
  locale?: string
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

function hiddenReason(route: InspectedRoute): string | undefined {
  return (ruleVerdict(route) ?? nameVerdict(route.path))?.note
}

class AnalyzeRun {
  private readonly reader = new SourceReader()

  constructor(private readonly options: AnalyzeOptions) {}

  async run(): Promise<InspectedRoute[]> {
    const { framework, routes } = this.excludeRoutes(await this.discover())
    const translations = this.readTranslations()
    const { pages } = inspectApp(routes, this.options.rootDir, { reader: this.reader, translations })
    if (this.options.dryRun) {
      this.printDryRun(framework, pages, translations)
      return pages
    }
    const controls = pages.reduce((n, r) => n + r.controls.length, 0)
    if (controls > 0) this.log(`✓ Found ${plural(controls, 'control')} (buttons, tabs, menu items)`)
    this.printSummary(await this.enrichAndWrite(pages))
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

  private printDryRun(framework: string | null, pages: InspectedRoute[], translations: Translations | null): void {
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
      }, null, 2))
      return
    }
    for (const r of pages) {
      const hidden = hiddenReason(r)
      console.log(`  ${r.path.padEnd(32)} ${this.rel(r.componentFile)}${hidden ? `   [hidden: ${hidden}]` : ''}`)
    }
    console.log('\n(dry run: nothing written)')
  }

  private async enrichAndWrite(pages: InspectedRoute[]): Promise<SpotterConfig> {
    const { llmConfig, rootDir, client, outputPath } = this.options
    if (llmConfig && pages.length) this.log(`  Reading pages with ${llmConfig.model ?? DEFAULT_MODEL}...`)
    const { insights, failures } = await enrichRoutes(pages, llmConfig, { rootDir, reader: this.reader, client })
    if (failures.length) {
      this.log(`! The model failed on ${plural(failures.length, 'page')}: ${failures[0].error}`)
      this.log('  Those pages got placeholder descriptions. Check your key, SPOTTER_LLM_BASE_URL and SPOTTER_LLM_MODEL, then re-run.')
    }
    const entries: RouteWithDescription[] = pages.map(r => ({ ...r, ...insights.get(r.path)! }))
    return writeConfig(entries, { outputPath })
  }

  private printSummary(config: SpotterConfig): void {
    const hidden = config.routes.filter(r => r.navigable === false)
    const actions = config.routes.reduce((n, r) => n + (r.navigable === false ? 0 : r.actions?.length ?? 0), 0)
    this.log(`✓ ${plural(config.routes.length - hidden.length, 'page')}${actions ? `, ${plural(actions, 'action')}` : ''}, ${hidden.length} hidden`)
    if (hidden.length) {
      const width = Math.min(32, Math.max(...hidden.map(r => r.path.length)))
      for (const r of hidden) this.log(`    ${r.path.padEnd(width)}  ${r.note ?? ''}`)
      this.log('  Hidden routes stay in the config with "navigable": false. Set it to true to show one.')
    }
    const rulesOnly = !this.options.llmConfig
    this.log(`✓ Written to ${displayPath(this.options.outputPath)}${rulesOnly ? ' (rules only)' : ''}`)
    if (rulesOnly && config.routes.some(r => isPlaceholderDescription(r.path, r.description))) {
      this.log('  Descriptions are placeholders. Add an LLM key and re-run to fill them in.')
    }
  }
}

export function analyze(options: AnalyzeOptions): Promise<InspectedRoute[]> {
  return new AnalyzeRun(options).run()
}
