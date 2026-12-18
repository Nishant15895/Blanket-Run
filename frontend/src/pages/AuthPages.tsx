
import { useState, type FormEvent, type ReactNode } from 'react'
import {
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  LockKeyhole,
  Mail,
  Snowflake,
  User as UserIcon,
  Phone,
  MapPin,
  Building2,
} from 'lucide-react'
import { homePathFor } from '../auth/permissions'
import { useAuth } from '../context/auth'
import { navigate } from '../router'
import { friendlyMessage } from '../services/errors'
import { ROLE_LABELS, type Role } from '../types'
import ThemeToggle from '../components/common/ThemeToggle'

type RequestableRole = Exclude<Role, 'ADMIN'>

function AccessLayout({
  eyebrow,
  heading,
  intro,
  children,
}: {
  eyebrow: string
  heading: ReactNode
  intro: string
  children: ReactNode
}) {
  return (
    <main className="access-page">
      <div className="access-aside">
        <button className="back-home" type="button" onClick={() => navigate('/')}>
          <ArrowLeft size={16} /> Back to home
        </button>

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

  async function submit(event: FormEvent) {
    event.preventDefault()
    setError('')
    setBusy(true)

    try {
      const user = await signIn(email, password)
      navigate(homePathFor(user.role), { replace: true })
    } catch (err) {
      setError(friendlyMessage(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <AccessLayout
      eyebrow="WELCOME BACK"
      heading={<>Good things<br />are in motion.</>}
      intro="Sign in to see your donations, requests, and volunteer activities."
    >
      <form className="access-form" onSubmit={submit}>
        <span className="eyebrow">SIGN IN</span>
        <h2>Welcome back.</h2>

        {error && <div className="form-message form-error" role="alert">{error}</div>}

        <label>
          Email address
          <div className="input-icon">
            <Mail size={18} />
            <input
              type="email"
              placeholder="you@example.org"
              autoComplete="email"
              required
              value={email}
              onChange={(event) => setEmail(event.target.value)}
            />
          </div>
        </label>

        <label>
          Password
          <div className="input-icon">
            <LockKeyhole size={18} />
            <input
              type="password"
              placeholder="Your password"
              autoComplete="current-password"
              required
              value={password}
              onChange={(event) => setPassword(event.target.value)}
            />
          </div>
        </label>

        <button className="button button-primary button-full" disabled={busy} type="submit">
          {busy ? 'Signing in…' : 'Sign in'} <ArrowRight size={18} />
        </button>

        <p className="form-bottom">
          New here?{' '}
          <button className="text-button" type="button" onClick={() => navigate('/signup')}>
            Create an account
          </button>
        </p>
      </form>
    </AccessLayout>
  )
}

const ROLE_HINTS: Record<RequestableRole, string> = {
  DONOR: 'Donate items to people who need them.',
  VOLUNTEER: 'Collect and deliver donated items.',
  CENTRE: 'Manage distribution and coordinate volunteers.',
}

export function SignupPage() {
  const { signUp } = useAuth()

  const [form, setForm] = useState({
    name: '',
    email: '',
    password: '',
    phone: '',
    address: '',
    role: 'DONOR' as RequestableRole,
    organisationName: '',
  })

  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [sent, setSent] = useState(false)

  const update = <F extends keyof typeof form>(
    field: F,
    value: (typeof form)[F]
  ) => {
    setForm((current) => ({ ...current, [field]: value }))
  }

  async function submit(event: FormEvent) {
    event.preventDefault()
    setError('')

    if (form.role === 'CENTRE' && !form.organisationName.trim()) {
      setError('Please enter your centre or organisation name.')
      return
    }

    setBusy(true)

    try {
      await signUp({
        name: form.name.trim(),
        email: form.email.trim(),
        password: form.password,
        phone: form.phone.trim(),
        address: form.address.trim(),
        role: form.role,
        ...(form.role === 'CENTRE'
          ? { organisationName: form.organisationName.trim() }
          : {}),
      })
      setSent(true)
    } catch (err) {
      setError(friendlyMessage(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <AccessLayout
      eyebrow="JOIN THE RUN"
      heading={<>Warmth needs<br />many hands.</>}
      intro="Create an account to donate, volunteer, or coordinate distribution."
    >
      {sent ? (
        <div className="access-form">
          <span className="eyebrow">REQUEST SENT</span>
          <h2><CheckCircle2 size={26} /> Thank you, {form.name.trim()}!</h2>
          <div className="form-message">
            Your registration has been submitted. An admin will verify your
            account and requested role: <strong>{ROLE_LABELS[form.role]}</strong>.
            You can sign in once your account is approved.
          </div>
          <button
            className="button button-primary button-full"
            type="button"
            onClick={() => navigate('/login')}
          >
            Go to sign in <ArrowRight size={18} />
          </button>
        </div>
      ) : (
        <form className="access-form" onSubmit={submit}>
          <span className="eyebrow">CREATE ACCOUNT</span>
          <h2>Let’s get you started.</h2>

          {error && <div className="form-message form-error" role="alert">{error}</div>}

          <label>
            Your name
            <div className="input-icon">
              <UserIcon size={18} />
              <input
                required
                autoComplete="name"
                placeholder="Full name"
                value={form.name}
                onChange={(event) => update('name', event.target.value)}
              />
            </div>
          </label>

          <label>
            Email address
            <div className="input-icon">
              <Mail size={18} />
              <input
                type="email"
                required
                autoComplete="email"
                placeholder="you@example.org"
                value={form.email}
                onChange={(event) => update('email', event.target.value)}
              />
            </div>
          </label>

          <label>
            Phone number
            <div className="input-icon">
              <Phone size={18} />
              <input
                type="tel"
                required
                autoComplete="tel"
                placeholder="Phone number"
                value={form.phone}
                onChange={(event) => update('phone', event.target.value)}
              />
            </div>
          </label>

          <label>
            Address
            <div className="input-icon">
              <MapPin size={18} />
              <input
                required
                autoComplete="street-address"
                placeholder="Your address"
                value={form.address}
                onChange={(event) => update('address', event.target.value)}
              />
            </div>
          </label>

          <label>
            Password
            <div className="input-icon">
              <LockKeyhole size={18} />
              <input
                type="password"
                required
                minLength={8}
                autoComplete="new-password"
                placeholder="At least 8 characters"
                value={form.password}
                onChange={(event) => update('password', event.target.value)}
              />
            </div>
          </label>

          <fieldset className="role-picker">
            <legend>I’m joining as</legend>
            {(['DONOR', 'VOLUNTEER', 'CENTRE'] as RequestableRole[]).map((role) => (
              <label key={role} className={form.role === role ? 'selected' : ''}>
                <input
                  type="radio"
                  name="role"
                  value={role}
                  checked={form.role === role}
                  onChange={() => update('role', role)}
                />
                <span>
                  <strong>{ROLE_LABELS[role]}</strong>
                  <small>{ROLE_HINTS[role]}</small>
                </span>
              </label>
            ))}
          </fieldset>

          {form.role === 'CENTRE' && (
            <label>
              Centre / organisation name
              <div className="input-icon">
                <Building2 size={18} />
                <input
                  required
                  placeholder="Organisation name"
                  value={form.organisationName}
                  onChange={(event) => update('organisationName', event.target.value)}
                />
              </div>
            </label>
          )}

          <button className="button button-primary button-full" disabled={busy} type="submit">
            {busy ? 'Sending request…' : 'Request account'} <ArrowRight size={18} />
          </button>

          <p className="form-bottom">
            Already have an account?{' '}
            <button className="text-button" type="button" onClick={() => navigate('/login')}>
              Sign in
            </button>
          </p>
        </form>
      )}
    </AccessLayout>
  )
}
