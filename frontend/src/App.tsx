import { useEffect, type ReactNode } from 'react'
import { ArrowLeft, ShieldAlert, Snowflake } from 'lucide-react'
import { APP_PAGES, homePathFor } from './auth/permissions'
import { AuthProvider } from './context/AuthProvider'
import { ThemeProvider } from './context/ThemeProvider'
import { ToastProvider } from './context/ToastProvider'
import { useAuth } from './context/auth'
import { navigate, useLocation } from './router'
import type { Role } from './types'
import AppShell from './components/layout/AppShell'
import SiteNav from './components/layout/SiteNav'
import SiteFooter from './components/layout/SiteFooter'
import { LoadingState } from './components/common/States'
import Home from './pages/Home'
import { LoginPage, SignupPage } from './pages/AuthPages'
import DashboardPage from './pages/DashboardPage'
import ShelterNeedsPage from './pages/ShelterNeedsPage'
import PickupBoardPage from './pages/PickupBoardPage'
import MyRoutePage from './pages/MyRoutePage'
import CentreProfilePage from './pages/CentreProfilePage'
import AdminPage from './pages/AdminPage'
import {
  CentreManagementPage,
  DonationManagementPage,
  DonorManagementPage,
  VolunteerManagementPage,
} from './pages/AdminManagementPages'
import './App.css'
import './app-pages.css'

const PAGE_COMPONENTS: Record<string, () => ReactNode> = {
  '/dashboard': DashboardPage,
  '/needs': ShelterNeedsPage,
  '/centre/profile': CentreProfilePage,
  '/board': PickupBoardPage,
  '/route': MyRoutePage,
  '/admin': AdminPage,
  '/admin/donations': DonationManagementPage,
  '/admin/volunteers': VolunteerManagementPage,
  '/admin/donors': DonorManagementPage,
  '/admin/centres': CentreManagementPage,
  '/admin/needs': ShelterNeedsPage,
}

function Redirect({ to }: { to: string }) {
  useEffect(() => navigate(to, { replace: true }), [to])
  return null
}

/**
 * Route guard. While the session loads it shows a spinner. Signed out, it sends you to /login.
 * Signed in with the wrong role, it explains instead of rendering the page.
 */
function RequireRole({ roles, children }: { roles: Role[]; children: ReactNode }) {
  const { user, loading } = useAuth()
  if (loading) return <div className="app-layout"><LoadingState label="Checking your session…" /></div>
  if (!user) return <Redirect to="/login" />
  if (!roles.includes(user.role)) {
    return (
      <AppShell>
        <div className="state-panel state-error">
          <span className="state-icon"><ShieldAlert size={24} /></span>
          <strong>This page isn’t part of your role.</strong>
          <p>Use the menu above to open the pages you can use.</p>
          <button className="btn btn-primary" type="button" onClick={() => navigate(homePathFor(user.role))}>Take me to my home page</button>
        </div>
      </AppShell>
    )
  }
  return <>{children}</>
}

function NotFound() {
  return (
    <main className="not-found">
      <span className="brand-mark"><Snowflake size={20} /></span>
      <h1>That page isn’t here.</h1>
      <p>Let’s get you back to warmth.</p>
      <button className="button button-primary" type="button" onClick={() => navigate('/')}><ArrowLeft size={15} /> Back home</button>
    </main>
  )
}

function Routes() {
  const { path, anchor } = useLocation()
  const { user, loading } = useAuth()

  useEffect(() => {
    if (anchor) window.requestAnimationFrame(() => document.getElementById(anchor)?.scrollIntoView({ behavior: 'smooth' }))
    else window.scrollTo({ top: 0 })
  }, [path, anchor])

  if (path === '/') return <><SiteNav navigate={navigate} /><Home navigate={navigate} /><SiteFooter navigate={navigate} /></>

  if (path === '/login' || path === '/signup') {
    if (loading) return null
    if (user) return <Redirect to={homePathFor(user.role)} />
    return path === '/login' ? <LoginPage /> : <SignupPage />
  }

  if (path === '/dashboard' && user && user.role !== 'DONOR') {
    return <Redirect to={homePathFor(user.role)} />
  }

  const page = APP_PAGES.find((entry) => entry.path === path)
  const Page = PAGE_COMPONENTS[path]
  if (!page || !Page) return <NotFound />
  return <RequireRole roles={page.roles}><AppShell><Page /></AppShell></RequireRole>
}

export default function App() {
  return (
    <ThemeProvider>
      <AuthProvider>
        <ToastProvider>
          <Routes />
        </ToastProvider>
      </AuthProvider>
    </ThemeProvider>
  )
}
