import { useEffect, useState, type FormEvent } from 'react'
import { MapPin, Warehouse } from 'lucide-react'
import { useAuth, useUser } from '../context/auth'
import { navigate } from '../router'
import {
  createCentreProfile,
  getCentreProfile,
  type CentreAddress,
  type CentreProfile,
  type CreateCentreProfileInput,
} from '../services/authClient'
import { friendlyMessage } from '../services/errors'
import { ErrorState, LoadingState } from '../components/common/States'

function addressText(address: CentreAddress) {
  return [
    address.line1,
    address.city,
    address.region,
    address.postalCode,
    address.country,
  ].join(', ')
}

function dateLabel(value: string) {
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? '—' : date.toLocaleDateString()
}

function contactText(contact: CentreProfile['contact']) {
  if (typeof contact === 'string') return contact
  return [contact.name, contact.phone, contact.email].filter(Boolean).join(' · ')
}

export default function CentreProfilePage() {
  const user = useUser()
  const { refreshUser } = useAuth()
  const [profile, setProfile] = useState<CentreProfile | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [retryCount, setRetryCount] = useState(0)
  const [form, setForm] = useState({
    name: user.organisationName ?? '',
    line1: '',
    city: '',
    region: '',
    postalCode: '',
    country: '',
    contactName: user.name,
    contactPhone: user.phone ?? '',
    contactEmail: user.email,
    latitude: '',
    longitude: '',
  })

  useEffect(() => {
    let active = true
    getCentreProfile().then(
      (result) => {
        if (!active) return
        setProfile(result)
        setError('')
      },
      (loadError: unknown) => {
        if (active) setError(friendlyMessage(loadError))
      }
    ).finally(() => {
      if (active) setLoading(false)
    })

    return () => {
      active = false
    }
  }, [retryCount, user.id])

  function updateForm(field: keyof typeof form, value: string) {
    setForm((current) => ({ ...current, [field]: value }))
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setError('')
    setMessage('')

    const latitude = form.latitude.trim() ? Number(form.latitude) : undefined
    const longitude = form.longitude.trim() ? Number(form.longitude) : undefined
    if (
      (latitude !== undefined && (!Number.isFinite(latitude) || latitude < -90 || latitude > 90))
      || (longitude !== undefined && (!Number.isFinite(longitude) || longitude < -180 || longitude > 180))
    ) {
      setError('Enter a valid latitude and longitude.')
      return
    }

    const input: CreateCentreProfileInput = {
      name: form.name.trim(),
      address: {
        line1: form.line1.trim(),
        city: form.city.trim(),
        region: form.region.trim(),
        postalCode: form.postalCode.trim(),
        country: form.country.trim(),
      },
      contact: {
        name: form.contactName.trim(),
        phone: form.contactPhone.trim(),
        email: form.contactEmail.trim(),
      },
      ...(latitude === undefined ? {} : { latitude }),
      ...(longitude === undefined ? {} : { longitude }),
    }

    setSubmitting(true)
    try {
      const created = await createCentreProfile(input)
      setProfile(created)
      setMessage('Your centre profile was submitted for administrator review.')
      try {
        await refreshUser()
      } catch {
        setMessage('Your centre profile was saved. Reload the page to refresh your account.')
      }
    } catch (submitError) {
      setError(friendlyMessage(submitError))
    } finally {
      setSubmitting(false)
    }
  }

  if (loading) return <LoadingState label="Loading centre profile…" />
  if (error && !profile) {
    return (
      <ErrorState
        message={error}
        onRetry={() => {
          setError('')
          setLoading(true)
          setRetryCount((count) => count + 1)
        }}
      />
    )
  }

  return (
    <>
      <header className="page-header">
        <div>
          <p className="eyebrow">DISTRIBUTION CENTRE</p>
          <h1>Physical centre profile</h1>
          <p>Register the location associated with your approved centre account.</p>
        </div>
      </header>

      {error && <div className="banner banner-warning" role="alert">{error}</div>}
      {message && <div className="banner" role="status">{message}</div>}

      {profile ? (
        <section className="card">
          <header className="card-header">
            <div>
              <h2>{profile.name}</h2>
              <p className="muted">Submitted {dateLabel(profile.createdAt)}</p>
            </div>
            <span className={profile.status === 'ACTIVE' ? 'pill pill-success' : 'pill pill-warning'}>
              {profile.status === 'ACTIVE' ? 'Active' : 'Awaiting activation'}
            </span>
          </header>
          <p className="muted"><MapPin size={16} /> {addressText(profile.address)}</p>
          <p className="muted">Contact: {contactText(profile.contact)}</p>
          {profile.status === 'INACTIVE' ? (
            <p className="muted">
              An administrator must activate this location before it appears in the donor centre list or centre operations are available.
            </p>
          ) : (
            <button
              className="btn btn-primary"
              type="button"
              onClick={() => navigate('/needs')}
            >
              Open centre needs
            </button>
          )}
        </section>
      ) : user.centreId ? (
        <section className="card">
          <h2>Centre assignment found</h2>
          <p className="muted">
            This account is already assigned to centre {user.centreId}. Contact an administrator if this location is incorrect.
          </p>
        </section>
      ) : (
        <section className="card">
          <h2><Warehouse size={20} /> Create a centre profile</h2>
          <p className="muted">
            Your location will remain inactive until an administrator reviews and activates it.
          </p>
          <form className="form" onSubmit={submit}>
            <label>
              Centre name
              <input
                required
                maxLength={180}
                value={form.name}
                onChange={(event) => updateForm('name', event.target.value)}
              />
            </label>

            <fieldset className="form">
              <legend>Physical address</legend>
              <label>
                Street address
                <input required value={form.line1} onChange={(event) => updateForm('line1', event.target.value)} />
              </label>
              <label>
                City
                <input required value={form.city} onChange={(event) => updateForm('city', event.target.value)} />
              </label>
              <label>
                State / region
                <input required value={form.region} onChange={(event) => updateForm('region', event.target.value)} />
              </label>
              <label>
                Postal code
                <input required value={form.postalCode} onChange={(event) => updateForm('postalCode', event.target.value)} />
              </label>
              <label>
                Country
                <input required value={form.country} onChange={(event) => updateForm('country', event.target.value)} />
              </label>
            </fieldset>

            <fieldset className="form">
              <legend>Centre contact</legend>
              <label>
                Contact name
                <input required value={form.contactName} onChange={(event) => updateForm('contactName', event.target.value)} />
              </label>
              <label>
                Contact phone
                <input required type="tel" value={form.contactPhone} onChange={(event) => updateForm('contactPhone', event.target.value)} />
              </label>
              <label>
                Contact email
                <input required type="email" value={form.contactEmail} onChange={(event) => updateForm('contactEmail', event.target.value)} />
              </label>
            </fieldset>

            <fieldset className="form">
              <legend>Coordinates (optional)</legend>
              <label>
                Latitude
                <input type="number" min="-90" max="90" step="any" value={form.latitude} onChange={(event) => updateForm('latitude', event.target.value)} />
              </label>
              <label>
                Longitude
                <input type="number" min="-180" max="180" step="any" value={form.longitude} onChange={(event) => updateForm('longitude', event.target.value)} />
              </label>
            </fieldset>

            <div className="button-row">
              <button className="btn btn-primary" type="submit" disabled={submitting}>
                {submitting ? 'Submitting…' : 'Submit for review'}
              </button>
            </div>
          </form>
        </section>
      )}
    </>
  )
}
