// Domain models. These mirror the schema we'll define later in amplify/data/resource.ts.
// `createdAt` / `updatedAt` are added automatically by Amplify, so the mock adds them too.

export type Role = 'ADMIN' | 'DONOR' | 'VOLUNTEER' | 'CENTRE'

export type AccountStatus = 'PENDING' | 'ACTIVE' | 'REJECTED' | 'SUSPENDED'
export type ItemType = 'blanket' | 'jacket'
export type BundleStatus = 'AVAILABLE' | 'CLAIMED' | 'PICKED_UP' | 'DELIVERED'
export type ClaimStatus = 'CLAIMED' | 'PICKED_UP' | 'DELIVERED' | 'RELEASED'

export const ITEM_TYPES: ItemType[] = ['blanket', 'jacket']
export const SIZES: Record<ItemType, string[]> = {
  blanket: ['Single', 'Double'],
  jacket: ['Kids', 'S', 'M', 'L', 'XL'],
}

interface Timestamps {
  createdAt: string
  updatedAt: string
}

/** Optional coordinates (an extension to the brief) used to find the nearest shelter for reroutes. */
interface Located {
  lat?: number
  lng?: number
}

export interface CollectionPoint extends Timestamps, Located {
  id: string
  name: string
  address: string
}

export interface Bundle extends Timestamps {
  id: string
  pointId: string
  itemType: ItemType
  size: string
  qty: number
  status: BundleStatus
  claimedBy: string | null
  targetShelterId: string
  /** Incremented on every write. A write must name the version it read (optimistic locking). */
  version: number
}

export interface Shelter extends Timestamps, Located {
  id: string
  name: string
  address: string
}

export interface Need extends Timestamps {
  id: string
  shelterId: string
  itemType: ItemType
  qtyNeeded: number
  /** Quantity already claimed by volunteers and on its way. Open = qtyNeeded - qtyPledged. */
  qtyPledged: number
  version: number
}

export interface Claim extends Timestamps {
  id: string
  bundleId: string
  volunteerId: string
  shelterId: string
  status: ClaimStatus
  claimedAt: string
  pickedUpAt: string | null
  deliveredAt: string | null
  /** Set when completeDelivery moved this claim to a different shelter. */
  reroutedFrom: string | null
}

export interface User {
  id: string
  email: string
  name: string
  role: Role
  status: AccountStatus
  centreId: string | null
  organisationName?: string
  createdAt?: string
  phone?: string
  address?: string | {
    line1?: string
    line2?: string
    city?: string
    region?: string
    postalCode?: string
    country?: string
  }
}

export interface Models {
  CollectionPoint: CollectionPoint
  Bundle: Bundle
  Shelter: Shelter
  Need: Need
  Claim: Claim
}
export type ModelName = keyof Models

export const ROLE_LABELS: Record<Role, string> = {
  ADMIN: 'Admin',
  DONOR: 'Donor',
  VOLUNTEER: 'Volunteer',
  CENTRE: 'Distribution Centre',
}

export function itemLabel(itemType: ItemType, qty = 2): string {
  return qty === 1 ? itemType : `${itemType}s`
}

