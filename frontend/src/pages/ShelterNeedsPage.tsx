
import { useState, type FormEvent } from 'react'
import { HeartHandshake, MapPin } from 'lucide-react'
import { can } from '../auth/permissions'
import { useUser } from '../context/auth'
import { useToast } from '../context/toast'
import { combineStatus, useLiveList } from '../hooks/useLiveList'
import { dataClient } from '../services/dataClient'
import { friendlyMessage, isAppError } from '../services/errors'
import { itemLabel, type Need, type Shelter } from '../types'
import { EmptyState, ErrorState, LoadingState } from '../components/common/States'

export default function ShelterNeedsPage() {
  const user = useUser()
  const shelters = useLiveList('Shelter')
  const needs = useLiveList('Need')
  const status = combineStatus(shelters, needs)

  if (status.loading) return <LoadingState label="Loading shelter needs…" />
  if (status.error) return <ErrorState message={status.error} onRetry={status.reload} />

  // The legacy demo Shelter records use their IDs as the centre association.
  const ordered = [...shelters.items].sort(
    (a, b) =>
      Number(b.id === user.centreId) - Number(a.id === user.centreId)
  )

  return (
    <>
      <header className="page-header">
        <div>
          <p className="eyebrow">SHELTER NEEDS</p>
          <h1>Where warmth is needed</h1>
          <p>
            <strong>Pledged</strong> means volunteers have claimed it and it’s
            on the way. <strong>Open</strong> is what still needs a volunteer.
          </p>
        </div>
      </header>

      {ordered.length === 0 ? (
        <EmptyState title="No shelters yet" icon={<HeartHandshake size={24} />}>
          Shelters will appear here once they’re added.
        </EmptyState>
      ) : (
        <div className="card-grid">
          {ordered.map((shelter) => (
            <ShelterCard
              key={shelter.id}
              shelter={shelter}
              needs={needs.items.filter((need) => need.shelterId === shelter.id)}
              editable={can.editNeedsOf(user, shelter.id)}
              onConflict={needs.reload}
            />
          ))}
        </div>
      )}
    </>
  )
}

function ShelterCard({
  shelter,
  needs,
  editable,
  onConflict,
}: {
  shelter: Shelter
  needs: Need[]
  editable: boolean
  onConflict: () => void
}) {
  return (
    <article className={editable ? 'card shelter-card mine' : 'card shelter-card'}>
      <header className="card-header">
        <div>
          <h2>{shelter.name}</h2>
          <p className="muted"><MapPin size={16} /> {shelter.address}</p>
        </div>
        {editable && <span className="pill">Your centre</span>}
      </header>

      {needs.length === 0 && <p className="muted">No needs listed right now.</p>}

      {needs.map((need) => (
        <NeedRow
          key={need.id}
          need={need}
          editable={editable}
          onConflict={onConflict}
        />
      ))}
    </article>
  )
}

function NeedRow({
  need,
  editable,
  onConflict,
}: {
  need: Need
  editable: boolean
  onConflict: () => void
}) {
  const toast = useToast()
  const [draft, setDraft] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const open = Math.max(0, need.qtyNeeded - need.qtyPledged)
  const pledgedPct = need.qtyNeeded
    ? Math.min(100, (need.qtyPledged / need.qtyNeeded) * 100)
    : 100
  const draftQty = draft === null ? need.qtyNeeded : Number(draft)

  async function save(event: FormEvent) {
    event.preventDefault()
    setBusy(true)

    try {
      await dataClient.models.Need.update({
        id: need.id,
        version: need.version,
        qtyNeeded: draftQty,
      })
      toast.show('success', `${itemLabel(need.itemType)} need updated.`)
      setDraft(null)
    } catch (error) {
      toast.show('error', friendlyMessage(error))
      if (isAppError(error, 'CONFLICT')) {
        onConflict()
        setDraft(null)
      }
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="need-row">
      <div className="need-head">
        <h3>{itemLabel(need.itemType)}</h3>
        {open === 0
          ? <span className="pill pill-success">Covered</span>
          : <span className="pill pill-warning">{open} open</span>}
      </div>

      <div
        className="progress"
        role="img"
        aria-label={`${need.qtyPledged} of ${need.qtyNeeded} pledged`}
      >
        <span style={{ width: `${pledgedPct}%` }} />
      </div>

      <dl className="need-numbers">
        <div><dt>Needed</dt><dd>{need.qtyNeeded}</dd></div>
        <div><dt>Pledged</dt><dd>{need.qtyPledged}</dd></div>
        <div><dt>Still open</dt><dd>{open}</dd></div>
      </dl>

      {editable && draft === null && (
        <button
          className="btn btn-secondary btn-block"
          type="button"
          onClick={() => setDraft(String(need.qtyNeeded))}
        >
          Change how many we need
        </button>
      )}

      {editable && draft !== null && (
        <form className="need-edit" onSubmit={save}>
          <label>
            How many {itemLabel(need.itemType)} do you need in total?
            <input
              type="number"
              min={0}
              max={10000}
              required
              inputMode="numeric"
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              autoFocus
            />
          </label>

          {draftQty < need.qtyPledged && (
            <p className="banner banner-warning small">
              {need.qtyPledged} are already on the way. Volunteers whose
              bundle no longer fits will be rerouted to another shelter when
              they arrive.
            </p>
          )}

          <div className="button-row">
            <button className="btn btn-primary" type="submit" disabled={busy}>
              {busy ? 'Saving…' : 'Save'}
            </button>
            <button
              className="btn btn-ghost"
              type="button"
              disabled={busy}
              onClick={() => setDraft(null)}
            >
              Cancel
            </button>
          </div>
        </form>
      )}
    </section>
  )
}
