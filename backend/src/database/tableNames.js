"use strict";

const TABLE_ENVIRONMENT_KEYS = Object.freeze({
  users: "USERS_TABLE",
  centres: "CENTRES_TABLE",
  donations: "DONATIONS_TABLE",
  inventory: "INVENTORY_TABLE",
  shelterRequests: "SHELTER_REQUESTS_TABLE",
  tasks: "TASKS_TABLE",
  activityLogs: "ACTIVITY_LOGS_TABLE",
});

function resolveTableNames(environment = process.env) {
  const tables = {};
  const missing = [];

  for (const [table, environmentKey] of Object.entries(TABLE_ENVIRONMENT_KEYS)) {
    const tableName = environment[environmentKey];
    if (typeof tableName !== "string" || tableName.trim() === "") {
      missing.push(environmentKey);
    } else {
      tables[table] = tableName.trim();
    }
  }

  if (missing.length > 0) {
    throw new Error(`Missing DynamoDB table environment variables: ${missing.join(", ")}`);
  }

  return Object.freeze(tables);
}

module.exports = { TABLE_ENVIRONMENT_KEYS, resolveTableNames };
