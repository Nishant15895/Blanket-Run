import { useEffect, useState, type FormEvent, type ReactNode } from 'react'
import { ArrowLeft, ArrowRight, CheckCircle2, LockKeyhole, Mail, Snowflake, User as UserIcon } from 'lucide-react'
import { homePathFor } from '../auth/permissions'
import { useAuth } from '../context/auth'
import { DEMO_ACCOUNTS, DEMO_PASSWORD } from '../data/seed'
import { navigate } from '../router'
import { listSheltersForSignup } from '../services/authClient'
import { friendlyMessage } from '../services/errors'
import { ROLE_LABELS, type Role } from '../types'

type RequestableRole = Exclude<Role, 'ADMIN'>
import ThemeToggle from '../components/common/ThemeToggle'

function AccessLayout({ eyebrow, heading, intro, children }: { eyebrow: string; heading: ReactNode; intro: string; children: ReactNode }) {
  return (
    <main className="access-page">
      <div className="access-aside">
        <button className="back-home" type="button" onClick={() => navigate('/')}><ArrowLeft size={16} /> Back to home</button>
        <div className="access-aside-content">
          <div className="aside-icon"><Snowflake size={27} /></div>
          <span className="eyebrow">{eyebrow}</span>
          <h1>{heading}</h1>
          <p>{intro}</p>
        </div>
        <span className="aside-footer">BLANKET RUN · WINTER 2026</span>
      </div>
      <section className="access-form-wrap">
        <div className="access-theme"><ThemeToggle /></div>
        {children}
      </section>
    </main>
  )
}

export function LoginPage() {
  const { signIn } = useAuth()
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  async function logIn(loginEmail: string, loginPassword: string) {
    setError('')
    setBusy(true)
    try {
      const user = await signIn(loginEmail, loginPassword)
      navigate(homePathFor(user.role), { replace: true })
    } catch (err) {
      setError(friendlyMessage(err))
      setBusy(false)
    }
  }

  function submit(event: FormEvent) {
    event.preventDefault()
    void logIn(email, password)
  }

  return (
    <AccessLayout eyebrow="WELCOME BACK" heading={<>Good things<br />are in motion.</>} intro="Sign in to see what’s ready for pickup, what shelters need, and where you’re headed next.">
      <form className="access-form" onSubmit={submit}>
        <span className="eyebrow">SIGN IN</span>
        <h2>Welcome back.</h2>
        <div className="demo-notice"><strong>Demo mode</strong><span>Accounts are stored in this browser only. Every demo account uses the password <code>{DEMO_PASSWORD}</code>.</span></div>
        {error && <div className="form-message form-error" role="alert">{error}</div>}
        <label>Email address<div className="input-icon"><Mail size={18} /><input type="email" placeholder="you@example.org" autoComplete="email" required value={email} onChange={(event) => setEmail(event.target.value)} /></div></label>
        <label>Password<div className="input-icon"><LockKeyhole size={18} /><input type="password" placeholder="Your password" autoComplete="current-password" required value={password} onChange={(event) => setPassword(event.target.value)} /></div></label>
        <button className="button button-primary button-full" disabled={busy} type="submit">{busy ? 'Signing in…' : 'Sign in'} <ArrowRight size={18} /></button>
        <p className="form-bottom">New here? <button className="text-button" type="button" onClick={() => navigate('/signup')}>Create an account</button></p>
        <div className="preview-picker">
          <span>Or sign in as a demo account</span>
          <div>
            {DEMO_ACCOUNTS.map((account) => (
              <button key={account.email} type="button" disabled={busy} onClick={() => void logIn(account.email, DEMO_PASSWORD)}>
                {account.label} <ArrowRight size={14} />
              </button>
            ))}
          </div>
        </div>
      </form>
    </AccessLayout>
  )
}

const ROLE_HINTS: Record<RequestableRole, string> = {
  VOLUNTEER: 'Claim bundles and deliver them to shelters.',
  SHELTER_STAFF: 'Keep your shelter’s needs up to date.',
  COORDINATOR: 'Manage collection points and bundles.',
}

export function SignupPage() {
  const { signUp } = useAuth()
  const [shelters, setShelters] = useState<{ id: string; name: string }[]>([])
  const [form, setForm] = useState({ name: '', email: '', password: '', role: 'VOLUNTEER' as RequestableRole, shelterId: '' })
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [sent, setSent] = useState(false)

  useEffect(() => {
    let active = true
    listSheltersForSignup().then((list) => { if (active) setShelters(list) }, () => setError('Couldn’t load the list of shelters. Please reload.'))
    return () => { active = false }
  }, [])

  const update = <F extends keyof typeof form>(field: F, value: (typeof form)[F]) => setForm((current) => ({ ...current, [field]: value }))

  async function submit(event: FormEvent) {
    event.preventDefault()
    setError('')
    setBusy(true)
    try {
      await signUp({ ...form, shelterId: form.role === 'SHELTER_STAFF' ? form.shelterId : null })
      setSent(true)
    } catch (err) {
      setError(friendlyMessage(err))
    }
    setBusy(false)
  }

  return (
    <AccessLayout eyebrow="JOIN THE RUN" heading={<>Warmth needs<br />many hands.</>} intro="Create an account to claim pickups, update your shelter’s needs or coordinate collection points.">
      {sent ? (
        <div className="access-form">
          <span className="eyebrow">REQUEST SENT</span>
          <h2><CheckCircle2 size={26} /> Thanks, {form.name.trim()}!</h2>
          <div className="form-message">An admin will verify your account and confirm your role as <strong>{ROLE_LABELS[form.role]}</strong>. You can sign in once it’s approved.</div>
          <button className="button button-primary button-full" type="button" onClick={() => navigate('/login')}>Go to sign in <ArrowRight size={18} /></button>
        </div>
      ) : (
      <form className="access-form" onSubmit={submit}>
        <span className="eyebrow">CREATE ACCOUNT</span>
        <h2>Let’s get you started.</h2>
        {error && <div className="form-message form-error" role="alert">{error}</div>}
        <label>Your name<div className="input-icon"><UserIcon size={18} /><input required autoComplete="name" placeholder="Full name" value={form.name} onChange={(event) => update('name', event.target.value)} /></div></label>
        <label>Email address<div className="input-icon"><Mail size={18} /><input type="email" required autoComplete="email" placeholder="you@example.org" value={form.email} onChange={(event) => update('email', event.target.value)} /></div></label>
        <label>Password<div className="input-icon"><LockKeyhole size={18} /><input type="password" required minLength={8} autoComplete="new-password" placeholder="At least 8 characters" value={form.password} onChange={(event) => update('password', event.target.value)} /></div></label>

        <fieldset className="role-picker">
          <legend>I’m joining as</legend>
          {(['VOLUNTEER', 'SHELTER_STAFF', 'COORDINATOR'] as RequestableRole[]).map((role) => (
            <label key={role} className={form.role === role ? 'selected' : ''}>
              <input type="radio" name="role" value={role} checked={form.role === role} onChange={() => update('role', role)} />
              <span><strong>{ROLE_LABELS[role]}</strong><small>{ROLE_HINTS[role]}</small></span>
            </label>
          ))}
        </fieldset>

        {form.role === 'SHELTER_STAFF' && (
          <label>Your shelter
            <select required value={form.shelterId} onChange={(event) => update('shelterId', event.target.value)}>
              <option value="" disabled>Choose a shelter</option>
              {shelters.map((shelter) => <option key={shelter.id} value={shelter.id}>{shelter.name}</option>)}
            </select>
          </label>
        )}

        <button className="button button-primary button-full" disabled={busy} type="submit">{busy ? 'Sending request…' : 'Request account'} <ArrowRight size={18} /></button>
        <p className="form-bottom">Already have an account? <button className="text-button" type="button" onClick={() => navigate('/login')}>Sign in</button></p>
      </form>
      )}
    </AccessLayout>
  )
}
