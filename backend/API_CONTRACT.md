# Blanket Run backend API contract

The Lambda entry point is `src/handlers/api.handler`. It accepts API Gateway HTTP API v2 events and returns JSON envelopes:

```json
{ "success": true, "message": "Operation completed successfully", "data": {} }
```

Errors use `{ "success": false, "message": "..." }`. Login and `/auth/me` additionally return a top-level `user` for compatibility with the current frontend service. Cognito access and refresh tokens are set only in HttpOnly cookies; they are not included in JSON.

Paginated list routes accept `limit` (1-100) and an opaque base64url `cursor`. The response is `data: { "items": [], "nextCursor": "..." }`; send `nextCursor` as the next request's `cursor`. Invalid JSON, unsupported transitions, and invalid quantity/address values are rejected.

## Routes

### Authentication

| Method and path | Access | Purpose |
|---|---|---|
| `POST /auth/register` | Public | Create Cognito account and a PENDING user record. Accepts `fullName` or `name`, `email`, E.164 `phone`, `address`, `requestedRole` or `role` (`DONOR`, `VOLUNTEER`, `CENTRE` only), optional `organisationName`/`organisation`, and optional `password`. When omitted, a random temporary password is sent only to Cognito and discarded; the response says `passwordSetupRequired: true`. |
| `POST /auth/confirm-registration` | Public | Confirm Cognito email using `{ "email": "...", "code": "..." }`. |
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
| `POST /donations` | DONOR | Create a PENDING donation. The donor identity is derived from the verified token; photo keys must be under that donor's upload prefix. Categories accept `Blankets`, `Jackets`, `Sweaters`, and `Other winter essentials` (stored as canonical keys); `Gently used` maps to `GOOD`, and `New` maps to `NEW`. Use the `centreId` from `GET /centres` as `preferredCentreId`. |
| `GET /donations` | DONOR | List only the caller's donations. |
| `GET /donations/{donationId}` | DONOR | Get a donation only if owned by the caller. |
| `PATCH /donations/{donationId}/cancel` | DONOR | Cancel an eligible PENDING or APPROVED donation. |

### Admin

| Method and path | Purpose |
|---|---|
| `GET /admin/dashboard` | Status counts for users, donations, tasks, and requests, plus first-page centre/inventory totals. `truncated` flags bounded or paginated counts. |
| `GET /admin/registrations?status=PENDING&role=VOLUNTEER` | Review registration queue. |
| `GET /admin/users?status=ACTIVE&role=DONOR` | List accounts; without a status, the handler queries each status partition. |
| `GET /admin/users/{userId}` | Read the full user record, including fields not projected into the users GSI. |
| `PATCH /admin/users/{userId}/approve` | Approve a pending user; optional `approvedRole`/`centreId` is trusted only because this route is ADMIN-only. |
| `PATCH /admin/users/{userId}/reject` | Reject a pending user; optional `reason`. |
| `PATCH /admin/users/{userId}/suspend` | Suspend an active account. |
| `PATCH /admin/users/{userId}/reactivate` | Reactivate a suspended account. |
| `GET /admin/volunteers?status=ACTIVE` | List volunteers by account status. |
| `GET /admin/donations?status=PENDING` | View donations; omitting status queries each donation status partition. |
| `PATCH /admin/donations/{donationId}/status` | Approve/reject an eligible donation; optional `changes` may contain validated editable fields. |
| `POST /admin/donations/{donationId}/pickup-task` | Assign an approved donation to pickup. Optional `centreId`, `locations`. |
| `POST /admin/tasks/{taskId}/cancel` | Cancel an unstarted pickup or delivery task with coordinated record updates. |
| `GET /admin/centres?status=ACTIVE` | List collection centres. |
| `POST /admin/centres` | Create a centre. |
| `PATCH /admin/centres/{centreId}` | Update centre fields. |
| `GET /admin/inventory?centreId=...&itemCategory=...` | View inventory through the approved inventory-list GSI. |
| `GET /admin/requests?status=SUBMITTED` | View shelter requests; omitting status queries all request status partitions. |
| `PATCH /admin/requests/{requestId}/status` | Apply an allowed non-allocation status transition. Approval/fulfilment must use coordinated inventory/task operations. |
| `GET /admin/activity` | Read the activity feed. |
| `GET /admin/activity/{targetType}/{targetId}` | Read a target record's activity history. |

### Collection centre and shelter organization

Collection-centre workflows require an ACTIVE `CENTRE` user with `centreId` assigned. The approved user-role model has no separate SHELTER role, so this MVP also uses an active `CENTRE` organization account for shelter request submission; such an account need not have a collection-centre assignment. The frontend preview's `Other winter essentials` and category/condition labels map to canonical inventory keys as described above.

| Method and path | Access | Purpose |
|---|---|---|
| `GET /centre/donations?status=PICKUP_ASSIGNED` | Assigned centre | List donations for the centre and requested status. |
| `POST /centre/donations/{donationId}/pickup-task` | Assigned centre | Assign a pickup task for an approved donation. |
| `POST /centre/donations/{donationId}/receive` | Assigned centre | Confirm receipt with `{ "actualReceivedQty": 3 }`. |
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
| `GET /volunteer/tasks/available` | List OPEN tasks. |
| `GET /volunteer/tasks/assigned` | List the caller's CLAIMED and IN_PROGRESS tasks. |
| `GET /volunteer/tasks/history` | List the caller's completed tasks. |
| `POST /volunteer/tasks/{taskId}/claim` | Claim an OPEN task using a conditional transaction. |
| `PATCH /volunteer/tasks/{taskId}/status` | Set `IN_PROGRESS`, `COMPLETED`, or `CANCELLED`; pickup and delivery completion/cancellation use coordinated transactions. |

## Frontend integration boundary

The current frontend `services/api.js` calls only `POST /auth/login` and `POST /auth/logout`, sets `credentials: 'include'`, and expects `session.user.role` and `session.user.status`. The backend preserves that shape. Set `VITE_API_BASE_URL` to the deployed API base URL; configure `CORS_ALLOWED_ORIGINS` to the exact frontend origin.

The current registration page, password-reset button, and dashboard data/actions are local preview flows and do not call this API. Their eventual integrations should call the routes above and consume `data`; the registration page must add an email-confirmation step, omit non-empty `details` (not represented in the approved user schema), and use password recovery after approval when no password was supplied. Donation integration should map its `category` and `address` fields, select `centreId` from `GET /centres`, request an upload URL and `PUT` the file before sending its `objectKey` in `photoUrls`. No frontend files were changed. For shelter requests, the current multi-item preview should submit one request per item because the approved `ShelterRequests` schema stores one category/quantity pair per item.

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
