// ─────────────────────────────────────────────────────────────────────────────
//  dataClient: the ONLY data module the UI imports.
//
//  Its shape copies the Amplify Gen 2 Data client so the backend can be swapped in
//  by rewriting this one file:
//
//    dataClient.models.Bundle.list({ filter: { status: { eq: 'AVAILABLE' } } })
//    dataClient.models.Bundle.get({ id })
//    dataClient.models.Bundle.create({ ... })
//    dataClient.models.Bundle.update({ id, version, ... })
//    dataClient.models.Bundle.subscribe({ next: (item) => ... })
//    dataClient.mutations.claimBundle(bundleId, version)
//    dataClient.mutations.completeDelivery(claimId)
//
//  One deliberate difference: Amplify returns `{ data, errors }`. This client returns the data
//  and throws an AppError instead. The Amplify version of this file unwraps `{ data, errors }`
//  the same way, so components never change.
//
//  Everything under ./mock is the stand-in "server": localStorage is the table, a Web Lock is
//  the conditional write, and BroadcastChannel is the AppSync subscription.
// ─────────────────────────────────────────────────────────────────────────────
import {
  SIZES, itemLabel, type Bundle, type Claim, type CollectionPoint, type ItemType,
  type ModelName, type Models, type Need, type Role, type Shelter, type User,
} from '../types'
import type { DbState } from '../data/seed'
import { AppError } from './errors'
import { getCurrentUser } from './authClient'
import { networkDelay, newId, now, readDb, resetDb, transact } from './mock/db'
import { emit, emitReset, onChange, onReset, type ChangeEvent } from './mock/events'

// ── Input types ──────────────────────────────────────────────────────────────

export interface CreateInputs {
  CollectionPoint: Pick<CollectionPoint, 'name' | 'address'> & Partial<Pick<CollectionPoint, 'lat' | 'lng'>>
  Bundle: Pick<Bundle, 'pointId' | 'itemType' | 'size' | 'qty' | 'targetShelterId'>
  Shelter: Pick<Shelter, 'name' | 'address'> & Partial<Pick<Shelter, 'lat' | 'lng'>>
  Need: Pick<Need, 'shelterId' | 'itemType' | 'qtyNeeded'>
  Claim: never
}

/** Pass `version` to make the update conditional: it fails with CONFLICT if the record changed. */
export type UpdateInput<K extends ModelName> = { id: string; version?: number } & Partial<CreateInputs[K]>

/** A subset of Amplify's filter syntax: `{ field: { eq: value } }`. */
export type Filter<T> = { [F in keyof T]?: { eq: T[F] } }

export interface Subscription {
  unsubscribe: () => void
}

export interface SubscribeHandlers<T> {
  next: (item: T) => void
  /** Called when the whole data set was replaced (the demo reset). Re-list everything. */
  reset?: () => void
}

export interface DeliveryResult {
  delivered: boolean
  /** Set when the shelter's need dropped and the bundle was moved to the nearest shelter that still needs it. */
  rerouteTo: Shelter | null
  claim: Claim
}

// ── Helpers ──────────────────────────────────────────────────────────────────

async function requireUser(): Promise<User> {
  const me = await getCurrentUser()
  if (!me) throw new AppError('AUTH', 'Your session has ended. Please sign in again.')
  return me
}

function requireRole(me: User, ...roles: Role[]) {
  if (!roles.includes(me.role)) throw new AppError('FORBIDDEN', 'Your role isn’t allowed to do that.')
}

function requireText(value: string | undefined, field: string): string {
  const text = value?.trim() ?? ''
  if (!text) throw new AppError('VALIDATION', `Please enter a ${field}.`)
  return text
}

function requireQty(value: number, field: string, min: number) {
  if (!Number.isInteger(value) || value < min || value > 10000) {
    throw new AppError('VALIDATION', `${field} must be a whole number of at least ${min}.`)
  }
}

function pick<T extends object, F extends keyof T>(source: T, fields: F[]): Partial<Pick<T, F>> {
  const out: Partial<Pick<T, F>> = {}
  for (const field of fields) if (source[field] !== undefined) out[field] = source[field]
  return out
}

function findOrThrow<T extends { id: string }>(items: T[], id: string, what: string): T {
  const item = items.find((candidate) => candidate.id === id)
  if (!item) throw new AppError('NOT_FOUND', `That ${what} no longer exists.`)
  return item
}

function findNeed(db: DbState, shelterId: string, itemType: ItemType): Need | undefined {
  return db.Need.find((need) => need.shelterId === shelterId && need.itemType === itemType)
}

/**
 * Replace a versioned record only if nobody changed it since `expectedVersion` was read.
 * This is the mock's version of a DynamoDB conditional write
 * (`ConditionExpression: version = :expected`). The new record gets version + 1.
 */
function putIfVersion<T extends { id: string; version: number; updatedAt: string }>(
  table: T[], next: T, expectedVersion: number, onConflict: AppError,
): T {
  const index = table.findIndex((item) => item.id === next.id)
  if (index < 0 || table[index].version !== expectedVersion) throw onConflict
  const written = { ...next, version: expectedVersion + 1, updatedAt: now() }
  table[index] = written
  return written
}

function distanceKm(a: { lat?: number; lng?: number }, b: { lat?: number; lng?: number }): number {
  if (a.lat === undefined || a.lng === undefined || b.lat === undefined || b.lng === undefined) return Number.POSITIVE_INFINITY
  const rad = (deg: number) => (deg * Math.PI) / 180
  const dLat = rad(b.lat - a.lat)
  const dLng = rad(b.lng - a.lng)
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2
  return 6371 * 2 * Math.asin(Math.sqrt(h))
}

function validateBundle(bundle: CreateInputs['Bundle'], db: DbState) {
  findOrThrow(db.CollectionPoint, bundle.pointId, 'collection point')
  findOrThrow(db.Shelter, bundle.targetShelterId, 'shelter')
  if (!SIZES[bundle.itemType]) throw new AppError('VALIDATION', 'Choose blanket or jacket.')
  if (!SIZES[bundle.itemType].includes(bundle.size)) throw new AppError('VALIDATION', `Choose a ${bundle.itemType} size.`)
  requireQty(bundle.qty, 'Quantity', 1)
}

// ── Generic model API (list / get / create / update / subscribe) ─────────────

/** Per-model authorization rules, validation and defaults. Amplify expresses these as `.authorization()` rules. */
interface ModelRules<K extends ModelName> {
  idPrefix: string
  create: (me: User, input: CreateInputs[K], db: DbState) => Omit<Models[K], 'id' | 'createdAt' | 'updatedAt'>
  update: (me: User, existing: Models[K], patch: Partial<CreateInputs[K]>, db: DbState) => Models[K]
}

function matches<T>(item: T, filter?: Filter<T>): boolean {
  if (!filter) return true
  return Object.entries(filter).every(([field, condition]) => item[field as keyof T] === (condition as { eq: unknown }).eq)
}

function makeModel<K extends ModelName>(name: K, rules: ModelRules<K>) {
  const table = (db: DbState) => db[name] as unknown as Models[K][]

  return {
    async list(options: { filter?: Filter<Models[K]> } = {}): Promise<Models[K][]> {
      await requireUser()
      await networkDelay()
      return table(await readDb()).filter((item) => matches(item, options.filter))
    },

    async get({ id }: { id: string }): Promise<Models[K] | null> {
      await requireUser()
      await networkDelay()
      return table(await readDb()).find((item) => item.id === id) ?? null
    },

    async create(input: CreateInputs[K]): Promise<Models[K]> {
      const me = await requireUser()
      await networkDelay()
      const item = await transact((db) => {
        const stamp = now()
        const record = { ...rules.create(me, input, db), id: newId(rules.idPrefix), createdAt: stamp, updatedAt: stamp } as Models[K]
        table(db).push(record)
        return record
      })
      emit({ model: name, op: 'create', item })
      return item
    },

    async update({ id, version, ...patch }: UpdateInput<K>): Promise<Models[K]> {
      const me = await requireUser()
      await networkDelay()
      const item = await transact((db) => {
        const rows = table(db)
        const index = rows.findIndex((row) => row.id === id)
        if (index < 0) throw new AppError('NOT_FOUND', 'That record no longer exists.')
        const existing = rows[index]
        const existingVersion = 'version' in existing ? existing.version : undefined
        if (version !== undefined && existingVersion !== undefined && version !== existingVersion) {
          throw new AppError('CONFLICT', 'Someone else changed this since you opened it.')
        }
        const next = { ...rules.update(me, existing, patch as unknown as Partial<CreateInputs[K]>, db), updatedAt: now() }
        if (existingVersion !== undefined) (next as { version: number }).version = existingVersion + 1
        rows[index] = next
        return next
      })
      emit({ model: name, op: 'update', item })
      return item
    },

    /** Like Amplify's `onCreate`/`onUpdate` subscriptions combined: fires for changes made in any tab. */
    subscribe(handlers: SubscribeHandlers<Models[K]>): Subscription {
      const offChange = onChange((event: ChangeEvent) => {
        if (event.model === name) handlers.next(event.item as Models[K])
      })
      const offReset = onReset(() => handlers.reset?.())
      return { unsubscribe: () => { offChange(); offReset() } }
    },
  }
}

const forbidden = (message: string) => () => { throw new AppError('FORBIDDEN', message) }

export type ModelApi<K extends ModelName> = ReturnType<typeof makeModel<K>>

const models: { [K in ModelName]: ModelApi<K> } = {
  CollectionPoint: makeModel('CollectionPoint', {
    idPrefix: 'p',
    create(me, input) {
      requireRole(me, 'COORDINATOR')
      return { name: requireText(input.name, 'name'), address: requireText(input.address, 'address'), lat: input.lat, lng: input.lng }
    },
    update(me, existing, patch) {
      requireRole(me, 'COORDINATOR')
      const next = { ...existing, ...pick(patch, ['name', 'address', 'lat', 'lng']) }
      return { ...next, name: requireText(next.name, 'name'), address: requireText(next.address, 'address') }
    },
  }),

  Bundle: makeModel('Bundle', {
    idPrefix: 'b',
    create(me, input, db) {
      requireRole(me, 'COORDINATOR')
      const fields = { pointId: input.pointId, itemType: input.itemType, size: input.size, qty: input.qty, targetShelterId: input.targetShelterId }
      validateBundle(fields, db)
      return { ...fields, status: 'AVAILABLE' as const, claimedBy: null, version: 1 }
    },
    update(me, existing, patch, db) {
      requireRole(me, 'COORDINATOR')
      if (existing.status !== 'AVAILABLE') throw new AppError('CONFLICT', 'This bundle has already been claimed, so it can’t be edited.')
      const next = { ...existing, ...pick(patch, ['pointId', 'itemType', 'size', 'qty', 'targetShelterId']) }
      validateBundle(next, db)
      return next
    },
  }),

  Shelter: makeModel('Shelter', {
    idPrefix: 's',
    create(me, input) {
      requireRole(me, 'COORDINATOR')
      return { name: requireText(input.name, 'name'), address: requireText(input.address, 'address'), lat: input.lat, lng: input.lng }
    },
    update(me, existing, patch) {
      requireRole(me, 'COORDINATOR')
      return { ...existing, ...pick(patch, ['name', 'address', 'lat', 'lng']) }
    },
  }),

  Need: makeModel('Need', {
    idPrefix: 'n',
    create(me, input, db) {
      if (me.role !== 'SHELTER_STAFF' || me.shelterId !== input.shelterId) throw new AppError('FORBIDDEN', 'You can only edit your own shelter’s needs.')
      if (findNeed(db, input.shelterId, input.itemType)) throw new AppError('CONFLICT', 'This shelter already lists that item.')
      requireQty(input.qtyNeeded, 'Quantity needed', 0)
      return { shelterId: input.shelterId, itemType: input.itemType, qtyNeeded: input.qtyNeeded, qtyPledged: 0, version: 1 }
    },
    update(me, existing, patch) {
      if (me.role !== 'SHELTER_STAFF' || me.shelterId !== existing.shelterId) throw new AppError('FORBIDDEN', 'You can only edit your own shelter’s needs.')
      // Only qtyNeeded is editable. qtyPledged changes only through claims and deliveries.
      const qtyNeeded = patch.qtyNeeded ?? existing.qtyNeeded
      requireQty(qtyNeeded, 'Quantity needed', 0)
      return { ...existing, qtyNeeded }
    },
  }),

  Claim: makeModel('Claim', {
    idPrefix: 'c',
    create: forbidden('Claims are created with claimBundle.'),
    update: forbidden('Claims change only through the claim and delivery actions.'),
  }),
}

// ── Custom mutations (these become the two Lambdas) ─────────────────────────

function ownClaim(db: DbState, me: User, claimId: string): { claim: Claim; bundle: Bundle } {
  const claim = findOrThrow(db.Claim, claimId, 'claim')
  if (claim.volunteerId !== me.id) throw new AppError('FORBIDDEN', 'This pickup belongs to another volunteer.')
  return { claim, bundle: findOrThrow(db.Bundle, claim.bundleId, 'bundle') }
}

function replace<T extends { id: string }>(table: T[], next: T): T {
  table[table.findIndex((item) => item.id === next.id)] = next
  return next
}

/** Run a mutation inside the lock, then broadcast every record it changed. */
async function mutate<T>(fn: (db: DbState, changes: ChangeEvent[]) => T): Promise<T> {
  const changes: ChangeEvent[] = []
  const result = await transact((db) => fn(db, changes))
  for (const change of changes) emit(change)
  return result
}

const mutations = {
  /**
   * Claim a bundle for the signed-in volunteer.
   *
   * `version` is the bundle version the volunteer SAW on their screen. Both checks and all three
   * writes happen inside one lock, so they succeed or fail together:
   *   1. Bundle must still be AVAILABLE at that exact version, else ALREADY_CLAIMED.
   *   2. The target shelter's need must have room (qtyPledged + qty ≤ qtyNeeded), else NEED_FILLED.
   *      The need is written conditionally on the version read here.
   *   3. Write bundle (CLAIMED, version+1), need (qtyPledged += qty, version+1) and a new Claim.
   */
  async claimBundle(bundleId: string, version: number): Promise<Claim> {
    const me = await requireUser()
    requireRole(me, 'VOLUNTEER')
    await networkDelay() // the request is "in flight", and another tab may win the race meanwhile

    return mutate((db, changes) => {
      const bundle = findOrThrow(db.Bundle, bundleId, 'bundle')
      if (bundle.status !== 'AVAILABLE' || bundle.version !== version) {
        throw new AppError('ALREADY_CLAIMED', 'This bundle was already claimed by another volunteer.')
      }
      const need = findNeed(db, bundle.targetShelterId, bundle.itemType)
      if (!need || need.qtyPledged + bundle.qty > need.qtyNeeded) {
        throw new AppError('NEED_FILLED', `That shelter doesn’t need ${bundle.qty} more ${itemLabel(bundle.itemType, bundle.qty)} right now.`)
      }

      const stamp = now()
      const claimedBundle = putIfVersion<Bundle>(db.Bundle, { ...bundle, status: 'CLAIMED', claimedBy: me.id }, version,
        new AppError('ALREADY_CLAIMED', 'This bundle was already claimed by another volunteer.'))
      const pledgedNeed = putIfVersion<Need>(db.Need, { ...need, qtyPledged: need.qtyPledged + bundle.qty }, need.version,
        new AppError('NEED_FILLED', 'That shelter’s need just changed.'))
      const claim: Claim = {
        id: newId('c'), bundleId, volunteerId: me.id, shelterId: bundle.targetShelterId, status: 'CLAIMED',
        claimedAt: stamp, pickedUpAt: null, deliveredAt: null, reroutedFrom: null, createdAt: stamp, updatedAt: stamp,
      }
      db.Claim.push(claim)

      changes.push(
        { model: 'Bundle', op: 'update', item: claimedBundle },
        { model: 'Need', op: 'update', item: pledgedNeed },
        { model: 'Claim', op: 'create', item: claim },
      )
      return claim
    })
  },

  /** The volunteer has collected the bundle from the collection point. */
  async markPickedUp(claimId: string): Promise<Claim> {
    const me = await requireUser()
    await networkDelay()
    return mutate((db, changes) => {
      const { claim, bundle } = ownClaim(db, me, claimId)
      if (claim.status !== 'CLAIMED') throw new AppError('CONFLICT', 'This bundle is already picked up.')
      const stamp = now()
      const nextClaim = replace<Claim>(db.Claim, { ...claim, status: 'PICKED_UP', pickedUpAt: stamp, updatedAt: stamp })
      const nextBundle = putIfVersion<Bundle>(db.Bundle, { ...bundle, status: 'PICKED_UP' }, bundle.version, new AppError('CONFLICT', 'This bundle changed.'))
      changes.push({ model: 'Claim', op: 'update', item: nextClaim }, { model: 'Bundle', op: 'update', item: nextBundle })
      return nextClaim
    })
  },

  /**
   * Finish a delivery. The shelter's need is re-checked now, at the door, because staff may have
   * lowered it while the volunteer was driving.
   *  - Need still covers the bundle: mark DELIVERED and reduce both qtyNeeded and qtyPledged.
   *  - Need dropped below the bundle qty: move the pledge to the nearest shelter that still has
   *    room for it and return `{ rerouteTo }`. If no shelter has room, return `rerouteTo: null`
   *    and the volunteer can take the bundle back to its collection point (releaseClaim).
   */
  async completeDelivery(claimId: string): Promise<DeliveryResult> {
    const me = await requireUser()
    await networkDelay()
    return mutate((db, changes) => {
      const { claim, bundle } = ownClaim(db, me, claimId)
      if (claim.status !== 'PICKED_UP') throw new AppError('VALIDATION', 'Mark the bundle as picked up before delivering it.')
      const stamp = now()
      const need = findNeed(db, claim.shelterId, bundle.itemType)

      if (need && bundle.qty <= need.qtyNeeded) {
        const nextNeed = putIfVersion<Need>(db.Need, {
          ...need,
          qtyNeeded: need.qtyNeeded - bundle.qty,
          qtyPledged: Math.max(0, need.qtyPledged - bundle.qty),
        }, need.version, new AppError('CONFLICT', 'The shelter’s need just changed. Please try again.'))
        const nextBundle = putIfVersion<Bundle>(db.Bundle, { ...bundle, status: 'DELIVERED' }, bundle.version, new AppError('CONFLICT', 'This bundle changed.'))
        const nextClaim = replace<Claim>(db.Claim, { ...claim, status: 'DELIVERED', deliveredAt: stamp, updatedAt: stamp })
        changes.push(
          { model: 'Need', op: 'update', item: nextNeed },
          { model: 'Bundle', op: 'update', item: nextBundle },
          { model: 'Claim', op: 'update', item: nextClaim },
        )
        return { delivered: true, rerouteTo: null, claim: nextClaim }
      }

      // The need dropped. Find the nearest other shelter with enough open need for the whole bundle.
      const here = findOrThrow(db.Shelter, claim.shelterId, 'shelter')
      const candidates = db.Need
        .filter((candidate) => candidate.itemType === bundle.itemType && candidate.shelterId !== claim.shelterId
          && candidate.qtyNeeded - candidate.qtyPledged >= bundle.qty)
        .map((candidate) => ({ need: candidate, shelter: db.Shelter.find((shelter) => shelter.id === candidate.shelterId) }))
        .filter((entry): entry is { need: Need; shelter: Shelter } => Boolean(entry.shelter))
        .sort((a, b) => distanceKm(here, a.shelter) - distanceKm(here, b.shelter))
      const target = candidates[0]
      if (!target) return { delivered: false, rerouteTo: null, claim }

      // Move the pledge: release it at the old shelter, add it at the new one.
      if (need) {
        changes.push({ model: 'Need', op: 'update', item: putIfVersion<Need>(db.Need, { ...need, qtyPledged: Math.max(0, need.qtyPledged - bundle.qty) }, need.version, new AppError('CONFLICT', 'The shelter’s need just changed.')) })
      }
      changes.push({ model: 'Need', op: 'update', item: putIfVersion<Need>(db.Need, { ...target.need, qtyPledged: target.need.qtyPledged + bundle.qty }, target.need.version, new AppError('CONFLICT', 'The new shelter’s need just changed.')) })
      changes.push({ model: 'Bundle', op: 'update', item: putIfVersion<Bundle>(db.Bundle, { ...bundle, targetShelterId: target.shelter.id }, bundle.version, new AppError('CONFLICT', 'This bundle changed.')) })
      const nextClaim = replace<Claim>(db.Claim, { ...claim, shelterId: target.shelter.id, reroutedFrom: claim.shelterId, updatedAt: stamp })
      changes.push({ model: 'Claim', op: 'update', item: nextClaim })
      return { delivered: false, rerouteTo: target.shelter, claim: nextClaim }
    })
  },

  /** Give a bundle back: it becomes AVAILABLE at its collection point and the pledge is released. */
  async releaseClaim(claimId: string): Promise<Claim> {
    const me = await requireUser()
    await networkDelay()
    return mutate((db, changes) => {
      const { claim, bundle } = ownClaim(db, me, claimId)
      if (claim.status !== 'CLAIMED' && claim.status !== 'PICKED_UP') throw new AppError('CONFLICT', 'This pickup is already finished.')
      const stamp = now()
      const need = findNeed(db, claim.shelterId, bundle.itemType)
      if (need) {
        changes.push({ model: 'Need', op: 'update', item: putIfVersion<Need>(db.Need, { ...need, qtyPledged: Math.max(0, need.qtyPledged - bundle.qty) }, need.version, new AppError('CONFLICT', 'The shelter’s need just changed.')) })
      }
      changes.push({ model: 'Bundle', op: 'update', item: putIfVersion<Bundle>(db.Bundle, { ...bundle, status: 'AVAILABLE', claimedBy: null }, bundle.version, new AppError('CONFLICT', 'This bundle changed.')) })
      const nextClaim = replace<Claim>(db.Claim, { ...claim, status: 'RELEASED', updatedAt: stamp })
      changes.push({ model: 'Claim', op: 'update', item: nextClaim })
      return nextClaim
    })
  },
}

// ── Demo-only helpers (no Amplify equivalent) ────────────────────────────────

const demo = {
  /** Put the seed data back and tell every open tab to reload its lists. */
  async reset(): Promise<void> {
    await resetDb()
    emitReset()
  },
  /** Names of volunteers, for "Claimed by …" labels. With Cognito this becomes a small UserProfile model. */
  async volunteerNames(): Promise<Record<string, string>> {
    return Object.fromEntries((await readDb()).users.map((user) => [user.id, user.name]))
  },
}

export const dataClient = { models, mutations, demo }
