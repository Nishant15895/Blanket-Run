import { useState, type ReactNode } from 'react'
import { LogOut, Menu, RotateCcw, Snowflake, X } from 'lucide-react'
import { pagesFor } from '../../auth/permissions'
import { useAuth, useUser } from '../../context/auth'
import { navigate, useLocation } from '../../router'
import { dataClient } from '../../services/dataClient'
import { ROLE_LABELS } from '../../types'
import ThemeToggle from '../common/ThemeToggle'

/** The signed-in layout: a navbar showing only the pages this role may open. */
export default function AppShell({ children }: { children: ReactNode }) {
  const user = useUser()
  const { signOut } = useAuth()
  const { path } = useLocation()
  const [menuOpen, setMenuOpen] = useState(false)
  const pages = pagesFor(user.role).filter(
    (page) => !(user.role === 'CENTRE' && page.path === '/board')
  )

  function go(to: string) {
    setMenuOpen(false)
    navigate(to)
  }

  return (
    <div className="app-layout">
      <header className={user.role === 'ADMIN' ? 'app-nav admin-nav' : 'app-nav'}>
        <a className="brand" href="#/" onClick={(event) => { event.preventDefault(); go('/') }}>
          <span className="brand-mark"><Snowflake size={20} strokeWidth={2.2} /></span>
          <span>blanket<span className="brand-run">run</span></span>
        </a>

        <nav className={menuOpen ? 'app-links open' : 'app-links'} aria-label="Main navigation">
          {pages.map(({ path: to, label, icon: Icon }) => (
            <a key={to} href={`#${to}`} className={path === to ? 'active' : ''} aria-current={path === to ? 'page' : undefined}
              onClick={(event) => { event.preventDefault(); go(to) }}>
              <Icon size={18} /> {label}
            </a>
          ))}
        </nav>

        <div className="app-tools">
          <span className="user-chip" title={user.email}>
            <strong>{user.name}</strong>
            <small>{ROLE_LABELS[user.role]}</small>
          </span>
          <ThemeToggle />
          <button className="icon-button" type="button" aria-label="Sign out" title="Sign out"
            onClick={async () => { await signOut(); navigate('/login') }}>
            <LogOut size={20} />
          </button>
          <button className="icon-button menu-toggle" type="button" aria-label="Toggle menu" aria-expanded={menuOpen} onClick={() => setMenuOpen(!menuOpen)}>
            {menuOpen ? <X size={22} /> : <Menu size={22} />}
          </button>
        </div>
      </header>

      <main className="app-main">{children}</main>

      {import.meta.env.DEV && (
        <footer className="app-footer">
          <span>Blanket Run · demo data lives in this browser</span>
          <button type="button" className="link-button" onClick={() => {
            if (window.confirm('Reset all demo data in every open tab?')) void dataClient.demo.reset()
          }}>
            <RotateCcw size={14} /> Reset demo data
          </button>
        </footer>
      )}
    </div>
  )
}
