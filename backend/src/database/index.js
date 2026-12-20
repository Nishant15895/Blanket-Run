"use strict";

const {
  DeleteCommand,
  GetCommand,
  PutCommand,
  QueryCommand,
  TransactWriteCommand,
  UpdateCommand,
} = require("@aws-sdk/lib-dynamodb");
const { createActivityLogsRepository } = require("./activityLogs");
const { createCentreNeedsRepository } = require("./centreNeeds");
const { createCentresRepository } = require("./centres");
const { createDonationsRepository } = require("./donations");
const { createInventoryRepository } = require("./inventory");
const { createRequestsRepository } = require("./requests");
const { createTasksRepository } = require("./tasks");
const { createUsersRepository } = require("./users");
const { queryAll, queryPage } = require("./shared");
const { resolveTableNames } = require("./tableNames");

function validateTableNames(tables) {
  const required = [
    "users",
    "centres",
    "donations",
    "inventory",
    "shelterRequests",
    "tasks",
    "activityLogs",
  ];
  const missing = required.filter((name) => typeof tables[name] !== "string" || !tables[name].trim());
  if (missing.length > 0) {
    throw new Error(`Missing DynamoDB table names: ${missing.join(", ")}`);
  }
  return tables;
}

function createDatabase(options = {}) {
  const client = options.client || require("../config/aws").documentClient;
  const tables = validateTableNames(
    options.tableNames || resolveTableNames(options.environment || process.env),
  );
  const dependencies = {
    client,
    tables,
    now: options.now || (() => new Date()),
    id: options.id || require("node:crypto").randomUUID,
  };

  const operations = Object.freeze({
    getItem: (input) => client.send(new GetCommand(input)),
    putItem: (input) => client.send(new PutCommand(input)),
    updateItem: (input) => client.send(new UpdateCommand(input)),
    deleteItem: (input) => client.send(new DeleteCommand(input)),
    queryPage: (params, paging) => queryPage(client, params, paging),
    queryAll: (params, paging) => queryAll(client, params, paging),
    transactWrite: (input) => client.send(new TransactWriteCommand(input)),
  });

  return Object.freeze({
    activityLogs: createActivityLogsRepository(dependencies),
    centreNeeds: createCentreNeedsRepository(dependencies),
    centres: createCentresRepository(dependencies),
    donations: createDonationsRepository(dependencies),
    inventory: createInventoryRepository(dependencies),
    operations,
    requests: createRequestsRepository(dependencies),
    tasks: createTasksRepository(dependencies),
    users: createUsersRepository(dependencies),
  });
}

module.exports = { createDatabase };
