"use strict";

// Centre needs: a collection centre publishes what it needs ("10 sweaters", "5 blankets").
// Donors browse open needs and donate against one; the donation then flows through the
// normal donation -> pickup task -> centre receipt workflow.
//
// Needs are stored in the ShelterRequests table (so no new table or IAM change is needed)
// as their own record type: recordType = "CENTRE_NEED", statuses NEED_OPEN / NEED_CLOSED.
// Those statuses are not in REQUEST_STATUSES, so shelter-request routes and admin request
// lists never see these records, and they carry no shelterUserId, so they stay out of the
// shelter-created-index.

const {
  activityPut,
  compositeStatusKey,
  getByKey,
  isoTimestamp,
  makeActivityLog,
  normalizeItemCategory,
  queryAll,
  requirePositiveInteger,
  requireString,
  sendTransactionOrConflict,
} = require("./shared");
const { ConflictError, NotFoundError, ValidationError } = require("./errors");

const CENTRE_NEED_RECORD_TYPE = "CENTRE_NEED";
const NEED_STORED_STATUSES = Object.freeze({ OPEN: "NEED_OPEN", CLOSED: "NEED_CLOSED" });
const MAX_NEED_ITEMS_PER_REQUEST = 10;
const MAX_NEED_QTY = 100000;

function publicStatus(storedStatus) {
  return storedStatus === NEED_STORED_STATUSES.OPEN ? "OPEN" : "CLOSED";
}

function isCentreNeed(record) {
  return Boolean(record) && record.recordType === CENTRE_NEED_RECORD_TYPE;
}

/** The shape every API response uses; internal index keys are not exposed. */
function toPublicNeed(record, centre) {
  const requestedQty = record.requestedQty;
  const pledgedQty = Number.isSafeInteger(record.pledgedQty) ? record.pledgedQty : 0;
  const need = {
    needId: record.requestId,
    centreId: record.centreId,
    itemCategory: record.itemCategory,
    requestedQty,
    pledgedQty,
    remainingQty: Math.max(0, requestedQty - pledgedQty),
    status: publicStatus(record.status),
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  };
  if (record.description) need.description = record.description;
  if (record.closedAt) need.closedAt = record.closedAt;
  if (centre) {
    need.centreName = centre.name;
    if (centre.address) need.centreAddress = centre.address;
  }
  return need;
}

function validateNeedItems(items) {
  if (!Array.isArray(items) || items.length === 0 || items.length > MAX_NEED_ITEMS_PER_REQUEST) {
    throw new ValidationError(`items must contain 1 to ${MAX_NEED_ITEMS_PER_REQUEST} requested goods`);
  }
  const seenCategories = new Set();
  return items.map((item, index) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      throw new ValidationError(`items[${index}] must be an object`);
    }
    const itemCategory = normalizeItemCategory(item.itemCategory);
    if (seenCategories.has(itemCategory)) {
      throw new ValidationError("Each item type can appear only once per request; combine the quantities");
    }
    seenCategories.add(itemCategory);
    const requestedQty = requirePositiveInteger(item.requestedQty, `items[${index}].requestedQty`);
    if (requestedQty > MAX_NEED_QTY) {
      throw new ValidationError(`items[${index}].requestedQty must be at most ${MAX_NEED_QTY}`);
    }
    const validated = { itemCategory, requestedQty };
    if (item.description !== undefined && item.description !== null && String(item.description).trim() !== "") {
      validated.description = requireString(String(item.description).trim(), `items[${index}].description`, { maxLength: 500 });
    }
    return validated;
  });
}

function createCentreNeedsRepository(dependencies) {
  const { client, tables, now, id } = dependencies;
  const tableName = tables.shelterRequests;

  async function getNeedRecord(needId) {
    const record = await getByKey(client, tableName, { requestId: requireString(needId, "needId") });
    return isCentreNeed(record) ? record : null;
  }

  /** Creates one separate need per item type, all in a single transaction. */
  async function createNeeds({ centreId, items, actor }) {
    const assignedCentreId = requireString(centreId, "centreId");
    const validatedItems = validateNeedItems(items);
    const createdAt = isoTimestamp(now);

    const records = validatedItems.map((item) => {
      const needId = requireString(id(), "needId");
      return {
        requestId: needId,
        recordType: CENTRE_NEED_RECORD_TYPE,
        centreId: assignedCentreId,
        assignedCentreId,
        itemCategory: item.itemCategory,
        requestedQty: item.requestedQty,
        pledgedQty: 0,
        ...(item.description ? { description: item.description } : {}),
        status: NEED_STORED_STATUSES.OPEN,
        statusCreatedAt: compositeStatusKey(NEED_STORED_STATUSES.OPEN, createdAt, needId),
        createdByUserId: requireString(actor && actor.actorUserId, "actorUserId"),
        createdAt,
        updatedAt: createdAt,
      };
    });

    const transactItems = [
      {
        ConditionCheck: {
          TableName: tables.centres,
          Key: { centreId: assignedCentreId },
          ConditionExpression: "#status = :active",
          ExpressionAttributeNames: { "#status": "status" },
          ExpressionAttributeValues: { ":active": "ACTIVE" },
        },
      },
    ];
    for (const record of records) {
      transactItems.push({
        Put: {
          TableName: tableName,
          Item: record,
          ConditionExpression: "attribute_not_exists(#requestId)",
          ExpressionAttributeNames: { "#requestId": "requestId" },
        },
      });
      transactItems.push(activityPut(tables.activityLogs, makeActivityLog({
        ...actor,
        eventType: "CENTRE_NEED_CREATED",
        targetType: "CENTRE_NEED",
        targetId: record.requestId,
        summary: "Centre published a request for donations",
        details: { centreId: assignedCentreId, itemCategory: record.itemCategory, requestedQty: record.requestedQty },
      }, dependencies)));
    }

    await sendTransactionOrConflict(client, transactItems, "The centre is no longer active, or the request already exists");
    return records.map((record) => toPublicNeed(record));
  }

  // The ShelterRequests GSIs project only a few attributes, so index results are used for
  // their keys and each need is then read in full from the base table.
  async function hydrate(indexItems) {
    const records = await Promise.all(indexItems.map((item) => (
      item && item.requestId ? getByKey(client, tableName, { requestId: item.requestId }) : null
    )));
    return records.filter(isCentreNeed);
  }

  async function listByCentre({ centreId, status }) {
    const assignedCentreId = requireString(centreId, "centreId");
    const statuses = status === undefined
      ? [NEED_STORED_STATUSES.OPEN, NEED_STORED_STATUSES.CLOSED]
      : [NEED_STORED_STATUSES[status]];
    if (statuses.some((value) => !value)) throw new ValidationError("status must be OPEN or CLOSED");

    const items = [];
    for (const storedStatus of statuses) {
      const result = await queryAll(client, {
        TableName: tableName,
        IndexName: "centre-status-created-index",
        KeyConditionExpression: "#assignedCentreId = :centreId AND begins_with(#statusCreatedAt, :prefix)",
        ExpressionAttributeNames: { "#assignedCentreId": "assignedCentreId", "#statusCreatedAt": "statusCreatedAt" },
        ExpressionAttributeValues: { ":centreId": assignedCentreId, ":prefix": `${storedStatus}#` },
        ScanIndexForward: false,
      }, { maxItems: 200 });
      const records = await hydrate(result.items);
      items.push(...records.filter((record) => (
        record.status === storedStatus && record.centreId === assignedCentreId
      )));
    }
    items.sort((left, right) => right.createdAt.localeCompare(left.createdAt));
    return items.map((record) => toPublicNeed(record));
  }

  /** Open needs across all centres, for donors. Needs that are fully pledged are left out. */
  async function listOpen() {
    const result = await queryAll(client, {
      TableName: tableName,
      IndexName: "status-created-index",
      KeyConditionExpression: "#status = :open",
      ExpressionAttributeNames: { "#status": "status" },
      ExpressionAttributeValues: { ":open": NEED_STORED_STATUSES.OPEN },
      ScanIndexForward: false,
    }, { maxItems: 200 });
    const records = (await hydrate(result.items)).filter((record) => record.status === NEED_STORED_STATUSES.OPEN);

    const centreIds = [...new Set(records.map((record) => record.centreId))];
    const centres = new Map();
    await Promise.all(centreIds.map(async (centreId) => {
      centres.set(centreId, await getByKey(client, tables.centres, { centreId }));
    }));

    return records
      .filter((record) => {
        const centre = centres.get(record.centreId);
        return centre && centre.status === "ACTIVE";
      })
      .map((record) => toPublicNeed(record, centres.get(record.centreId)))
      .filter((need) => need.remainingQty > 0);
  }

  async function closeNeed({ needId, centreId, actor }) {
    const record = await getNeedRecord(needId);
    if (!record || record.centreId !== requireString(centreId, "centreId")) {
      throw new NotFoundError("Centre request not found");
    }
    if (record.status !== NEED_STORED_STATUSES.OPEN) {
      throw new ConflictError("This request is already closed");
    }
    const closedAt = isoTimestamp(now);
    await sendTransactionOrConflict(client, [
      {
        Update: {
          TableName: tableName,
          Key: { requestId: record.requestId },
          UpdateExpression: "SET #status = :closed, #statusCreatedAt = :statusCreatedAt, #closedAt = :closedAt, #updatedAt = :closedAt",
          ConditionExpression: "#status = :open AND #recordType = :recordType AND #centreId = :centreId",
          ExpressionAttributeNames: {
            "#status": "status",
            "#statusCreatedAt": "statusCreatedAt",
            "#closedAt": "closedAt",
            "#updatedAt": "updatedAt",
            "#recordType": "recordType",
            "#centreId": "centreId",
          },
          ExpressionAttributeValues: {
            ":closed": NEED_STORED_STATUSES.CLOSED,
            ":open": NEED_STORED_STATUSES.OPEN,
            ":statusCreatedAt": compositeStatusKey(NEED_STORED_STATUSES.CLOSED, record.createdAt, record.requestId),
            ":closedAt": closedAt,
            ":recordType": CENTRE_NEED_RECORD_TYPE,
            ":centreId": record.centreId,
          },
        },
      },
      activityPut(tables.activityLogs, makeActivityLog({
        ...actor,
        eventType: "CENTRE_NEED_CLOSED",
        targetType: "CENTRE_NEED",
        targetId: record.requestId,
        summary: "Centre closed a request for donations",
        details: { centreId: record.centreId },
      }, dependencies)),
    ], "This request changed while closing it; reload and try again");
    return toPublicNeed({
      ...record,
      status: NEED_STORED_STATUSES.CLOSED,
      closedAt,
      updatedAt: closedAt,
    });
  }

  return {
    closeNeed,
    createNeeds,
    getNeedRecord,
    listByCentre,
    listOpen,
  };
}

module.exports = {
  CENTRE_NEED_RECORD_TYPE,
  NEED_STORED_STATUSES,
  createCentreNeedsRepository,
  isCentreNeed,
  toPublicNeed,
};
