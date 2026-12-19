# Blanket Run

Hackathon project for WeMakeDevs Winter Hacks (Dec 17–20, 2026).

**Problem:** a volunteer group turns donated blankets and jackets into useful deliveries. The app shows what each
collection point holds, what nearby shelters have asked for, and which pickups volunteers have claimed. The hard
part is keeping stock accurate when two volunteers claim the same bundle, or a shelter's needs change mid-route.

**Status:** the frontend is complete but still runs on a mock backend in the browser. `backend/` is **the real
backend** (Node REST API on Lambda + DynamoDB + Cognito + S3); it is not wired to the frontend yet (see the last section).

## Tech stack
- `frontend/`: React 19 + Vite + TypeScript (strict), lucide-react icons. No router library: a small hash router in `src/router.ts`.
  Hosted on **AWS Amplify Hosting** (frontend only; no Amplify Gen 2 backend).
- `backend/`: Node.js (CommonJS) REST API, one Lambda entry `src/handlers/api.handler` behind API Gateway HTTP API v2.
  AWS SDK v3 for DynamoDB (7 tables), Cognito (`USER_PASSWORD_AUTH`, tokens in HttpOnly cookies), S3 (presigned uploads).
  Docs: `backend/API_CONTRACT.md` (routes), `backend/DATABASE_SCHEMA_PROPOSAL.md` (tables/GSIs), `backend/DEPLOY_DYNAMODB.md`.
  Region: `ap-southeast-2` (Sydney). Only the DynamoDB tables (`template-dynamodb.yaml`) are deployed so far; Lambda/API Gateway/Cognito/S3 are not.

## Commands
`frontend/`:
- `npm run dev`: dev server
- `npm run build`: typecheck (`tsc`) + production build into `dist/`
- `npm run lint`: ESLint (typescript-eslint, react-hooks)

`backend/`:
- `npm test`: `node --test` (tests use injected fakes; no AWS calls)
- `npm run check`: syntax check

## Config and hosting
- Frontend config lives only in `frontend/src/config.ts` (reads `VITE_API_URL`, `VITE_COGNITO_USER_POOL_ID`,
  `VITE_COGNITO_CLIENT_ID`, `VITE_AWS_REGION`; warns, never crashes, if missing). Keys in `frontend/.env.example`.
  `VITE_*` values are baked into the public bundle at build time: never put secrets there.
- Backend config is `process.env` (keys in `backend/.env.example`): table names, `AWS_REGION`, `COGNITO_USER_POOL_ID`,
  `COGNITO_CLIENT_ID`, `S3_BUCKET_NAME`, `CORS_ALLOWED_ORIGINS`, cookie settings. Fallbacks: region `ap-southeast-2`, CORS `http://localhost:5173`.
- Frontend and backend values must match: same region, same user pool / client ID. `CORS_ALLOWED_ORIGINS` must include
  the Amplify URL, or the hosted site's requests are blocked. Cookie auth means the frontend must send `credentials: 'include'`.
- `amplify.yml` (repo root) uses the monorepo format with `appRoot: frontend` (npm ci → npm run build → `dist/`).
  In the Amplify Console: mark the app as a monorepo with root `frontend`, and set the 4 `VITE_*` env vars.
  No SPA rewrite rule needed (hash router). Amplify Hosting does **not** deploy `backend/`.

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
users (Kiran, Meera). Real backend: `POST /auth/register` → PENDING user; admin uses
`PATCH /admin/users/{userId}/approve` (optional `approvedRole`) or `/reject`. The first ADMIN is created out of band (no public admin signup).

## Data models (`types.ts`)
- **CollectionPoint**: id, name, address (+ optional lat/lng)
- **Bundle**: id, pointId, itemType (`blanket`|`jacket`), size, qty, status (`AVAILABLE`→`CLAIMED`→`PICKED_UP`→`DELIVERED`), claimedBy, targetShelterId, **version**
- **Shelter**: id, name, address (+ optional lat/lng, used to pick the nearest shelter for a reroute)
- **Need**: id, shelterId, itemType, qtyNeeded, qtyPledged, **version**. Open = qtyNeeded − qtyPledged.
- **Claim**: id, bundleId, volunteerId, shelterId, status, claimedAt / pickedUpAt / deliveredAt, reroutedFrom
- All records have createdAt / updatedAt.

## Backend data model (`backend/`), which differs from the frontend's
- Tables: `Users`, `Centres`, `Donations`, `Inventory`, `ShelterRequests`, `Tasks`, `ActivityLogs` (names from env).
- Roles: `ADMIN`, `DONOR`, `VOLUNTEER`, `CENTRE`. Users: `PENDING` → `ACTIVE` / `REJECTED` / `SUSPENDED`; `userId` = Cognito `sub`.
- Flow: donor creates a Donation → admin/centre approves and creates a pickup Task → volunteer claims the Task
  (conditional transaction) → centre receives it into Inventory → shelter (CENTRE org) Requests are approved and reserve inventory → delivery Task.
- Responses: `{ success, message, data }`; lists are `{ items, nextCursor }` with `limit` + `cursor`.

Rough mapping to the frontend: CollectionPoint ≈ Centre, Bundle ≈ Inventory/Donation, Shelter + Need ≈ ShelterRequest,
Claim ≈ Task, COORDINATOR ≈ ADMIN/CENTRE, SHELTER_STAFF ≈ CENTRE organization. This is **not** 1:1; decide per screen.

## Swapping the mock for the real backend
`dataClient` returns data and **throws `AppError`**. The REST version must keep that contract (map `{ success: false }`
and HTTP status codes to `AppError` codes, e.g. a failed task claim → `ALREADY_CLAIMED`), so no component changes.
Swapping means rewriting `services/dataClient.ts` and `services/authClient.ts` to `fetch(config.apiUrl + path, { credentials: 'include' })`,
and deleting `services/mock/` and `demo.*` helpers. There are no live subscriptions in the backend: replace
`subscribe` with polling or refetch-after-write.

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

## Next: connect frontend to `backend/`
1. Deploy the backend: Lambda (`src/handlers/api.handler`) + API Gateway HTTP API, Cognito user pool + app client
   (no secret, `USER_PASSWORD_AUTH` + `REFRESH_TOKEN_AUTH`), S3 bucket, least-privilege IAM role. Set the backend env vars,
   including `CORS_ALLOWED_ORIGINS` = Amplify URL and `SESSION_COOKIE_SAME_SITE=None` if API and site are on different domains.
2. Set the API Gateway URL and Cognito IDs as the `VITE_*` env vars in the Amplify Console; redeploy the frontend.
3. Reconcile the data models and roles (section above): adapt frontend types/pages, or add backend routes for the
   bundle/need/claim flow. Keep the race-condition guarantees: claims and pledges use DynamoDB conditional writes /
   `TransactWriteItems` (already done for task claims), failures map to `ALREADY_CLAIMED` / `NEED_FILLED`.
4. The reroute flow (completeDelivery → nearest shelter with open need) has no backend route yet.
5. Rewrite `authClient.ts` (cookie session via `/auth/login`, `/auth/me`, `/auth/logout`) and `dataClient.ts`; delete `services/mock/`.
