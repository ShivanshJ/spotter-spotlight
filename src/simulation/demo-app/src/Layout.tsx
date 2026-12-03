import type { ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { api } from './api'

function UserMenu() {
  return (
    <div className="user-menu">
      <button onClick={() => api.logout()}>Log out</button>
    </div>
  )
}

export default function Layout({ children }: { children: ReactNode }) {
  return (
    <div className="app">
      <header>
        <nav>
          <Link to="/notifications">Notifications</Link>
          <Link to="/settings/billing">Billing</Link>
          <Link to="/admin">Admin</Link>
        </nav>
        <UserMenu />
      </header>
      <main>{children}</main>
    </div>
  )
}
