# Blanket Run

Hackathon project for WeMakeDevs Winter Hacks (Dec 17–20, 2026).

**Problem:** a volunteer group turns donated blankets and jackets into useful deliveries. The app shows what each
collection point holds, what nearby shelters have asked for, and which pickups volunteers have claimed. The hard
part is keeping stock accurate when two volunteers claim the same bundle, or a shelter's needs change mid-route.

**Status:** the frontend is complete and runs on a mock backend in the browser. The AWS backend is next (see the last section).

## Tech stack
- `frontend/`: React 19 + Vite + TypeScript (strict), lucide-react icons. No router library: a small hash router in `src/router.ts`.
- Planned backend: AWS Amplify Gen 2 (Cognito auth, AppSync data), Lambda, DynamoDB.
- `backend/`: an **older** Node REST + DynamoDB backend from a previous design. It is not used by the frontend. Don't build on it; the plan is Amplify Gen 2.

## Commands (run in `frontend/`)
- `npm run dev`: dev server
- `npm run build`: typecheck (`tsc`) + production build
- `npm run lint`: ESLint (typescript-eslint, react-hooks)

## Folder structure (`frontend/src`)
```
types.ts                 domain models, roles, sizes
data/seed.ts             seed data + demo accounts (password: demo1234)
services/
  dataClient.ts          ★ the only data API the UI uses (Amplify-shaped)
  authClient.ts          ★ the only auth API the UI uses (Amplify Auth-shaped)
  errors.ts              AppError codes + friendly messages for toasts
  mock/db.ts             mock "database": IndexedDB, atomic transactions
  mock/events.ts         live updates: in-tab emitter + BroadcastChannel
auth/permissions.ts      which role sees which page / can do what
context/                 Auth, Theme, Toast providers (+ hooks in the .ts files)
hooks/useLiveList.ts     list once, then apply live change events
pages/                   AuthPages, DashboardPage, ShelterNeedsPage, PickupBoardPage, MyRoutePage, Home
components/              AppShell (role navbar), StatusBadge, MetricCard, Modal, States, ThemeToggle
index.css                theme tokens (light + [data-theme='dark'])
App.css                  landing + login styles;  app-pages.css: signed-in pages
```

## Roles and permissions
Enforced in the UI (`auth/permissions.ts`: navbar + `<RequireRole>` guard) **and** in `dataClient` rules.

| Page | Admin | Coordinator | Volunteer | Shelter Staff |
|---|---|---|---|---|
| Accounts (`/admin`) | ✓ approve/reject sign-ups, assign role | ✗ | ✗ | ✗ |
| Dashboard | ✓ view | ✓ + add/edit points and bundles | ✓ view | ✓ view |
| Shelter Needs | ✓ view | ✓ view | ✓ view | ✓ edits **own** shelter only |
| Pickup Board | ✗ | ✓ view (no claiming) | ✓ claim | ✗ |
| My Route | ✗ | ✓ read-only, all active claims | ✓ own claims: Picked up / Delivered / Give back | ✗ |

## Demo accounts (mock backend only)
All passwords: **`demo1234`**. Defined in `frontend/src/data/seed.ts` (`createSeed().users`, `DEMO_ACCOUNTS`).

| Email | Name | Role | Status | Notes |
|---|---|---|---|---|
| admin@example.org | Arjun | ADMIN | approved | lands on Accounts (`/admin`) |
| coordinator@example.org | Neha | COORDINATOR | approved | |
| asha@example.org | Asha | VOLUNTEER | approved | has b-10 picked up (reroute demo) |
| ravi@example.org | Ravi | VOLUNTEER | approved | has b-9 claimed |
| staff@example.org | Leena | SHELTER_STAFF | approved | Sunrise Children's Home (s-2) |
| kiran@example.org | Kiran | VOLUNTEER (requested) | **pending** | for the approval demo |
| meera@example.org | Meera | SHELTER_STAFF (requested) | **pending** | Hope Shelter (s-1) |

Seed password hashes are `sha256("<email>:<password>")` (see `hashPassword` in `authClient.ts`); to add a seed user,
compute it with `printf '%s' 'x@example.org:demo1234' | sha256sum`.
Data lives in the browser's IndexedDB under key `KEY` in `services/mock/db.ts` (now `db-v3`). Changing the seed's
shape? Bump that key so every browser reseeds. Or use "Reset demo data" in the signed-in footer.

**Account approval:** sign-up creates a `PENDING` user (no session). Pending/rejected users can't sign in. The admin
(`admin@example.org`) approves on the Accounts page and confirms or changes the requested role. Seed has two pending
users (Kiran, Meera). Amplify: Lambda with Cognito `AdminConfirmSignUp` + `AdminAddUserToGroup`; add an `ADMIN` group.

## Data models (`types.ts`)
- **CollectionPoint**: id, name, address (+ optional lat/lng)
- **Bundle**: id, pointId, itemType (`blanket`|`jacket`), size, qty, status (`AVAILABLE`→`CLAIMED`→`PICKED_UP`→`DELIVERED`), claimedBy, targetShelterId, **version**
- **Shelter**: id, name, address (+ optional lat/lng, used to pick the nearest shelter for a reroute)
- **Need**: id, shelterId, itemType, qtyNeeded, qtyPledged, **version**. Open = qtyNeeded − qtyPledged.
- **Claim**: id, bundleId, volunteerId, shelterId, status, claimedAt / pickedUpAt / deliveredAt, reroutedFrom
- All records have createdAt / updatedAt (Amplify adds these automatically).

## How the mock maps to Amplify
| Mock (`dataClient`) | Amplify Gen 2 |
|---|---|
| `models.X.list/get/create/update` | `client.models.X.list/get/create/update` |
| `models.X.subscribe({ next })` | `client.models.X.onCreate()/onUpdate().subscribe(...)` |
| `mutations.claimBundle(id, version)` | custom mutation → Lambda `claimBundle` |
| `mutations.completeDelivery(claimId)` | custom mutation → Lambda `completeDelivery` |
| per-model rules in `makeModel(...)` | `.authorization(allow => [allow.group(...)])` |
| `mock/db.ts` IndexedDB transaction | DynamoDB conditional write / `TransactWriteItems` |
| `mock/events.ts` BroadcastChannel | AppSync subscriptions |
| `authClient` (sessionStorage per tab) | `aws-amplify/auth` + Cognito groups for roles |

Amplify returns `{ data, errors }`. `dataClient` returns data and **throws `AppError`** instead. The Amplify version
of `dataClient.ts` must keep that contract, so no component changes. Swapping the backend means rewriting
`services/dataClient.ts` and `services/authClient.ts` and deleting `services/mock/` and `demo.*` helpers.

## Coding conventions
- Components never touch storage or the backend directly: always go through `dataClient` / `authClient`.
- Show errors with `useToast()` + `friendlyMessage(error)`. Check error kinds with `isAppError(e, 'ALREADY_CLAIMED')`.
- Writes to Bundle/Need pass the `version` the user saw. Never change `status`/`qtyPledged` with a generic update; use the mutations.
- Every page handles loading / error / empty (`components/common/States.tsx`).
- Role checks go in `auth/permissions.ts`, not inline.
- Colours only via CSS variables from `index.css` so dark mode keeps working. Big touch targets (≥44px), 15–16px text.
- React context files: `createContext` + hook in `context/x.ts`, provider in `context/XProvider.tsx` (react-refresh lint rule).
- TypeScript strict; no `any`.

## Demo script
1. Open two tabs. In each, log in with a different demo volunteer (Asha, Ravi). The session is per tab.
2. Pickup Board in both tabs: claim the same bundle. One gets "Claimed!", the other "Already claimed".
3. To make the race easy to show, toggle **Freeze board** in tab B, claim in tab A, then claim the stale bundle in tab B.
4. Claim bundle b-6 (6 jackets → Night Reach, which needs only 4) → "Need already filled".
5. Log in as Shelter staff (Sunrise), lower jackets to 4. Asha's My Route shows the reroute banner, and "Delivered" sends her to Hope Shelter.
6. Admin flow: sign up a new account → "Request sent", sign-in is blocked. Log in as admin → Accounts → approve
   (keep or change the requested role). The new user can now sign in. Kiran and Meera are already pending.
7. The "Reset demo data" link in the footer restores the seed in all tabs.

## Next: backend
1. `amplify/auth/resource.ts`: Cognito email login; groups `COORDINATOR`, `VOLUNTEER`, `SHELTER_STAFF`; custom attribute `shelterId`.
2. `amplify/data/resource.ts`: models above with group-based authorization; Need updates restricted to the shelter's staff.
3. **Lambda `claimBundle(bundleId, version)`**: one `TransactWriteItems`:
   - Update Bundle `SET status = CLAIMED, claimedBy = :me, version = version + 1`
     `ConditionExpression: status = AVAILABLE AND version = :version` → on failure `ALREADY_CLAIMED`
   - Update Need `SET qtyPledged = qtyPledged + :qty, version = version + 1`
     `ConditionExpression: version = :needVersion AND qtyPledged + :qty <= qtyNeeded` → on failure `NEED_FILLED`
     (DynamoDB can't add inside a condition; store `qtyOpen` or pass `:maxPledged = qtyNeeded - qty`)
   - Put Claim with `attribute_not_exists(id)`
4. **Lambda `completeDelivery(claimId)`**: read Need. If `qtyNeeded >= bundle.qty`, transact: Need −qty (conditional on version),
   Bundle → DELIVERED, Claim → DELIVERED. Otherwise query Needs for the item, pick the nearest shelter with
   `qtyNeeded − qtyPledged >= qty`, and transact the pledge move (both Needs conditional on version) → return `{ rerouteTo }`.
5. Rewrite `dataClient.ts` / `authClient.ts` to call Amplify; delete `services/mock/`.
