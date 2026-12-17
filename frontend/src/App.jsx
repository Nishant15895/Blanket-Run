import { useEffect, useState } from 'react'
import { ArrowLeft, ShieldAlert, Snowflake } from 'lucide-react'
import Home from './pages/Home'
import Dashboard from './pages/Dashboard'
import { ApprovalPage, LoginPage, RegisterPage } from './pages/AccessPages'
import SiteNav from './components/layout/SiteNav'
import SiteFooter from './components/layout/SiteFooter'
import { AppProvider } from './context/AuthContext'
import { useApp } from './context/useApp'
import { authApi } from './services/api'
import './App.css'

function readLocation() {
  const raw = window.location.hash.slice(1) || '/'
  const anchorIndex = raw.indexOf('#')
  const path = (anchorIndex >= 0 ? raw.slice(0, anchorIndex) : raw) || '/'
  const anchor = anchorIndex >= 0 ? raw.slice(anchorIndex + 1) : ''
  const parts = path.split('/').filter(Boolean)
  return { path, anchor, parts }
}

function RouteContent({ navigate }) {
  const { authenticatedUser, setAuthenticatedUser } = useApp()
  const [location, setLocation] = useState(readLocation)

  useEffect(() => {
    const update = () => setLocation(readLocation())
    window.addEventListener('hashchange', update)
    return () => window.removeEventListener('hashchange', update)
  }, [])

  useEffect(() => {
    if (location.anchor) {
      window.requestAnimationFrame(() => document.getElementById(location.anchor)?.scrollIntoView({ behavior: 'smooth' }))
    } else {
      window.scrollTo({ top: 0, behavior: 'auto' })
    }
  }, [location])

  const [page, idOrRole, section] = location.parts
  if (!page) return <><SiteNav navigate={navigate} route={location.path} /><Home navigate={navigate} /><SiteFooter navigate={navigate} /></>
  if (page === 'login') return <LoginPage navigate={navigate} />
  if (page === 'register') return <RegisterPage navigate={navigate} />
  if (page === 'approval') return <ApprovalPage navigate={navigate} id={idOrRole} />
  if (page === 'preview') {
    const validRoles = ['ADMIN', 'DONOR', 'VOLUNTEER', 'CENTRE']
    if (validRoles.includes(idOrRole)) return <Dashboard key={`${idOrRole}-${section || 'overview'}`} navigate={navigate} role={idOrRole} section={section || 'overview'} />
  }
  if (page === 'dashboard') {
    if (authenticatedUser?.status === 'ACTIVE' && authenticatedUser.role === idOrRole) {
      return <Dashboard key={`${idOrRole}-${section || 'overview'}`} navigate={navigate} role={idOrRole} section={section || 'overview'} preview={false} onLogout={async () => {
        try {
          await authApi.logout()
          setAuthenticatedUser(null)
          navigate('/login')
        } catch (error) {
          window.alert(`Could not end the server session: ${error.message}`)
        }
      }} />
    }
    return <main className="route-blocked"><span className="blocked-icon"><ShieldAlert size={25} /></span><span className="eyebrow">AUTHENTICATION REQUIRED</span><h1>This dashboard is protected.</h1><p>Role access must be verified by the Blanket Run backend. Use an interactive preview to explore the interface; preview access is not real authorization.</p><div><button className="button button-primary" type="button" onClick={() => navigate('/login')}>Go to login</button><button className="button button-secondary" type="button" onClick={() => navigate('/preview/ADMIN')}>Explore admin preview</button></div></main>
  }
  return <main className="not-found"><span className="brand-mark"><Snowflake size={20} /></span><h1>That page isn’t here.</h1><p>Let’s get you back to warmth.</p><button className="button button-primary" type="button" onClick={() => navigate('/')}><ArrowLeft size={15} /> Back home</button></main>
}

function App() {
  const [, setRoute] = useState(readLocation().path)
  function navigate(path) {
    window.location.hash = path
    setRoute(path.split('#')[0])
  }

  return <AppProvider><RouteContent navigate={navigate} /></AppProvider>
}

export default App
