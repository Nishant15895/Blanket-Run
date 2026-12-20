# Blanket Run backend API contract

The Lambda entry point is `src/handlers/api.handler`. It accepts API Gateway HTTP API v2 events and returns JSON envelopes:

```json
{ "success": true, "message": "Operation completed successfully", "data": {} }
```

Errors use `{ "success": false, "message": "..." }`. Login and `/auth/me` additionally return a top-level `user` for compatibility with the current frontend service. Cognito access and refresh tokens are set only in HttpOnly cookies; they are not included in JSON.

Paginated list routes accept `limit` (1-100) and an opaque base64url `cursor`. The response is `data: { "items": [], "nextCursor": "..." }`; send `nextCursor` as the next request's `cursor`. Invalid JSON, unsupported transitions, and invalid quantity/address values are rejected.

## CORS and deployment

The Lambda handler answers `OPTIONS` requests with a 204 preflight response and adds CORS headers to successful and error responses. This applies only when API Gateway forwards the request to Lambda; this repository contains no API Gateway infrastructure configuration, so it cannot establish whether the deployed gateway answers preflight independently.

If API Gateway HTTP API CORS is enabled, configure it separately with allowed origin `https://blanket-run-imwgqe.amplify.app` (exact origin, not `*`), credentials enabled, allowed methods `GET, POST, PATCH, PUT, DELETE, OPTIONS`, and allowed headers `Authorization, Content-Type`. Ensure the gateway-managed preflight and Lambda responses do not conflict.

On AWS Lambda, session cookies are emitted with `SameSite=None; Secure; HttpOnly`. Local development retains the configured cookie behavior; use `SESSION_COOKIE_SAME_SITE=Lax` and `SESSION_COOKIE_SECURE=false` when running over local HTTP.

## Routes

### Authentication

| Method and path | Access | Purpose |
|---|---|---|
| `POST /auth/register` | Public | Create the Cognito account and temporary registration recovery data. Accepts `fullName` or `name`, `email`, E.164 `phone`, `address`, `requestedRole` or `role` (`DONOR`, `VOLUNTEER`, `CENTRE` only), optional `organisationName`/`organisation`, and optional `password`. When omitted, a random temporary password is sent only to Cognito and discarded; the response says `passwordSetupRequired: true`. |
| `POST /auth/confirm-registration` | Public | Confirm Cognito email using `{ "email": "...", "code": "..." }`, then create the PENDING user record. |
| `POST /auth/login` | Public | Accept `{ "email": "...", "password": "..." }`; verify Cognito token and active DB role/status, then set HttpOnly session cookies. |
| `POST /auth/refresh` | Refresh cookie | Refresh the Cognito session and re-check the DB account status/role. |
| `POST /auth/logout` | Session cookie | Revoke the Cognito session and clear cookies. |
| `POST /auth/forgot-password` | Public | Start password recovery; response is generic to avoid account enumeration. |
| `POST /auth/reset-password` | Public | Complete password recovery with `{ "email": "...", "code": "...", "newPassword": "..." }`. |
| `GET /auth/me` | Active user | Return the DB-derived profile. |

### Public and donor

| Method and path | Access | Purpose |
|---|---|---|
| `GET /centres` | Public | List active centres for selection. |
| `POST /donations/uploads` | DONOR | Create a five-minute S3 `PUT` URL scoped to that donor. Accept `{ "contentType": "image/jpeg", "sizeBytes": 1234 }`; JPEG, PNG, and WebP up to 10 MiB are accepted. Upload the exact declared length and returned content type, then store the returned `objectKey` in `photoUrls`. |
| `POST /donations` | DONOR | Create a PENDING donation. The donor identity is derived from the verified token; photo keys must be under that donor's upload prefix. Categories accept `Blankets`, `Jackets`, `Sweaters`, and `Other winter essentials` (stored as canonical keys); `Gently used` maps to `GOOD`, and `New` maps to `NEW`. Use the `centreId` from `GET /centres` as `preferredCentreId`. Optional `centreNeedId` (from `GET /needs`) donates against a centre request: the item type and centre must match the request, the quantity must not exceed what is still needed, and the pledge is reserved in the same transaction (`409` if the request was filled or closed meanwhile). Cancelling or rejecting the donation releases the pledge. |
| `GET /needs` | DONOR only | Open centre requests from every active centre that still need items: `needId`, `centreId`, `centreName`, `centreAddress`, `itemCategory`, `requestedQty`, `pledgedQty`, `remainingQty`, `description`. |
| `GET /donations` | DONOR | List only the caller's donations. |
| `GET /donations/{donationId}` | DONOR | Get a donation only if owned by the caller. |
| `GET /donations/{donationId}/photos` | DONOR owner, ADMIN, assigned active CENTRE manager (approved/pickup/received status) | Read the full donation record and return `{ photos: [{ url }], expiresIn: 300 }` using private S3 presigned GET links. URLs are not persisted; the response is not cacheable. Returns 404 for inaccessible or missing donations. |
| `PATCH /donations/{donationId}/cancel` | DONOR | Cancel an eligible PENDING or APPROVED donation. |

### Admin

| Method and path | Purpose |
|---|---|
| `GET /admin/dashboard` | Status counts for users, donations, tasks, and requests, plus first-page centre/inventory totals. `truncated` flags bounded or paginated counts. |
| `GET /admin/registrations?status=PENDING&role=VOLUNTEER` | Review registration queue. |
| `GET /admin/users?status=ACTIVE&role=DONOR` | List accounts; without a status, the handler queries each status partition. |
| `GET /admin/users/{userId}` | Read the full user record, including fields not projected into the users GSI. |
| `PATCH /admin/users/{userId}/approve` | Approve a pending user; optional `approvedRole`/`centreId` is trusted only because this route is ADMIN-only. A CENTRE account may be approved without a physical centre assignment and create its location profile afterward. |
| `PATCH /admin/users/{userId}/reject` | Reject a pending user; optional `reason`. |
| `PATCH /admin/users/{userId}/suspend` | Suspend an active account. |
| `PATCH /admin/users/{userId}/reactivate` | Reactivate a suspended account. |
| `GET /admin/volunteers?status=ACTIVE` | List volunteers by account status. |
| `GET /admin/donations?status=PENDING` | View donations; omitting status queries each donation status partition. |
| `PATCH /admin/donations/{donationId}/status` | Reject an eligible donation, or approve a PENDING donation by atomically creating an OPEN pickup task and moving it to `PICKUP_ASSIGNED`; optional `changes` may contain validated editable fields. Repeated approval after task creation returns the current donation without creating another task. |
| `POST /admin/donations/{donationId}/pickup-task` | Make an already APPROVED donation available for pickup. Creates the OPEN task and moves the donation to `PICKUP_ASSIGNED` atomically; optional `centreId`, `locations`. |
| `POST /admin/tasks/{taskId}/cancel` | Cancel an unstarted pickup or delivery task with coordinated record updates. |
| `GET /admin/centres?status=ACTIVE` | List collection centres. |
| `POST /admin/centres` | Create an administrator-managed centre. |
| `PATCH /admin/centres/{centreId}` | Update centre fields, including activation status. |
| `GET /admin/inventory?centreId=...&itemCategory=...` | View inventory through the approved inventory-list GSI. |
| `GET /admin/requests?status=SUBMITTED` | View shelter requests; omitting status queries all request status partitions. |
| `PATCH /admin/requests/{requestId}/status` | Apply an allowed non-allocation status transition. Approval/fulfilment must use coordinated inventory/task operations. |
| `GET /admin/tasks?status=...` | View task records and lifecycle timestamps for one supported task status. |
| `GET /admin/tasks/discrepancies` | Review reported donation-receipt discrepancies, including completed tasks that retain an open issue. |
| `GET /admin/activity` | Read the activity feed. |
| `GET /admin/activity/{targetType}/{targetId}` | Read a target record's activity history. |

### Collection centre and shelter organization

Collection-centre workflows require an ACTIVE `CENTRE` user with `centreId` assigned. The approved user-role model has no separate SHELTER role, so this MVP also uses an active `CENTRE` organization account for shelter request submission; such an account need not have a collection-centre assignment. The frontend preview's `Other winter essentials` and category/condition labels map to canonical inventory keys as described above.

| Method and path | Access | Purpose |
|---|---|---|
| `GET /centre/profile` | ACTIVE CENTRE user | Return the centre assigned to the caller, or `null` if no profile has been created. |
| `POST /centre/profile` | ACTIVE CENTRE user without a centre assignment | Submit one physical centre profile using `name`, structured `address`, `contact` string/map, and optional `latitude`/`longitude`. The authenticated user is recorded as `managerUserId` and linked through `Users.centreId`. New profiles have `INACTIVE` status and must be activated by an administrator before centre operations or donor listing. |
| `GET /centre/donations?status=PICKUP_ASSIGNED` | Assigned centre | List donations for the centre and requested status. |
| `POST /centre/donations/{donationId}/pickup-task` | Assigned centre | Make an already APPROVED donation available for pickup. Creates the OPEN task and moves the donation to `PICKUP_ASSIGNED` atomically. |
| `GET /centre/pickup-tasks?status=AWAITING_CENTRE_CONFIRMATION` | Assigned centre | List delivered donation pickups awaiting the manager's confirmation, with donation and volunteer details. `status=COMPLETED` returns recent confirmed pickups. |
| `GET /centre/notifications` | Assigned centre | Read persisted in-app activity notifications for donations picked up and on the way to this centre. Each item has `read: boolean`; dismissed notifications are omitted. |
| `POST /centre/needs` | Assigned centre | Send requests for donations: `{ "items": [{ "itemCategory": "SWEATER", "requestedQty": 10, "description": "Kids sizes" }, { "itemCategory": "BLANKET", "requestedQty": 5 }] }` (or a single item's fields). Each item type becomes its own request (one item type at most once per call, up to 10 items). Stored in the ShelterRequests table as `recordType: CENTRE_NEED` with statuses `NEED_OPEN`/`NEED_CLOSED`, which shelter-request routes ignore. |
| `GET /centre/needs` | Assigned centre | The centre's own requests, open and closed (`?status=OPEN` or `CLOSED` to filter). |
| `PATCH /centre/needs/{needId}/close` | Assigned centre | Close one of the centre's open requests so donors no longer see it. |
| `POST /centre/notifications/read` | Assigned centre | Mark `{ "logIds": ["..."] }` (1–50 ids) as read. Stored on the centre record (`notificationReadIds`); activity logs, tasks and donations are not changed. |
| `POST /centre/notifications/dismiss` | Assigned centre | Dismiss `{ "logIds": ["..."] }` (1–50 ids) so they no longer appear. Stored on the centre record (`notificationDismissedIds`). |
| `POST /centre/pickup-tasks/{taskId}/confirm-receipt` | Assigned centre | Confirm receipt with `{ "actualReceivedQty": 3 }`. Updates task, donation and inventory atomically; creates the existing centre/category inventory item if absent, and requires the quantity to match the donation. |
| `POST /centre/pickup-tasks/{taskId}/report-discrepancy` | Assigned centre | Record `{ "actualReceivedQty": 2, "description": "One item was missing" }` for administrator review without completing the task. |
| `POST /centre/donations/{donationId}/receive` | Assigned centre | Legacy receipt path. New pickup tasks are routed through the coordinated task/donation/inventory confirmation; a picked-up but not-yet-delivered task cannot be received. |
| `GET /centre/inventory` | Assigned centre | List the centre's inventory. |
| `POST /centre/inventory` | Assigned centre | Create an inventory item. |
| `PATCH /centre/inventory/{itemCategory}` | Assigned centre | Apply `{ "delta": 5 }` to available quantity with a conditional write. |
| `GET /centre/requests?status=SUBMITTED` | Assigned centre | View unassigned intake or requests assigned to the centre. |
| `POST /centre/requests/{requestId}/approve` | Assigned centre | Reserve `{ "quantityToApprove": 5, "locations": { ... } }` and create a delivery task in one transaction. |
| `POST /centre/delivery-tasks/{taskId}/cancel` | Assigned centre | Cancel an unstarted allocation and release its reservation atomically. |
| `POST /centre/pickup-tasks/{taskId}/cancel` | Assigned centre | Cancel an open/claimed pickup and return its donation to APPROVED atomically. |
| `POST /requests` | CENTRE organization | Create a shelter request. The caller supplies `itemCategory`, `requestedQty`, and `deliveryAddress`; the backend derives shelter identity/name. |
| `GET /requests` | CENTRE organization | List only the caller's requests. |
| `GET /requests/{requestId}` | CENTRE organization | Read only the caller's request. |
| `PATCH /requests/{requestId}/cancel` | CENTRE organization | Cancel an eligible request before inventory allocation. |

### Volunteer

| Method and path | Purpose |
|---|---|
| `GET /volunteer/tasks/available` | List OPEN tasks. Volunteer task lists (available, assigned, history) return only `taskId`, `taskType`, `status`, `quantity`, `goods` (`itemCategory`, `quantity`, `condition`, `description`), `pickupAddress`, `dropoffAddress`, optional `pickupName`/`dropoffName`, and timestamps; internal record ids and donor data are not included. |
| `GET /volunteer/tasks/assigned` | List the caller's CLAIMED, IN_PROGRESS, PICKED_UP, and AWAITING_CENTRE_CONFIRMATION tasks. |
| `GET /volunteer/tasks/history` | List the caller's completed tasks. |
| `POST /volunteer/tasks/{taskId}/claim` | Claim an OPEN task using a conditional transaction. |
| `PATCH /volunteer/tasks/{taskId}/status` | For `DONATION_PICKUP`, accept `PICKED_UP` (confirm collection) and `AWAITING_CENTRE_CONFIRMATION` (mark delivered); volunteers cannot set `COMPLETED`. For `DONATION_DELIVERY`, retain `IN_PROGRESS` and `COMPLETED`. Pickup, delivery, cancellation, and centre receipt are validated and transactionally coordinated. |

## Frontend integration boundary

The frontend API client sends `credentials: 'include'` and consumes the standard `data` response envelope. The API base URL is defined in `frontend/src/services/api.ts`; deployment and API configuration are not changed by frontend integrations.

The admin dashboard reads statistics from `GET /admin/dashboard`. Admin account-management pages use the cursor-paginated `GET /admin/users` response and filter by the returned role; donor history uses `GET /admin/donations`, and collection-centre location records use `GET /admin/centres`. Dedicated Donation Management uses `GET /admin/donations`, `GET /admin/users?role=DONOR`, and `GET /admin/centres`; approving pending donations through `PATCH /admin/donations/{donationId}/status` creates an OPEN pickup task atomically, while already-approved donations can be recovered through the existing `POST /admin/donations/{donationId}/pickup-task` route. The volunteer Pickup Board uses `GET /volunteer/tasks/available`, `/assigned`, and `/history`, `POST /volunteer/tasks/{taskId}/claim`, and `PATCH /volunteer/tasks/{taskId}/status`; the legacy `/route` frontend path redirects to the Pickup Board. Admin Centre Needs uses `GET /admin/requests?status=SUBMITTED`. Centre request pages use `GET /centre/requests?status=SUBMITTED` for assigned centres and `/requests` for an unassigned centre organization; request submissions use `POST /requests`.

These frontend integrations do not establish that a deployed API is reachable or that production data matches the contract. No production API calls, AWS changes, or deployments are performed as part of this documentation.

## Required configuration and operational constraints

- Set all seven table names, `AWS_REGION`, `COGNITO_USER_POOL_ID`, `COGNITO_CLIENT_ID`, `S3_BUCKET_NAME`, and exact allowed frontend origins. No credentials or `.env` file are included.
- Configure the Cognito app client for `USER_PASSWORD_AUTH` and `REFRESH_TOKEN_AUTH`, with no client secret. Configure email verification and a compatible password policy.
- The Lambda role needs least-privilege DynamoDB query/read/write/transaction access for the seven tables and their GSIs; Cognito sign-up/auth/password-reset/global-sign-out actions; `cognito-idp:AdminDeleteUser` for registration compensation; and `s3:PutObject` only for the donation-upload prefix.
- Configure bucket CORS for the approved frontend origin and `PUT`, including the signed `Content-Type` and `Content-Length` headers. Keep public object access disabled.
- The signed upload binds the donor-scoped key and declared content length. The content type is client-provided metadata and file bytes are not scanned; keep the bucket private and validate/scan objects before any future public or recipient-facing distribution.
- For cross-site deployment, set `SESSION_COOKIE_SAME_SITE=None` and `SESSION_COOKIE_SECURE=true`; use HTTPS. Cookie-authenticated writes require an allowed `Origin`.
- Provision the first ADMIN out of band through an authorized Cognito/IAM operator and a matching ACTIVE `Users` record. There is no public admin signup or default admin password.
- If Cognito creation and DynamoDB persistence both fail, the service attempts Cognito deletion and writes a non-secret recovery item. If both compensation and recovery persistence are unavailable, manual operator reconciliation is required; the API does not claim that external AWS calls have been tested.
- No AWS resources were created or deployed as part of this implementation.
