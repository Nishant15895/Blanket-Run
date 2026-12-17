"use strict";

const {
  GetCommand,
  QueryCommand,
  TransactWriteCommand,
  UpdateCommand,
} = require("@aws-sdk/lib-dynamodb");
const { ConflictError, ValidationError } = require("./errors");

const ROLES = Object.freeze(["ADMIN", "DONOR", "VOLUNTEER", "CENTRE"]);
const PUBLIC_ROLES = Object.freeze(["DONOR", "VOLUNTEER", "CENTRE"]);
const ITEM_CATEGORY_ALIASES = Object.freeze({
  BLANKET: "BLANKET",
  BLANKETS: "BLANKET",
  JACKET: "JACKET",
  JACKETS: "JACKET",
  SWEATER: "SWEATER",
  SWEATERS: "SWEATER",
  "OTHER WINTER ESSENTIALS": "OTHER_WINTER_ESSENTIALS",
  OTHER_WINTER_ESSENTIALS: "OTHER_WINTER_ESSENTIALS",
});
const CONDITION_ALIASES = Object.freeze({
  NEW: "NEW",
  "GENTLY USED": "GOOD",
  GOOD: "GOOD",
  FAIR: "FAIR",
  POOR: "POOR",
});

function requireString(value, field, options = {}) {
  if (typeof value !== "string") {
    throw new ValidationError(`${field} must be a string`);
  }

  const normalized = options.trim === false ? value : value.trim();
  if (!normalized || normalized.length > (options.maxLength || 512)) {
    throw new ValidationError(`${field} is required and must be within the allowed length`);
  }
  return normalized;
}

function requireEnum(value, field, values) {
  if (!values.includes(value)) {
    throw new ValidationError(`${field} must be one of: ${values.join(", ")}`);
  }
  return value;
}

function normalizeItemCategory(value) {
  const raw = requireString(value, "itemCategory", { maxLength: 80 }).toUpperCase();
  const category = ITEM_CATEGORY_ALIASES[raw];
  if (!category) {
    throw new ValidationError("itemCategory must be a supported winter clothing category");
  }
  return category;
}

function normalizeCondition(value) {
  const raw = requireString(value, "condition", { maxLength: 40 }).toUpperCase();
  const condition = CONDITION_ALIASES[raw];
  if (!condition) throw new ValidationError("condition must be NEW, GOOD, FAIR, or POOR");
  return condition;
}

function requirePositiveInteger(value, field) {
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new ValidationError(`${field} must be a positive safe integer`);
  }
  return value;
}

function requireNonNegativeInteger(value, field) {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new ValidationError(`${field} must be a non-negative safe integer`);
  }
  return value;
}

function normalizeEmail(value) {
  const email = requireString(value, "email", { maxLength: 254 }).toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new ValidationError("email must be a valid email address");
  }
  return email;
}

function validateAddress(value, field, options = {}) {
  if (typeof value === "string" && options.allowString !== false) {
    return requireString(value, field, { maxLength: 1000 });
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new ValidationError(`${field} must be a structured address`);
  }
  for (const requiredField of ["line1", "city", "region", "postalCode", "country"]) {
    requireString(value[requiredField], `${field}.${requiredField}`, { maxLength: 120 });
  }
  return value;
}

function validatePhotoKeys(value) {
  if (!Array.isArray(value) || value.length > 10 || value.some((key) => (
    typeof key !== "string"
      || key.trim() === ""
      || key.length > 1024
      || /^https?:\/\//i.test(key)
      || /^s3:\/\//i.test(key)
  ))) {
    throw new ValidationError("photoUrls must contain up to 10 stable S3 object keys");
  }
  return value;
}

function isoTimestamp(clock) {
  const value = clock();
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) {
    throw new TypeError("The database clock returned an invalid date");
  }
  return date.toISOString();
}

function compositeStatusKey(status, createdAt, recordId) {
  return `${status}#${createdAt}#${recordId}`;
}

function normalizePageSize(limit, defaultLimit = 50) {
  const pageSize = limit === undefined ? defaultLimit : limit;
  if (!Number.isSafeInteger(pageSize) || pageSize < 1 || pageSize > 1000) {
    throw new ValidationError("limit must be an integer between 1 and 1000");
  }
  return pageSize;
}

async function queryPage(client, params, options = {}) {
  const limit = normalizePageSize(options.limit);
  const input = { ...params, Limit: limit };
  if (options.nextKey) input.ExclusiveStartKey = options.nextKey;

  const result = await client.send(new QueryCommand(input));
  return {
    items: result.Items || [],
    nextKey: result.LastEvaluatedKey,
  };
}

async function queryAll(client, params, options = {}) {
  const pageSize = normalizePageSize(options.pageSize, 100);
  const maxItems = options.maxItems === undefined ? 10000 : options.maxItems;
  if (!Number.isSafeInteger(maxItems) || maxItems < 1) {
    throw new ValidationError("maxItems must be a positive safe integer");
  }

  const items = [];
  let nextKey = options.nextKey;

  do {
    const page = await queryPage(client, params, {
      limit: Math.min(pageSize, maxItems - items.length),
      nextKey,
    });
    items.push(...page.items);
    nextKey = page.nextKey;
  } while (nextKey && items.length < maxItems);

  return { items, nextKey };
}

function isConditionalFailure(error) {
  if (!error) return false;
  if (error.name === "ConditionalCheckFailedException") return true;
  return error.name === "TransactionCanceledException"
    && Array.isArray(error.CancellationReasons)
    && error.CancellationReasons.some((reason) => reason.Code === "ConditionalCheckFailed");
}

function asConflict(error, message) {
  if (isConditionalFailure(error)) {
    throw new ConflictError(message, error);
  }
  throw error;
}

function makeActivityLog(event, dependencies) {
  const actorUserId = requireString(event.actorUserId, "actorUserId");
  const actorRole = requireEnum(event.actorRole, "actorRole", [...ROLES, "SYSTEM"]);
  const targetType = requireString(event.targetType, "targetType", { maxLength: 40 });
  const targetId = requireString(event.targetId, "targetId");
  const eventType = requireString(event.eventType, "eventType", { maxLength: 80 });
  const summary = requireString(event.summary, "summary", { maxLength: 300 });
  const createdAt = isoTimestamp(dependencies.now);
  const logId = dependencies.id();

  return {
    targetKey: `${targetType}#${targetId}`,
    createdAtLogId: `${createdAt}#${logId}`,
    logId,
    feedKey: "ACTIVITY",
    createdAt,
    actorUserId,
    actorRole,
    eventType,
    targetType,
    targetId,
    summary,
    ...(event.details === undefined ? {} : { details: event.details }),
  };
}

function activityPut(tableName, item) {
  return {
    Put: {
      TableName: tableName,
      Item: item,
      ConditionExpression: "attribute_not_exists(#targetKey) AND attribute_not_exists(#createdAtLogId)",
      ExpressionAttributeNames: {
        "#targetKey": "targetKey",
        "#createdAtLogId": "createdAtLogId",
      },
    },
  };
}

async function getByKey(client, tableName, key, options = {}) {
  const result = await client.send(new GetCommand({
    TableName: tableName,
    Key: key,
    ConsistentRead: options.consistentRead !== false,
  }));
  return result.Item || null;
}

async function sendTransaction(client, transactItems, options = {}) {
  const input = { TransactItems: transactItems };
  if (options.clientRequestToken) input.ClientRequestToken = options.clientRequestToken;
  return client.send(new TransactWriteCommand(input));
}

async function sendTransactionOrConflict(client, transactItems, message, options = {}) {
  try {
    await sendTransaction(client, transactItems, options);
  } catch (error) {
    asConflict(error, message);
  }
}

module.exports = {
  PUBLIC_ROLES,
  ROLES,
  normalizeCondition,
  normalizeItemCategory,
  activityPut,
  asConflict,
  compositeStatusKey,
  getByKey,
  isoTimestamp,
  makeActivityLog,
  normalizeEmail,
  normalizePageSize,
  queryAll,
  queryPage,
  requireEnum,
  requireNonNegativeInteger,
  requirePositiveInteger,
  requireString,
  sendTransaction,
  sendTransactionOrConflict,
  validateAddress,
  validatePhotoKeys,
  UpdateCommand,
  GetCommand,
  QueryCommand,
};
