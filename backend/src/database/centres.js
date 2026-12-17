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
  validateAddress,
} = require("./shared");
const { NotFoundError, ValidationError } = require("./errors");

const CENTRE_STATUSES = Object.freeze(["ACTIVE", "INACTIVE"]);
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

  async function createCentre(input, actor) {
    const centreId = requireString(input.centreId, "centreId");
    const name = requireString(input.name, "name", { maxLength: 180 });
    const createdAt = isoTimestamp(now);
    const centre = {
      centreId,
      name,
      entityType: "CENTRE",
      nameKey: centreNameKey(name, centreId),
      address: validateAddress(input.address, "address", { allowString: false }),
      contact: typeof input.contact === "string"
        ? requireString(input.contact, "contact", { maxLength: 300 })
        : input.contact,
      status: input.status === undefined ? "ACTIVE" : requireEnum(input.status, "status", CENTRE_STATUSES),
      createdAt,
      updatedAt: createdAt,
    };
    if (typeof centre.contact !== "string" && (!centre.contact || typeof centre.contact !== "object" || Array.isArray(centre.contact))) {
      throw new ValidationError("contact is required");
    }
    if (input.managerUserId !== undefined) {
      centre.managerUserId = requireString(input.managerUserId, "managerUserId");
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

  return { createCentre, getCentre, listCentres, updateCentre };
}

module.exports = { createCentresRepository };
