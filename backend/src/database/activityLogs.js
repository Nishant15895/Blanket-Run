"use strict";

const {
  activityPut,
  makeActivityLog,
  queryPage,
  requireString,
  sendTransactionOrConflict,
} = require("./shared");
function createActivityLogsRepository(dependencies) {
  const { client, tables } = dependencies;
  const tableName = tables.activityLogs;

  async function append(event) {
    const item = makeActivityLog(event, dependencies);
    await sendTransactionOrConflict(client, [activityPut(tableName, item)], "Activity log entry already exists");
    return item;
  }

  async function listByTarget({ targetKey, limit, nextKey }) {
    return queryPage(client, {
      TableName: tableName,
      KeyConditionExpression: "#targetKey = :targetKey",
      ExpressionAttributeNames: { "#targetKey": "targetKey" },
      ExpressionAttributeValues: { ":targetKey": requireString(targetKey, "targetKey") },
      ScanIndexForward: false,
    }, { limit, nextKey });
  }

  async function listFeed({ limit, nextKey }) {
    return queryPage(client, {
      TableName: tableName,
      IndexName: "activity-feed-index",
      KeyConditionExpression: "#feedKey = :feedKey",
      ExpressionAttributeNames: { "#feedKey": "feedKey" },
      ExpressionAttributeValues: { ":feedKey": "ACTIVITY" },
      ScanIndexForward: false,
    }, { limit, nextKey });
  }

  return { append, listByTarget, listFeed };
}

module.exports = { createActivityLogsRepository };
