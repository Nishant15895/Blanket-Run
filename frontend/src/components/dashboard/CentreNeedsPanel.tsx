import { useEffect, useState, type FormEvent } from 'react'
import { ClipboardList, PackagePlus, RefreshCw, Send, XCircle } from 'lucide-react'
import { useToast } from '../../context/toast'
import { friendlyMessage } from '../../services/errors'
import {
  centreNeedCategoryLabel,
  closeCentreNeed,
  createCentreNeeds,
  listMyCentreNeeds,
  type CentreNeed,
  type CentreNeedCategory,
  type CentreNeedInput,
} from '../../services/authClient'
import { EmptyState, ErrorState, LoadingState } from '../common/States'

const NEED_CATEGORIES: CentreNeedCategory[] = ['BLANKET', 'JACKET', 'SWEATER', 'OTHER_WINTER_ESSENTIALS']

type DraftRow = { qty: string; description: string }

function emptyDraft(): Record<CentreNeedCategory, DraftRow> {
  return {
    BLANKET: { qty: '', description: '' },
    JACKET: { qty: '', description: '' },
    SWEATER: { qty: '', description: '' },
    OTHER_WINTER_ESSENTIALS: { qty: '', description: '' },
  }
}

/**
 * Lets an active collection centre tell donors what it needs. The form takes a quantity for
 * each goods type; every goods type with a quantity becomes its own separate request card.
 */
export default function CentreNeedsPanel() {
  const toast = useToast()
  const [needs, setNeeds] = useState<CentreNeed[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [refreshKey, setRefreshKey] = useState(0)
  const [draft, setDraft] = useState(emptyDraft)
  const [submitting, setSubmitting] = useState(false)
  const [busyNeedId, setBusyNeedId] = useState<string | null>(null)

  useEffect(() => {
    let active = true
    listMyCentreNeeds()
      .then((items) => {
        if (!active) return
        setNeeds(items)
        setError('')
      })
      .catch((loadError: unknown) => {
        if (active) setError(friendlyMessage(loadError))
      })
      .finally(() => {
        if (active) setLoading(false)
      })
    return () => {
      active = false
    }
  }, [refreshKey])

  function refresh() {
    setLoading(true)
    setError('')
    setRefreshKey((current) => current + 1)
  }

  function updateDraft(category: CentreNeedCategory, changes: Partial<DraftRow>) {
    setDraft((current) => ({ ...current, [category]: { ...current[category], ...changes } }))
  }

  async function sendRequest(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const items: CentreNeedInput[] = []
    for (const category of NEED_CATEGORIES) {
      const row = draft[category]
      if (row.qty.trim() === '') continue
      const qty = Number(row.qty)
      if (!Number.isSafeInteger(qty) || qty < 1) {
        toast.show('error', `Enter a whole number of 1 or more for ${centreNeedCategoryLabel(category).toLowerCase()}.`)
        return
      }
      items.push({
        itemCategory: category,
        requestedQty: qty,
        ...(row.description.trim() ? { description: row.description.trim() } : {}),
      })
    }
    if (items.length === 0) {
      toast.show('error', 'Enter a quantity for at least one item type.')
      return
    }

    setSubmitting(true)
    try {
      const createdNeeds = await createCentreNeeds(items)
      setNeeds((current) => [...createdNeeds, ...current])
      setDraft(emptyDraft())
      toast.show(
        'success',
        createdNeeds.length === 1 ? 'Request sent to donors.' : `${createdNeeds.length} requests sent to donors.`
      )
    } catch (submitError) {
      toast.show('error', friendlyMessage(submitError))
    } finally {
      setSubmitting(false)
    }
  }

  async function closeNeed(need: CentreNeed) {
    if (!window.confirm(`Close the request for ${need.requestedQty} ${centreNeedCategoryLabel(need.itemCategory).toLowerCase()}? Donors will no longer see it.`)) {
      return
    }
    setBusyNeedId(need.needId)
    try {
      await closeCentreNeed(need.needId)
      setNeeds((current) => current.map((item) => (
        item.needId === need.needId ? { ...item, status: 'CLOSED' } : item
      )))
      toast.show('success', 'Request closed.')
    } catch (closeError) {
      toast.show('error', friendlyMessage(closeError))
    } finally {
      setBusyNeedId(null)
    }
  }

  const openNeeds = needs.filter((need) => need.status === 'OPEN')
  const closedNeeds = needs.filter((need) => need.status === 'CLOSED')

  return (
    <section className="card centre-needs-panel">
      <header className="card-header">
        <div>
          <h2><PackagePlus size={20} aria-hidden="true" /> Request donations</h2>
          <p className="muted">
            Tell donors what your centre needs. Each item type is sent as a separate request.
          </p>
        </div>
        <button className="btn btn-secondary" type="button" onClick={refresh} disabled={loading}>
          <RefreshCw size={16} /> Refresh
        </button>
      </header>

      <form className="centre-need-form" onSubmit={sendRequest}>
        {NEED_CATEGORIES.map((category) => (
          <div className="centre-need-row" key={category}>
            <label className="centre-need-qty">
              {centreNeedCategoryLabel(category)}
              <input
                type="number"
                min="1"
                step="1"
                inputMode="numeric"
                placeholder="Qty"
                value={draft[category].qty}
                onChange={(event) => updateDraft(category, { qty: event.target.value })}
              />
            </label>
            <label className="centre-need-note">
              Details (optional)
              <input
                type="text"
                maxLength={500}
                placeholder={category === 'OTHER_WINTER_ESSENTIALS' ? 'e.g. gloves, socks, beanies' : 'e.g. sizes, colours'}
                value={draft[category].description}
                onChange={(event) => updateDraft(category, { description: event.target.value })}
              />
            </label>
          </div>
        ))}
        <div className="button-row">
          <button className="btn btn-primary" type="submit" disabled={submitting}>
            <Send size={16} /> {submitting ? 'Sending…' : 'Send request'}
          </button>
        </div>
      </form>

      <h3 className="centre-pickup-heading">
        Your open requests
        <span className="pill">{openNeeds.length}</span>
      </h3>
      {loading && needs.length === 0 ? (
        <LoadingState label="Loading your requests…" />
      ) : error && needs.length === 0 ? (
        <ErrorState message={error} onRetry={refresh} />
      ) : openNeeds.length === 0 ? (
        <EmptyState title="No open requests" icon={<ClipboardList size={24} />}>
          Requests you send will appear here as separate cards, one per item type.
        </EmptyState>
      ) : (
        <div className="card-grid">
          {openNeeds.map((need) => (
            <article className="card centre-need-card" key={need.needId}>
              <header className="card-header">
                <div>
                  <h3>{centreNeedCategoryLabel(need.itemCategory)}</h3>
                  <p className="muted">Sent {new Date(need.createdAt).toLocaleDateString()}</p>
                </div>
                <span className={`pill ${need.remainingQty === 0 ? 'pill-success' : 'pill-warning'}`}>
                  {need.remainingQty === 0 ? 'Fully covered' : 'Open'}
                </span>
              </header>
              <dl className="need-numbers">
                <div><dt>Needed</dt><dd>{need.requestedQty}</dd></div>
                <div><dt>Promised by donors</dt><dd>{need.pledgedQty}</dd></div>
                <div><dt>Still needed</dt><dd>{need.remainingQty}</dd></div>
              </dl>
              {need.description && <p className="centre-need-description">{need.description}</p>}
              <button
                className="btn btn-secondary btn-block"
                type="button"
                disabled={busyNeedId !== null}
                onClick={() => void closeNeed(need)}
              >
                <XCircle size={16} /> {busyNeedId === need.needId ? 'Closing…' : 'Close request'}
              </button>
            </article>
          ))}
        </div>
      )}

      {closedNeeds.length > 0 && (
        <details className="centre-need-closed">
          <summary>Closed requests ({closedNeeds.length})</summary>
          <ul>
            {closedNeeds.map((need) => (
              <li key={need.needId}>
                {centreNeedCategoryLabel(need.itemCategory)}: {need.pledgedQty} of {need.requestedQty} promised
                <span className="muted"> · closed {new Date(need.closedAt ?? need.updatedAt).toLocaleDateString()}</span>
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  )
}
