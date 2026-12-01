export interface FrameworkAnalyzer {
  readonly name: string
  detect(rootDir: string): boolean
  analyze(rootDir: string): Promise<DiscoveredRoute[]>
}

export type DiscoveredRoute = {
  path: string
  componentFile: string
  sourceFile?: string
  pageTitle?: string
}
