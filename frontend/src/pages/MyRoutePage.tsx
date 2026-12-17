import { useState } from 'react'
import { AlertTriangle, CheckCircle2, MapPin, Navigation, PackageCheck, Route, Undo2 } from 'lucide-react'
import { can } from '../auth/permissions'
import { useUser } from '../context/auth'
import { useToast } from '../context/toast'
import { combineStatus, useLiveList } from '../hooks/useLiveList'
import { useVolunteerNames } from '../hooks/useVolunteerNames'
import { navigate } from '../router'
import { dataClient } from '../services/dataClient'
import { friendlyMessage } from '../services/errors'
import { itemLabel, type Bundle, type Claim, type CollectionPoint, type Need, type Shelter } from '../types'
import StatusBadge from '../components/common/StatusBadge'
import { EmptyState, ErrorState, LoadingState } from '../components/common/States'

interface Stop {
  claim: Claim
  bundle: Bundle
  point?: CollectionPoint
  shelter?: Shelter
  need?: Need
  /** The shelter lowered its need below this bundle's size: delivering will reroute. */
  needDropped: boolean
}

export default function MyRoutePage() {
  const user = useUser()
  const toast = useToast()
  const claims = useLiveList('Claim')
  const bundles = useLiveList('Bundle')
  const needs = useLiveList('Need')
  const points = useLiveList('CollectionPoint')
  const shelters = useLiveList('Shelter')
  const status = combineStatus(claims, bundles, needs, points, shelters)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [noDemand, setNoDemand] = useState<Set<string>>(new Set())
  const isVolunteer = can.claimBundles(user)
  const names = useVolunteerNames(claims.items.map((claim) => claim.volunteerId))

  if (status.loading) return <LoadingState label="Loading your route…" />
  if (status.error) return <ErrorState message={status.error} onRetry={status.reload} />

  // Volunteers see their own claims. Coordinators get a read-only view of every active claim.
  const relevant = claims.items.filter((claim) => !isVolunteer || claim.volunteerId === user.id)
  const toStop = (claim: Claim): Stop | null => {
    const bundle = bundles.items.find((entry) => entry.id === claim.bundleId)
    if (!bundle) return null
    const need = needs.items.find((entry) => entry.shelterId === claim.shelterId && entry.itemType === bundle.itemType)
    return {
      claim,
      bundle,
      point: points.items.find((entry) => entry.id === bundle.pointId),
      shelter: shelters.items.find((entry) => entry.id === claim.shelterId),
      need,
      needDropped: !need || need.qtyNeeded < bundle.qty,
    }
  }
  const stops = relevant
    .filter((claim) => claim.status === 'CLAIMED' || claim.status === 'PICKED_UP')
    .map(toStop).filter((stop): stop is Stop => stop !== null)
    .sort((a, b) => a.claim.claimedAt.localeCompare(b.claim.claimedAt))
  const delivered = relevant
    .filter((claim) => claim.status === 'DELIVERED')
    .map(toStop).filter((stop): stop is Stop => stop !== null)
    .sort((a, b) => (b.claim.deliveredAt ?? '').localeCompare(a.claim.deliveredAt ?? ''))
    .slice(0, 5)
  const alerts = stops.filter((stop) => stop.needDropped || stop.claim.reroutedFrom || noDemand.has(stop.claim.id))
  const shelterName = (id: string | null) => shelters.items.find((shelter) => shelter.id === id)?.name ?? 'the shelter'


  async function run(claimId: string, action: () => Promise<void>) {
    setBusyId(claimId)
    try {
      await action()
    } catch (error) {
      toast.show('error', friendlyMessage(error))
    } finally {
      setBusyId(null)
    }
  }

  const pickUp = (stop: Stop) => run(stop.claim.id, async () => {
    await dataClient.mutations.markPickedUp(stop.claim.id)
    toast.show('success', `Picked up. Next stop: ${stop.shelter?.name ?? 'the shelter'}.`)
  })

  const deliver = (stop: Stop) => run(stop.claim.id, async () => {
    const result = await dataClient.mutations.completeDelivery(stop.claim.id)
    if (result.delivered) {
      toast.show('success', `Delivered to ${stop.shelter?.name ?? 'the shelter'}. Thank you!`)
    } else if (result.rerouteTo) {
      toast.show('info', `New stop: ${result.rerouteTo.name}. They still need these.`)
    } else {
      setNoDemand((current) => new Set(current).add(stop.claim.id))
      toast.show('info', 'No shelter needs these right now. Please return them to the collection point.')
    }
  })

  const giveBack = (stop: Stop) => run(stop.claim.id, async () => {
    await dataClient.mutations.releaseClaim(stop.claim.id)
    toast.show('success', 'Bundle released. It’s back on the Pickup Board.')
  })

  return (
    <>
      <header className="page-header">
        <div>
          <p className="eyebrow">MY ROUTE</p>
          <h1>{isVolunteer ? 'Your pickups and drop-offs' : 'Every active pickup'}</h1>
          <p>{isVolunteer ? 'Tap “Picked up” at the collection point and “Delivered” at the shelter.' : 'A read-only view of what volunteers are carrying right now.'}</p>
        </div>
      </header>

      {alerts.length > 0 && (
        <div className="banner banner-alert" role="alert">
          <AlertTriangle size={24} aria-hidden="true" />
          <div>
            <strong>{alerts.length === 1 ? 'A shelter’s needs changed on your route' : `${alerts.length} stops on your route changed`}</strong>
            <ul>
              {alerts.map((stop) => (
                <li key={stop.claim.id}>
                  {noDemand.has(stop.claim.id)
                    ? <>No shelter needs these {stop.bundle.qty} {itemLabel(stop.bundle.itemType, stop.bundle.qty)} right now. Please return them to <strong>{stop.point?.name ?? 'the collection point'}</strong>.</>
                    : stop.needDropped
                      ? <><strong>{stop.shelter?.name}</strong> now needs only {stop.need?.qtyNeeded ?? 0} {itemLabel(stop.bundle.itemType)}, but you’re carrying {stop.bundle.qty}. When you tap “Delivered”, we’ll send you to the nearest shelter that still needs them.</>
                      : <>Rerouted from {shelterName(stop.claim.reroutedFrom)}. Take the {itemLabel(stop.bundle.itemType)} to <strong>{stop.shelter?.name}</strong> ({stop.shelter?.address}) instead.</>}
                </li>
              ))}
            </ul>
          </div>
        </div>
      )}

      {stops.length === 0
        ? (
          <EmptyState title={isVolunteer ? 'Your route is empty' : 'No active pickups'} icon={<Route size={24} />}>
            {isVolunteer ? 'Claim a bundle on the Pickup Board and it will appear here.' : 'Claimed bundles will appear here.'}
          </EmptyState>
        )
        : (
          <div className="card-grid">
            {stops.map((stop) => {
              const mine = stop.claim.volunteerId === user.id
              const busy = busyId === stop.claim.id
              const pickedUp = stop.claim.status === 'PICKED_UP'
              return (
                <article key={stop.claim.id} className={stop.needDropped || noDemand.has(stop.claim.id) ? 'card stop-card attention' : 'card stop-card'}>
                  <header className="card-header">
                    <div>
                      <h2>{stop.bundle.qty} {itemLabel(stop.bundle.itemType, stop.bundle.qty)} · {stop.bundle.size}</h2>
                      <p className="muted">{mine ? 'Your claim' : `Claimed by ${names[stop.claim.volunteerId] ?? 'a volunteer'}`} · #{stop.bundle.id}</p>
                    </div>
                    <StatusBadge status={stop.claim.status} />
                  </header>

                  <ol className="route-steps">
                    <li className={pickedUp ? 'done' : 'current'}>
                      <span className="step-dot">{pickedUp ? <CheckCircle2 size={18} /> : '1'}</span>
                      <span><small>Pick up from</small><strong>{stop.point?.name}</strong><small><MapPin size={14} /> {stop.point?.address}</small></span>
                    </li>
                    <li className={pickedUp ? 'current' : ''}>
                      <span className="step-dot">2</span>
                      <span><small>Deliver to</small><strong>{stop.shelter?.name}</strong><small><MapPin size={14} /> {stop.shelter?.address}</small>
                        {stop.claim.reroutedFrom && <em className="rerouted-tag"><Navigation size={14} /> Rerouted</em>}
                      </span>
                    </li>
                  </ol>

                  {mine && isVolunteer && (
                    <div className="button-row">
                      {!pickedUp && <button className="btn btn-primary btn-large" type="button" disabled={busy} onClick={() => pickUp(stop)}><PackageCheck size={20} /> {busy ? 'Saving…' : 'Picked up'}</button>}
                      {pickedUp && !noDemand.has(stop.claim.id) && <button className="btn btn-primary btn-large" type="button" disabled={busy} onClick={() => deliver(stop)}><CheckCircle2 size={20} /> {busy ? 'Checking the shelter…' : 'Delivered'}</button>}
                      <button className={noDemand.has(stop.claim.id) ? 'btn btn-primary btn-large' : 'btn btn-ghost'} type="button" disabled={busy}
                        onClick={() => { if (noDemand.has(stop.claim.id) || window.confirm('Give this bundle back so another volunteer can take it?')) void giveBack(stop) }}>
                        <Undo2 size={18} /> {noDemand.has(stop.claim.id) ? 'Returned to collection point' : 'Give it back'}
                      </button>
                    </div>
                  )}
                </article>
              )
            })}
          </div>
        )}

      {isVolunteer && stops.length === 0 && <button className="btn btn-primary btn-large center" type="button" onClick={() => navigate('/board')}>Go to the Pickup Board</button>}

      {delivered.length > 0 && (
        <section className="history">
          <h2>Recently delivered</h2>
          <ul>
            {delivered.map((stop) => (
              <li key={stop.claim.id}><CheckCircle2 size={18} /> {stop.bundle.qty} {itemLabel(stop.bundle.itemType, stop.bundle.qty)} to {stop.shelter?.name}</li>
            ))}
          </ul>
        </section>
      )}
    </>
  )
}
