import { routeConfigAnalyzer } from './route-config'

const ROUTER_MARKERS =
  /createBrowserRouter|createHashRouter|createMemoryRouter|createRoutesFromElements|useRoutes\s*\(|<Route[\s>/]|@react-router\/dev\/routes/

export const reactRouterAnalyzer = routeConfigAnalyzer(
  'React Router',
  ['react-router', 'react-router-dom'],
  content => ROUTER_MARKERS.test(content)
)
