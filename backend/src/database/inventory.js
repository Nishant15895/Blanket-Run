"use strict";

const {
  activityPut,
  getByKey,
  isoTimestamp,
  makeActivityLog,
  normalizeItemCategory,
  queryPage,
  requireNonNegativeInteger,
  requireString,
  sendTransactionOrConflict,
} = require("./shared");
const { ValidationError } = require("./errors");

function createInventoryRepository(dependencies) {
  const { client, tables, now } = dependencies;
  const tableName = tables.inventory;

  async function getInventory(centreId, itemCategory) {
    return getByKey(client, tableName, {
      centreId: requireString(centreId, "centreId"),
      itemCategory: normalizeItemCategory(itemCategory),
    });
  }

  async function listByCentre({ centreId, limit, nextKey }) {
    return queryPage(client, {
      TableName: tableName,
      KeyConditionExpression: "#centreId = :centreId",
      ExpressionAttributeNames: { "#centreId": "centreId" },
      ExpressionAttributeValues: { ":centreId": requireString(centreId, "centreId") },
    }, { limit, nextKey });
  }

  async function listAcrossCentres({ centreId, itemCategory, limit, nextKey } = {}) {
    const params = {
      TableName: tableName,
      IndexName: "inventory-list-index",
      KeyConditionExpression: "#inventoryScope = :inventoryScope",
      ExpressionAttributeNames: { "#inventoryScope": "inventoryScope" },
      ExpressionAttributeValues: { ":inventoryScope": "ALL" },
    };

    if (centreId !== undefined || itemCategory !== undefined) {
      const filters = [];
      if (centreId !== undefined) {
        filters.push("#centreId = :centreId");
        params.ExpressionAttributeNames["#centreId"] = "centreId";
        params.ExpressionAttributeValues[":centreId"] = requireString(centreId, "centreId");
      }
      if (itemCategory !== undefined) {
        filters.push("#itemCategory = :itemCategory");
        params.ExpressionAttributeNames["#itemCategory"] = "itemCategory";
        params.ExpressionAttributeValues[":itemCategory"] = normalizeItemCategory(itemCategory);
      }
      params.FilterExpression = filters.join(" AND ");
    }

    return queryPage(client, params, { limit, nextKey });
  }

  async function createInventoryItem({ centreId, itemCategory, availableQty = 0, actor }) {
    requireNonNegativeInteger(availableQty, "availableQty");
    const keyCentreId = requireString(centreId, "centreId");
    const category = normalizeItemCategory(itemCategory);
    const updatedAt = isoTimestamp(now);
    const item = {
      centreId: keyCentreId,
      itemCategory: category,
      inventoryScope: "ALL",
      centreCategoryKey: `${keyCentreId}#${category}`,
      availableQty,
      reservedQty: 0,
      freeQty: availableQty,
      updatedAt,
    };
    const activity = makeActivityLog({
      ...actor,
      eventType: "INVENTORY_ITEM_CREATED",
      targetType: "INVENTORY",
      targetId: `${keyCentreId}#${category}`,
      summary: "Centre inventory item created",
      details: { centreId: keyCentreId, itemCategory: category },
    }, dependencies);

    await sendTransactionOrConflict(client, [
      {
        Put: {
          TableName: tableName,
          Item: item,
          ConditionExpression: "attribute_not_exists(#centreId) AND attribute_not_exists(#itemCategory)",
          ExpressionAttributeNames: { "#centreId": "centreId", "#itemCategory": "itemCategory" },
        },
      },
      activityPut(tables.activityLogs, activity),
    ], "Inventory item already exists");
    return item;
  }

  async function adjustAvailableQuantity({ centreId, itemCategory, delta, actor }) {
    if (!Number.isSafeInteger(delta) || delta === 0) {
      throw new ValidationError("delta must be a non-zero safe integer");
    }
    const keyCentreId = requireString(centreId, "centreId");
    const category = normalizeItemCategory(itemCategory);
    const updatedAt = isoTimestamp(now);
    const names = {
      "#centreId": "centreId",
      "#freeQty": "freeQty",
      "#availableQty": "availableQty",
      "#updatedAt": "updatedAt",
    };
    const values = { ":updatedAt": updatedAt };
    let updateExpression;
    let conditionExpression = "attribute_exists(#centreId) AND attribute_exists(#freeQty)";

    if (delta > 0) {
      values[":delta"] = delta;
      updateExpression = "SET #availableQty = #availableQty + :delta, #freeQty = #freeQty + :delta, #updatedAt = :updatedAt";
    } else {
      const decrease = Math.abs(delta);
      values[":decrease"] = decrease;
      updateExpression = "SET #availableQty = #availableQty - :decrease, #freeQty = #freeQty - :decrease, #updatedAt = :updatedAt";
      conditionExpression += " AND #freeQty >= :decrease";
    }

    const activity = makeActivityLog({
      ...actor,
      eventType: "INVENTORY_ADJUSTED",
      targetType: "INVENTORY",
      targetId: `${keyCentreId}#${category}`,
      summary: "Available inventory quantity adjusted",
      details: { centreId: keyCentreId, itemCategory: category, delta },
    }, dependencies);

    await sendTransactionOrConflict(client, [
      {
        Update: {
          TableName: tableName,
          Key: { centreId: keyCentreId, itemCategory: category },
          UpdateExpression: updateExpression,
          ConditionExpression: conditionExpression,
          ExpressionAttributeNames: names,
          ExpressionAttributeValues: values,
        },
      },
      activityPut(tables.activityLogs, activity),
    ], "Inventory changed concurrently or does not have enough free stock");
    return getInventory(keyCentreId, category);
  }

  return {
    adjustAvailableQuantity,
    createInventoryItem,
    getInventory,
    listAcrossCentres,
    listByCentre,
  };
}

module.exports = { createInventoryRepository };
