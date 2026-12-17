import { ArrowUpRight, Snowflake } from 'lucide-react'

export default function SiteFooter({ navigate }: { navigate: (path: string) => void }) {
  return (
    <footer className="site-footer">
      <div className="footer-main">
        <div>
          <a className="brand footer-brand" href="#/" onClick={(event) => { event.preventDefault(); navigate('/') }}>
            <span className="brand-mark"><Snowflake size={20} /></span>
            <span>blanket<span className="brand-run">run</span><small>WARMTH IN MOTION</small></span>
          </a>
          <p>Every winter, a little warmth can change everything.</p>
        </div>
        <div className="footer-links">
          <span>Explore</span>
          <button type="button" onClick={() => navigate('/signup')}>Join as a volunteer</button>
          <button type="button" onClick={() => navigate('/needs')}>Shelter needs</button>
          <button type="button" onClick={() => navigate('/login')}>Sign in</button>
        </div>
        <div className="footer-links footer-contact">
          <span>Get in touch</span>
          <a href="mailto:hello@blanketrun.org">hello@blanketrun.org <ArrowUpRight size={13} /></a>
          <p>Bengaluru, India</p>
        </div>
      </div>
      <div className="footer-bottom"><span>© 2026 Blanket Run</span><span>Made for warmer winters <span aria-hidden="true">✳</span></span></div>
    </footer>
  )
}
