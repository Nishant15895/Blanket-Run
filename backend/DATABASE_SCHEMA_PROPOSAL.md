# Blanket Run DynamoDB schema proposal

**Status: approved MVP schema; implemented locally without creating AWS resources.** The workspace contained no prior database design document. This proposal preserves the six requested application tables and adds `ActivityLogs` as the seventh. It is designed for the stated hackathon MVP workflows.

## 1. Design conventions

- Use on-demand billing initially. Define every table/index in infrastructure configuration later; this document does not create resources.
- Table and index keys are strings. IDs are UUIDs unless otherwise specified. Timestamps are ISO-8601 UTC strings, for example `2026-12-17T06:20:00.000Z`.
- DynamoDB is schemaless for non-key attributes. The attribute tables below are the application contract; handlers must validate types, allowed values, and required fields before writes.
- GSI projections are `INCLUDE` for the minimum fields needed by list endpoints where practical. Do not default to `ALL`; fetch the base-table record when a list needs fields not projected. See each index below.
- Do not put passwords, Cognito tokens, AWS credentials, or unnecessary personal data in DynamoDB or activity details.
- `statusCreatedAt` and other `*Key` attributes are derived query attributes. Update them atomically with the source fields.
- GSI reads are eventually consistent. Use the base table for strongly consistent reads when a workflow requires an immediate read-after-write.

## 2. Table and index summary

| Table | Primary key (PK, SK) | GSI(s) |
|---|---|---|
| `Users` | `userId` (Cognito `sub`), no SK | `account-status-role-index`: PK `accountStatus`, SK `roleCreatedAt`, `INCLUDE` |
| `Centres` | `centreId`, no SK | `centre-list-index`: PK `entityType`, SK `nameKey`, `INCLUDE` |
| `Donations` | `donationId`, no SK | `donor-created-index`: PK `donorUserId`, SK `createdAt`, `INCLUDE`; `status-created-index`: PK `status`, SK `createdAt`, `INCLUDE`; `centre-status-created-index`: PK `preferredCentreId`, SK `statusCreatedAt`, `INCLUDE` |
| `Inventory` | PK `centreId`, SK `itemCategory` | `inventory-list-index`: PK `inventoryScope`, SK `centreCategoryKey`, `INCLUDE` |
| `ShelterRequests` | `requestId`, no SK | `shelter-created-index`: PK `shelterUserId`, SK `createdAt`, `INCLUDE`; `status-created-index`: PK `status`, SK `createdAt`, `INCLUDE`; `centre-status-created-index`: PK `assignedCentreId`, SK `statusCreatedAt`, `INCLUDE` |
| `Tasks` | `taskId`, no SK | `status-created-index`: PK `status`, SK `createdAt`, `INCLUDE`; `volunteer-status-created-index`: PK `volunteerUserId`, SK `statusCreatedAt`, `INCLUDE`; `centre-status-created-index`: PK `centreId`, SK `statusCreatedAt`, `INCLUDE` |
| `ActivityLogs` | PK `targetKey`, SK `createdAtLogId` | `activity-feed-index`: PK `feedKey`, SK `createdAtLogId`, `INCLUDE` |

### Exact GSI definitions and projections

Every GSI below uses `ProjectionType: INCLUDE`. DynamoDB automatically projects the index key attributes and the base-table primary key; the listed non-key attributes are the exact `NonKeyAttributes` for that GSI. Items missing an index key attribute are sparse and will not appear in that index.

| Table / GSI | Partition key | Sort key | Projection type | Projected non-key attributes |
|---|---|---|---|---|
| `Users` / `account-status-role-index` | `accountStatus` | `roleCreatedAt` | `INCLUDE` | `fullName`, `email`, `requestedRole`, `approvedRole`, `centreId`, `createdAt`, `updatedAt` |
| `Centres` / `centre-list-index` | `entityType` | `nameKey` | `INCLUDE` | `name`, `status`, `managerUserId`, `address`, `latitude`, `longitude`, `contact`, `updatedAt` |
| `Donations` / `donor-created-index` | `donorUserId` | `createdAt` | `INCLUDE` | `status`, `itemCategory`, `quantity`, `condition`, `preferredCentreId`, `updatedAt` |
| `Donations` / `status-created-index` | `status` | `createdAt` | `INCLUDE` | `donorUserId`, `itemCategory`, `quantity`, `condition`, `preferredCentreId`, `updatedAt` |
| `Donations` / `centre-status-created-index` | `preferredCentreId` | `statusCreatedAt` | `INCLUDE` | `status`, `donorUserId`, `itemCategory`, `quantity`, `condition`, `createdAt`, `updatedAt` |
| `Inventory` / `inventory-list-index` | `inventoryScope` | `centreCategoryKey` | `INCLUDE` | `availableQty`, `reservedQty`, `freeQty`, `updatedAt` |
| `ShelterRequests` / `shelter-created-index` | `shelterUserId` | `createdAt` | `INCLUDE` | `shelterName`, `itemCategory`, `requestedQty`, `approvedQty`, `status`, `assignedCentreId`, `updatedAt` |
| `ShelterRequests` / `status-created-index` | `status` | `createdAt` | `INCLUDE` | `shelterUserId`, `shelterName`, `itemCategory`, `requestedQty`, `approvedQty`, `assignedCentreId`, `updatedAt` |
| `ShelterRequests` / `centre-status-created-index` | `assignedCentreId` | `statusCreatedAt` | `INCLUDE` | `status`, `shelterUserId`, `shelterName`, `itemCategory`, `requestedQty`, `approvedQty`, `createdAt`, `updatedAt` |
| `Tasks` / `status-created-index` | `status` | `createdAt` | `INCLUDE` | `taskType`, `relatedRecordId`, `centreId`, `volunteerUserId`, `quantity`, `updatedAt` |
| `Tasks` / `volunteer-status-created-index` | `volunteerUserId` | `statusCreatedAt` | `INCLUDE` | `status`, `taskType`, `relatedRecordId`, `centreId`, `quantity`, `createdAt`, `updatedAt` |
| `Tasks` / `centre-status-created-index` | `centreId` | `statusCreatedAt` | `INCLUDE` | `status`, `taskType`, `relatedRecordId`, `volunteerUserId`, `quantity`, `createdAt`, `updatedAt` |
| `ActivityLogs` / `activity-feed-index` | `feedKey` | `createdAtLogId` | `INCLUDE` | `logId`, `createdAt`, `actorUserId`, `actorRole`, `eventType`, `targetType`, `targetId`, `summary` |

`ActivityLogs.details` is intentionally excluded from the global feed index to avoid copying arbitrary metadata and increasing index storage. Fetch the base-table record for details when needed. These projections are an MVP contract; adding response fields later requires an explicit projection/cost review.

## 3. Attribute contracts and examples

### 3.1 Users

**Keys:** PK `userId` (string, Cognito `sub`); no SK. No GSI uniqueness guarantee is implied for email.

**GSI `account-status-role-index`:** PK `accountStatus`; SK `roleCreatedAt` in the form `${roleForIndex}#${createdAt}#${userId}`. `roleForIndex` is `approvedRole` when present, otherwise `requestedRole`. This lets admins query a status and optionally a role using `begins_with(roleCreatedAt, "DONOR#")`, etc. Project identity, name, email, roles, status, centre, and timestamps needed by admin lists.

To enforce email uniqueness without adding a table or GSI, registration also reserves the normalized email in this same table using a separate item with `userId = EMAIL#<lowercase-email>`, `itemType = EMAIL_RESERVATION`, `email`, `ownerUserId`, and `createdAt`. A conditional transaction creates that reservation, the actual Cognito-`sub` user item, and its activity log together. Reservation items omit `accountStatus` and `roleCreatedAt`, so they are sparse and do not enter the user GSI. This retains the approved `userId` partition key and adds no index; Cognito should still enforce email uniqueness as a second boundary.

If Cognito user creation succeeds but the DynamoDB transaction fails and Cognito compensation is unavailable, the implementation may write a `REGISTRATION_RECOVERY` item with `userId = RECONCILE#<lowercase-email>` in `Users`. It stores the Cognito subject and the validated, non-password registration fields needed for an idempotent retry. It has no `accountStatus` or `roleCreatedAt`, adds no key or GSI, and never stores a password. A successful retry removes the recovery item.

| Attribute | Type | Required | Validation / meaning |
|---|---|---:|---|
| `userId` | string | yes | Cognito `sub`; immutable. |
| `fullName` | string | yes | Trimmed, non-empty, bounded length. |
| `email` | string | yes | Trimmed and normalized to lowercase; validate email shape. Cognito must enforce the configured email uniqueness policy. |
| `phone` | string | no | E.164 format recommended; never use as identity key. |
| `requestedRole` | string enum | yes | `DONOR`, `VOLUNTEER`, or `CENTRE`. Public registration must reject `ADMIN`. |
| `approvedRole` | string enum/null | no | `ADMIN`, `DONOR`, `VOLUNTEER`, or `CENTRE`; set only by trusted provisioning or an authorized admin approval. Never trust a client-supplied value. |
| `accountStatus` | string enum | yes | `PENDING`, `ACTIVE`, `REJECTED`, or `SUSPENDED`. Registrations start `PENDING`. |
| `organisationName` | string | conditional | Required for `CENTRE` registrants if the product workflow requires it. |
| `centreId` | string | no | Centre reference; validate that the centre exists and is eligible when assigning. |
| `createdAt`, `updatedAt` | string timestamp | yes | `updatedAt` changes on every mutation. |
| `roleCreatedAt` | string | yes | Derived GSI sort key; refresh when status, role, or creation ordering key changes. |
| `reviewedBy` | string | no | Admin `userId`; set on approval/rejection. |
| `reviewedAt` | string timestamp | no | Set when reviewed. |
| `rejectionReason` | string | no | Optional, bounded, safe-to-display explanation; no secrets. |

Example:

```json
{
  "userId": "cognito-sub-123",
  "fullName": "Ananya Rao",
  "email": "ananya@example.org",
  "phone": "+919876543210",
  "requestedRole": "VOLUNTEER",
  "accountStatus": "PENDING",
  "createdAt": "2026-12-17T06:20:00.000Z",
  "updatedAt": "2026-12-17T06:20:00.000Z",
  "roleCreatedAt": "VOLUNTEER#2026-12-17T06:20:00.000Z#cognito-sub-123"
}
```

### 3.2 Centres

**Keys:** PK `centreId` (string); no SK.

**GSI `centre-list-index`:** PK `entityType` (constant `CENTRE`); SK `nameKey` (`lowercase-normalized-name#centreId`). Supports paginated listing of all centres without a table scan, ordered by name. Apply a status filter in the query for the MVP; with a small centre list this is acceptable. Add a dedicated status index only if measured query volume justifies its write/storage cost. Project centre list fields.

| Attribute | Type | Required | Validation / meaning |
|---|---|---:|---|
| `centreId` | string | yes | Immutable UUID. |
| `name` | string | yes | Trimmed, non-empty. |
| `entityType` | string | yes | Constant `CENTRE` for the list GSI. |
| `nameKey` | string | yes | Normalized name plus `#centreId`; update atomically with a rename. |
| `managerUserId` | string | no | Reference to a user with an eligible centre role. |
| `address` | string or map | yes | Structured map recommended (`line1`, `city`, `region`, `postalCode`, `country`); validate required subfields. |
| `latitude`, `longitude` | number | optional | Latitude -90..90; longitude -180..180. |
| `contact` | string or map | yes | Validate contact fields; avoid storing unnecessary data. |
| `status` | string enum | yes | `ACTIVE`, `INACTIVE`. |
| `createdAt`, `updatedAt` | string timestamp | yes | UTC ISO-8601. |

Example:

```json
{
  "centreId": "centre-001",
  "name": "Bengaluru Central",
  "entityType": "CENTRE",
  "nameKey": "bengaluru central#centre-001",
  "managerUserId": "cognito-sub-centre-manager",
  "address": {
    "line1": "12 Example Road",
    "city": "Bengaluru",
    "region": "Karnataka",
    "postalCode": "560001",
    "country": "IN"
  },
  "latitude": 12.9716,
  "longitude": 77.5946,
  "contact": "+918000000000",
  "status": "ACTIVE",
  "createdAt": "2026-12-17T06:20:00.000Z",
  "updatedAt": "2026-12-17T06:20:00.000Z"
}
```

### 3.3 Donations

**Keys:** PK `donationId` (string); no SK.

**GSIs:**
- `donor-created-index`: PK `donorUserId`, SK `createdAt`. Project donation ID, status, category, quantity, created/updated times.
- `status-created-index`: PK `status`, SK `createdAt`. Project list fields used by admin queues.
- `centre-status-created-index`: PK `preferredCentreId`, SK `statusCreatedAt` (`${status}#${createdAt}#${donationId}`). Use a status prefix for a centre’s incoming donations. Project list fields.

| Attribute | Type | Required | Validation / meaning |
|---|---|---:|---|
| `donationId` | string | yes | Immutable UUID. |
| `donorUserId` | string | yes | Derived from verified identity, never request body. |
| `itemCategory` | string | yes | Allowlisted category used by inventory. |
| `quantity` | number | yes | Positive safe integer; unit must be consistent for the category. |
| `condition` | string enum | yes | `NEW`, `GOOD`, `FAIR`, `POOR` (final values should match product policy). |
| `description` | string | no | Bounded plain text. |
| `photoUrls` | list of strings | no | Store stable S3 object keys, not expiring presigned URLs; validate count, ownership, and size at upload. |
| `pickupAddress` | string or map | yes | Validate required address fields. |
| `preferredCentreId` | string | yes | Must reference an active centre. |
| `pickupTaskId` | string | no | Reference to the pickup task created for this donation; refreshed if an eligible pickup is reassigned. |
| `status` | string enum | yes | `PENDING`, `APPROVED`, `PICKUP_ASSIGNED`, `PICKED_UP`, `RECEIVED`, `REJECTED`, `CANCELLED`. |
| `statusCreatedAt` | string | yes | Derived; update whenever status changes. |
| `actualReceivedQty` | number | no | Non-negative safe integer no greater than `quantity`; set when the centre confirms receipt. |
| `createdAt`, `updatedAt` | string timestamp | yes | UTC ISO-8601. |

Example:

```json
{
  "donationId": "donation-001",
  "donorUserId": "cognito-sub-123",
  "itemCategory": "BLANKET",
  "quantity": 3,
  "condition": "GOOD",
  "description": "Three clean wool blankets",
  "photoUrls": ["donations/donation-001/photo-1.jpg"],
  "pickupAddress": {
    "line1": "5 Example Street",
    "city": "Bengaluru",
    "region": "Karnataka",
    "postalCode": "560001",
    "country": "IN"
  },
  "preferredCentreId": "centre-001",
  "status": "PENDING",
  "statusCreatedAt": "PENDING#2026-12-17T06:20:00.000Z#donation-001",
  "createdAt": "2026-12-17T06:20:00.000Z",
  "updatedAt": "2026-12-17T06:20:00.000Z"
}
```

### 3.4 Inventory

**Keys:** PK `centreId` (string); SK `itemCategory` (string). One stock item per centre/category.

**GSI `inventory-list-index`:** PK `inventoryScope` (constant `ALL`); SK `centreCategoryKey` (`centreId#itemCategory`). Enables a paginated cross-centre inventory list without a table scan. A category or centre filter can be applied to the query results; centre-specific reads should use the base table. This single GSI is an MVP trade-off; the constant partition is appropriate for hackathon volume, but should be sharded or replaced with a measured access-pattern design at higher write/read scale. Project inventory list fields.

| Attribute | Type | Required | Validation / meaning |
|---|---|---:|---|
| `centreId` | string | yes | Centre reference; part of PK. |
| `itemCategory` | string | yes | Allowlisted category; part of SK. |
| `inventoryScope` | string | yes | Constant `ALL` for the cross-centre GSI. |
| `centreCategoryKey` | string | yes | Derived `${centreId}#${itemCategory}`. |
| `availableQty` | number | yes | Non-negative safe integer total physically available. |
| `reservedQty` | number | yes | Non-negative safe integer allocated/reserved. Must not exceed `availableQty`. |
| `freeQty` | number | yes | Derived `availableQty - reservedQty`; updated atomically with quantity changes and used for reservation conditions. |
| `updatedAt` | string timestamp | yes | UTC ISO-8601. |

Example:

```json
{
  "centreId": "centre-001",
  "itemCategory": "BLANKET",
  "inventoryScope": "ALL",
  "centreCategoryKey": "centre-001#BLANKET",
  "availableQty": 24,
  "reservedQty": 5,
  "freeQty": 19,
  "updatedAt": "2026-12-17T06:20:00.000Z"
}
```

### 3.5 ShelterRequests

**Keys:** PK `requestId` (string); no SK.

**GSIs:**
- `shelter-created-index`: PK `shelterUserId`, SK `createdAt`. Project request list fields.
- `status-created-index`: PK `status`, SK `createdAt`. Project admin queue fields.
- `centre-status-created-index`: PK `assignedCentreId`, SK `statusCreatedAt`. Query a centre’s queue by status prefix. Project request list fields.

| Attribute | Type | Required | Validation / meaning |
|---|---|---:|---|
| `requestId` | string | yes | Immutable UUID. |
| `shelterUserId` | string | yes | Derived from verified identity. |
| `shelterName` | string | yes | Bounded, non-empty. |
| `itemCategory` | string | yes | Allowlisted inventory category. |
| `requestedQty` | number | yes | Positive safe integer. |
| `approvedQty` | number | yes | Starts at zero; `0 <= approvedQty <= requestedQty`. |
| `deliveryAddress` | string or map | yes | Validate required address fields. |
| `status` | string enum | yes | `SUBMITTED`, `UNDER_REVIEW`, `PARTIALLY_APPROVED`, `APPROVED`, `ALLOCATED`, `OUT_FOR_DELIVERY`, `FULFILLED`, `REJECTED`, `CANCELLED`. |
| `assignedCentreId` | string | no | Set to a valid active centre when assigned; absent until then. |
| `statusCreatedAt` | string | yes | Derived; update whenever status changes. |
| `createdAt`, `updatedAt` | string timestamp | yes | UTC ISO-8601. |
| `reviewedBy`, `reviewedAt` | string | no | Set by the authorized centre user on review. |

Example:

```json
{
  "requestId": "request-001",
  "shelterUserId": "cognito-sub-shelter",
  "shelterName": "Hope Shelter",
  "itemCategory": "BLANKET",
  "requestedQty": 20,
  "approvedQty": 0,
  "deliveryAddress": {
    "line1": "8 Example Lane",
    "city": "Bengaluru",
    "region": "Karnataka",
    "postalCode": "560002",
    "country": "IN"
  },
  "status": "SUBMITTED",
  "statusCreatedAt": "SUBMITTED#2026-12-17T06:20:00.000Z#request-001",
  "createdAt": "2026-12-17T06:20:00.000Z",
  "updatedAt": "2026-12-17T06:20:00.000Z"
}
```

### 3.6 Tasks

**Keys:** PK `taskId` (string); no SK.

**GSIs:**
- `status-created-index`: PK `status`, SK `createdAt`. Query open tasks and status lists. Project task summary fields.
- `volunteer-status-created-index`: PK `volunteerUserId`, SK `statusCreatedAt`. Sparse for unassigned tasks; query assigned/completed tasks for a volunteer, optionally by status prefix.
- `centre-status-created-index`: PK `centreId`, SK `statusCreatedAt`. Query a centre’s tasks by status prefix.

The existing table keys and GSIs are unchanged. List queries hydrate task records from the base table when they need attributes not included in an index projection.

| Attribute | Type | Required | Validation / meaning |
|---|---|---:|---|
| `taskId` | string | yes | Immutable UUID. |
| `taskType` | string enum | yes | `DONATION_PICKUP`, `DONATION_DELIVERY`, or another explicitly supported workflow type. |
| `relatedRecordId` | string | yes | Donation or request identifier. Interpret with `taskType`; validate referenced record. |
| `centreId` | string | yes | Centre reference. |
| `volunteerUserId` | string | no | Missing while open; set atomically when claimed. |
| `status` | string enum | yes | `OPEN`, `CLAIMED`, `IN_PROGRESS`, `PICKED_UP`, `AWAITING_CENTRE_CONFIRMATION`, `COMPLETED`, `CANCELLED`. |
| `statusCreatedAt` | string | yes | Derived `${status}#${createdAt}#${taskId}`; update with status. |
| `locations` | map | yes | Validated pickup/delivery location data appropriate to `taskType`. |
| `quantity` | number | no | Positive safe integer when the task handles a quantity. |
| `createdAt`, `updatedAt` | string timestamp | yes | UTC ISO-8601. |
| `pickedUpAt`, `deliveredAt`, `receivedAt` | string timestamp | no | Set at the corresponding donation-pickup confirmation. |
| `pickedUpByUserId`, `deliveredByUserId`, `receivedByUserId` | string | no | Authenticated volunteer or centre manager responsible for each confirmation. |
| `discrepancy` | map | no | Centre-reported expected/actual quantity, description, timestamp, reporter, and OPEN review status; retained for administrator review. |
| `completedAt` | string timestamp | no | Set when a delivery task is completed or the centre confirms a donation pickup. |

Example:

```json
{
  "taskId": "task-001",
  "taskType": "DONATION_PICKUP",
  "relatedRecordId": "donation-001",
  "centreId": "centre-001",
  "status": "OPEN",
  "statusCreatedAt": "OPEN#2026-12-17T06:20:00.000Z#task-001",
  "locations": {
    "pickup": {"city": "Bengaluru", "postalCode": "560001"},
    "dropoff": {"city": "Bengaluru", "postalCode": "560001"}
  },
  "quantity": 3,
  "createdAt": "2026-12-17T06:20:00.000Z",
  "updatedAt": "2026-12-17T06:20:00.000Z"
}
```

### 3.7 ActivityLogs

**Keys:** PK `targetKey` (string, for example `DONATION#donation-001`); SK `createdAtLogId` (`${createdAt}#${logId}`). This supports chronological history for one target.

**GSI `activity-feed-index`:** PK `feedKey` (constant `ACTIVITY`); SK `createdAtLogId`. Supports a paginated admin-wide activity feed without scanning. Project actor, event type, target, and safe summary fields. At MVP scale the single feed partition is acceptable; shard by time/partition key if measured write volume requires it.

| Attribute | Type | Required | Validation / meaning |
|---|---|---:|---|
| `targetKey` | string | yes | Derived `${targetType}#${targetId}`; table PK. |
| `createdAtLogId` | string | yes | Timestamp plus unique log ID; table/GSI SK. |
| `logId` | string | yes | Immutable UUID; supports idempotent writes. |
| `feedKey` | string | yes | Constant `ACTIVITY` for global GSI. |
| `createdAt` | string timestamp | yes | UTC ISO-8601. |
| `actorUserId` | string | yes | Verified actor ID; use a documented system actor for automated work. |
| `actorRole` | string enum | yes | Role resolved by backend, never trusted from request body. |
| `eventType` | string | yes | Allowlisted event, e.g. `USER_APPROVED`, `DONATION_RECEIVED`, `TASK_CLAIMED`, `REQUEST_APPROVED`, `INVENTORY_ADJUSTED`. |
| `targetType`, `targetId` | string | yes | Target entity type and ID. |
| `summary` | string | yes | Bounded, non-sensitive display text. |
| `details` | map | no | Allowlisted non-sensitive event metadata only. Never include passwords, tokens, credentials, or unnecessary personal data. |

Example:

```json
{
  "targetKey": "TASK#task-001",
  "createdAtLogId": "2026-12-17T06:20:00.000Z#log-001",
  "logId": "log-001",
  "feedKey": "ACTIVITY",
  "createdAt": "2026-12-17T06:20:00.000Z",
  "actorUserId": "cognito-sub-volunteer",
  "actorRole": "VOLUNTEER",
  "eventType": "TASK_CLAIMED",
  "targetType": "TASK",
  "targetId": "task-001",
  "summary": "Volunteer claimed a donation pickup task",
  "details": {"centreId": "centre-001"}
}
```

## 4. Relationships

DynamoDB does not enforce foreign keys. Handlers validate references and authorize access.

- `Users.centreId` and `Centres.managerUserId` associate a user and centre.
- `Donations.donorUserId` points to `Users.userId`; `preferredCentreId` points to `Centres.centreId`.
- `Inventory.centreId` points to `Centres.centreId`; `(centreId, itemCategory)` identifies a centre’s stock record.
- `ShelterRequests.shelterUserId` points to `Users.userId`; `assignedCentreId` points to `Centres.centreId`.
- `Tasks.relatedRecordId` refers to a donation or shelter request according to `taskType`; `centreId` and optional `volunteerUserId` refer to a centre and user.
- `ActivityLogs.targetType`/`targetId` identify the affected entity; `actorUserId` identifies the authenticated actor.

## 5. Status index maintenance

For `Users`, `Donations`, `ShelterRequests`, and `Tasks`, update the source status, `updatedAt`, and derived GSI sort key in the **same conditional `UpdateItem`**. For donation/request/task status-created indexes, DynamoDB removes the old GSI entry and adds the new one asynchronously. For user status/role changes, update `accountStatus` and `roleCreatedAt` together. Check the expected current status in a `ConditionExpression` so stale actions cannot overwrite newer transitions.

`Centres` uses a stable all-centres GSI rather than a status-keyed index. Changing status does not move its GSI entry; status-filtered listing applies a filter while paginating. A centre rename updates `name` and `nameKey` together. `Inventory` and `ActivityLogs` have no status index.

GSI propagation is eventual. A successful write is authoritative even if a just-updated record briefly appears under its previous GSI key or is not yet visible. Do not use a GSI read as the concurrency guard; use a conditional base-table write/transaction.

## 6. Concurrency and transactions

### Prevent duplicate task claims

Claim with a `TransactWriteItems` operation containing a conditional update on the task row and a `Put` for the corresponding activity log. This keeps the successful claim and audit entry atomic:

```text
SET status = CLAIMED,
    volunteerUserId = :verifiedVolunteerId,
    updatedAt = :now,
    statusCreatedAt = :claimedStatusCreatedAt
CONDITION status = OPEN AND attribute_not_exists(volunteerUserId)
```

Exactly one competing claim can succeed. A conditional failure is returned as a conflict; do not report a successful claim. The volunteer identity comes from verified JWT claims and the backend user record, not the request body. For other important mutations, include the activity-log `Put` in the same transaction as the business update where DynamoDB transaction limits and the workflow permit it.

### Prevent inventory over-reservation

For an inventory row, maintain `freeQty = availableQty - reservedQty`. Reserve only when `freeQty >= requestedQty`, then atomically decrement `freeQty` and increment `reservedQty`. For an approval that touches several categories/rows, use `TransactWriteItems` to condition and update each row, update the request’s approved quantity/status, create the delivery task, and write its activity event together. Use a request idempotency key/transaction token where applicable. If any condition fails, the whole transaction fails, so no partial reservation or task is committed.

When a centre confirms a donation, use one transaction to conditionally move the donation to `RECEIVED`, set `actualReceivedQty`, increase inventory `availableQty` and `freeQty` by that received quantity, and write an activity log. Receiving stock therefore increases `availableQty` and `freeQty`; fulfilling a reservation decreases `availableQty` and `reservedQty` by the fulfilled amount while leaving `freeQty` unchanged. Cancelling a reservation decreases `reservedQty` and increases `freeQty`. Each change is conditional and performed atomically; validate quantities as positive safe integers (received quantity may be zero) and preserve `0 <= reservedQty <= availableQty`.

## 7. Cognito registration and partial failure

1. Validate registration input; reject public `ADMIN` role requests. Normalize email. Let Cognito enforce the configured email uniqueness policy.
2. Create the Cognito identity using the server-side Cognito integration. Obtain its Cognito `sub`; do not store the password in DynamoDB.
3. Conditionally put a `Users` row keyed by `sub`, with `accountStatus=PENDING`, requested role, and derived `roleCreatedAt`. A conditional conflict must not overwrite an existing user.
4. If the DynamoDB put reports failure, do **not** immediately assume it did not commit: after an ambiguous timeout, perform a strongly consistent `GetItem` by `userId`. If the matching user row exists, treat registration as persisted. If the read is unavailable or inconclusive, do not blindly delete the Cognito identity; return a failure and reconcile. Only after confirming the row is absent, and confirming this request created that Cognito identity, attempt compensating deletion. Log a correlation ID and safe failure details. If deletion also fails, surface an explicit retryable failure and retain enough operational information for reconciliation; never log secrets.
5. Make retries idempotent: reconcile by Cognito `sub` and normalized email, and only complete/update the record if it is demonstrably the same registration. Do not delete a pre-existing Cognito identity during compensation. An operational reconciliation path is required for the rare case where both the database write and compensation fail.

Cognito and DynamoDB do not share a transaction. Compensation reduces orphaned identities but cannot guarantee atomicity; reconciliation is part of the design, not an assumption that both systems always succeed together.

## 8. Access patterns and example queries

Examples are conceptual DynamoDB `Query` operations. Names and expression values should be supplied through the AWS SDK expression parameters.

| Workflow | Access pattern |
|---|---|
| Admin: pending registrations | Query `Users` `account-status-role-index` with `accountStatus = PENDING`; optionally `begins_with(roleCreatedAt, "CENTRE#")`. |
| Admin: users by status and role | Query `Users` GSI with `accountStatus = :status AND begins_with(roleCreatedAt, :rolePrefix)`. For all roles in a status, query by status only. |
| User identity lookup | `GetItem` on `Users` with verified Cognito `sub` as `userId`. |
| List centres | Query `Centres` `centre-list-index` with `entityType = CENTRE`; paginate. Use a status filter for MVP status selection. |
| Centre details | `GetItem` on `Centres` by `centreId`. |
| Donor’s donations | Query `Donations` `donor-created-index` with `donorUserId = :userId`, newest-first by `createdAt`. |
| Admin donations by status | Query `Donations` `status-created-index` with `status = :status`. |
| Centre incoming donations | Query `Donations` `centre-status-created-index` with `preferredCentreId = :centreId` and `begins_with(statusCreatedAt, :statusPrefix)`. |
| One donation | `GetItem` by `donationId`, then enforce donor ownership unless caller is an authorized admin/centre. |
| Centre inventory | Query base `Inventory` table with `centreId = :centreId`; categories are the sort keys. |
| Inventory across centres | Query `Inventory` `inventory-list-index` with `inventoryScope = ALL`; paginate and optionally filter by category/centre. |
| Shelter’s requests | Query `ShelterRequests` `shelter-created-index` with `shelterUserId = :verifiedUserId`. |
| Admin requests by status | Query `ShelterRequests` `status-created-index` with `status = :status`. |
| Centre requests | Query `ShelterRequests` `centre-status-created-index` with `assignedCentreId = :centreId` and a status prefix. |
| Available volunteer tasks | Query `Tasks` `status-created-index` with `status = OPEN`. Claim through the conditional update above. |
| Volunteer tasks/history | Query `Tasks` `volunteer-status-created-index` with `volunteerUserId = :verifiedUserId`; optionally use a status prefix. |
| Centre tasks | Query `Tasks` `centre-status-created-index` with `centreId = :centreId`; optionally use a status prefix. |
| Activity for one target | Query `ActivityLogs` base table with `targetKey = :targetKey`, newest-first by `createdAtLogId`. |
| Admin activity feed | Query `ActivityLogs` `activity-feed-index` with `feedKey = ACTIVITY`, newest-first; paginate. |

### Example query shapes for every table

These are DynamoDB `Query`/`GetItem` expression shapes (not executable CLI commands). Bind all values as expression values; use each table's configured table name and GSI name.

**Users**

```text
IndexName: account-status-role-index
KeyConditionExpression: accountStatus = :status AND begins_with(roleCreatedAt, :rolePrefix)
Values: { ":status": "PENDING", ":rolePrefix": "CENTRE#" }
```

Omit the sort-key condition to list every role for one status. Look up an authenticated user with base-table `GetItem` where `userId = :verifiedCognitoSub`.

**Centres**

```text
IndexName: centre-list-index
KeyConditionExpression: entityType = :centreType
FilterExpression: status = :status   // optional
Values: { ":centreType": "CENTRE", ":status": "ACTIVE" }
ScanIndexForward: true
```

Get one centre with base-table `GetItem` where `centreId = :centreId`.

**Donations**

```text
IndexName: donor-created-index
KeyConditionExpression: donorUserId = :verifiedDonorId
ScanIndexForward: false
```

```text
IndexName: status-created-index
KeyConditionExpression: #status = :status
ExpressionAttributeNames: { "#status": "status" }
```

```text
IndexName: centre-status-created-index
KeyConditionExpression: preferredCentreId = :centreId AND begins_with(statusCreatedAt, :statusPrefix)
Values: { ":centreId": "centre-001", ":statusPrefix": "PENDING#" }
```

Get one donation with base-table `GetItem` where `donationId = :donationId`; authorize the caller against the returned `donorUserId`/role.

**Inventory**

```text
Base table Query:
KeyConditionExpression: centreId = :centreId
```

```text
IndexName: inventory-list-index
KeyConditionExpression: inventoryScope = :all
FilterExpression: itemCategory = :category   // optional; evaluated after index items are read
Values: { ":all": "ALL", ":category": "BLANKET" }
```

**ShelterRequests**

```text
IndexName: shelter-created-index
KeyConditionExpression: shelterUserId = :verifiedShelterUserId
ScanIndexForward: false
```

```text
IndexName: status-created-index
KeyConditionExpression: #status = :status
ExpressionAttributeNames: { "#status": "status" }
```

```text
IndexName: centre-status-created-index
KeyConditionExpression: assignedCentreId = :centreId AND begins_with(statusCreatedAt, :statusPrefix)
Values: { ":centreId": "centre-001", ":statusPrefix": "UNDER_REVIEW#" }
```

Get one request with base-table `GetItem` where `requestId = :requestId`; authorize against its `shelterUserId` or assigned centre.

**Tasks**

```text
IndexName: status-created-index
KeyConditionExpression: #status = :open
ExpressionAttributeNames: { "#status": "status" }
ExpressionAttributeValues: { ":open": "OPEN" }
```

```text
IndexName: volunteer-status-created-index
KeyConditionExpression: volunteerUserId = :verifiedVolunteerId
// Optional status-specific history:
// AND begins_with(statusCreatedAt, :statusPrefix)
```

```text
IndexName: centre-status-created-index
KeyConditionExpression: centreId = :centreId AND begins_with(statusCreatedAt, :statusPrefix)
```

Get one task with base-table `GetItem` where `taskId = :taskId`; claim it using the conditional transaction above.

**ActivityLogs**

```text
Base table Query:
KeyConditionExpression: targetKey = :targetKey
ScanIndexForward: false
```

```text
IndexName: activity-feed-index
KeyConditionExpression: feedKey = :activity
ScanIndexForward: false
```

Every query must handle `LastEvaluatedKey` and continue pagination as needed. `FilterExpression` does not reduce read capacity consumed for items evaluated. If cross-centre inventory filters or centre status filters become high-volume, add an index based on measured query needs rather than proliferating indexes now.

## 9. MVP cost and scaling choices

- Seven on-demand tables and 13 GSIs, each tied to a listed access pattern; no speculative indexes for actor logs, category-only inventory, or every status/role combination. If a listed workflow is removed from the MVP, its GSI can be omitted too.
- Use `INCLUDE` projections to avoid copying large item fields and photo/address details into indexes.
- Paginate every query; dashboard counts must paginate all matching GSI pages or use a separately designed counter only if measured demand warrants it.
- GSI storage and writes cost extra. Global activity and inventory GSIs use constant partition values for simple MVP queries; monitor throttling and partition load before launch beyond hackathon scale, then shard or redesign from observed traffic.
- Use TTL only if a documented retention policy is approved. Activity history should not expire by default.
- Validate API inputs in handlers. DynamoDB types do not enforce enum membership, ranges, ownership, or cross-table relationships.

## 10. Comparison against the requested database requirements

| Requirement | Proposal coverage |
|---|---|
| Six original tables and named domain fields | Preserved; attributes are documented under each table. |
| Efficient admin user status + role queries | One composite GSI supports status partition and role-prefixed sort key. |
| Efficient centre listing | One GSI provides a paginated all-centres name-ordered list without a scan; status filtering is intentionally post-query for MVP scale. |
| Cross-centre inventory | One GSI supports paginated listing across centres without a scan; optional filters are post-query. |
| Activity history | Seventh append-oriented table supports per-target history and an admin-wide feed. |
| Registration starts pending; no public admin selection | Documented in Users validation and Cognito registration flow. |
| Cognito identity and approved role/status | User PK is Cognito `sub`; role/status are backend attributes and must be enforced by handlers. |
| Donor privacy, centre and shelter access | Access patterns use owner/centre partition keys and require authorization checks in handlers. |
| Task claim exclusivity | Conditional update on `OPEN` task. |
| Inventory reservation safety | Conditional free-stock updates and multi-item transaction for approval/task/log changes. |
| Donation/request/task status workflows | Required enumerations and status-index maintenance are documented. |
| Cognito/DynamoDB partial registration failure | Compensation, idempotent retry, explicit failure, and reconciliation are documented. |

**Approval needed:** Confirm or request changes to these keys and indexes before any DynamoDB access layer is implemented. No backend database code, tests, AWS resources, or frontend files have been changed as part of this proposal revision.
