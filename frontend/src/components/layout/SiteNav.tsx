import { useState } from 'react'
import { ArrowRight, Menu, Snowflake, X } from 'lucide-react'
import { homePathFor } from '../../auth/permissions'
import { useAuth } from '../../context/auth'
import ThemeToggle from '../common/ThemeToggle'

export default function SiteNav({ navigate }: { navigate: (path: string) => void }) {
  const [open, setOpen] = useState(false)
  const { user } = useAuth()
  const go = (path: string) => {
    setOpen(false)
    navigate(path)
  }
  return (
    <header className="site-nav">
      <a className="brand" href="#/" onClick={(event) => { event.preventDefault(); go('/') }}>
        <span className="brand-mark"><Snowflake size={20} strokeWidth={2.2} /></span>
        <span>blanket<span className="brand-run">run</span><small>WARMTH IN MOTION</small></span>
      </a>
      <div className="site-nav-tools">
        <ThemeToggle />
        <button className="mobile-menu" type="button" aria-label="Toggle navigation" onClick={() => setOpen(!open)}>
          {open ? <X size={21} /> : <Menu size={21} />}
        </button>
      </div>
      <nav className={open ? 'nav-links nav-open' : 'nav-links'} aria-label="Main navigation">
        <a href="#how-it-works" onClick={(event) => { event.preventDefault(); go('/#how-it-works') }}>How it works</a>
        <a href="#our-impact" onClick={(event) => { event.preventDefault(); go('/#our-impact') }}>Our impact</a>
        {user
          ? <button className="button button-primary nav-join" type="button" onClick={() => go(homePathFor(user.role))}>Open the app <ArrowRight size={15} /></button>
          : <>
            <button className="nav-login" type="button" onClick={() => go('/login')}>Log in</button>
            <button className="button button-primary nav-join" type="button" onClick={() => go('/signup')}>Join Blanket Run <ArrowRight size={15} /></button>
          </>}
      </nav>
    </header>
  )
}
