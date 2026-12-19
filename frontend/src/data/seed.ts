
import type {
  Bundle,
  Claim,
  CollectionPoint,
  Need,
  Shelter,
  User,
} from '../types'

/** A user record as the mock user pool stores it. */
export interface StoredUser extends User {
  passwordHash: string
}

export interface DbState {
  CollectionPoint: CollectionPoint[]
  Bundle: Bundle[]
  Shelter: Shelter[]
  Need: Need[]
  Claim: Claim[]
  users: StoredUser[]
}

export const DEMO_PASSWORD = 'demo1234'

export const DEMO_ACCOUNTS = [
  { email: 'admin@example.org', label: 'Admin' },
  { email: 'coordinator@example.org', label: 'Centre' },
  { email: 'asha@example.org', label: 'Volunteer Asha' },
  { email: 'ravi@example.org', label: 'Volunteer Ravi' },
  { email: 'staff@example.org', label: 'Donor' },
]

const T = '2026-12-17T08:00:00.000Z'
const stamp = { createdAt: T, updatedAt: T }

function bundle(
  id: string,
  pointId: string,
  itemType: Bundle['itemType'],
  size: string,
  qty: number,
  targetShelterId: string,
  extra: Partial<Bundle> = {}
): Bundle {
  return {
    id,
    pointId,
    itemType,
    size,
    qty,
    targetShelterId,
    status: 'AVAILABLE',
    claimedBy: null,
    version: 1,
    ...stamp,
    ...extra,
  }
}

function need(
  shelterId: string,
  itemType: Need['itemType'],
  qtyNeeded: number,
  qtyPledged: number
): Need {
  return {
    id: `n-${shelterId}-${itemType}`,
    shelterId,
    itemType,
    qtyNeeded,
    qtyPledged,
    version: 1,
    ...stamp,
  }
}

export function createSeed(): DbState {
  return {
    CollectionPoint: [
      {
        id: 'p-1',
        name: 'North Star Collection Hub',
        address: '18, 100 Feet Road, Indiranagar',
        lat: 12.9719,
        lng: 77.6412,
        ...stamp,
      },
      {
        id: 'p-2',
        name: 'Care Collective',
        address: '4, Sampige Road, Malleshwaram',
        lat: 13.0035,
        lng: 77.57,
        ...stamp,
      },
      {
        id: 'p-3',
        name: 'Warm Hands Depot',
        address: '22, ITPL Main Road, Whitefield',
        lat: 12.9855,
        lng: 77.7286,
        ...stamp,
      },
    ],

    Shelter: [
      {
        id: 's-1',
        name: 'Hope Shelter',
        address: 'Shivajinagar, Bengaluru',
        lat: 12.9857,
        lng: 77.605,
        ...stamp,
      },
      {
        id: 's-2',
        name: 'Sunrise Children’s Home',
        address: 'Basavanagudi, Bengaluru',
        lat: 12.9416,
        lng: 77.5736,
        ...stamp,
      },
      {
        id: 's-3',
        name: 'Night Reach Bengaluru',
        address: 'Majestic, Bengaluru',
        lat: 12.9767,
        lng: 77.5713,
        ...stamp,
      },
    ],

    Need: [
      need('s-1', 'blanket', 30, 10),
      need('s-1', 'jacket', 12, 0),
      need('s-2', 'blanket', 10, 0),
      need('s-2', 'jacket', 20, 6),
      need('s-3', 'blanket', 25, 0),
      need('s-3', 'jacket', 4, 0),
    ],

    Bundle: [
      bundle('b-1', 'p-1', 'blanket', 'Double', 10, 's-1'),
      bundle('b-2', 'p-1', 'blanket', 'Single', 8, 's-3'),
      bundle('b-3', 'p-1', 'jacket', 'M', 6, 's-1'),
      bundle('b-4', 'p-2', 'jacket', 'Kids', 8, 's-2'),
      bundle('b-5', 'p-2', 'blanket', 'Single', 5, 's-2'),
      bundle('b-6', 'p-2', 'jacket', 'L', 6, 's-3'),
      bundle('b-7', 'p-3', 'blanket', 'Double', 12, 's-3'),
      bundle('b-8', 'p-3', 'jacket', 'XL', 4, 's-1'),
      bundle('b-9', 'p-3', 'blanket', 'Double', 10, 's-1', {
        status: 'CLAIMED',
        claimedBy: 'u-ravi',
        version: 2,
      }),
      bundle('b-10', 'p-1', 'jacket', 'S', 6, 's-2', {
        status: 'PICKED_UP',
        claimedBy: 'u-asha',
        version: 3,
      }),
      bundle('b-11', 'p-2', 'blanket', 'Single', 6, 's-3', {
        status: 'DELIVERED',
        claimedBy: 'u-asha',
        version: 4,
      }),
    ],

    Claim: [
      {
        id: 'c-1',
        bundleId: 'b-9',
        volunteerId: 'u-ravi',
        shelterId: 's-1',
        status: 'CLAIMED',
        claimedAt: T,
        pickedUpAt: null,
        deliveredAt: null,
        reroutedFrom: null,
        ...stamp,
      },
      {
        id: 'c-2',
        bundleId: 'b-10',
        volunteerId: 'u-asha',
        shelterId: 's-2',
        status: 'PICKED_UP',
        claimedAt: T,
        pickedUpAt: T,
        deliveredAt: null,
        reroutedFrom: null,
        ...stamp,
      },
      {
        id: 'c-3',
        bundleId: 'b-11',
        volunteerId: 'u-asha',
        shelterId: 's-3',
        status: 'DELIVERED',
        claimedAt: T,
        pickedUpAt: T,
        deliveredAt: T,
        reroutedFrom: null,
        ...stamp,
      },
    ],

    users: [
      {
        id: 'u-admin',
        email: 'admin@example.org',
        name: 'Arjun (Admin)',
        role: 'ADMIN',
        status: 'ACTIVE',
        centreId: null,
        passwordHash:
          '89a35e5a540c135fad3e359693e4208274b2e6992a41edb48944944487e1de5a',
      },
      {
        id: 'u-coord',
        email: 'coordinator@example.org',
        name: 'Neha (Centre)',
        role: 'CENTRE',
        status: 'ACTIVE',
        centreId: 's-2',
        passwordHash:
          'de07f7ac4870413fec4ba0c4aa678c51ba684621f6c18b5679980fd8a6e90b83',
      },
      {
        id: 'u-asha',
        email: 'asha@example.org',
        name: 'Asha',
        role: 'VOLUNTEER',
        status: 'ACTIVE',
        centreId: null,
        passwordHash:
          '9fcee4c7ae6c0059cb5c3f9cd526677345b460e324ee89b3308273d3c995736b',
      },
      {
        id: 'u-ravi',
        email: 'ravi@example.org',
        name: 'Ravi',
        role: 'VOLUNTEER',
        status: 'ACTIVE',
        centreId: null,
        passwordHash:
          '6f0a12f62d8a5b704abb0b510e2587a16db2e4cb576eefc564e64541ca9b612c',
      },
      {
        id: 'u-staff',
        email: 'staff@example.org',
        name: 'Leena (Donor)',
        role: 'DONOR',
        status: 'ACTIVE',
        centreId: null,
        passwordHash:
          '5d1971e7361862d24eb2672da00d1041af790717f2e62b71434dcfaf9e296efd',
      },
      {
        id: 'u-kiran',
        email: 'kiran@example.org',
        name: 'Kiran',
        role: 'VOLUNTEER',
        status: 'PENDING',
        centreId: null,
        passwordHash:
          '1abf8c3a1c890c1e6a1f202363066ed492c7d2fb71f36339b92381f6626d4b7b',
      },
      {
        id: 'u-meera',
        email: 'meera@example.org',
        name: 'Meera (Centre)',
        role: 'CENTRE',
        status: 'PENDING',
        centreId: null,
        passwordHash:
          'ea6a3c9c307d580e197a99722bc4471ede668ad4e00adfb5dae39b6e4efc815d',
      },
    ],
  }
}
