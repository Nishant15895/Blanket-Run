"use strict";

const {
  activityPut,
  asConflict,
  getByKey,
  isoTimestamp,
  makeActivityLog,
  queryPage,
  requireEnum,
  requireString,
  sendTransactionOrConflict,
  UpdateCommand,
  validateAddress,
} = require("./shared");
const { ConflictError, NotFoundError, ValidationError } = require("./errors");

const CENTRE_STATUSES = Object.freeze(["ACTIVE", "INACTIVE"]);
// Read/dismissed state for centre notifications lives on the centre record, so the
// notification entries themselves (append-only activity logs) are never modified.
const NOTIFICATION_STATE_ATTRIBUTES = Object.freeze({
  READ: "notificationReadIds",
  DISMISSED: "notificationDismissedIds",
});
const MAX_NOTIFICATION_IDS_PER_UPDATE = 50;
const CENTRE_UPDATE_FIELDS = Object.freeze([
  "name",
  "status",
  "managerUserId",
  "address",
  "latitude",
  "longitude",
  "contact",
]);

function centreNameKey(name, centreId) {
  return `${name.trim().toLowerCase()}#${centreId}`;
}

function centreRecord(input, centreId, createdAt, status, managerUserId) {
  const name = requireString(input.name, "name", { maxLength: 180 });
  const centre = {
    centreId,
    name,
    entityType: "CENTRE",
    nameKey: centreNameKey(name, centreId),
    address: validateAddress(input.address, "address", { allowString: false }),
    contact: typeof input.contact === "string"
      ? requireString(input.contact, "contact", { maxLength: 300 })
      : input.contact,
    status: requireEnum(status, "status", CENTRE_STATUSES),
    createdAt,
    updatedAt: createdAt,
  };
  if (typeof centre.contact !== "string" && (!centre.contact || typeof centre.contact !== "object" || Array.isArray(centre.contact))) {
    throw new ValidationError("contact is required");
  }
  if (managerUserId !== undefined) {
    centre.managerUserId = requireString(managerUserId, "managerUserId");
  }
  if (input.latitude !== undefined) {
    if (typeof input.latitude !== "number" || input.latitude < -90 || input.latitude > 90) {
      throw new ValidationError("latitude must be between -90 and 90");
    }
    centre.latitude = input.latitude;
  }
  if (input.longitude !== undefined) {
    if (typeof input.longitude !== "number" || input.longitude < -180 || input.longitude > 180) {
      throw new ValidationError("longitude must be between -180 and 180");
    }
    centre.longitude = input.longitude;
  }
  return centre;
}

function createCentresRepository(dependencies) {
  const { client, tables, now, id } = dependencies;
  const tableName = tables.centres;

  async function getCentre(centreId) {
    return getByKey(client, tableName, { centreId: requireString(centreId, "centreId") });
  }

  async function listCentres({ status, limit, nextKey } = {}) {
    const params = {
      TableName: tableName,
      IndexName: "centre-list-index",
      KeyConditionExpression: "#entityType = :entityType",
      ExpressionAttributeNames: { "#entityType": "entityType" },
      ExpressionAttributeValues: { ":entityType": "CENTRE" },
    };
    if (status !== undefined) {
      requireEnum(status, "status", CENTRE_STATUSES);
      params.FilterExpression = "#status = :status";
      params.ExpressionAttributeNames["#status"] = "status";
      params.ExpressionAttributeValues[":status"] = status;
    }
    return queryPage(client, params, { limit, nextKey });
  }

  async function findCentreByManager(managerUserId) {
    let nextKey;
    do {
      const page = await listCentres({ nextKey });
      const centre = page.items.find((item) => item.managerUserId === managerUserId);
      if (centre) return centre;
      nextKey = page.nextKey;
    } while (nextKey);
    return null;
  }

  async function getCentreProfile({ centreId, managerUserId }) {
    if (centreId) return getCentre(centreId);
    return findCentreByManager(requireString(managerUserId, "managerUserId"));
  }

  async function createCentre(input, actor) {
    const centreId = requireString(input.centreId, "centreId");
    const createdAt = isoTimestamp(now);
    const centre = centreRecord(
      input,
      centreId,
      createdAt,
      input.status === undefined ? "ACTIVE" : input.status,
      input.managerUserId,
    );

    const activity = makeActivityLog({
      ...actor,
      eventType: "CENTRE_CREATED",
      targetType: "CENTRE",
      targetId: centreId,
      summary: "Collection centre created",
    }, dependencies);
    await sendTransactionOrConflict(client, [
      {
        Put: {
          TableName: tableName,
          Item: centre,
          ConditionExpression: "attribute_not_exists(#centreId)",
          ExpressionAttributeNames: { "#centreId": "centreId" },
        },
      },
      activityPut(tables.activityLogs, activity),
    ], "Centre already exists");
    return centre;
  }

  async function createCentreProfile(input, managerUserId, actor) {
    const ownerId = requireString(managerUserId, "managerUserId");
    const owner = await getByKey(client, tables.users, { userId: ownerId });
    if (
      !owner
      || owner.accountStatus !== "ACTIVE"
      || owner.approvedRole !== "CENTRE"
      || owner.centreId
    ) {
      throw new ConflictError("This centre account already has an assigned location or is no longer active");
    }

    if (await findCentreByManager(ownerId)) {
      throw new ConflictError("A centre profile already exists for this account");
    }

    const centreId = id();
    const createdAt = isoTimestamp(now);
    const centre = centreRecord(input, centreId, createdAt, "INACTIVE", ownerId);
    const activity = makeActivityLog({
      ...actor,
      eventType: "CENTRE_CREATED",
      targetType: "CENTRE",
      targetId: centreId,
      summary: "Centre owner submitted a location profile for review",
    }, dependencies);

    await sendTransactionOrConflict(client, [
      {
        Put: {
          TableName: tableName,
          Item: centre,
          ConditionExpression: "attribute_not_exists(#centreId)",
          ExpressionAttributeNames: { "#centreId": "centreId" },
        },
      },
      {
        Update: {
          TableName: tables.users,
          Key: { userId: ownerId },
          UpdateExpression: "SET #centreId = :centreId, #updatedAt = :updatedAt",
          ConditionExpression: "#accountStatus = :active AND #approvedRole = :centre AND attribute_not_exists(#centreId)",
          ExpressionAttributeNames: {
            "#accountStatus": "accountStatus",
            "#approvedRole": "approvedRole",
            "#centreId": "centreId",
            "#updatedAt": "updatedAt",
          },
          ExpressionAttributeValues: {
            ":active": "ACTIVE",
            ":centre": "CENTRE",
            ":centreId": centreId,
            ":updatedAt": createdAt,
          },
        },
      },
      activityPut(tables.activityLogs, activity),
    ], "Centre profile already exists or the account was assigned another location");

    return centre;
  }

  async function updateCentre({ centreId, updates, actor }) {
    const current = await getCentre(centreId);
    if (!current) throw new NotFoundError("Centre not found");
    if (!updates || typeof updates !== "object" || Array.isArray(updates)) {
      throw new ValidationError("updates must be an object");
    }

    const entries = Object.entries(updates);
    if (entries.length === 0 || entries.some(([field]) => !CENTRE_UPDATE_FIELDS.includes(field))) {
      throw new ValidationError("updates contains no fields or an unsupported field");
    }

    const nowValue = isoTimestamp(now);
    const names = { "#updatedAt": "updatedAt", "#centreId": "centreId" };
    const values = { ":updatedAt": nowValue };
    const assignments = ["#updatedAt = :updatedAt"];
    const next = { ...current, updatedAt: nowValue };

    for (const [field, rawValue] of entries) {
      const nameKey = `#${field}`;
      const valueKey = `:${field}`;
      names[nameKey] = field;
      let value = rawValue;
      if (field === "name") {
        value = requireString(rawValue, field, { maxLength: 180 });
        names["#nameKey"] = "nameKey";
        values[":nameKey"] = centreNameKey(value, current.centreId);
        assignments.push("#nameKey = :nameKey");
        next.nameKey = values[":nameKey"];
      } else if (field === "status") {
        value = requireEnum(rawValue, field, CENTRE_STATUSES);
      } else if (field === "managerUserId") {
        value = requireString(rawValue, field);
      } else if (field === "latitude" && (typeof value !== "number" || value < -90 || value > 90)) {
        throw new ValidationError("latitude must be between -90 and 90");
      } else if (field === "longitude" && (typeof value !== "number" || value < -180 || value > 180)) {
        throw new ValidationError("longitude must be between -180 and 180");
      } else if (field === "address") {
        value = validateAddress(value, field, { allowString: false });
      } else if (field === "contact") {
        if (typeof value === "string") {
          value = requireString(value, field, { maxLength: 300 });
        } else if (!value || typeof value !== "object" || Array.isArray(value)) {
          throw new ValidationError("contact must be a string or object");
        }
      }
      values[valueKey] = value;
      assignments.push(`${nameKey} = ${valueKey}`);
      next[field] = value;
    }

    const activity = makeActivityLog({
      ...actor,
      eventType: "CENTRE_UPDATED",
      targetType: "CENTRE",
      targetId: current.centreId,
      summary: "Collection centre details updated",
    }, dependencies);
    const params = {
      TableName: tableName,
      Key: { centreId: current.centreId },
      UpdateExpression: `SET ${assignments.join(", ")}`,
      ConditionExpression: "attribute_exists(#centreId)",
      ExpressionAttributeNames: names,
      ExpressionAttributeValues: values,
    };
    try {
      await sendTransactionOrConflict(client, [
        { Update: params },
        activityPut(tables.activityLogs, activity),
      ], "Centre changed concurrently");
    } catch (error) {
      asConflict(error, "Centre changed concurrently");
    }
    return getCentre(current.centreId);
  }

  async function updateNotificationState({ centreId, logIds, state }) {
    const attribute = NOTIFICATION_STATE_ATTRIBUTES[state];
    if (!attribute) throw new ValidationError("state must be READ or DISMISSED");
    if (!Array.isArray(logIds) || logIds.length === 0 || logIds.length > MAX_NOTIFICATION_IDS_PER_UPDATE) {
      throw new ValidationError(`logIds must be a list of 1 to ${MAX_NOTIFICATION_IDS_PER_UPDATE} notification ids`);
    }
    const ids = new Set(logIds.map((logId) => requireString(logId, "logId", { maxLength: 100 })));
    try {
      await client.send(new UpdateCommand({
        TableName: tableName,
        Key: { centreId: requireString(centreId, "centreId") },
        UpdateExpression: "ADD #ids :ids",
        ConditionExpression: "attribute_exists(centreId)",
        ExpressionAttributeNames: { "#ids": attribute },
        ExpressionAttributeValues: { ":ids": ids },
      }));
    } catch (error) {
      if (error && error.name === "ConditionalCheckFailedException") throw new NotFoundError("Centre not found");
      throw error;
    }
    return { logIds: [...ids], state };
  }

  return {
    createCentre,
    createCentreProfile,
    getCentre,
    getCentreProfile,
    listCentres,
    updateCentre,
    updateNotificationState,
  };
}

module.exports = { createCentresRepository };
