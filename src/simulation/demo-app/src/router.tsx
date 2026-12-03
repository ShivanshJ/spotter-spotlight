import { createBrowserRouter } from 'react-router-dom'
import Metrics from './pages/Metrics'
import Ultrawatch from './pages/Ultrawatch'
import Notifications from './pages/Notifications'
import Billing from './pages/Billing'
import Admin from './pages/Admin'

export const router = createBrowserRouter([
  { path: '/metrics', Component: Metrics },
  { path: '/ultrawatch', Component: Ultrawatch },
  { path: '/notifications', Component: Notifications },
  { path: '/settings/billing', Component: Billing },
  { path: '/admin', Component: Admin },
])
