import { DonationPhotos } from '../common/DonationPhotos'
import { useEffect, useState } from 'react'
import { Bell, BellOff, Check, CheckCheck, CheckCircle2, ClipboardList, MapPin, RefreshCw, TriangleAlert, X } from 'lucide-react'
import { useToast } from '../../context/toast'
import { friendlyMessage } from '../../services/errors'
import {
  confirmCentrePickupReceipt,
  dismissCentreNotifications,
  listCentrePickupNotifications,
  markCentreNotificationsRead,
  listCentrePickupTasks,
  listRecentCentrePickupTasks,
  reportCentrePickupDiscrepancy,
  type CentrePickupNotification,
  type CentrePickupQueueItem,
} from '../../services/authClient'
import { EmptyState, ErrorState, LoadingState } from '../common/States'

type DonationPickupAddress = NonNullable<CentrePickupQueueItem['donation']>['pickupAddress']

function addressText(address: DonationPickupAddress | undefined) {
  if (typeof address === 'string') return address
  if (!address || typeof address !== 'object') return 'Pickup address unavailable'
  return [
    address.line1,
    address.line2,
    address.city,
    address.region,
    address.postalCode,
    address.country,
  ].filter(Boolean).join(', ')
}

function notificationDonationId(notification: CentrePickupNotification) {
  const donationId = notification.details?.donationId
  return typeof donationId === 'string' ? donationId : ''
}

export default function CentrePickupConfirmations() {
  const toast = useToast()
  const [awaitingTasks, setAwaitingTasks] = useState<CentrePickupQueueItem[]>([])
  const [confirmedTasks, setConfirmedTasks] = useState<CentrePickupQueueItem[]>([])
  const [notifications, setNotifications] = useState<CentrePickupNotification[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [notificationError, setNotificationError] = useState('')
  const [busyTaskId, setBusyTaskId] = useState<string | null>(null)
  const [actualQuantities, setActualQuantities] = useState<Record<string, string>>({})
  const [discrepancyReasons, setDiscrepancyReasons] = useState<Record<string, string>>({})
  const [refreshKey, setRefreshKey] = useState(0)
  const [notificationBusy, setNotificationBusy] = useState(false)

  useEffect(() => {
    let active = true

    Promise.all([
      listCentrePickupTasks('AWAITING_CENTRE_CONFIRMATION'),
      listRecentCentrePickupTasks(),
    ])
      .then(([awaiting, confirmed]) => {
        if (!active) return
        setAwaitingTasks(awaiting)
        setConfirmedTasks(confirmed)
        setError('')
      })
      .catch((loadError: unknown) => {
        if (active) setError(friendlyMessage(loadError))
      })
      .finally(() => {
        if (active) setLoading(false)
      })

    listCentrePickupNotifications()
      .then((items) => {
        if (active) {
          setNotifications(items)
          setNotificationError('')
        }
      })
      .catch((loadError: unknown) => {
        if (active) setNotificationError(friendlyMessage(loadError))
      })

    return () => {
      active = false
    }
  }, [refreshKey])

  function refresh() {
    setLoading(true)
    setError('')
    setNotificationError('')
    setRefreshKey((current) => current + 1)
  }

  function quantityFor(item: CentrePickupQueueItem) {
    const stored = actualQuantities[item.task.taskId]
    return stored === undefined
      ? String(item.task.discrepancy?.actualReceivedQty
        ?? item.donation?.quantity
        ?? item.task.quantity
        ?? '')
      : stored
  }

  async function updateNotifications(action: 'read' | 'dismiss', logIds: string[]) {
    if (logIds.length === 0) return
    const previous = notifications
    const ids = new Set(logIds)
    // Optimistic update; roll back if the server rejects it.
    setNotifications((current) => action === 'dismiss'
      ? current.filter((item) => !ids.has(item.logId))
      : current.map((item) => (ids.has(item.logId) ? { ...item, read: true } : item)))
    setNotificationBusy(true)
    try {
      if (action === 'read') await markCentreNotificationsRead(logIds)
      else await dismissCentreNotifications(logIds)
    } catch (actionError) {
      setNotifications(previous)
      toast.show('error', friendlyMessage(actionError))
    } finally {
      setNotificationBusy(false)
    }
  }

  const unreadIds = notifications.filter((item) => !item.read).map((item) => item.logId)
  const readIds = notifications.filter((item) => item.read).map((item) => item.logId)

  async function confirmReceipt(item: CentrePickupQueueItem) {
    if (!item.donation) return
    const actualReceivedQty = Number(quantityFor(item))
    if (!Number.isSafeInteger(actualReceivedQty) || actualReceivedQty !== item.donation.quantity) {
      toast.show('error', 'The quantity must match the donation. Report a discrepancy if it does not.')
      return
    }

    setBusyTaskId(item.task.taskId)
    try {
      await confirmCentrePickupReceipt(item.task.taskId, actualReceivedQty)
      toast.show('success', 'Donation receipt confirmed.')
      refresh()
    } catch (actionError) {
      toast.show('error', friendlyMessage(actionError))
    } finally {
      setBusyTaskId(null)
    }
  }

  async function reportDiscrepancy(item: CentrePickupQueueItem) {
    if (!item.donation) return
    const description = discrepancyReasons[item.task.taskId]?.trim() ?? ''
    const actualReceivedQty = Number(quantityFor(item))
    if (!description) {
      toast.show('error', 'Describe the discrepancy before submitting.')
      return
    }
    if (!Number.isSafeInteger(actualReceivedQty) || actualReceivedQty < 0) {
      toast.show('error', 'Enter a valid actual quantity received.')
      return
    }

    setBusyTaskId(item.task.taskId)
    try {
      await reportCentrePickupDiscrepancy(item.task.taskId, {
        actualReceivedQty,
        description,
      })
      toast.show('success', 'Discrepancy recorded for administrator review.')
      refresh()
    } catch (actionError) {
      toast.show('error', friendlyMessage(actionError))
    } finally {
      setBusyTaskId(null)
    }
  }

  if (loading && awaitingTasks.length === 0 && !error) {
    return <LoadingState label="Loading centre pickup confirmations…" />
  }
  if (error && awaitingTasks.length === 0 && confirmedTasks.length === 0) {
    return <ErrorState message={error} onRetry={refresh} />
  }

  return (
    <section className="card centre-pickup-panel">
      <header className="card-header">
        <div>
          <h2>Donation pickups</h2>
          <p className="muted">Confirm arrivals and review receipt history for your centre.</p>
        </div>
        <button className="btn btn-secondary" type="button" onClick={refresh} disabled={loading}>
          <RefreshCw size={16} /> Refresh
        </button>
      </header>

      {notificationError && (
        <div className="banner banner-warning" role="status">{notificationError}</div>
      )}
      {error && <div className="banner banner-warning" role="alert">{error}</div>}

      {notifications.length > 0 && (
        <section className="centre-arrival-notifications" aria-label="Donation arrival notifications">
          <div className="centre-notification-header">
            <h3>
              <Bell size={17} /> Donations on the way
              {unreadIds.length > 0 && <span className="pill pill-warning">{unreadIds.length} unread</span>}
            </h3>
            <div className="centre-notification-bulk">
              {unreadIds.length > 0 && (
                <button className="btn btn-ghost" type="button" disabled={notificationBusy}
                  onClick={() => void updateNotifications('read', unreadIds)}>
                  <CheckCheck size={16} /> Mark all as read
                </button>
              )}
              {readIds.length > 0 && (
                <button className="btn btn-ghost" type="button" disabled={notificationBusy}
                  onClick={() => void updateNotifications('dismiss', readIds)}>
                  <BellOff size={16} /> Dismiss read
                </button>
              )}
            </div>
          </div>
          {notifications.map((notification) => (
            <div
              className={`banner ${notification.read ? 'centre-notification-read' : 'banner-alert'} centre-notification`}
              key={notification.logId}
              role="status"
            >
              <Bell size={18} aria-hidden="true" />
              <div className="centre-notification-text">
                <strong>{notification.summary}</strong>
                <span>
                  {notification.read ? 'Read · ' : ''}
                  {notificationDonationId(notification)
                    ? `Donation ${notificationDonationId(notification)} · `
                    : ''}
                  {new Date(notification.createdAt).toLocaleString()}
                </span>
              </div>
              <div className="centre-notification-actions">
                {!notification.read && (
                  <button className="btn btn-ghost" type="button" disabled={notificationBusy}
                    onClick={() => void updateNotifications('read', [notification.logId])}>
                    <Check size={16} /> Mark as read
                  </button>
                )}
                <button className="btn btn-ghost" type="button" disabled={notificationBusy}
                  aria-label="Dismiss notification" title="Dismiss"
                  onClick={() => void updateNotifications('dismiss', [notification.logId])}>
                  <X size={16} /> Dismiss
                </button>
              </div>
            </div>
          ))}
        </section>
      )}

      <section>
        <h3 className="centre-pickup-heading">
          Awaiting receipt confirmation
          <span className="pill pill-warning">{awaitingTasks.length}</span>
        </h3>
        {loading && awaitingTasks.length === 0 ? (
          <p className="muted">Loading pickups…</p>
        ) : awaitingTasks.length === 0 ? (
          <EmptyState title="No deliveries awaiting confirmation" icon={<ClipboardList size={24} />}>
            New volunteer deliveries to this centre will appear here.
          </EmptyState>
        ) : (
          <div className="card-grid">
            {awaitingTasks.map((item) => {
              const { task, donation, volunteer } = item
              const expectedQty = donation?.quantity
              const actualReceivedQty = Number(quantityFor(item))
              const quantityMatches = expectedQty !== undefined
                && Number.isSafeInteger(actualReceivedQty)
                && actualReceivedQty === expectedQty
              const busy = busyTaskId === task.taskId

              return (
                <article className="card centre-pickup-task" key={task.taskId}>
                  <header className="card-header">
                    <div>
                      <h3>{donation?.itemCategory.replaceAll('_', ' ') ?? 'Donation pickup'}</h3>
                      <p className="muted">Donation {task.relatedRecordId}</p>
                    </div>
                    <span className="status-badge status-awaiting_centre_confirmation">
                      Awaiting centre confirmation
                    </span>
                  </header>
                  <p><strong>Task:</strong> {task.taskId}</p>
                  <p><strong>Quantity expected:</strong> {expectedQty ?? task.quantity ?? 'Unknown'}</p>
                  <p>
                    <strong>Volunteer:</strong> {volunteer?.fullName ?? 'Volunteer details unavailable'}
                    {volunteer?.phone ? ` · ${volunteer.phone}` : ''}
                  </p>
                  <p className="muted centre-pickup-address">
                    <MapPin size={16} /> {addressText(donation?.pickupAddress)}
                  </p>
                  {donation?.condition && <p><strong>Condition:</strong> {donation.condition}</p>}
                  {donation?.description && <p>{donation.description}</p>}
                  {donation && <DonationPhotos donationId={donation.donationId} photoCount={donation.photoCount ?? 0} />}

                  {task.discrepancy && (
                    <div className="banner banner-warning" role="status">
                      <TriangleAlert size={18} />
                      <span>
                        Discrepancy reported: {task.discrepancy.description}
                        {' · '}Awaiting administrator review.
                      </span>
                    </div>
                  )}

                  <label className="centre-pickup-field">
                    Actual quantity received
                    <input
                      type="number"
                      min="0"
                      step="1"
                      value={quantityFor(item)}
                      onChange={(event) => setActualQuantities((current) => ({
                        ...current,
                        [task.taskId]: event.target.value,
                      }))}
                      disabled={busy}
                    />
                  </label>
                  {!quantityMatches && (
                    <p className="muted">
                      Quantity differs from the donation. Report a discrepancy instead of confirming receipt.
                    </p>
                  )}
                  {!task.discrepancy && (
                    <label className="centre-pickup-field">
                      Discrepancy details (if needed)
                      <textarea
                        value={discrepancyReasons[task.taskId] ?? ''}
                        onChange={(event) => setDiscrepancyReasons((current) => ({
                          ...current,
                          [task.taskId]: event.target.value,
                        }))}
                        maxLength={1000}
                        placeholder="Describe missing, damaged, or incorrect items"
                        disabled={busy}
                      />
                    </label>
                  )}
                  <div className="button-row centre-pickup-actions">
                    <button
                      className="btn btn-primary"
                      type="button"
                      onClick={() => void confirmReceipt(item)}
                      disabled={busy || !quantityMatches}
                    >
                      <CheckCircle2 size={18} />
                      {busy ? 'Updating…' : 'Confirm Receipt'}
                    </button>
                    {!task.discrepancy && (
                      <button
                        className="btn btn-secondary"
                        type="button"
                        onClick={() => void reportDiscrepancy(item)}
                        disabled={busy || !(discrepancyReasons[task.taskId]?.trim())}
                      >
                        <TriangleAlert size={18} />
                        Report Discrepancy
                      </button>
                    )}
                  </div>
                </article>
              )
            })}
          </div>
        )}
      </section>

      <section>
        <h3 className="centre-pickup-heading">Recently confirmed receipts</h3>
        {confirmedTasks.length === 0 ? (
          <p className="muted">Confirmed donation receipts will appear here.</p>
        ) : (
          <div className="centre-receipt-history">
            {confirmedTasks.map(({ task, donation }) => (
              <article className="centre-receipt-row" key={task.taskId}>
                <div>
                  <strong>{donation?.itemCategory.replaceAll('_', ' ') ?? 'Donation pickup'}</strong>
                  <small>Donation {task.relatedRecordId} · Task {task.taskId}</small>
                  <small>
                    Confirmed {task.receivedAt ? new Date(task.receivedAt).toLocaleString() : '—'}
                  </small>
                  {donation && <DonationPhotos donationId={donation.donationId} photoCount={donation.photoCount ?? 0} />}
                </div>
                <span className="status-badge status-completed">Completed</span>
              </article>
            ))}
          </div>
        )}
      </section>
    </section>
  )
}
