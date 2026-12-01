import { routeConfigAnalyzer } from './route-config'

export const vueRouterAnalyzer = routeConfigAnalyzer(
  'Vue Router',
  ['vue-router'],
  content => /\bcreateRouter\s*\(/.test(content) && content.includes('vue-router')
)
