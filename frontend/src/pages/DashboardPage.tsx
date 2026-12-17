import { useState, type FormEvent } from 'react'
import { Boxes, HeartHandshake, MapPin, Pencil, Plus, Shirt, Truck, Warehouse } from 'lucide-react'
import { can } from '../auth/permissions'
import { useUser } from '../context/auth'
import { useToast } from '../context/toast'
import { combineStatus, useLiveList } from '../hooks/useLiveList'
import { dataClient } from '../services/dataClient'
import { friendlyMessage, isAppError } from '../services/errors'
import { ITEM_TYPES, SIZES, itemLabel, type Bundle, type CollectionPoint, type ItemType, type Shelter } from '../types'
import MetricCard from '../components/dashboard/MetricCard'
import Modal from '../components/common/Modal'
import StatusBadge from '../components/common/StatusBadge'
import { EmptyState, ErrorState, LoadingState } from '../components/common/States'

const sum = (bundles: Bundle[]) => bundles.reduce((total, bundle) => total + bundle.qty, 0)

type Editing =
  | { kind: 'point'; point?: CollectionPoint }
  | { kind: 'bundle'; bundle?: Bundle; pointId: string }
  | null

export default function DashboardPage() {
  const user = useUser()
  const points = useLiveList('CollectionPoint')
  const bundles = useLiveList('Bundle')
  const shelters = useLiveList('Shelter')
  const needs = useLiveList('Need')
  const status = combineStatus(points, bundles, shelters, needs)
  const [editing, setEditing] = useState<Editing>(null)
  const isCoordinator = can.manageInventory(user)

  if (status.loading) return <LoadingState label="Loading collection points…" />
  if (status.error) return <ErrorState message={status.error} onRetry={status.reload} />

  const available = bundles.items.filter((bundle) => bundle.status === 'AVAILABLE')
  const inTransit = bundles.items.filter((bundle) => bundle.status === 'CLAIMED' || bundle.status === 'PICKED_UP')
  const openNeed = needs.items.reduce((total, need) => total + Math.max(0, need.qtyNeeded - need.qtyPledged), 0)

  return (
    <>
      <header className="page-header">
        <div>
          <p className="eyebrow">DASHBOARD</p>
          <h1>What’s ready to move</h1>
          <p>Stock at each collection point, counted from bundles that are still available.</p>
        </div>
        {isCoordinator && <button className="btn btn-primary" type="button" onClick={() => setEditing({ kind: 'point' })}><Plus size={20} /> Add collection point</button>}
      </header>

      <div className="metrics-grid">
        <MetricCard label="Blankets available" value={sum(available.filter((bundle) => bundle.itemType === 'blanket'))} note="Across all points" icon={Boxes} />
        <MetricCard label="Jackets available" value={sum(available.filter((bundle) => bundle.itemType === 'jacket'))} note="Across all points" icon={Shirt} tone="violet" />
        <MetricCard label="Still needed" value={openNeed} note="Open need at shelters" icon={HeartHandshake} tone="orange" />
        <MetricCard label="On the way" value={sum(inTransit)} note={`${inTransit.length} claimed bundles`} icon={Truck} tone="green" />
      </div>

      {points.items.length === 0
        ? <EmptyState title="No collection points yet" icon={<Warehouse size={24} />}>{isCoordinator ? 'Add the first collection point to start tracking stock.' : 'A coordinator hasn’t added any collection points yet.'}</EmptyState>
        : (
          <div className="card-grid">
            {points.items.map((point) => (
              <PointCard
                key={point.id}
                point={point}
                bundles={bundles.items.filter((bundle) => bundle.pointId === point.id)}
                shelters={shelters.items}
                canManage={isCoordinator}
                onEditPoint={() => setEditing({ kind: 'point', point })}
                onAddBundle={() => setEditing({ kind: 'bundle', pointId: point.id })}
                onEditBundle={(bundle) => setEditing({ kind: 'bundle', bundle, pointId: point.id })}
              />
            ))}
          </div>
        )}

      {editing?.kind === 'point' && <PointForm point={editing.point} onClose={() => setEditing(null)} />}
      {editing?.kind === 'bundle' && (
        <BundleForm bundle={editing.bundle} pointId={editing.pointId} points={points.items} shelters={shelters.items}
          onClose={() => setEditing(null)} onConflict={bundles.reload} />
      )}
    </>
  )
}

interface PointCardProps {
  point: CollectionPoint
  bundles: Bundle[]
  shelters: Shelter[]
  canManage: boolean
  onEditPoint: () => void
  onAddBundle: () => void
  onEditBundle: (bundle: Bundle) => void
}

function PointCard({ point, bundles, shelters, canManage, onEditPoint, onAddBundle, onEditBundle }: PointCardProps) {
  const available = bundles.filter((bundle) => bundle.status === 'AVAILABLE')
  const awaitingPickup = bundles.filter((bundle) => bundle.status === 'CLAIMED')
  const shelterName = (id: string) => shelters.find((shelter) => shelter.id === id)?.name ?? 'Unknown shelter'

  return (
    <article className="card point-card">
      <header className="card-header">
        <div>
          <h2>{point.name}</h2>
          <p className="muted"><MapPin size={16} /> {point.address}</p>
        </div>
        {canManage && <button className="icon-button" type="button" aria-label={`Edit ${point.name}`} onClick={onEditPoint}><Pencil size={18} /></button>}
      </header>

      {ITEM_TYPES.map((itemType) => {
        const ofType = available.filter((bundle) => bundle.itemType === itemType)
        return (
          <section key={itemType} className="stock-row">
            <h3>{itemLabel(itemType)} <span>{sum(ofType)}</span></h3>
            <div className="size-chips">
              {SIZES[itemType].map((size) => {
                const qty = sum(ofType.filter((bundle) => bundle.size === size))
                return <span key={size} className={qty ? 'size-chip' : 'size-chip empty'}>{size} <strong>{qty}</strong></span>
              })}
            </div>
          </section>
        )
      })}

      {awaitingPickup.length > 0 && <p className="muted small">{sum(awaitingPickup)} more items are claimed and waiting for pickup.</p>}

      {canManage && (
        <section className="bundle-list">
          <h3>Bundles here</h3>
          {[...available, ...awaitingPickup].length === 0 && <p className="muted small">No bundles at this point.</p>}
          <ul>
            {[...available, ...awaitingPickup].map((bundle) => (
              <li key={bundle.id}>
                <span>
                  <strong>{bundle.qty} × {bundle.size} {itemLabel(bundle.itemType, bundle.qty)}</strong>
                  <small>for {shelterName(bundle.targetShelterId)}</small>
                </span>
                <StatusBadge status={bundle.status} />
                {bundle.status === 'AVAILABLE' && <button className="icon-button" type="button" aria-label={`Edit bundle ${bundle.id}`} onClick={() => onEditBundle(bundle)}><Pencil size={18} /></button>}
              </li>
            ))}
          </ul>
          <button className="btn btn-secondary btn-block" type="button" onClick={onAddBundle}><Plus size={20} /> Add bundle</button>
        </section>
      )}
    </article>
  )
}

function PointForm({ point, onClose }: { point?: CollectionPoint; onClose: () => void }) {
  const toast = useToast()
  const [name, setName] = useState(point?.name ?? '')
  const [address, setAddress] = useState(point?.address ?? '')
  const [busy, setBusy] = useState(false)

  async function submit(event: FormEvent) {
    event.preventDefault()
    setBusy(true)
    try {
      if (point) await dataClient.models.CollectionPoint.update({ id: point.id, name, address })
      else await dataClient.models.CollectionPoint.create({ name, address })
      toast.show('success', point ? 'Collection point updated.' : 'Collection point added.')
      onClose()
    } catch (error) {
      toast.show('error', friendlyMessage(error))
      setBusy(false)
    }
  }

  return (
    <Modal title={point ? 'Edit collection point' : 'Add collection point'} onClose={onClose}>
      <form className="form" onSubmit={submit}>
        <label>Name<input required value={name} onChange={(event) => setName(event.target.value)} /></label>
        <label>Address<input required value={address} onChange={(event) => setAddress(event.target.value)} /></label>
        <button className="btn btn-primary btn-block" type="submit" disabled={busy}>{busy ? 'Saving…' : 'Save'}</button>
      </form>
    </Modal>
  )
}

interface BundleFormProps {
  bundle?: Bundle
  pointId: string
  points: CollectionPoint[]
  shelters: Shelter[]
  onClose: () => void
  onConflict: () => void
}

function BundleForm({ bundle, pointId, points, shelters, onClose, onConflict }: BundleFormProps) {
  const toast = useToast()
  const [form, setForm] = useState({
    pointId: bundle?.pointId ?? pointId,
    itemType: bundle?.itemType ?? ('blanket' as ItemType),
    size: bundle?.size ?? SIZES.blanket[0],
    qty: String(bundle?.qty ?? 5),
    targetShelterId: bundle?.targetShelterId ?? shelters[0]?.id ?? '',
  })
  const [busy, setBusy] = useState(false)

  async function submit(event: FormEvent) {
    event.preventDefault()
    setBusy(true)
    const input = { ...form, qty: Number(form.qty) }
    try {
      // Passing the version we loaded makes the edit fail if a volunteer claimed it meanwhile.
      if (bundle) await dataClient.models.Bundle.update({ id: bundle.id, version: bundle.version, ...input })
      else await dataClient.models.Bundle.create(input)
      toast.show('success', bundle ? 'Bundle updated.' : 'Bundle added.')
      onClose()
    } catch (error) {
      toast.show('error', friendlyMessage(error))
      if (isAppError(error, 'CONFLICT')) { onConflict(); onClose() }
      setBusy(false)
    }
  }

  return (
    <Modal title={bundle ? 'Edit bundle' : 'Add bundle'} onClose={onClose}>
      <form className="form" onSubmit={submit}>
        <label>Collection point
          <select value={form.pointId} onChange={(event) => setForm({ ...form, pointId: event.target.value })}>
            {points.map((point) => <option key={point.id} value={point.id}>{point.name}</option>)}
          </select>
        </label>
        <div className="form-row">
          <label>Item
            <select value={form.itemType} onChange={(event) => {
              const itemType = event.target.value as ItemType
              setForm({ ...form, itemType, size: SIZES[itemType][0] })
            }}>
              {ITEM_TYPES.map((itemType) => <option key={itemType} value={itemType}>{itemLabel(itemType, 1)}</option>)}
            </select>
          </label>
          <label>Size
            <select value={form.size} onChange={(event) => setForm({ ...form, size: event.target.value })}>
              {SIZES[form.itemType].map((size) => <option key={size}>{size}</option>)}
            </select>
          </label>
          <label>Quantity<input type="number" min={1} max={10000} required inputMode="numeric" value={form.qty} onChange={(event) => setForm({ ...form, qty: event.target.value })} /></label>
        </div>
        <label>Deliver to
          <select required value={form.targetShelterId} onChange={(event) => setForm({ ...form, targetShelterId: event.target.value })}>
            {shelters.map((shelter) => <option key={shelter.id} value={shelter.id}>{shelter.name}</option>)}
          </select>
        </label>
        <button className="btn btn-primary btn-block" type="submit" disabled={busy}>{busy ? 'Saving…' : 'Save bundle'}</button>
      </form>
    </Modal>
  )
}
