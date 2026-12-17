import type { Bundle, Claim, CollectionPoint, Need, Shelter, User } from '../types'

/** A user record as the mock "user pool" stores it. Cognito will own this later. */
export interface StoredUser extends User {
  /** SHA-256 of `${email}:${password}`. Mock only: Cognito never exposes password hashes. */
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

/*
 * DEMO CREDENTIALS (mock backend only, every account uses DEMO_PASSWORD = 'demo1234'):
 *   admin@example.org        ADMIN          approved  → approves sign-ups on /admin
 *   coordinator@example.org  COORDINATOR    approved
 *   asha@example.org         VOLUNTEER      approved
 *   ravi@example.org         VOLUNTEER      approved
 *   staff@example.org        SHELTER_STAFF  approved  (Sunrise, s-2)
 *   kiran@example.org        VOLUNTEER      PENDING   (can't sign in until approved)
 *   meera@example.org        SHELTER_STAFF  PENDING   (Hope, s-1)
 * passwordHash = sha256(`${email}:${password}`). New user: printf '%s' 'x@example.org:demo1234' | sha256sum
 * After changing the seed, bump KEY in services/mock/db.ts so browsers reseed.
 */
export const DEMO_PASSWORD = 'demo1234'

/** One-click sign-in buttons on the login page (approved accounts only). */
export const DEMO_ACCOUNTS = [
  { email: 'admin@example.org', label: 'Admin' },
  { email: 'coordinator@example.org', label: 'Coordinator' },
  { email: 'asha@example.org', label: 'Volunteer Asha' },
  { email: 'ravi@example.org', label: 'Volunteer Ravi' },
  { email: 'staff@example.org', label: 'Shelter staff' },
]

const T = '2026-12-17T08:00:00.000Z'
const stamp = { createdAt: T, updatedAt: T }

function bundle(id: string, pointId: string, itemType: Bundle['itemType'], size: string, qty: number, targetShelterId: string, extra: Partial<Bundle> = {}): Bundle {
  return { id, pointId, itemType, size, qty, targetShelterId, status: 'AVAILABLE', claimedBy: null, version: 1, ...stamp, ...extra }
}

function need(shelterId: string, itemType: Need['itemType'], qtyNeeded: number, qtyPledged: number): Need {
  return { id: `n-${shelterId}-${itemType}`, shelterId, itemType, qtyNeeded, qtyPledged, version: 1, ...stamp }
}

/*
 * The seed is built so every demo works out of the box:
 *  - Pledged quantities match the claims in flight (b-9 → 10 blankets for Hope, b-10 → 6 jackets for Sunrise).
 *  - b-6 (6 jackets for Night Reach, which needs only 4) triggers NEED_FILLED when claimed.
 *  - Staff at Sunrise can lower the jacket need below 6, so Asha's picked-up b-10 gets rerouted.
 */
export function createSeed(): DbState {
  return {
    CollectionPoint: [
      { id: 'p-1', name: 'North Star Collection Hub', address: '18, 100 Feet Road, Indiranagar', lat: 12.9719, lng: 77.6412, ...stamp },
      { id: 'p-2', name: 'Care Collective', address: '4, Sampige Road, Malleshwaram', lat: 13.0035, lng: 77.57, ...stamp },
      { id: 'p-3', name: 'Warm Hands Depot', address: '22, ITPL Main Road, Whitefield', lat: 12.9855, lng: 77.7286, ...stamp },
    ],
    Shelter: [
      { id: 's-1', name: 'Hope Shelter', address: 'Shivajinagar, Bengaluru', lat: 12.9857, lng: 77.605, ...stamp },
      { id: 's-2', name: 'Sunrise Children’s Home', address: 'Basavanagudi, Bengaluru', lat: 12.9416, lng: 77.5736, ...stamp },
      { id: 's-3', name: 'Night Reach Bengaluru', address: 'Majestic, Bengaluru', lat: 12.9767, lng: 77.5713, ...stamp },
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
      bundle('b-9', 'p-3', 'blanket', 'Double', 10, 's-1', { status: 'CLAIMED', claimedBy: 'u-ravi', version: 2 }),
      bundle('b-10', 'p-1', 'jacket', 'S', 6, 's-2', { status: 'PICKED_UP', claimedBy: 'u-asha', version: 3 }),
      bundle('b-11', 'p-2', 'blanket', 'Single', 6, 's-3', { status: 'DELIVERED', claimedBy: 'u-asha', version: 4 }),
    ],
    Claim: [
      { id: 'c-1', bundleId: 'b-9', volunteerId: 'u-ravi', shelterId: 's-1', status: 'CLAIMED', claimedAt: T, pickedUpAt: null, deliveredAt: null, reroutedFrom: null, ...stamp },
      { id: 'c-2', bundleId: 'b-10', volunteerId: 'u-asha', shelterId: 's-2', status: 'PICKED_UP', claimedAt: T, pickedUpAt: T, deliveredAt: null, reroutedFrom: null, ...stamp },
      { id: 'c-3', bundleId: 'b-11', volunteerId: 'u-asha', shelterId: 's-3', status: 'DELIVERED', claimedAt: T, pickedUpAt: T, deliveredAt: T, reroutedFrom: null, ...stamp },
    ],
    users: [
      { id: 'u-admin', email: 'admin@example.org', name: 'Arjun (Admin)', role: 'ADMIN', status: 'APPROVED', shelterId: null, passwordHash: '89a35e5a540c135fad3e359693e4208274b2e6992a41edb48944944487e1de5a' },
      { id: 'u-coord', email: 'coordinator@example.org', name: 'Neha (Coordinator)', role: 'COORDINATOR', status: 'APPROVED', shelterId: null, passwordHash: 'de07f7ac4870413fec4ba0c4aa678c51ba684621f6c18b5679980fd8a6e90b83' },
      { id: 'u-asha', email: 'asha@example.org', name: 'Asha', role: 'VOLUNTEER', status: 'APPROVED', shelterId: null, passwordHash: '9fcee4c7ae6c0059cb5c3f9cd526677345b460e324ee89b3308273d3c995736b' },
      { id: 'u-ravi', email: 'ravi@example.org', name: 'Ravi', role: 'VOLUNTEER', status: 'APPROVED', shelterId: null, passwordHash: '6f0a12f62d8a5b704abb0b510e2587a16db2e4cb576eefc564e64541ca9b612c' },
      { id: 'u-staff', email: 'staff@example.org', name: 'Leena (Sunrise)', role: 'SHELTER_STAFF', status: 'APPROVED', shelterId: 's-2', passwordHash: '5d1971e7361862d24eb2672da00d1041af790717f2e62b71434dcfaf9e296efd' },
      // Waiting for the admin, so the approval flow can be demoed straight away.
      { id: 'u-kiran', email: 'kiran@example.org', name: 'Kiran', role: 'VOLUNTEER', status: 'PENDING', shelterId: null, passwordHash: '1abf8c3a1c890c1e6a1f202363066ed492c7d2fb71f36339b92381f6626d4b7b' },
      { id: 'u-meera', email: 'meera@example.org', name: 'Meera (Hope)', role: 'SHELTER_STAFF', status: 'PENDING', shelterId: 's-1', passwordHash: 'ea6a3c9c307d580e197a99722bc4471ede668ad4e00adfb5dae39b6e4efc815d' },
    ],
  }
}
