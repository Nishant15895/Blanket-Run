import { useState } from 'react'
import { ArrowRight, ClipboardList, Hand, MapPin, Snowflake } from 'lucide-react'
import { can } from '../auth/permissions'
import { useUser } from '../context/auth'
import { useToast } from '../context/toast'
import { combineStatus, useLiveList } from '../hooks/useLiveList'
import { useVolunteerNames } from '../hooks/useVolunteerNames'
import { navigate } from '../router'
import { dataClient } from '../services/dataClient'
import { friendlyMessage, isAppError } from '../services/errors'
import { itemLabel, type Bundle, type BundleStatus, type Need } from '../types'
import StatusBadge from '../components/common/StatusBadge'
import { EmptyState, ErrorState, LoadingState } from '../components/common/States'

const FILTERS: { key: string; label: string; statuses: BundleStatus[] }[] = [
  { key: 'available', label: 'Available', statuses: ['AVAILABLE'] },
  { key: 'moving', label: 'On the move', statuses: ['CLAIMED', 'PICKED_UP'] },
  { key: 'delivered', label: 'Delivered', statuses: ['DELIVERED'] },
]

export default function PickupBoardPage() {
  const user = useUser()
  const toast = useToast()
  // Freezing ignores live updates, so this tab keeps a stale view. Claim the same bundle in
  // another tab, then claim it here: the version check rejects the second claim.
  const [frozen, setFrozen] = useState(false)
  const bundles = useLiveList('Bundle', { paused: frozen })
  const needs = useLiveList('Need', { paused: frozen })
  const points = useLiveList('CollectionPoint')
  const shelters = useLiveList('Shelter')
  const status = combineStatus(bundles, needs, points, shelters)
  const [filter, setFilter] = useState(FILTERS[0].key)
  const [claimingId, setClaimingId] = useState<string | null>(null)
  const canClaim = can.claimBundles(user)
  const names = useVolunteerNames(bundles.items.map((bundle) => bundle.claimedBy))

  async function claim(bundle: Bundle) {
    setClaimingId(bundle.id)
    try {
      // Send the version we SEE. If anyone claimed it since, the server rejects this claim.
      await dataClient.mutations.claimBundle(bundle.id, bundle.version)
      toast.show('success', `Claimed! ${bundle.qty} ${itemLabel(bundle.itemType, bundle.qty)} added to My Route.`)
    } catch (error) {
      toast.show('error', friendlyMessage(error))
      if (isAppError(error, 'ALREADY_CLAIMED') || isAppError(error, 'NEED_FILLED')) {
        // Our view was stale. Unfreeze, or reload, to show the truth.
        if (frozen) setFrozen(false)
        else { bundles.reload(); needs.reload() }
      }
    } finally {
      setClaimingId(null)
    }
  }

  if (status.loading) return <LoadingState label="Loading the pickup board…" />
  if (status.error) return <ErrorState message={status.error} onRetry={status.reload} />

  const active = FILTERS.find((entry) => entry.key === filter) ?? FILTERS[0]
  const visible = bundles.items
    .filter((bundle) => active.statuses.includes(bundle.status))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))

  const needFor = (bundle: Bundle): Need | undefined =>
    needs.items.find((need) => need.shelterId === bundle.targetShelterId && need.itemType === bundle.itemType)

  return (
    <>
      <header className="page-header">
        <div>
          <p className="eyebrow">PICKUP BOARD</p>
          <h1>Bundles ready for a volunteer</h1>
          <p>This board updates live. When someone claims a bundle in another tab or on another phone, you see it here right away.</p>
        </div>
        <div className="live-controls">
          <span className={frozen ? 'live-indicator paused' : 'live-indicator'}><i aria-hidden="true" />{frozen ? 'Live updates paused' : 'Live'}</span>
          <label className="switch" title="Ignore live updates so this tab keeps a stale view. Used to demo the double-claim race.">
            <input type="checkbox" checked={frozen} onChange={(event) => setFrozen(event.target.checked)} />
            <span aria-hidden="true" />
            <Snowflake size={16} /> Freeze board (race demo)
          </label>
        </div>
      </header>

      <div className="tabs" role="tablist" aria-label="Filter bundles">
        {FILTERS.map((entry) => {
          const count = bundles.items.filter((bundle) => entry.statuses.includes(bundle.status)).length
          return (
            <button key={entry.key} role="tab" aria-selected={filter === entry.key} className={filter === entry.key ? 'active' : ''} type="button" onClick={() => setFilter(entry.key)}>
              {entry.label} <span>{count}</span>
            </button>
          )
        })}
      </div>

      {visible.length === 0
        ? <EmptyState title={filter === 'available' ? 'Every bundle has a volunteer' : 'Nothing here yet'} icon={<ClipboardList size={24} />}>
          {filter === 'available' ? 'New bundles appear here as soon as a coordinator adds them.' : 'Bundles show up here as they move.'}
        </EmptyState>
        : (
          <div className="card-grid">
            {visible.map((bundle) => {
              const point = points.items.find((entry) => entry.id === bundle.pointId)
              const shelter = shelters.items.find((entry) => entry.id === bundle.targetShelterId)
              const need = needFor(bundle)
              const open = need ? need.qtyNeeded - need.qtyPledged : 0
              const mine = bundle.claimedBy === user.id
              return (
                <article key={bundle.id} className={`card bundle-card status-border-${bundle.status.toLowerCase()}`}>
                  <header className="card-header">
                    <div>
                      <h2>{bundle.qty} {itemLabel(bundle.itemType, bundle.qty)}</h2>
                      <p className="muted">Size {bundle.size} · #{bundle.id}</p>
                    </div>
                    <StatusBadge status={bundle.status} />
                  </header>

                  <ol className="route-line">
                    <li><MapPin size={18} /><span><small>Pick up from</small><strong>{point?.name ?? 'Unknown point'}</strong><small>{point?.address}</small></span></li>
                    <li><ArrowRight size={18} /><span><small>Deliver to</small><strong>{shelter?.name ?? 'Unknown shelter'}</strong><small>{shelter?.address}</small></span></li>
                  </ol>

                  {bundle.status === 'AVAILABLE' && need && (
                    <p className={open >= bundle.qty ? 'need-hint' : 'need-hint warn'}>
                      {open >= bundle.qty
                        ? `${shelter?.name ?? 'The shelter'} still needs ${open} ${itemLabel(bundle.itemType, open)}.`
                        : `${shelter?.name ?? 'The shelter'} only needs ${Math.max(0, open)} more right now.`}
                    </p>
                  )}

                  {bundle.status === 'AVAILABLE' && canClaim && (
                    <button className="btn btn-primary btn-block btn-large" type="button" disabled={claimingId !== null} onClick={() => claim(bundle)}>
                      <Hand size={20} /> {claimingId === bundle.id ? 'Claiming…' : 'Claim this bundle'}
                    </button>
                  )}
                  {bundle.status !== 'AVAILABLE' && bundle.claimedBy && (
                    <p className="claimed-by">
                      {mine ? 'You claimed this.' : `Claimed by ${names[bundle.claimedBy] ?? 'another volunteer'}.`}
                      {mine && bundle.status !== 'DELIVERED' && <button className="link-button" type="button" onClick={() => navigate('/route')}>Open My Route <ArrowRight size={14} /></button>}
                    </p>
                  )}
                </article>
              )
            })}
          </div>
        )}
    </>
  )
}
