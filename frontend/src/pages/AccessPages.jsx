import { useState } from 'react'
import { ArrowLeft, ArrowRight, CheckCircle2, LockKeyhole, Mail, ShieldCheck, Snowflake } from 'lucide-react'
import { roleNames } from '../data/seed'
import { useApp } from '../context/useApp'
import { authApi } from '../services/api'
import StatusBadge from '../components/common/StatusBadge'

const selectableRoles = [
  ['DONOR', 'Individual donor'],
  ['VOLUNTEER', 'Volunteer'],
  ['CENTRE', 'Collection centre'],
]

export function LoginPage({ navigate }) {
  const { setAuthenticatedUser } = useApp()
  const [email, setEmail] = useState(() => window.localStorage.getItem('blanket-run-remembered-email') || '')
  const [password, setPassword] = useState('')
  const [remember, setRemember] = useState(() => Boolean(window.localStorage.getItem('blanket-run-remembered-email')))
  const [message, setMessage] = useState('')
  const [loading, setLoading] = useState(false)

  async function submit(event) {
    event.preventDefault()
    setMessage('')
    setLoading(true)
    if (remember) window.localStorage.setItem('blanket-run-remembered-email', email.trim())
    else window.localStorage.removeItem('blanket-run-remembered-email')
    try {
      const session = await authApi.login(email, password)
      const allowedRoles = ['ADMIN', 'DONOR', 'VOLUNTEER', 'CENTRE']
      if (!session?.user?.role || !allowedRoles.includes(session.user.role)) {
        setMessage('The authentication service did not return an assigned role. Please contact the administration.')
        return
      }
      if (session.user.status !== 'ACTIVE') {
        const statusMessages = {
          PENDING: 'Your registration is awaiting admin verification.',
          REJECTED: 'Your registration request was not approved. Please contact the administration.',
          SUSPENDED: 'Your account is suspended. Please contact the administration.',
        }
        setMessage(statusMessages[session.user.status] || 'Your account could not be verified.')
        return
      }
      setAuthenticatedUser(session.user)
      navigate(`/dashboard/${session.user.role}`)
    } catch (error) {
      setMessage(error.message)
    } finally {
      setLoading(false)
      setPassword('')
    }
  }

  return (
    <main className="access-page">
      <div className="access-aside">
        <button className="back-home" type="button" onClick={() => navigate('/')}><ArrowLeft size={16} /> Back to home</button>
        <div className="access-aside-content"><div className="aside-icon"><Snowflake size={27} /></div><span className="eyebrow">WELCOME BACK</span><h1>Good things<br />are in motion.</h1><p>Sign in to follow your donations, help with a delivery or keep your community warm.</p><div className="aside-local-note"><span className="local-stamp">BLR</span><span><strong>Good things, close to home</strong><small>From a doorstep in Indiranagar to a local collection hub.</small></span></div></div>
        <span className="aside-footer">BLANKET RUN · WINTER 2026</span>
      </div>
      <section className="access-form-wrap">
        <form className="access-form" onSubmit={submit}>
          <span className="eyebrow">MEMBER SIGN IN</span><h2>Welcome back.</h2><p className="section-description">Sign in to your Blanket Run account.</p>
          <div className="demo-notice"><strong>Preview build</strong><span>Real sign-in is disabled until the backend API is connected. No password is stored here.</span></div>
          {message && <div className="form-message form-error" role="alert">{message}</div>}
          <label>Email address<div className="input-icon"><Mail size={17} /><input type="email" placeholder="you@example.com" autoComplete="email" required value={email} onChange={(event) => setEmail(event.target.value)} /></div></label>
          <label>Password<div className="input-icon"><LockKeyhole size={17} /><input type="password" placeholder="Enter your password" autoComplete="current-password" required value={password} onChange={(event) => setPassword(event.target.value)} /></div></label>
          <div className="login-options"><label className="check-label"><input type="checkbox" checked={remember} onChange={(event) => setRemember(event.target.checked)} /> Remember me</label><button className="text-button" type="button" onClick={() => setMessage('Password reset will be available when the authentication API is connected.')}>Forgot password?</button></div>
          <button className="button button-primary button-full" disabled={loading} type="submit">{loading ? 'Connecting…' : 'Log in'} <ArrowRight size={16} /></button>
          <p className="form-bottom">New to Blanket Run? <button className="text-button" type="button" onClick={() => navigate('/register')}>Create an account</button></p>
          <div className="preview-picker"><span>Or explore an interactive role preview</span><div>{selectableRoles.map(([role]) => <button key={role} type="button" onClick={() => navigate(`/preview/${role}`)}>{roleNames[role]} <ArrowRight size={13} /></button>)}<button type="button" onClick={() => navigate('/preview/ADMIN')}>Administrator <ArrowRight size={13} /></button></div></div>
        </form>
      </section>
    </main>
  )
}

export function RegisterPage({ navigate }) {
  const { actions, lastRegistrationId } = useApp()
  const [form, setForm] = useState({ name: '', email: '', phone: '', role: 'DONOR', organisation: '', address: '', details: '' })
  const [error, setError] = useState('')
  const [submitted, setSubmitted] = useState(false)
  const roleHasOrg = form.role === 'CENTRE'

  function update(key, value) {
    setForm((current) => ({ ...current, [key]: value }))
  }

  function submit(event) {
    event.preventDefault()
    const duplicate = window.localStorage.getItem('blanket-run-registration-email')
    if (duplicate === form.email.trim().toLowerCase()) {
      setError('A registration request was already submitted from this email in this browser.')
      return
    }
    const registration = actions.register({ ...form, name: form.name.trim(), email: form.email.trim().toLowerCase() })
    window.localStorage.setItem('blanket-run-registration-email', registration.email)
    setSubmitted(true)
    window.setTimeout(() => navigate(`/approval/${registration.id}`), 900)
  }

  if (submitted) {
    return <main className="success-page"><div className="success-card"><span className="success-icon"><CheckCircle2 size={34} /></span><span className="eyebrow">REQUEST RECEIVED</span><h1>Your warmth journey<br />starts here.</h1><p>Your registration has been successfully submitted. Your account is currently awaiting admin verification. You will receive a notification once your registration has been reviewed.</p><StatusBadge status="PENDING" /><button className="button button-primary" type="button" onClick={() => navigate(`/approval/${lastRegistrationId}`)}>View request status <ArrowRight size={16} /></button></div></main>
  }

  return (
    <main className="register-page">
      <button className="back-home register-back" type="button" onClick={() => navigate('/')}><ArrowLeft size={16} /> Back to home</button>
      <div className="register-heading"><span className="eyebrow">BECOME PART OF THE WARMTH</span><h1>Let’s get to know you.</h1><p>Tell us a little about yourself. An admin will review your request before your account is activated.</p></div>
      <form className="register-form" onSubmit={submit}>
        <div className="demo-notice"><strong>Demo mode</strong><span>This request is saved in this browser for preview only. Account approval and access must be enforced by the backend.</span></div>
        {error && <div className="form-message form-error" role="alert">{error}</div>}
        <div className="form-grid">
          <label>Full name<input required autoComplete="name" placeholder="Your full name" value={form.name} onChange={(event) => update('name', event.target.value)} /></label>
          <label>Email address<input required type="email" autoComplete="email" placeholder="you@example.com" value={form.email} onChange={(event) => update('email', event.target.value)} /></label>
          <label>Phone number<input required type="tel" autoComplete="tel" placeholder="+91 98765 43210" value={form.phone} onChange={(event) => update('phone', event.target.value)} /></label>
          <label>Joining as<select value={form.role} onChange={(event) => update('role', event.target.value)}>{selectableRoles.map(([value, label]) => <option value={value} key={value}>{label}</option>)}</select></label>
          {roleHasOrg && <label className="span-two">Organisation name<input required placeholder="Registered organisation or centre name" value={form.organisation} onChange={(event) => update('organisation', event.target.value)} /></label>}
          <label className="span-two">Address<input required autoComplete="street-address" placeholder="Area, city" value={form.address} onChange={(event) => update('address', event.target.value)} /></label>
          <label className="span-two">A little more about you<textarea rows="3" placeholder={form.role === 'VOLUNTEER' ? 'Share your availability or the kind of tasks you can help with' : 'Anything else you would like our team to know?'} value={form.details} onChange={(event) => update('details', event.target.value)} /></label>
        </div>
        <div className="secure-note"><ShieldCheck size={16} /><span>Admin accounts are provisioned securely and are not available through public registration. Password setup will happen through a secure activation link after approval.</span></div>
        <button className="button button-primary button-full" type="submit">Submit for review <ArrowRight size={16} /></button>
        <p className="form-bottom">Already a member? <button className="text-button" type="button" onClick={() => navigate('/login')}>Log in</button></p>
      </form>
    </main>
  )
}

export function ApprovalPage({ navigate, id }) {
  const { data } = useApp()
  const user = data.users.find((item) => item.id === id)
  if (!user) return <main className="success-page"><div className="success-card"><span className="eyebrow">REQUEST NOT FOUND</span><h1>We couldn’t find that request.</h1><p>It may have been cleared from this browser. You can submit a new registration or return home.</p><button className="button button-primary" type="button" onClick={() => navigate('/register')}>Register again <ArrowRight size={16} /></button></div></main>

  const copy = {
    PENDING: ['Awaiting a little review.', 'Your registration has been successfully submitted. Your account is currently awaiting admin verification. You will receive a notification once your registration has been reviewed.'],
    ACTIVE: ['You’re part of the warmth.', 'Congratulations! Your registration has been approved by the Blanket Run administration. Your account is now active. You can log in and access your assigned dashboard.'],
    REJECTED: ['We’re sorry, this didn’t work out.', 'Unfortunately, your registration request has not been approved. Please contact the administration for further information.'],
    SUSPENDED: ['Account access is paused.', 'This demo account is currently suspended. Please contact the administration for further information.'],
  }[user.status]

  return <main className="success-page"><div className="success-card approval-card"><span className="success-icon"><ShieldCheck size={34} /></span><span className="eyebrow">REGISTRATION STATUS</span><h1>{copy[0]}</h1><p>{copy[1]}</p><div className="approval-details"><span>{user.name}</span><span>{roleNames[user.role]}</span><StatusBadge status={user.status} /></div>{user.status === 'ACTIVE' && <p className="activation-note">A real deployment should email a one-time activation link; no password is created or stored in this preview.</p>}<button className="button button-secondary" type="button" onClick={() => navigate('/')}>Back to home</button></div></main>
}
