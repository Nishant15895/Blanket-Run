import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { ClipboardList, MapPin } from 'lucide-react'
import { useUser } from '../context/auth'
import { navigate } from '../router'
import {
  createShelterRequest,
  getCentreProfile,
  listAdminShelterRequests,
  listCentreRequests,
  listMyShelterRequests,
  updateAdminShelterRequestStatus,
  type ShelterRequest,
} from '../services/authClient'
import { friendlyMessage } from '../services/errors'
import { EmptyState, ErrorState, LoadingState } from '../components/common/States'
import CentrePickupConfirmations from '../components/dashboard/CentrePickupConfirmations'
import CentreNeedsPanel from '../components/dashboard/CentreNeedsPanel'

const categories = [
  { value: 'BLANKET', label: 'Blankets' },
  { value: 'JACKET', label: 'Jackets' },
  { value: 'SWEATER', label: 'Sweaters' },
  { value: 'OTHER_WINTER_ESSENTIALS', label: 'Other winter essentials' },
]

function addressText(address: ShelterRequest['deliveryAddress'] | undefined) {
  if (!address) return ''
  if (typeof address === 'string') return address
  return [
    address.line1,
    address.city,
    address.region,
    address.postalCode,
    address.country,
  ].filter(Boolean).join(', ')
}

function statusLabel(status: ShelterRequest['status'] | undefined) {
  if (!status) return 'Unknown'
  return status.replaceAll('_', ' ').toLowerCase().replace(/\b\w/g, (letter) =>
    letter.toUpperCase()
  )
}

function uniqueRequests(requestList: ShelterRequest[]) {
  return Array.from(
    new Map(requestList.map((request) => [request.requestId, request])).values()
  )
}

export default function ShelterNeedsPage() {
  const user = useUser()
  const isAdmin = user.role === 'ADMIN'
  const isAssignedCentre = user.role === 'CENTRE' && Boolean(user.centreId)
  const canSubmitRequest =
    user.role === 'CENTRE' && !user.centreId && Boolean(user.organisationName?.trim())
  const [requests, setRequests] = useState<ShelterRequest[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [busyRequestId, setBusyRequestId] = useState<string | null>(null)
  const [refreshKey, setRefreshKey] = useState(0)
  const [centreStatus, setCentreStatus] = useState<'ACTIVE' | 'INACTIVE' | null>(null)
  const [itemCategory, setItemCategory] = useState(categories[0].value)
  const [requestedQty, setRequestedQty] = useState('1')
  const [deliveryAddress, setDeliveryAddress] = useState('')

  const fetchRequests = useCallback(() => {
    if (isAdmin) return listAdminShelterRequests()
    if (isAssignedCentre) return listCentreRequests()
    return listMyShelterRequests()
  }, [isAdmin, isAssignedCentre])

  useEffect(() => {
    let active = true
    async function load() {
      try {
        if (isAssignedCentre) {
          const profile = await getCentreProfile()
          if (!active) return
          setCentreStatus(profile?.status ?? null)
          if (profile?.status === 'INACTIVE') {
            setRequests([])
            setError('')
            setLoading(false)
            return
          }
        } else {
          setCentreStatus(null)
        }

        const result = await fetchRequests()
        if (!active) return
        setRequests(uniqueRequests(result))
        setError('')
        setLoading(false)
      } catch (loadError) {
        if (!active) return
        setError(friendlyMessage(loadError))
        setLoading(false)
      }
    }

    void load()

    return () => {
      active = false
    }
  }, [fetchRequests, isAssignedCentre, refreshKey])

  function refreshRequests() {
    setLoading(true)
    setError('')
    setRefreshKey((current) => current + 1)
  }

  async function submitRequest(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setError('')
    setMessage('')
    setSubmitting(true)

    try {
      const request = await createShelterRequest({
        itemCategory,
        requestedQty: Number(requestedQty),
        deliveryAddress: deliveryAddress.trim(),
      })
      setRequests((current) => uniqueRequests([request, ...current]))
      setMessage('Shelter request submitted.')
      setRequestedQty('1')
      setDeliveryAddress('')
    } catch (submitError) {
      setError(friendlyMessage(submitError))
    } finally {
      setSubmitting(false)
    }
  }

  async function updateStatus(
    requestId: string,
    status: 'UNDER_REVIEW' | 'REJECTED'
  ) {
    setError('')
    setMessage('')
    setBusyRequestId(requestId)

    try {
      await updateAdminShelterRequestStatus(requestId, status)
      setRequests((current) =>
        current.filter((request) => request.requestId !== requestId)
      )
      setMessage(
        status === 'UNDER_REVIEW'
          ? 'Request moved to under review.'
          : 'Request rejected.'
      )
    } catch (updateError) {
      setError(friendlyMessage(updateError))
    } finally {
      setBusyRequestId(null)
    }
  }

  if (loading) return <LoadingState label="Loading shelter requests…" />
  if (error && requests.length === 0) {
    return <ErrorState message={error} onRetry={refreshRequests} />
  }

  const heading = isAdmin
    ? 'Submitted shelter requests'
    : isAssignedCentre
      ? 'Centre intake requests'
      : 'Your shelter requests'
  const awaitingCentreActivation = isAssignedCentre && centreStatus === 'INACTIVE'

  return (
    <>
      <header className="page-header">
        <div>
          <p className="eyebrow">{isAdmin ? 'ADMIN REQUEST REVIEW' : 'SHELTER REQUESTS'}</p>
          <h1>{heading}</h1>
          <p>
            {isAdmin
              ? 'Review submitted requests and move them into review or reject them.'
              : isAssignedCentre
                ? 'Submitted requests available to your assigned collection centre.'
                : 'Submit and track requests for your organization.'}
          </p>
        </div>
        <button className="btn btn-secondary" type="button" onClick={refreshRequests}>
          Refresh
        </button>
      </header>

      {error && <div className="banner banner-warning" role="alert">{error}</div>}
      {message && <div className="banner" role="status">{message}</div>}

      {user.role === 'CENTRE' && (
        <section className="card">
          <h2>Physical centre profile</h2>
          <p className="muted">
            {awaitingCentreActivation
              ? 'Your centre location is awaiting administrator activation.'
              : user.centreId
                ? 'View the status and details of your assigned centre location.'
                : 'Approved distribution centre owners can register their physical location here.'}
          </p>
          <button
            className="btn btn-secondary"
            type="button"
            onClick={() => navigate('/centre/profile')}
          >
            {user.centreId ? 'View centre profile' : 'Create centre profile'}
          </button>
        </section>
      )}

      {isAssignedCentre && centreStatus === 'ACTIVE' && (
        <>
          <CentreNeedsPanel />
          <CentrePickupConfirmations />
        </>
      )}

      {awaitingCentreActivation ? (
        <EmptyState title="Centre activation required" icon={<ClipboardList size={24} />}>
          Centre requests and operations will be available after an administrator activates your location.
        </EmptyState>
      ) : (
        <>
          {canSubmitRequest && (
        <section className="card">
          <h2>Submit a shelter request</h2>
          <p className="muted">
            Each request covers one item category and quantity. Submit another
            request for a different category.
          </p>
          <form className="form" onSubmit={submitRequest}>
            <label>
              Item category
              <select
                value={itemCategory}
                onChange={(event) => setItemCategory(event.target.value)}
                required
              >
                {categories.map((category) => (
                  <option key={category.value} value={category.value}>
                    {category.label}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Quantity requested
              <input
                type="number"
                min="1"
                step="1"
                value={requestedQty}
                onChange={(event) => setRequestedQty(event.target.value)}
                required
              />
            </label>
            <label>
              Delivery address
              <textarea
                value={deliveryAddress}
                onChange={(event) => setDeliveryAddress(event.target.value)}
                required
              />
            </label>
            <div className="button-row">
              <button className="btn btn-primary" type="submit" disabled={submitting}>
                {submitting ? 'Submitting…' : 'Submit request'}
              </button>
            </div>
          </form>
        </section>
          )}

      {user.role === 'CENTRE' && !user.centreId && !canSubmitRequest && (
        <div className="banner banner-warning" role="status">
          This account needs an organization name before it can submit shelter requests.
        </div>
      )}

      {requests.length === 0 ? (
        <EmptyState title="No submitted requests" icon={<ClipboardList size={24} />}>
          {isAdmin
            ? 'There are no requests waiting for review.'
            : isAssignedCentre
              ? 'There are no submitted requests in your centre intake queue.'
              : 'Requests submitted by your organization will appear here.'}
        </EmptyState>
      ) : (
        <div className="card-grid">
          {requests.map((request) => (
            <article className="card" key={request.requestId}>
              <header className="card-header">
                <div>
                  <h2>{(request.itemCategory ?? 'Request').replaceAll('_', ' ')}</h2>
                  <p className="muted">
                    {isAdmin || isAssignedCentre ? request.shelterName : 'Your organization'}
                    {' · '}Request {request.requestId}
                  </p>
                </div>
                <span className="pill">{statusLabel(request.status)}</span>
              </header>

              <dl className="need-numbers">
                <div><dt>Requested</dt><dd>{request.requestedQty}</dd></div>
                <div><dt>Approved</dt><dd>{request.approvedQty ?? 0}</dd></div>
                <div><dt>Delivered</dt><dd>{request.deliveredQty ?? 0}</dd></div>
              </dl>

              {addressText(request.deliveryAddress) && (
                <p className="muted">
                  <MapPin size={16} /> {addressText(request.deliveryAddress)}
                </p>
              )}
              <p className="muted">
                Submitted {new Date(request.createdAt).toLocaleDateString()}
              </p>

              {isAdmin && request.status === 'SUBMITTED' && (
                <>
                  <p className="muted">
                    Approval and fulfilment require the separate inventory-backed workflow.
                  </p>
                  <div className="button-row">
                    <button
                      className="btn btn-primary"
                      type="button"
                      disabled={busyRequestId !== null}
                      onClick={() => void updateStatus(request.requestId, 'UNDER_REVIEW')}
                    >
                      {busyRequestId === request.requestId ? 'Updating…' : 'Start review'}
                    </button>
                    <button
                      className="btn btn-secondary"
                      type="button"
                      disabled={busyRequestId !== null}
                      onClick={() => void updateStatus(request.requestId, 'REJECTED')}
                    >
                      Reject request
                    </button>
                  </div>
                </>
              )}
            </article>
          ))}
        </div>
        )}
        </>
      )}
    </>
  )
}
