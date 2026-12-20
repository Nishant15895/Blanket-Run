"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const {
  GetCommand,
  PutCommand,
  QueryCommand,
  TransactWriteCommand,
} = require("@aws-sdk/lib-dynamodb");
const { createDatabase } = require("../src/database");
const { ConflictError, NotFoundError, ValidationError } = require("../src/database/errors");

const tableNames = Object.freeze({
  users: "Users",
  centres: "Centres",
  donations: "Donations",
  inventory: "Inventory",
  shelterRequests: "ShelterRequests",
  tasks: "Tasks",
  activityLogs: "ActivityLogs",
});

function createMockClient(handler) {
  const calls = [];
  return {
    calls,
    async send(command) {
      calls.push(command);
      return handler(command, calls.length);
    },
  };
}

function createDb(client, overrides = {}) {
  let generatedId = 0;
  return createDatabase({
    client,
    tableNames,
    now: () => new Date("2026-12-17T06:20:00.000Z"),
    id: () => `generated-${++generatedId}`,
    ...overrides,
  });
}

function makePickupRepairFixture(stage = "unconfirmed", options = {}) {
  const taskCreatedAt = "2026-12-16T00:00:00.000Z";
  const donationCreatedAt = "2026-12-15T00:00:00.000Z";
  const taskId = "repair-task";
  const donationId = "repair-donation";
  const volunteerUserId = "volunteer-1";
  const centreId = "centre-1";
  const claimedAt = "2026-12-17T00:00:00.000Z";
  const inProgressAt = {
    unconfirmed: "2026-12-18T00:00:00.000Z",
    "picked-up": "2026-12-20T00:00:00.000Z",
    delivered: "2026-12-21T00:00:00.000Z",
    received: "2026-12-22T00:00:00.000Z",
  }[stage];
  const task = {
    taskId,
    taskType: "DONATION_PICKUP",
    relatedRecordId: donationId,
    centreId,
    volunteerUserId,
    status: "IN_PROGRESS",
    statusCreatedAt: `IN_PROGRESS#${taskCreatedAt}#${taskId}`,
    createdAt: taskCreatedAt,
    updatedAt: inProgressAt,
  };
  const donation = {
    donationId,
    donorUserId: "donor-1",
    preferredCentreId: centreId,
    pickupTaskId: taskId,
    quantity: 2,
    status: "PICKUP_ASSIGNED",
    statusCreatedAt: `PICKUP_ASSIGNED#${donationCreatedAt}#${donationId}`,
    createdAt: donationCreatedAt,
    updatedAt: "2026-12-16T00:00:00.000Z",
  };
  const taskHistory = [];
  const donationHistory = [];
  const addEvent = (targetType, targetId, eventType, actorUserId, actorRole, createdAt, details = {}) => ({
    logId: `${targetType.toLowerCase()}-${eventType.toLowerCase()}`,
    targetType,
    targetId,
    eventType,
    actorUserId,
    actorRole,
    createdAt,
    details,
  });
  taskHistory.push(
    addEvent("TASK", taskId, "TASK_CREATED", "admin-1", "ADMIN", taskCreatedAt, {
      donationId,
      centreId,
    }),
    addEvent("TASK", taskId, "TASK_CLAIMED", volunteerUserId, "VOLUNTEER", claimedAt, {
      centreId,
      taskType: "DONATION_PICKUP",
    })
  );
  donationHistory.push(
    addEvent("DONATION", donationId, "DONATION_CREATED", "donor-1", "DONOR", donationCreatedAt),
    addEvent("DONATION", donationId, "DONATION_APPROVED", "admin-1", "ADMIN", "2026-12-16T00:00:00.000Z", {
      taskId,
    }),
    addEvent("DONATION", donationId, "DONATION_PICKUP_ASSIGNED", "admin-1", "ADMIN", "2026-12-16T00:00:00.000Z", {
      taskId,
      centreId,
    })
  );
  if (stage !== "unconfirmed") {
    const pickedUpAt = "2026-12-19T00:00:00.000Z";
    task.pickedUpAt = pickedUpAt;
    task.pickedUpByUserId = volunteerUserId;
    donation.status = "PICKED_UP";
    donation.statusCreatedAt = `PICKED_UP#${donationCreatedAt}#${donationId}`;
    donation.updatedAt = pickedUpAt;
    taskHistory.push(addEvent("TASK", taskId, "TASK_PICKED_UP", volunteerUserId, "VOLUNTEER", pickedUpAt, {
      donationId,
    }));
    donationHistory.push(addEvent("DONATION", donationId, "DONATION_PICKED_UP", volunteerUserId, "VOLUNTEER", pickedUpAt, {
      taskId,
    }));
    taskHistory.push(addEvent(
      "TASK",
      taskId,
      "TASK_IN_PROGRESS",
      volunteerUserId,
      "VOLUNTEER",
      inProgressAt
    ));
  } else {
    taskHistory.push(addEvent(
      "TASK",
      taskId,
      "TASK_IN_PROGRESS",
      volunteerUserId,
      "VOLUNTEER",
      inProgressAt
    ));
  }
  if (stage === "delivered" || stage === "received") {
    const deliveredAt = "2026-12-20T00:00:00.000Z";
    task.deliveredAt = deliveredAt;
    task.deliveredByUserId = volunteerUserId;
    task.updatedAt = inProgressAt;
    taskHistory.push(addEvent(
      "TASK",
      taskId,
      "DONATION_DELIVERED_TO_CENTRE",
      volunteerUserId,
      "VOLUNTEER",
      deliveredAt,
      { donationId, centreId }
    ));
    if (stage === "delivered") task.updatedAt = inProgressAt;
  }
  if (stage === "received") {
    const receivedAt = "2026-12-21T00:00:00.000Z";
    task.receivedAt = receivedAt;
    task.receivedByUserId = "centre-manager-1";
    task.completedAt = receivedAt;
    task.updatedAt = inProgressAt;
    donation.status = "RECEIVED";
    donation.statusCreatedAt = `RECEIVED#${donationCreatedAt}#${donationId}`;
    donation.updatedAt = receivedAt;
    donation.actualReceivedQty = donation.quantity;
    taskHistory.push(addEvent(
      "TASK",
      taskId,
      "CENTRE_RECEIPT_CONFIRMED",
      "centre-manager-1",
      "CENTRE",
      receivedAt,
      { donationId, centreId }
    ));
    donationHistory.push(addEvent(
      "DONATION",
      donationId,
      "DONATION_RECEIVED",
      "centre-manager-1",
      "CENTRE",
      receivedAt,
      { taskId, centreId, actualReceivedQty: donation.actualReceivedQty }
    ));
  }
  if (options.ambiguousPickupHistory) {
    donationHistory.push(addEvent(
      "DONATION",
      donationId,
      "DONATION_PICKED_UP",
      volunteerUserId,
      "VOLUNTEER",
      "2026-12-19T00:00:00.000Z",
      { taskId }
    ));
  }

  const users = {
    [volunteerUserId]: {
      userId: volunteerUserId,
      accountStatus: "ACTIVE",
      approvedRole: "VOLUNTEER",
    },
    "admin-1": {
      userId: "admin-1",
      accountStatus: "ACTIVE",
      approvedRole: "ADMIN",
    },
  };
  const client = createMockClient((command) => {
    if (command instanceof GetCommand) {
      const { taskId: keyTaskId, donationId: keyDonationId, userId } = command.input.Key;
      if (keyTaskId) return { Item: task };
      if (keyDonationId) return { Item: donation };
      if (userId) return { Item: users[userId] || null };
    }
    if (command instanceof QueryCommand) {
      assert.equal(command.input.ConsistentRead, true);
      const targetKey = command.input.ExpressionAttributeValues[":targetKey"];
      return {
        Items: targetKey === `TASK#${taskId}` ? taskHistory : donationHistory,
      };
    }
    if (command instanceof TransactWriteCommand && options.failTransaction) {
      const error = new Error("Repair snapshot changed");
      error.name = "TransactionCanceledException";
      error.CancellationReasons = [{ Code: "ConditionalCheckFailed" }];
      throw error;
    }
    if (command instanceof TransactWriteCommand) return {};
    throw new Error(`Unexpected command: ${command.constructor.name}`);
  });
  const db = createDb(client, {
    now: () => new Date("2026-12-23T00:00:00.000Z"),
    id: () => "repair-audit-id",
  });
  const expectedTask = { ...task };
  const expectedDonation = { ...donation };
  const reviewedActivityLogIds = [...taskHistory, ...donationHistory].map((event) => event.logId);
  const approval = {
    taskId,
    confirmation: `REPAIR ${taskId}`,
    approvedByUserId: "admin-1",
    reference: "INC-2026-123",
    taskType: expectedTask.taskType,
    taskStatus: expectedTask.status,
    taskStatusCreatedAt: expectedTask.statusCreatedAt,
    taskUpdatedAt: expectedTask.updatedAt,
    volunteerUserId,
    verifiedCognitoSub: volunteerUserId,
    donationId,
    centreId,
    donationStatus: expectedDonation.status,
    donationStatusCreatedAt: expectedDonation.statusCreatedAt,
    donationUpdatedAt: expectedDonation.updatedAt,
  };
  return {
    approval,
    client,
    db,
    donation,
    expectedDonation,
    expectedTask,
    reviewedActivityLogIds,
    task,
    taskHistory,
    donationHistory,
    input: {
      taskId,
      expectedTask,
      expectedDonation,
      verifiedCognitoSub: volunteerUserId,
      reviewedActivityLogIds,
      approval,
      actor: { actorUserId: "admin-1", actorRole: "ADMIN" },
    },
  };
}

test("queryPage returns LastEvaluatedKey for the next request", async () => {
  const startKey = { donationId: "donation-1" };
  const client = createMockClient((command) => {
    assert.ok(command instanceof QueryCommand);
    return { Items: [{ donationId: "donation-2" }], LastEvaluatedKey: startKey };
  });
  const db = createDb(client);

  const page = await db.operations.queryPage({ TableName: "Donations" }, { limit: 1 });
  const nextPage = await db.operations.queryPage({ TableName: "Donations" }, {
    limit: 1,
    nextKey: page.nextKey,
  });

  assert.deepEqual(page, { items: [{ donationId: "donation-2" }], nextKey: startKey });
  assert.deepEqual(client.calls[1].input.ExclusiveStartKey, startKey);
  assert.equal(nextPage.nextKey, startKey);
});

test("queryAll follows every LastEvaluatedKey page", async () => {
  const key = { userId: "user-1" };
  const client = createMockClient((_command, call) => call === 1
    ? { Items: [{ userId: "user-1" }], LastEvaluatedKey: key }
    : { Items: [{ userId: "user-2" }] });
  const db = createDb(client);

  const result = await db.operations.queryAll({ TableName: "Users" }, { pageSize: 1 });

  assert.deepEqual(result, { items: [{ userId: "user-1" }, { userId: "user-2" }], nextKey: undefined });
  assert.equal(client.calls.length, 2);
  assert.deepEqual(client.calls[1].input.ExclusiveStartKey, key);
});

test("task lists ignore stale status-index entries and continue pagination", async () => {
  const taskById = {
    claimed: { taskId: "claimed", status: "CLAIMED" },
    open: { taskId: "open", status: "OPEN" },
  };
  const staleCursor = { taskId: "claimed" };
  let taskQueryCount = 0;
  const client = createMockClient((command) => {
    if (command instanceof QueryCommand) {
      taskQueryCount += 1;
      if (taskQueryCount === 1) {
        return { Items: [{ taskId: "claimed" }], LastEvaluatedKey: staleCursor };
      }
      return { Items: [{ taskId: "open" }] };
    }
    if (command instanceof GetCommand) return { Item: taskById[command.input.Key.taskId] };
    throw new Error(`Unexpected command: ${command.constructor.name}`);
  });
  const db = createDb(client);

  const stalePage = await db.tasks.listDetailedByStatus({ status: "OPEN", limit: 1 });
  const validPage = await db.tasks.listDetailedByStatus({
    status: "OPEN",
    limit: 1,
    nextKey: stalePage.nextKey,
  });

  assert.deepEqual(stalePage.items, []);
  assert.deepEqual(stalePage.nextKey, staleCursor);
  assert.deepEqual(validPage.items, [taskById.open]);
});

test("volunteer task lists do not repeat a task from a stale prior status index", async () => {
  const currentTask = {
    taskId: "pickup-1",
    status: "PICKED_UP",
    volunteerUserId: "volunteer-1",
  };
  const client = createMockClient((command) => {
    if (command instanceof QueryCommand) {
      const statusPrefix = command.input.ExpressionAttributeValues[":statusPrefix"];
      if (statusPrefix === "CLAIMED#" || statusPrefix === "PICKED_UP#") {
        return { Items: [{ taskId: currentTask.taskId }] };
      }
      return { Items: [] };
    }
    if (command instanceof GetCommand) return { Item: currentTask };
    throw new Error(`Unexpected command: ${command.constructor.name}`);
  });
  const db = createDb(client);

  const claimed = await db.tasks.listByVolunteer({
    volunteerUserId: "volunteer-1",
    status: "CLAIMED",
  });
  const pickedUp = await db.tasks.listByVolunteer({
    volunteerUserId: "volunteer-1",
    status: "PICKED_UP",
  });

  assert.deepEqual(claimed.items, []);
  assert.deepEqual(pickedUp.items, [currentTask]);
});

test("centre owner profile creates an inactive centre and associates it atomically", async () => {
  const owner = {
    userId: "centre-owner-1",
    accountStatus: "ACTIVE",
    approvedRole: "CENTRE",
  };
  const client = createMockClient((command) => {
    if (command instanceof GetCommand) return { Item: owner };
    if (command instanceof QueryCommand) return { Items: [] };
    if (command instanceof TransactWriteCommand) return {};
    throw new Error(`Unexpected command: ${command.constructor.name}`);
  });
  const db = createDb(client);

  const centre = await db.centres.createCentreProfile({
    name: "North Distribution Centre",
    address: {
      line1: "12 Example Road",
      city: "Bengaluru",
      region: "Karnataka",
      postalCode: "560001",
      country: "IN",
    },
    contact: {
      name: "Centre Contact",
      phone: "+918000000000",
      email: "centre@example.org",
    },
    latitude: 12.9716,
    longitude: 77.5946,
  }, owner.userId, {
    actorUserId: owner.userId,
    actorRole: "CENTRE",
  });

  assert.equal(centre.centreId, "generated-1");
  assert.equal(centre.status, "INACTIVE");
  assert.equal(centre.managerUserId, owner.userId);
  const transaction = client.calls.find((command) => command instanceof TransactWriteCommand);
  assert.equal(transaction.input.TransactItems.length, 3);
  assert.equal(transaction.input.TransactItems[0].Put.Item.status, "INACTIVE");
  assert.equal(transaction.input.TransactItems[0].Put.Item.managerUserId, owner.userId);
  assert.equal(transaction.input.TransactItems[1].Update.TableName, "Users");
  assert.equal(transaction.input.TransactItems[1].Update.Key.userId, owner.userId);
  assert.equal(
    transaction.input.TransactItems[1].Update.ConditionExpression,
    "#accountStatus = :active AND #approvedRole = :centre AND attribute_not_exists(#centreId)",
  );
  assert.equal(transaction.input.TransactItems[1].Update.ExpressionAttributeValues[":centreId"], centre.centreId);
});

test("centre owner cannot create a duplicate manager profile", async () => {
  const owner = {
    userId: "centre-owner-1",
    accountStatus: "ACTIVE",
    approvedRole: "CENTRE",
  };
  const client = createMockClient((command) => {
    if (command instanceof GetCommand) return { Item: owner };
    if (command instanceof QueryCommand) {
      return {
        Items: [{ centreId: "existing-centre", managerUserId: owner.userId }],
      };
    }
    throw new Error(`Unexpected command: ${command.constructor.name}`);
  });
  const db = createDb(client);

  await assert.rejects(
    db.centres.createCentreProfile({}, owner.userId, {
      actorUserId: owner.userId,
      actorRole: "CENTRE",
    }),
    ConflictError,
  );
  assert.equal(client.calls.some((command) => command instanceof TransactWriteCommand), false);
});

test("registration recovery is saved with the DynamoDB document PutCommand", async () => {
  const client = createMockClient((command) => {
    assert.ok(command instanceof PutCommand);
    return {};
  });
  const db = createDb(client);

  await db.users.saveRegistrationRecovery({
    email: " User@Example.org ",
    userId: "cognito-user-1",
    registration: {
      fullName: "A User",
      phone: "+14155550123",
      address: "San Francisco",
      requestedRole: "DONOR",
      passwordSetupRequired: true,
    },
  });

  assert.equal(client.calls.length, 1);
  assert.deepEqual(client.calls[0].input, {
    TableName: "Users",
    Item: {
      userId: "RECONCILE#user@example.org",
      itemType: "REGISTRATION_RECOVERY",
      email: "user@example.org",
      cognitoUserId: "cognito-user-1",
      fullName: "A User",
      phone: "+14155550123",
      address: "San Francisco",
      requestedRole: "DONOR",
      passwordSetupRequired: true,
      createdAt: "2026-12-17T06:20:00.000Z",
    },
    ConditionExpression: "attribute_not_exists(#userId) OR #itemType = :recovery",
    ExpressionAttributeNames: { "#userId": "userId", "#itemType": "itemType" },
    ExpressionAttributeValues: { ":recovery": "REGISTRATION_RECOVERY" },
  });
});

test("pending registration atomically reserves a normalized email", async () => {
  const client = createMockClient((command) => {
    assert.ok(command instanceof TransactWriteCommand);
    return {};
  });
  const db = createDb(client);

  const user = await db.users.createPendingUser({
    userId: "cognito-sub-1",
    fullName: "A User",
    email: "  User@Example.org ",
    address: "Bengaluru",
    requestedRole: "VOLUNTEER",
  });

  const transaction = client.calls[0].input.TransactItems;
  assert.equal(transaction.length, 3);
  assert.equal(transaction[0].Put.Item.userId, "EMAIL#user@example.org");
  assert.equal(transaction[0].Put.Item.ownerUserId, "cognito-sub-1");
  assert.equal(transaction[1].Put.Item.userId, "cognito-sub-1");
  assert.equal(transaction[1].Put.Item.accountStatus, "PENDING");
  assert.equal(transaction[1].Put.Item.roleCreatedAt, "VOLUNTEER#2026-12-17T06:20:00.000Z#cognito-sub-1");
  assert.equal(Object.hasOwn(transaction[1].Put.Item, "approvedRole"), false);
  assert.equal(user.email, "user@example.org");
});

test("duplicate email reservation is returned as a conflict", async () => {
  const client = createMockClient((command) => {
    if (command instanceof TransactWriteCommand) {
      const error = new Error("condition failed");
      error.name = "TransactionCanceledException";
      error.CancellationReasons = [{ Code: "ConditionalCheckFailed" }];
      throw error;
    }
    if (command instanceof GetCommand) {
      return { Item: { userId: "EMAIL#taken@example.org", ownerUserId: "other-user" } };
    }
    throw new Error(`Unexpected command: ${command.constructor.name}`);
  });
  const db = createDb(client);

  await assert.rejects(db.users.createPendingUser({
    userId: "new-user",
    fullName: "New User",
    email: "taken@example.org",
    address: "Bengaluru",
    requestedRole: "DONOR",
  }), ConflictError);
});

test("public registration rejects ADMIN and writes nothing", async () => {
  const client = createMockClient(() => {
    throw new Error("No database call is expected");
  });
  const db = createDb(client);

  await assert.rejects(db.users.createPendingUser({
    userId: "cognito-sub-admin",
    fullName: "Untrusted Admin",
    email: "admin@example.org",
    address: "Bengaluru",
    requestedRole: "ADMIN",
  }), /requestedRole must be one of/);
  assert.equal(client.calls.length, 0);
});

test("user approval changes status, approved role and role GSI value atomically", async () => {
  const pending = {
    userId: "cognito-sub-2",
    requestedRole: "CENTRE",
    accountStatus: "PENDING",
    createdAt: "2026-12-16T05:00:00.000Z",
    roleCreatedAt: "CENTRE#2026-12-16T05:00:00.000Z#cognito-sub-2",
  };
  const active = { ...pending, accountStatus: "ACTIVE", approvedRole: "CENTRE" };
  const client = createMockClient((command, call) => {
    if (command instanceof GetCommand) return { Item: call === 1 ? pending : active };
    if (command instanceof TransactWriteCommand) return {};
    throw new Error(`Unexpected command: ${command.constructor.name}`);
  });
  const db = createDb(client);

  await db.users.updateAccountStatus({
    userId: pending.userId,
    expectedStatus: "PENDING",
    status: "ACTIVE",
    approvedRole: "CENTRE",
    reviewedBy: "admin-1",
  });

  const update = client.calls[1].input.TransactItems[0].Update;
  assert.match(update.UpdateExpression, /#accountStatus = :nextStatus/);
  assert.match(update.UpdateExpression, /#approvedRole = :approvedRole/);
  assert.equal(update.ExpressionAttributeValues[":roleCreatedAt"], "CENTRE#2026-12-16T05:00:00.000Z#cognito-sub-2");
});

test("suspending and reactivating a volunteer preserves task, donation and delivery history", async () => {
  const user = {
    userId: "volunteer-1",
    email: "volunteer@example.org",
    approvedRole: "VOLUNTEER",
    accountStatus: "ACTIVE",
    createdAt: "2026-12-16T05:00:00.000Z",
    roleCreatedAt: "VOLUNTEER#2026-12-16T05:00:00.000Z#volunteer-1",
  };
  const records = {
    tasks: [{ taskId: "task-1", volunteerUserId: "volunteer-1", status: "COMPLETED" }],
    donations: [{ donationId: "donation-1", status: "RECEIVED" }],
    deliveryHistory: [{ taskId: "delivery-1", volunteerUserId: "volunteer-1" }],
    activityLogs: [{ eventId: "existing-event", targetId: "volunteer-1" }],
  };
  const existingRecords = JSON.parse(JSON.stringify(records));
  const transactions = [];
  const client = createMockClient((command) => {
    if (command instanceof GetCommand) return { Item: { ...user } };
    if (command instanceof TransactWriteCommand) {
      const items = command.input.TransactItems;
      transactions.push(items);
      const update = items[0].Update;
      user.accountStatus = update.ExpressionAttributeValues[":nextStatus"];
      user.updatedAt = update.ExpressionAttributeValues[":updatedAt"];
      records.activityLogs.push(items[1].Put.Item);
      return {};
    }
    throw new Error(`Unexpected command: ${command.constructor.name}`);
  });
  const db = createDb(client);

  const suspended = await db.users.updateAccountStatus({
    userId: user.userId,
    expectedStatus: "ACTIVE",
    status: "SUSPENDED",
    reviewedBy: "admin-1",
  });
  assert.equal(suspended.accountStatus, "SUSPENDED");
  assert.equal(suspended.approvedRole, "VOLUNTEER");
  assert.equal(records.activityLogs[1].eventType, "USER_SUSPENDED");

  const reactivated = await db.users.updateAccountStatus({
    userId: user.userId,
    expectedStatus: "SUSPENDED",
    status: "ACTIVE",
    reviewedBy: "admin-1",
  });
  assert.equal(reactivated.accountStatus, "ACTIVE");
  assert.equal(reactivated.approvedRole, "VOLUNTEER");
  assert.equal(records.activityLogs[2].eventType, "USER_REACTIVATED");

  assert.deepEqual(records.tasks, existingRecords.tasks);
  assert.deepEqual(records.donations, existingRecords.donations);
  assert.deepEqual(records.deliveryHistory, existingRecords.deliveryHistory);
  assert.deepEqual(records.activityLogs[0], existingRecords.activityLogs[0]);
  assert.equal(transactions.length, 2);
  for (const items of transactions) {
    assert.deepEqual(items.map((item) => (
      item.Update ? item.Update.TableName : item.Put.TableName
    )), ["Users", "ActivityLogs"]);
  }
});

test("user account status changes reject invalid transitions", async () => {
  const client = createMockClient(() => {
    throw new Error("No database call is expected for an invalid transition");
  });
  const db = createDb(client);

  for (const [expectedStatus, status] of [
    ["ACTIVE", "ACTIVE"],
    ["ACTIVE", "REJECTED"],
    ["PENDING", "SUSPENDED"],
    ["REJECTED", "ACTIVE"],
  ]) {
    await assert.rejects(
      db.users.updateAccountStatus({
        userId: "volunteer-1",
        expectedStatus,
        status,
        reviewedBy: "admin-1",
      }),
      ValidationError
    );
  }
  assert.equal(client.calls.length, 0);
});

test("task claim condition and activity log are written in one transaction", async () => {
  const task = {
    taskId: "task-1",
    taskType: "DONATION_PICKUP",
    relatedRecordId: "donation-1",
    centreId: "centre-1",
    status: "OPEN",
    statusCreatedAt: "OPEN#2026-12-17T05:00:00.000Z#task-1",
    createdAt: "2026-12-17T05:00:00.000Z",
  };
  const claimed = { ...task, status: "CLAIMED", volunteerUserId: "volunteer-1" };
  const client = createMockClient((command, call) => {
    if (command instanceof GetCommand) return { Item: call === 1 ? task : claimed };
    if (command instanceof TransactWriteCommand) return {};
    throw new Error(`Unexpected command: ${command.constructor.name}`);
  });
  const db = createDb(client);

  const result = await db.tasks.claimTask({
    taskId: task.taskId,
    actor: { actorUserId: "volunteer-1", actorRole: "VOLUNTEER" },
  });

  const items = client.calls[1].input.TransactItems;
  assert.equal(items.length, 2);
  assert.match(items[0].Update.ConditionExpression, /#status = :open/);
  assert.match(items[0].Update.ConditionExpression, /attribute_not_exists\(#volunteerUserId\)/);
  assert.equal(items[0].Update.ExpressionAttributeValues[":statusCreatedAt"], "CLAIMED#2026-12-17T05:00:00.000Z#task-1");
  assert.equal(items[1].Put.Item.eventType, "TASK_CLAIMED");
  assert.equal(items[0].Update.ExpressionAttributeValues[":volunteerUserId"], "volunteer-1");
  assert.equal(result.volunteerUserId, "volunteer-1");
});

test("concurrent volunteers cannot claim the same open task", async () => {
  const task = {
    taskId: "task-concurrent",
    taskType: "DONATION_PICKUP",
    relatedRecordId: "donation-1",
    centreId: "centre-1",
    status: "OPEN",
    statusCreatedAt: "OPEN#2026-12-17T05:00:00.000Z#task-concurrent",
    createdAt: "2026-12-17T05:00:00.000Z",
  };
  let storedTask = { ...task };
  const client = createMockClient((command) => {
    if (command instanceof GetCommand) return { Item: { ...storedTask } };
    if (command instanceof TransactWriteCommand) {
      const update = command.input.TransactItems[0].Update;
      if (storedTask.status !== "OPEN") {
        const conflict = new Error("Task was already claimed");
        conflict.name = "TransactionCanceledException";
        conflict.CancellationReasons = [{ Code: "ConditionalCheckFailed" }];
        throw conflict;
      }
      storedTask = {
        ...storedTask,
        status: "CLAIMED",
        volunteerUserId: update.ExpressionAttributeValues[":volunteerUserId"],
        statusCreatedAt: update.ExpressionAttributeValues[":statusCreatedAt"],
      };
      return {};
    }
    throw new Error(`Unexpected command: ${command.constructor.name}`);
  });
  const db = createDb(client);

  const results = await Promise.allSettled([
    db.tasks.claimTask({
      taskId: task.taskId,
      actor: { actorUserId: "volunteer-1", actorRole: "VOLUNTEER" },
    }),
    db.tasks.claimTask({
      taskId: task.taskId,
      actor: { actorUserId: "volunteer-2", actorRole: "VOLUNTEER" },
    }),
  ]);

  assert.equal(results.filter((result) => result.status === "fulfilled").length, 1);
  assert.equal(results.filter((result) => result.status === "rejected").length, 1);
  assert.ok(["volunteer-1", "volunteer-2"].includes(storedTask.volunteerUserId));
  assert.equal(storedTask.status, "CLAIMED");
});

test("pickup assignment updates the donation, checks the centre and creates a task atomically", async () => {
  const donation = {
    donationId: "donation-1",
    preferredCentreId: "centre-1",
    itemCategory: "BLANKET",
    quantity: 2,
    status: "APPROVED",
    statusCreatedAt: "APPROVED#2026-12-16T05:00:00.000Z#donation-1",
    createdAt: "2026-12-16T05:00:00.000Z",
  };
  const client = createMockClient((command) => {
    if (command instanceof GetCommand) return { Item: donation };
    if (command instanceof TransactWriteCommand) return {};
    throw new Error(`Unexpected command: ${command.constructor.name}`);
  });
  const db = createDb(client);

  const result = await db.donations.assignPickupTask({
    donationId: donation.donationId,
    centreId: "centre-1",
    taskInput: { locations: { pickup: { city: "Bengaluru" } } },
    actor: { actorUserId: "admin-1", actorRole: "ADMIN" },
  });

  const items = client.calls[1].input.TransactItems;
  assert.equal(items.length, 5);
  assert.equal(items[1].ConditionCheck.TableName, "Centres");
  assert.equal(items[2].Put.Item.relatedRecordId, donation.donationId);
  assert.equal(items[2].Put.Item.quantity, donation.quantity);
  assert.equal(result.task.taskType, "DONATION_PICKUP");
});

test("pending donation approval atomically creates an open pickup task and updates the donation", async () => {
  const donation = {
    donationId: "donation-approval-1",
    donorUserId: "donor-1",
    itemCategory: "BLANKET",
    quantity: 2,
    condition: "GOOD",
    pickupAddress: {
      line1: "1 Donor Road",
      city: "Bengaluru",
      region: "Karnataka",
      postalCode: "560001",
      country: "IN",
    },
    preferredCentreId: "centre-1",
    status: "PENDING",
    statusCreatedAt: "PENDING#2026-12-16T05:00:00.000Z#donation-approval-1",
    createdAt: "2026-12-16T05:00:00.000Z",
  };
  const centre = {
    centreId: "centre-1",
    name: "Central Centre",
    status: "ACTIVE",
    address: {
      line1: "2 Centre Road",
      city: "Bengaluru",
      region: "Karnataka",
      postalCode: "560002",
      country: "IN",
    },
  };
  let getCount = 0;
  const client = createMockClient((command) => {
    if (command instanceof GetCommand) {
      getCount += 1;
      if (getCount === 1) return { Item: donation };
      if (getCount === 2) return { Item: centre };
      return {
        Item: {
          ...donation,
          status: "PICKUP_ASSIGNED",
          statusCreatedAt: "PICKUP_ASSIGNED#2026-12-16T05:00:00.000Z#donation-approval-1",
        },
      };
    }
    if (command instanceof TransactWriteCommand) return {};
    throw new Error(`Unexpected command: ${command.constructor.name}`);
  });
  const db = createDb(client);

  const result = await db.donations.approveAndAssignPickupTask({
    donationId: donation.donationId,
    actor: { actorUserId: "admin-1", actorRole: "ADMIN" },
  });

  const transaction = client.calls.find((command) => command instanceof TransactWriteCommand);
  const items = transaction.input.TransactItems;
  assert.equal(items.length, 6);
  assert.match(items[0].Update.ConditionExpression, /#status = :expectedStatus/);
  assert.equal(items[0].Update.ExpressionAttributeValues[":expectedStatus"], "PENDING");
  assert.equal(items[0].Update.ExpressionAttributeValues[":status"], "PICKUP_ASSIGNED");
  assert.equal(items[0].Update.ExpressionAttributeValues[":pickupTaskId"], "generated-1");
  assert.equal(items[1].ConditionCheck.TableName, "Centres");
  assert.equal(items[2].Put.Item.status, "OPEN");
  assert.equal(items[2].Put.Item.relatedRecordId, donation.donationId);
  assert.deepEqual(items[2].Put.Item.locations, {
    pickup: donation.pickupAddress,
    dropoff: centre.address,
  });
  assert.deepEqual(
    items.slice(3).map((item) => item.Put.Item.eventType),
    ["DONATION_APPROVED", "DONATION_PICKUP_ASSIGNED", "TASK_CREATED"]
  );
  assert.equal(result.donation.status, "PICKUP_ASSIGNED");
  assert.equal(result.task.status, "OPEN");
});

test("failed approval transaction does not report donation approval or task creation", async () => {
  const donation = {
    donationId: "donation-failed-approval",
    preferredCentreId: "centre-1",
    pickupAddress: "1 Donor Road, Bengaluru",
    status: "PENDING",
    statusCreatedAt: "PENDING#2026-12-16T05:00:00.000Z#donation-failed-approval",
    createdAt: "2026-12-16T05:00:00.000Z",
  };
  const centre = { centreId: "centre-1", status: "ACTIVE" };
  const client = createMockClient((command, call) => {
    if (command instanceof GetCommand) return { Item: call === 1 ? donation : centre };
    if (command instanceof TransactWriteCommand) {
      const failure = new Error("Transaction was cancelled");
      failure.name = "TransactionCanceledException";
      failure.CancellationReasons = [{ Code: "ConditionalCheckFailed" }];
      throw failure;
    }
    throw new Error(`Unexpected command: ${command.constructor.name}`);
  });
  const db = createDb(client);

  await assert.rejects(
    db.donations.approveAndAssignPickupTask({
      donationId: donation.donationId,
      actor: { actorUserId: "admin-1", actorRole: "ADMIN" },
    }),
    ConflictError
  );
  assert.equal(client.calls.filter((command) => command instanceof TransactWriteCommand).length, 1);
  assert.equal(client.calls.length, 3);
  assert.equal(client.calls[2].input.TransactItems.some((item) => item.Put?.TableName === "Tasks"), true);
  assert.equal(client.calls[2].input.TransactItems.some((item) => item.Update?.TableName === "Donations"), true);
});

test("volunteer pickup confirmation records pickup and notifies the assigned centre atomically", async () => {
  const task = {
    taskId: "task-1",
    taskType: "DONATION_PICKUP",
    relatedRecordId: "donation-1",
    centreId: "centre-1",
    volunteerUserId: "volunteer-1",
    status: "CLAIMED",
    statusCreatedAt: "CLAIMED#2026-12-16T05:00:00.000Z#task-1",
    createdAt: "2026-12-16T05:00:00.000Z",
  };
  const donation = {
    donationId: "donation-1",
    preferredCentreId: "centre-1",
    status: "PICKUP_ASSIGNED",
    statusCreatedAt: "PICKUP_ASSIGNED#2026-12-16T05:00:00.000Z#donation-1",
    createdAt: "2026-12-16T05:00:00.000Z",
  };
  const client = createMockClient((command) => {
    if (command instanceof GetCommand) {
      return { Item: command.input.Key.taskId ? task : donation };
    }
    if (command instanceof TransactWriteCommand) {
      const taskUpdate = command.input.TransactItems[0].Update;
      const donationUpdate = command.input.TransactItems[1].Update;
      task.status = taskUpdate.ExpressionAttributeValues[":pickedUp"];
      task.statusCreatedAt = taskUpdate.ExpressionAttributeValues[":taskStatusCreatedAt"];
      task.pickedUpAt = taskUpdate.ExpressionAttributeValues[":updatedAt"];
      task.pickedUpByUserId = taskUpdate.ExpressionAttributeValues[":volunteerUserId"];
      task.updatedAt = taskUpdate.ExpressionAttributeValues[":updatedAt"];
      donation.status = donationUpdate.ExpressionAttributeValues[":pickedUp"];
      donation.statusCreatedAt = donationUpdate.ExpressionAttributeValues[":donationStatusCreatedAt"];
      donation.updatedAt = donationUpdate.ExpressionAttributeValues[":updatedAt"];
      return {};
    }
    throw new Error(`Unexpected command: ${command.constructor.name}`);
  });
  const db = createDb(client);

  await db.tasks.confirmDonationPickup({
    taskId: task.taskId,
    actor: { actorUserId: "volunteer-1", actorRole: "VOLUNTEER" },
  });

  const items = client.calls.find((command) => command instanceof TransactWriteCommand)
    .input.TransactItems;
  assert.equal(items.length, 5);
  assert.equal(items[0].Update.TableName, "Tasks");
  assert.equal(items[1].Update.TableName, "Donations");
  assert.match(items[0].Update.ConditionExpression, /#status = :expectedStatus/);
  assert.equal(items[0].Update.ExpressionAttributeValues[":expectedStatus"], "CLAIMED");
  assert.match(items[0].Update.ConditionExpression, /#volunteerUserId = :volunteerUserId/);
  assert.match(items[1].Update.ConditionExpression, /#status = :pickupAssigned/);
  assert.equal(items[0].Update.ExpressionAttributeValues[":pickedUp"], "PICKED_UP");
  assert.equal(items[0].Update.ExpressionAttributeValues[":volunteerUserId"], "volunteer-1");
  assert.match(items[0].Update.UpdateExpression, /#pickedUpAt = :updatedAt/);
  assert.equal(items[1].Update.ExpressionAttributeValues[":pickedUp"], "PICKED_UP");
  assert.equal(items[1].Update.ExpressionAttributeValues[":donationStatusCreatedAt"], "PICKED_UP#2026-12-16T05:00:00.000Z#donation-1");
  assert.equal(items[4].Put.Item.targetKey, "CENTRE_NOTIFICATION#centre-1");
  assert.equal(items[4].Put.Item.eventType, "DONATION_ON_THE_WAY");
  await assert.rejects(db.tasks.confirmDonationPickup({
    taskId: task.taskId,
    actor: { actorUserId: "volunteer-1", actorRole: "VOLUNTEER" },
  }), ConflictError);
  assert.equal(client.calls.filter((command) => command instanceof TransactWriteCommand).length, 1);
});

test("legacy in-progress pickup can resume without duplicate centre notifications", async () => {
  const task = {
    taskId: "task-legacy", taskType: "DONATION_PICKUP", relatedRecordId: "donation-1",
    centreId: "centre-1", volunteerUserId: "volunteer-1", status: "IN_PROGRESS",
    statusCreatedAt: "IN_PROGRESS#2026-12-16T05:00:00.000Z#task-legacy",
    createdAt: "2026-12-16T05:00:00.000Z", pickedUpAt: "2026-12-16T06:00:00.000Z",
  };
  const donation = {
    donationId: "donation-1", status: "PICKED_UP",
    statusCreatedAt: "PICKED_UP#2026-12-16T05:00:00.000Z#donation-1",
    createdAt: "2026-12-16T05:00:00.000Z",
  };
  const client = createMockClient((command) => {
    if (command instanceof GetCommand) return { Item: command.input.Key.taskId ? task : donation };
    if (command instanceof TransactWriteCommand) return {};
    throw new Error(`Unexpected command: ${command.constructor.name}`);
  });
  await createDb(client).tasks.confirmDonationPickup({
    taskId: task.taskId, actor: { actorUserId: "volunteer-1", actorRole: "VOLUNTEER" },
  });
  const items = client.calls.find((command) => command instanceof TransactWriteCommand).input.TransactItems;
  assert.equal(items[0].Update.ExpressionAttributeValues[":expectedStatus"], "IN_PROGRESS");
  assert.equal(items[1].Update.ExpressionAttributeValues[":pickupAssigned"], "PICKED_UP");
  assert.equal(items.some((item) => item.Put?.Item?.eventType === "DONATION_ON_THE_WAY"), false);
});

test("volunteer delivery confirmation moves a picked-up donation to centre confirmation", async () => {
  const task = {
    taskId: "task-1",
    taskType: "DONATION_PICKUP",
    relatedRecordId: "donation-1",
    centreId: "centre-1",
    volunteerUserId: "volunteer-1",
    status: "PICKED_UP",
    statusCreatedAt: "PICKED_UP#2026-12-16T05:00:00.000Z#task-1",
    createdAt: "2026-12-16T05:00:00.000Z",
  };
  const donation = {
    donationId: "donation-1",
    status: "PICKED_UP",
    statusCreatedAt: "PICKED_UP#2026-12-16T05:00:00.000Z#donation-1",
    createdAt: "2026-12-16T05:00:00.000Z",
  };
  const client = createMockClient((command) => {
    if (command instanceof GetCommand) {
      return { Item: command.input.Key.taskId ? task : donation };
    }
    if (command instanceof TransactWriteCommand) return {};
    throw new Error(`Unexpected command: ${command.constructor.name}`);
  });
  const db = createDb(client);

  await db.tasks.markDonationDelivered({
    taskId: task.taskId,
    actor: { actorUserId: "volunteer-1", actorRole: "VOLUNTEER" },
  });

  const items = client.calls.find((command) => command instanceof TransactWriteCommand)
    .input.TransactItems;
  assert.equal(items.length, 2);
  assert.equal(items[0].Update.ExpressionAttributeValues[":awaiting"], "AWAITING_CENTRE_CONFIRMATION");
  assert.equal(items[0].Update.ExpressionAttributeValues[":volunteerUserId"], "volunteer-1");
  assert.match(items[0].Update.UpdateExpression, /#deliveredAt = :updatedAt/);
  assert.equal(items[1].Put.Item.eventType, "DONATION_DELIVERED_TO_CENTRE");
});

test("centre receipt confirmation atomically completes task, receives donation and updates inventory", async () => {
  const task = {
    taskId: "task-1",
    taskType: "DONATION_PICKUP",
    relatedRecordId: "donation-1",
    centreId: "centre-1",
    volunteerUserId: "volunteer-1",
    status: "AWAITING_CENTRE_CONFIRMATION",
    statusCreatedAt: "AWAITING_CENTRE_CONFIRMATION#2026-12-16T05:00:00.000Z#task-1",
    createdAt: "2026-12-16T05:00:00.000Z",
  };
  const donation = {
    donationId: "donation-1",
    itemCategory: "BLANKET",
    quantity: 2,
    preferredCentreId: "centre-1",
    status: "PICKED_UP",
    statusCreatedAt: "PICKED_UP#2026-12-16T05:00:00.000Z#donation-1",
    createdAt: "2026-12-16T05:00:00.000Z",
  };
  const client = createMockClient((command) => {
    if (command instanceof GetCommand) {
      return { Item: command.input.Key.taskId ? task : donation };
    }
    if (command instanceof TransactWriteCommand) return {};
    throw new Error(`Unexpected command: ${command.constructor.name}`);
  });
  const db = createDb(client);

  await db.tasks.confirmDonationReceipt({
    taskId: task.taskId,
    centreId: "centre-1",
    actualReceivedQty: 2,
    actor: { actorUserId: "centre-manager", actorRole: "CENTRE" },
  });

  const items = client.calls.find((command) => command instanceof TransactWriteCommand)
    .input.TransactItems;
  assert.equal(items.length, 7);
  assert.equal(items[0].Update.ExpressionAttributeValues[":completed"], "COMPLETED");
  assert.equal(items[0].Update.ExpressionAttributeValues[":centreUserId"], "centre-manager");
  assert.match(items[0].Update.UpdateExpression, /#receivedAt = :updatedAt/);
  assert.equal(items[1].Update.ExpressionAttributeValues[":received"], "RECEIVED");
  assert.equal(items[1].Update.ExpressionAttributeValues[":actualReceivedQty"], 2);
  assert.equal(items[2].ConditionCheck.TableName, "Centres");
  assert.equal(items[2].ConditionCheck.ExpressionAttributeValues[":centreUserId"], "centre-manager");
  assert.equal(items[3].ConditionCheck.TableName, "Users");
  assert.equal(items[3].ConditionCheck.ExpressionAttributeValues[":centreId"], "centre-1");
  assert.equal(items[4].Update.TableName, "Inventory");
  assert.deepEqual(items[4].Update.Key, { centreId: "centre-1", itemCategory: "BLANKET" });
  assert.equal(items[4].Update.ExpressionAttributeValues[":quantity"], 2);
  assert.equal(items[4].Update.ExpressionAttributeValues[":inventoryScope"], "ALL");
  assert.equal(items[4].Update.ExpressionAttributeValues[":centreCategoryKey"], "centre-1#BLANKET");
});

test("centre receipt initializes missing inventory without weakening atomic authorization checks", async () => {
  const task = {
    taskId: "task-1",
    taskType: "DONATION_PICKUP",
    relatedRecordId: "donation-1",
    centreId: "centre-1",
    volunteerUserId: "volunteer-1",
    status: "AWAITING_CENTRE_CONFIRMATION",
    statusCreatedAt: "AWAITING_CENTRE_CONFIRMATION#2026-12-16T05:00:00.000Z#task-1",
    createdAt: "2026-12-16T05:00:00.000Z",
  };
  const donation = {
    donationId: "donation-1",
    itemCategory: "BLANKET",
    quantity: 2,
    preferredCentreId: "centre-1",
    status: "PICKED_UP",
    statusCreatedAt: "PICKED_UP#2026-12-16T05:00:00.000Z#donation-1",
    createdAt: "2026-12-16T05:00:00.000Z",
  };
  const client = createMockClient((command) => {
    if (command instanceof GetCommand) {
      return { Item: command.input.Key.taskId ? task : donation };
    }
    if (command instanceof TransactWriteCommand) return {};
    throw new Error(`Unexpected command: ${command.constructor.name}`);
  });
  const db = createDb(client);

  await db.tasks.confirmDonationReceipt({
    taskId: task.taskId,
    centreId: "centre-1",
    actualReceivedQty: donation.quantity,
    actor: { actorUserId: "centre-manager", actorRole: "CENTRE" },
  });

  const items = client.calls.find((command) => command instanceof TransactWriteCommand)
    .input.TransactItems;
  const centreCheck = items.find((item) => item.ConditionCheck?.TableName === "Centres").ConditionCheck;
  const userCheck = items.find((item) => item.ConditionCheck?.TableName === "Users").ConditionCheck;
  const inventoryUpdate = items.find((item) => item.Update?.TableName === "Inventory").Update;

  assert.match(centreCheck.ConditionExpression, /#managerUserId = :centreUserId/);
  assert.equal(centreCheck.ExpressionAttributeValues[":centreUserId"], "centre-manager");
  assert.match(userCheck.ConditionExpression, /#centreId = :centreId/);
  assert.equal(userCheck.ExpressionAttributeValues[":centreId"], "centre-1");
  assert.deepEqual(inventoryUpdate.Key, { centreId: "centre-1", itemCategory: "BLANKET" });
  assert.match(inventoryUpdate.UpdateExpression, /if_not_exists\(#availableQty, :zero\)/);
  assert.match(inventoryUpdate.UpdateExpression, /if_not_exists\(#freeQty, :zero\)/);
  assert.match(inventoryUpdate.ConditionExpression, /attribute_not_exists\(#centreId\)/);
  assert.match(inventoryUpdate.ConditionExpression, /attribute_exists\(#availableQty\)/);
  assert.match(inventoryUpdate.ConditionExpression, /attribute_exists\(#reservedQty\)/);
  assert.match(inventoryUpdate.ConditionExpression, /attribute_exists\(#freeQty\)/);
});

test("centre discrepancy remains unresolved and duplicate reports conflict", async () => {
  const task = {
    taskId: "task-1",
    taskType: "DONATION_PICKUP",
    relatedRecordId: "donation-1",
    centreId: "centre-1",
    volunteerUserId: "volunteer-1",
    status: "AWAITING_CENTRE_CONFIRMATION",
    statusCreatedAt: "AWAITING_CENTRE_CONFIRMATION#2026-12-16T05:00:00.000Z#task-1",
    createdAt: "2026-12-16T05:00:00.000Z",
  };
  const donation = {
    donationId: "donation-1",
    quantity: 2,
    preferredCentreId: "centre-1",
    status: "PICKED_UP",
    statusCreatedAt: "PICKED_UP#2026-12-16T05:00:00.000Z#donation-1",
    createdAt: "2026-12-16T05:00:00.000Z",
  };
  let writeCount = 0;
  const client = createMockClient((command) => {
    if (command instanceof GetCommand) {
      return { Item: command.input.Key.taskId ? task : donation };
    }
    if (command instanceof TransactWriteCommand) {
      writeCount += 1;
      if (writeCount > 1) {
        const failure = new Error("Discrepancy already exists");
        failure.name = "TransactionCanceledException";
        failure.CancellationReasons = [{ Code: "ConditionalCheckFailed" }];
        throw failure;
      }
      return {};
    }
    throw new Error(`Unexpected command: ${command.constructor.name}`);
  });
  const db = createDb(client);
  const input = {
    taskId: task.taskId,
    centreId: "centre-1",
    actualReceivedQty: 1,
    description: "One blanket was missing",
    actor: { actorUserId: "centre-manager", actorRole: "CENTRE" },
  };

  await db.tasks.reportDonationDiscrepancy(input);
  const items = client.calls.find((command) => command instanceof TransactWriteCommand)
    .input.TransactItems;
  assert.match(items[0].Update.ConditionExpression, /attribute_not_exists\(#discrepancy\)/);
  assert.equal(items[0].Update.ExpressionAttributeValues[":discrepancy"].status, "OPEN");
  assert.equal(items[0].Update.ExpressionAttributeValues[":discrepancy"].actualReceivedQty, 1);
  assert.equal(items.some((item) => item.Update?.TableName === "Donations"), false);
  await assert.rejects(db.tasks.reportDonationDiscrepancy(input), ConflictError);
});

test("pickup transitions reject another volunteer and centre confirmation rejects wrong centre", async () => {
  const task = {
    taskId: "task-1",
    taskType: "DONATION_PICKUP",
    relatedRecordId: "donation-1",
    centreId: "centre-1",
    volunteerUserId: "volunteer-1",
    status: "CLAIMED",
    statusCreatedAt: "CLAIMED#2026-12-16T05:00:00.000Z#task-1",
    createdAt: "2026-12-16T05:00:00.000Z",
  };
  const client = createMockClient((command) => {
    if (command instanceof GetCommand) return { Item: task };
    throw new Error("Unauthorized and invalid transitions must not write");
  });
  const db = createDb(client);

  await assert.rejects(db.tasks.confirmDonationPickup({
    taskId: task.taskId,
    actor: { actorUserId: "volunteer-2", actorRole: "VOLUNTEER" },
  }), ConflictError);
  await assert.rejects(db.tasks.confirmDonationPickup({
    taskId: task.taskId,
    actor: { actorUserId: "centre-manager", actorRole: "CENTRE" },
  }), ConflictError);
  await assert.rejects(db.tasks.confirmDonationReceipt({
    taskId: task.taskId,
    centreId: "centre-2",
    actor: { actorUserId: "centre-manager", actorRole: "CENTRE" },
  }), NotFoundError);
  // Legacy IN_PROGRESS pickups can be resumed, but only by the assigned volunteer.
  task.status = "IN_PROGRESS";
  await assert.rejects(db.tasks.confirmDonationPickup({
    taskId: task.taskId,
    actor: { actorUserId: "volunteer-2", actorRole: "VOLUNTEER" },
  }), ConflictError);
  task.status = "PICKED_UP";
  await assert.rejects(db.tasks.confirmDonationPickup({
    taskId: task.taskId,
    actor: { actorUserId: "volunteer-1", actorRole: "VOLUNTEER" },
  }), (error) => error instanceof ConflictError && /no longer awaiting pickup/.test(error.message));
  assert.equal(client.calls.filter((command) => command instanceof TransactWriteCommand).length, 0);
});

test("generic task updates cannot bypass pickup, delivery, or centre receipt transactions", async () => {
  const client = createMockClient(() => {
    throw new Error("Coordinated transitions must fail before reading or writing");
  });
  const db = createDb(client);

  await assert.rejects(db.tasks.updateStatus({
    taskId: "task-1",
    expectedStatus: "CLAIMED",
    status: "IN_PROGRESS",
    actor: { actorUserId: "volunteer-1", actorRole: "VOLUNTEER" },
  }), ValidationError);
  await assert.rejects(db.tasks.updateStatus({
    taskId: "task-1",
    expectedStatus: "CLAIMED",
    status: "PICKED_UP",
    actor: { actorUserId: "volunteer-1", actorRole: "VOLUNTEER" },
  }), ValidationError);
  await assert.rejects(db.tasks.updateStatus({
    taskId: "task-1",
    expectedStatus: "PICKED_UP",
    status: "AWAITING_CENTRE_CONFIRMATION",
    actor: { actorUserId: "volunteer-1", actorRole: "VOLUNTEER" },
  }), ValidationError);
  await assert.rejects(db.tasks.updateStatus({
    taskId: "task-1",
    expectedStatus: "AWAITING_CENTRE_CONFIRMATION",
    status: "COMPLETED",
    actor: { actorUserId: "volunteer-1", actorRole: "VOLUNTEER" },
  }), ValidationError);
  assert.equal(client.calls.length, 0);
});

test("audited pickup repair restores CLAIMED only when history proves collection never happened", async () => {
  const fixture = makePickupRepairFixture();

  const result = await fixture.db.tasks.repairInProgressDonationPickupTask(fixture.input);

  assert.deepEqual(result, {
    taskId: "repair-task",
    donationId: "repair-donation",
    previousStatus: "IN_PROGRESS",
    repairedStatus: "CLAIMED",
    volunteerUserId: "volunteer-1",
    auditLogId: "repair-audit-id",
  });
  const transaction = fixture.client.calls.find((command) => command instanceof TransactWriteCommand)
    .input.TransactItems;
  assert.equal(transaction.length, 5);
  const taskUpdate = transaction.find((item) => item.Update?.TableName === "Tasks").Update;
  assert.equal(taskUpdate.ExpressionAttributeValues[":repairedStatus"], "CLAIMED");
  assert.equal(
    taskUpdate.ExpressionAttributeValues[":nextTaskKey"],
    "CLAIMED#2026-12-16T00:00:00.000Z#repair-task"
  );
  assert.match(taskUpdate.ConditionExpression, /#taskSnapshot0 = :taskSnapshot0/);
  assert.match(taskUpdate.ConditionExpression, /#taskSnapshot8 = :taskSnapshot8/);
  const donationCheck = transaction.find((item) => item.ConditionCheck?.TableName === "Donations").ConditionCheck;
  assert.match(donationCheck.ConditionExpression, /#donationSnapshot1 = :donationSnapshot1/);
  assert.equal(donationCheck.ExpressionAttributeValues[":donationSnapshot1"], "PICKUP_ASSIGNED");
  assert.equal(transaction.filter((item) => item.Update?.TableName === "Donations").length, 0);
  const volunteerCheck = transaction.find((item) => (
    item.ConditionCheck?.TableName === "Users"
    && item.ConditionCheck.Key.userId === "volunteer-1"
  )).ConditionCheck;
  assert.equal(volunteerCheck.ExpressionAttributeValues[":volunteer"], "VOLUNTEER");
  const audit = transaction.find((item) => item.Put?.TableName === "ActivityLogs").Put.Item;
  assert.equal(audit.eventType, "TASK_STATUS_RECONCILED");
  assert.equal(audit.actorUserId, "admin-1");
  assert.equal(audit.actorRole, "ADMIN");
  assert.equal(audit.details.approvalReference, "INC-2026-123");
  assert.deepEqual(audit.details.reviewedActivityLogIds, fixture.reviewedActivityLogIds.sort());
});

test("audited pickup repair derives the latest proven pickup, delivery, or receipt state", async () => {
  for (const [stage, expectedStatus] of [
    ["picked-up", "PICKED_UP"],
    ["delivered", "AWAITING_CENTRE_CONFIRMATION"],
    ["received", "COMPLETED"],
  ]) {
    const fixture = makePickupRepairFixture(stage);
    const result = await fixture.db.tasks.repairInProgressDonationPickupTask(fixture.input);
    assert.equal(result.repairedStatus, expectedStatus, `${stage} evidence should repair to ${expectedStatus}`);
    const items = fixture.client.calls.find((command) => command instanceof TransactWriteCommand)
      .input.TransactItems;
    const taskUpdate = items.find((item) => item.Update?.TableName === "Tasks").Update;
    assert.equal(taskUpdate.ExpressionAttributeValues[":repairedStatus"], expectedStatus);
    const audit = items.find((item) => item.Put?.TableName === "ActivityLogs").Put.Item;
    assert.equal(audit.details.repairedStatus, expectedStatus);
  }
});

test("audited pickup repair rejects stale snapshots, identity mismatch, and ambiguous history", async () => {
  const staleSnapshot = makePickupRepairFixture();
  staleSnapshot.task.updatedAt = "2026-12-24T00:00:00.000Z";
  await assert.rejects(
    staleSnapshot.db.tasks.repairInProgressDonationPickupTask(staleSnapshot.input),
    ConflictError
  );
  assert.equal(staleSnapshot.client.calls.some((command) => command instanceof TransactWriteCommand), false);

  const staleTransaction = makePickupRepairFixture("unconfirmed", { failTransaction: true });
  await assert.rejects(
    staleTransaction.db.tasks.repairInProgressDonationPickupTask(staleTransaction.input),
    ConflictError
  );
  assert.equal(staleTransaction.client.calls.filter((command) => command instanceof TransactWriteCommand).length, 1);

  const identityMismatch = makePickupRepairFixture();
  await assert.rejects(
    identityMismatch.db.tasks.repairInProgressDonationPickupTask({
      ...identityMismatch.input,
      verifiedCognitoSub: "different-cognito-sub",
    }),
    ConflictError
  );
  assert.equal(identityMismatch.client.calls.some((command) => command instanceof TransactWriteCommand), false);

  const missingAssignment = makePickupRepairFixture();
  delete missingAssignment.expectedTask.volunteerUserId;
  await assert.rejects(
    missingAssignment.db.tasks.repairInProgressDonationPickupTask(missingAssignment.input),
    ValidationError
  );
  assert.equal(missingAssignment.client.calls.some((command) => command instanceof TransactWriteCommand), false);

  const missingApproval = makePickupRepairFixture();
  missingApproval.input.approval.confirmation = "";
  await assert.rejects(
    missingApproval.db.tasks.repairInProgressDonationPickupTask(missingApproval.input),
    ValidationError
  );
  assert.equal(missingApproval.client.calls.some((command) => command instanceof TransactWriteCommand), false);

  const ambiguousHistory = makePickupRepairFixture("unconfirmed", { ambiguousPickupHistory: true });
  ambiguousHistory.input.reviewedActivityLogIds = [
    ...ambiguousHistory.taskHistory,
    ...ambiguousHistory.donationHistory,
  ].map((event) => event.logId);
  await assert.rejects(
    ambiguousHistory.db.tasks.repairInProgressDonationPickupTask(ambiguousHistory.input),
    ConflictError
  );
  assert.equal(ambiguousHistory.client.calls.some((command) => command instanceof TransactWriteCommand), false);

  const unreviewedEvent = makePickupRepairFixture();
  unreviewedEvent.input.reviewedActivityLogIds.pop();
  await assert.rejects(
    unreviewedEvent.db.tasks.repairInProgressDonationPickupTask(unreviewedEvent.input),
    ConflictError
  );
  assert.equal(unreviewedEvent.client.calls.some((command) => command instanceof TransactWriteCommand), false);
});

test("request approval reserves stock, updates request, creates task and log atomically", async () => {
  const request = {
    requestId: "request-1",
    itemCategory: "BLANKET",
    assignedCentreId: "centre-1",
    requestedQty: 10,
    approvedQty: 2,
    status: "PARTIALLY_APPROVED",
    statusCreatedAt: "PARTIALLY_APPROVED#2026-12-16T05:00:00.000Z#request-1",
    createdAt: "2026-12-16T05:00:00.000Z",
  };
  const client = createMockClient((command, call) => {
    if (command instanceof GetCommand) return { Item: request };
    if (command instanceof TransactWriteCommand) return {};
    throw new Error(`Unexpected command: ${command.constructor.name}`);
  });
  const db = createDb(client);

  await db.requests.approveAndReserve({
    requestId: request.requestId,
    centreId: "centre-1",
    quantityToApprove: 3,
    expectedStatus: "PARTIALLY_APPROVED",
    expectedApprovedQty: 2,
    deliveryTask: { locations: { dropoff: { city: "Bengaluru" } } },
    actor: { actorUserId: "centre-manager", actorRole: "CENTRE" },
  });

  const items = client.calls[1].input.TransactItems;
  assert.equal(items.length, 4);
  assert.match(items[0].Update.ConditionExpression, /#freeQty >= :quantity/);
  assert.match(items[1].Update.ConditionExpression, /#approvedQty = :expectedApprovedQty/);
  assert.equal(items[1].Update.ExpressionAttributeValues[":newApprovedQty"], 5);
  assert.equal(items[1].Update.ExpressionAttributeValues[":statusCreatedAt"], "PARTIALLY_APPROVED#2026-12-16T05:00:00.000Z#request-1");
  assert.equal(items[2].Put.Item.taskType, "DONATION_DELIVERY");
  assert.equal(items[3].Put.Item.eventType, "REQUEST_APPROVED");
});

test("request approval rejects stale expected quantities before transacting", async () => {
  const request = {
    requestId: "request-1",
    itemCategory: "BLANKET",
    assignedCentreId: "centre-1",
    requestedQty: 10,
    approvedQty: 2,
    status: "PARTIALLY_APPROVED",
  };
  const client = createMockClient((command) => {
    if (command instanceof GetCommand) return { Item: request };
    throw new Error("A stale approval must not write");
  });
  const db = createDb(client);

  await assert.rejects(db.requests.approveAndReserve({
    requestId: request.requestId,
    centreId: "centre-1",
    quantityToApprove: 3,
    expectedStatus: "PARTIALLY_APPROVED",
    expectedApprovedQty: 0,
    deliveryTask: { locations: { dropoff: { city: "Bengaluru" } } },
    actor: { actorUserId: "centre-manager", actorRole: "CENTRE" },
  }), ConflictError);
  assert.equal(client.calls.length, 1);
});

test("status updates refresh the donation composite GSI key atomically", async () => {
  const donation = {
    donationId: "donation-1",
    status: "PENDING",
    statusCreatedAt: "PENDING#2026-12-17T05:00:00.000Z#donation-1",
    createdAt: "2026-12-17T05:00:00.000Z",
  };
  const approved = { ...donation, status: "APPROVED" };
  const client = createMockClient((command, call) => {
    if (command instanceof GetCommand) return { Item: call === 1 ? donation : approved };
    if (command instanceof TransactWriteCommand) return {};
    throw new Error(`Unexpected command: ${command.constructor.name}`);
  });
  const db = createDb(client);

  await db.donations.updateStatus({
    donationId: donation.donationId,
    expectedStatus: "PENDING",
    status: "APPROVED",
    actor: { actorUserId: "admin-1", actorRole: "ADMIN" },
  });

  const update = client.calls[1].input.TransactItems[0].Update;
  assert.match(update.UpdateExpression, /#statusCreatedAt = :statusCreatedAt/);
  assert.equal(update.ExpressionAttributeValues[":statusCreatedAt"], "APPROVED#2026-12-17T05:00:00.000Z#donation-1");
  assert.match(update.ConditionExpression, /#status = :expectedStatus/);
});

test("delivery completion atomically spends reserved inventory and updates status index keys", async () => {
  const task = {
    taskId: "delivery-1",
    taskType: "DONATION_DELIVERY",
    relatedRecordId: "request-1",
    centreId: "centre-1",
    volunteerUserId: "volunteer-1",
    quantity: 5,
    status: "IN_PROGRESS",
    statusCreatedAt: "IN_PROGRESS#2026-12-16T05:00:00.000Z#delivery-1",
    createdAt: "2026-12-16T05:00:00.000Z",
  };
  const request = {
    requestId: "request-1",
    itemCategory: "BLANKET",
    assignedCentreId: "centre-1",
    requestedQty: 10,
    approvedQty: 5,
    deliveredQty: 0,
    status: "OUT_FOR_DELIVERY",
    statusCreatedAt: "OUT_FOR_DELIVERY#2026-12-16T05:00:00.000Z#request-1",
    createdAt: "2026-12-16T05:00:00.000Z",
  };
  const client = createMockClient((command, call) => {
    if (command instanceof GetCommand) return { Item: call === 1 || call === 4 ? task : request };
    if (command instanceof TransactWriteCommand) return {};
    throw new Error(`Unexpected command: ${command.constructor.name}`);
  });
  const db = createDb(client);

  await db.requests.completeDeliveryTask({
    taskId: task.taskId,
    actor: { actorUserId: "volunteer-1", actorRole: "VOLUNTEER" },
  });

  const transaction = client.calls[2].input.TransactItems;
  assert.equal(transaction.length, 4);
  assert.match(transaction[1].Update.UpdateExpression, /#availableQty = #availableQty - :quantity/);
  assert.match(transaction[1].Update.UpdateExpression, /#reservedQty = #reservedQty - :quantity/);
  assert.equal(transaction[1].Update.Key.itemCategory, "BLANKET");
  assert.equal(transaction[2].Update.ExpressionAttributeValues[":deliveredQty"], 5);
  assert.equal(transaction[2].Update.ExpressionAttributeValues[":status"], "PARTIALLY_APPROVED");
  assert.equal(
    transaction[2].Update.ExpressionAttributeValues[":statusCreatedAt"],
    "PARTIALLY_APPROVED#2026-12-16T05:00:00.000Z#request-1",
  );
});

test("cancelling an unstarted delivery allocation releases reserved inventory atomically", async () => {
  const task = {
    taskId: "delivery-2",
    taskType: "DONATION_DELIVERY",
    relatedRecordId: "request-2",
    centreId: "centre-1",
    quantity: 4,
    status: "OPEN",
    statusCreatedAt: "OPEN#2026-12-16T05:00:00.000Z#delivery-2",
    createdAt: "2026-12-16T05:00:00.000Z",
  };
  const request = {
    requestId: "request-2",
    itemCategory: "JACKET",
    assignedCentreId: "centre-1",
    requestedQty: 4,
    approvedQty: 4,
    deliveredQty: 0,
    status: "APPROVED",
    statusCreatedAt: "APPROVED#2026-12-16T05:00:00.000Z#request-2",
    createdAt: "2026-12-16T05:00:00.000Z",
  };
  const client = createMockClient((command, call) => {
    if (command instanceof GetCommand) return { Item: call === 1 || call === 4 ? task : request };
    if (command instanceof TransactWriteCommand) return {};
    throw new Error(`Unexpected command: ${command.constructor.name}`);
  });
  const db = createDb(client);

  await db.requests.cancelDeliveryAllocation({
    taskId: task.taskId,
    actor: { actorUserId: "centre-1", actorRole: "CENTRE" },
  });

  const transaction = client.calls[2].input.TransactItems;
  assert.equal(transaction.length, 4);
  assert.match(transaction[1].Update.UpdateExpression, /#reservedQty = #reservedQty - :quantity/);
  assert.match(transaction[1].Update.UpdateExpression, /#freeQty = #freeQty \+ :quantity/);
  assert.equal(transaction[2].Update.ExpressionAttributeValues[":approvedQty"], 0);
  assert.equal(transaction[2].Update.ExpressionAttributeValues[":status"], "UNDER_REVIEW");
});

test("donation quantity, shelter quantity, inventory delta, and task transition are validated before writes", async () => {
  const client = createMockClient(() => {
    throw new Error("Invalid input must not write to DynamoDB");
  });
  const db = createDb(client);

  await assert.rejects(db.donations.createDonation({
    donorUserId: "donor-1",
    itemCategory: "BLANKET",
    quantity: 0,
    condition: "GOOD",
    preferredCentreId: "centre-1",
    pickupAddress: "Bengaluru",
  }, { actorUserId: "donor-1", actorRole: "DONOR" }), ValidationError);

  await assert.rejects(db.requests.createRequest({
    shelterUserId: "shelter-1",
    shelterName: "Warm Home",
    itemCategory: "BLANKET",
    requestedQty: 0,
    deliveryAddress: "Bengaluru",
  }, { actorUserId: "shelter-1", actorRole: "CENTRE" }), ValidationError);

  await assert.rejects(db.inventory.adjustAvailableQuantity({
    centreId: "centre-1",
    itemCategory: "BLANKET",
    delta: 0,
    actor: { actorUserId: "centre-manager", actorRole: "CENTRE" },
  }), ValidationError);

  await assert.rejects(db.tasks.updateStatus({
    taskId: "task-1",
    expectedStatus: "OPEN",
    status: "COMPLETED",
    actor: { actorUserId: "volunteer-1", actorRole: "VOLUNTEER" },
  }), ValidationError);
  assert.equal(client.calls.length, 0);
});

test("donation input uses canonical categories and conditions and requires an active preferred centre", async () => {
  const activeCentre = { centreId: "centre-1", status: "ACTIVE" };
  const client = createMockClient((command) => {
    if (command instanceof GetCommand) return { Item: activeCentre };
    if (command instanceof TransactWriteCommand) return {};
    throw new Error(`Unexpected command: ${command.constructor.name}`);
  });
  const db = createDb(client);

  const donation = await db.donations.createDonation({
    donationId: "donation-1",
    donorUserId: "donor-1",
    itemCategory: "Blankets",
    quantity: 2,
    condition: "Gently used",
    preferredCentreId: "centre-1",
    pickupAddress: "Bengaluru",
  }, { actorUserId: "donor-1", actorRole: "DONOR" });

  assert.equal(donation.itemCategory, "BLANKET");
  assert.equal(donation.condition, "GOOD");
  const transaction = client.calls[1].input.TransactItems;
  assert.equal(transaction.length, 3);
  assert.equal(transaction[0].ConditionCheck.ExpressionAttributeValues[":active"], "ACTIVE");
  assert.equal(transaction[1].Put.Item.itemCategory, "BLANKET");

  const inactiveClient = createMockClient((command) => {
    if (command instanceof GetCommand) return { Item: { centreId: "centre-1", status: "INACTIVE" } };
    throw new Error("Inactive centre must not receive a donation write");
  });
  const inactiveDb = createDb(inactiveClient);
  await assert.rejects(inactiveDb.donations.createDonation({
    donorUserId: "donor-1",
    itemCategory: "BLANKETS",
    quantity: 2,
    condition: "NEW",
    preferredCentreId: "centre-1",
    pickupAddress: "Bengaluru",
  }, { actorUserId: "donor-1", actorRole: "DONOR" }), ValidationError);
  assert.equal(inactiveClient.calls.length, 1);
});

test("centre notification state is stored on the centre with an atomic ADD and validated", async () => {
  const client = createMockClient(() => ({}));
  const db = createDb(client);

  await db.centres.updateNotificationState({ centreId: "centre-1", logIds: ["log-1", "log-1", "log-2"], state: "READ" });
  const update = client.calls[0].input;
  assert.equal(update.TableName, "Centres");
  assert.deepEqual(update.Key, { centreId: "centre-1" });
  assert.equal(update.UpdateExpression, "ADD #ids :ids");
  assert.equal(update.ExpressionAttributeNames["#ids"], "notificationReadIds");
  assert.deepEqual([...update.ExpressionAttributeValues[":ids"]], ["log-1", "log-2"]);

  await db.centres.updateNotificationState({ centreId: "centre-1", logIds: ["log-1"], state: "DISMISSED" });
  assert.equal(client.calls[1].input.ExpressionAttributeNames["#ids"], "notificationDismissedIds");

  await assert.rejects(db.centres.updateNotificationState({ centreId: "centre-1", logIds: [], state: "READ" }), ValidationError);
  await assert.rejects(db.centres.updateNotificationState({ centreId: "centre-1", logIds: ["log-1"], state: "DELETED" }), ValidationError);
  assert.equal(client.calls.length, 2);
});

test("centre needs are created one per goods type in a single transaction", async () => {
  const client = createMockClient(() => ({}));
  const db = createDb(client);
  const needs = await db.centreNeeds.createNeeds({
    centreId: "centre-1",
    items: [
      { itemCategory: "SWEATER", requestedQty: 10, description: "Kids sizes" },
      { itemCategory: "blankets", requestedQty: 5 },
    ],
    actor: { actorUserId: "centre-manager-1", actorRole: "CENTRE" },
  });
  assert.equal(needs.length, 2);
  assert.deepEqual(needs.map((need) => [need.itemCategory, need.requestedQty, need.remainingQty, need.status]), [
    ["SWEATER", 10, 10, "OPEN"],
    ["BLANKET", 5, 5, "OPEN"],
  ]);
  assert.equal(needs[0].description, "Kids sizes");
  const items = client.calls[0].input.TransactItems;
  assert.equal(items[0].ConditionCheck.TableName, "Centres");
  const puts = items.filter((item) => item.Put && item.Put.TableName === "ShelterRequests").map((item) => item.Put.Item);
  assert.equal(puts.length, 2);
  for (const put of puts) {
    assert.equal(put.recordType, "CENTRE_NEED");
    assert.equal(put.status, "NEED_OPEN");
    assert.equal(put.assignedCentreId, "centre-1");
    assert.equal(put.pledgedQty, 0);
    assert.equal("shelterUserId" in put, false);
    assert.match(put.statusCreatedAt, /^NEED_OPEN#/);
  }

  await assert.rejects(db.centreNeeds.createNeeds({
    centreId: "centre-1",
    items: [{ itemCategory: "SWEATER", requestedQty: 1 }, { itemCategory: "SWEATERS", requestedQty: 2 }],
    actor: { actorUserId: "centre-manager-1", actorRole: "CENTRE" },
  }), ValidationError);
  await assert.rejects(db.centreNeeds.createNeeds({
    centreId: "centre-1",
    items: [{ itemCategory: "SWEATER", requestedQty: 0 }],
    actor: { actorUserId: "centre-manager-1", actorRole: "CENTRE" },
  }), ValidationError);
  await assert.rejects(db.centreNeeds.createNeeds({
    centreId: "centre-1",
    items: [],
    actor: { actorUserId: "centre-manager-1", actorRole: "CENTRE" },
  }), ValidationError);
  assert.equal(client.calls.length, 1);
});

test("open centre needs are hydrated from the base table and hide filled, closed and inactive-centre needs", async () => {
  const records = {
    "need-1": { requestId: "need-1", recordType: "CENTRE_NEED", centreId: "centre-1", itemCategory: "SWEATER", requestedQty: 10, pledgedQty: 4, description: "Warm", status: "NEED_OPEN", createdAt: "2026-12-17T01:00:00.000Z", updatedAt: "2026-12-17T01:00:00.000Z" },
    "need-2": { requestId: "need-2", recordType: "CENTRE_NEED", centreId: "centre-1", itemCategory: "BLANKET", requestedQty: 3, pledgedQty: 3, status: "NEED_OPEN", createdAt: "2026-12-17T02:00:00.000Z", updatedAt: "2026-12-17T02:00:00.000Z" },
    "need-3": { requestId: "need-3", recordType: "CENTRE_NEED", centreId: "centre-off", itemCategory: "JACKET", requestedQty: 3, pledgedQty: 0, status: "NEED_OPEN", createdAt: "2026-12-17T03:00:00.000Z", updatedAt: "2026-12-17T03:00:00.000Z" },
    "need-4": { requestId: "need-4", recordType: "CENTRE_NEED", centreId: "centre-1", itemCategory: "JACKET", requestedQty: 3, pledgedQty: 0, status: "NEED_CLOSED", createdAt: "2026-12-17T04:00:00.000Z", updatedAt: "2026-12-17T04:00:00.000Z" },
  };
  const centres = {
    "centre-1": { centreId: "centre-1", name: "North Centre", status: "ACTIVE", address: { line1: "1 North St", city: "Sydney", region: "NSW", postalCode: "2000", country: "AU" } },
    "centre-off": { centreId: "centre-off", name: "Closed Centre", status: "INACTIVE" },
  };
  const client = createMockClient((command) => {
    if (command instanceof QueryCommand) {
      // GSI projection: only keys and a few attributes, never recordType or pledgedQty.
      return { Items: ["need-1", "need-2", "need-3", "need-4"].map((requestId) => ({ requestId, status: "NEED_OPEN" })) };
    }
    if (command instanceof GetCommand) {
      const key = command.input.Key;
      return { Item: key.requestId ? records[key.requestId] : centres[key.centreId] };
    }
    throw new Error("Listing must not write");
  });
  const db = createDb(client);
  const needs = await db.centreNeeds.listOpen();
  assert.deepEqual(needs.map((need) => need.needId), ["need-1"]);
  assert.equal(needs[0].remainingQty, 6);
  assert.equal(needs[0].centreName, "North Centre");
  assert.equal(needs[0].centreAddress.line1, "1 North St");
  assert.equal(needs[0].description, "Warm");
  const query = client.calls.find((command) => command instanceof QueryCommand).input;
  assert.equal(query.IndexName, "status-created-index");
  assert.equal(query.ExpressionAttributeValues[":open"], "NEED_OPEN");
});

test("closing a centre need is limited to the owning centre and is conditional", async () => {
  const record = { requestId: "need-1", recordType: "CENTRE_NEED", centreId: "centre-1", itemCategory: "SWEATER", requestedQty: 10, pledgedQty: 0, status: "NEED_OPEN", createdAt: "2026-12-17T01:00:00.000Z", updatedAt: "2026-12-17T01:00:00.000Z" };
  const client = createMockClient((command) => {
    if (command instanceof GetCommand) return { Item: record };
    return {};
  });
  const db = createDb(client);
  const actor = { actorUserId: "centre-manager-1", actorRole: "CENTRE" };
  await assert.rejects(db.centreNeeds.closeNeed({ needId: "need-1", centreId: "centre-2", actor }), NotFoundError);
  const closed = await db.centreNeeds.closeNeed({ needId: "need-1", centreId: "centre-1", actor });
  assert.equal(closed.status, "CLOSED");
  const update = client.calls.find((command) => command instanceof TransactWriteCommand).input.TransactItems[0].Update;
  assert.match(update.ConditionExpression, /#status = :open/);
  assert.equal(update.ExpressionAttributeValues[":closed"], "NEED_CLOSED");
  assert.match(update.ExpressionAttributeValues[":statusCreatedAt"], /^NEED_CLOSED#/);
});

test("a shelter request record is never treated as a centre need", async () => {
  const client = createMockClient(() => ({ Item: { requestId: "request-1", shelterUserId: "shelter-1", status: "SUBMITTED" } }));
  const db = createDb(client);
  assert.equal(await db.centreNeeds.getNeedRecord("request-1"), null);
  await assert.rejects(
    db.centreNeeds.closeNeed({ needId: "request-1", centreId: "centre-1", actor: { actorUserId: "c", actorRole: "CENTRE" } }),
    NotFoundError,
  );
});

function makeNeedDonationClient(need) {
  return createMockClient((command) => {
    if (command instanceof GetCommand) {
      const key = command.input.Key;
      if (key.centreId) return { Item: { centreId: key.centreId, status: "ACTIVE", name: "North Centre" } };
      if (key.requestId) return { Item: need };
      if (key.donationId) return { Item: undefined };
    }
    return {};
  });
}

test("donating against a centre need reserves the pledge atomically and validates the match", async () => {
  const need = { requestId: "need-1", recordType: "CENTRE_NEED", centreId: "centre-1", itemCategory: "SWEATER", requestedQty: 10, pledgedQty: 4, status: "NEED_OPEN", createdAt: "2026-12-17T01:00:00.000Z" };
  const client = makeNeedDonationClient(need);
  const db = createDb(client);
  const actor = { actorUserId: "donor-1", actorRole: "DONOR" };
  const base = { donorUserId: "donor-1", condition: "GOOD", pickupAddress: "1 Donor Road", centreNeedId: "need-1" };

  const donation = await db.donations.createDonation({ ...base, itemCategory: "SWEATER", quantity: 6, preferredCentreId: "centre-1" }, actor);
  assert.equal(donation.centreNeedId, "need-1");
  const items = client.calls.find((command) => command instanceof TransactWriteCommand).input.TransactItems;
  const pledge = items.find((item) => item.Update && item.Update.TableName === "ShelterRequests").Update;
  assert.equal(pledge.ExpressionAttributeValues[":qty"], 6);
  assert.equal(pledge.ExpressionAttributeValues[":maxPledgedBefore"], 4);
  assert.match(pledge.ConditionExpression, /#status = :open/);

  await assert.rejects(
    db.donations.createDonation({ ...base, itemCategory: "SWEATER", quantity: 7, preferredCentreId: "centre-1" }, actor),
    (error) => error instanceof ConflictError && /only needs 6 more/.test(error.message),
  );
  await assert.rejects(
    db.donations.createDonation({ ...base, itemCategory: "BLANKET", quantity: 1, preferredCentreId: "centre-1" }, actor),
    ValidationError,
  );
  await assert.rejects(
    db.donations.createDonation({ ...base, itemCategory: "SWEATER", quantity: 1, preferredCentreId: "centre-2" }, actor),
    ValidationError,
  );
  need.status = "NEED_CLOSED";
  await assert.rejects(
    db.donations.createDonation({ ...base, itemCategory: "SWEATER", quantity: 1, preferredCentreId: "centre-1" }, actor),
    (error) => error instanceof ConflictError && /closed/.test(error.message),
  );
  assert.equal(client.calls.filter((command) => command instanceof TransactWriteCommand).length, 1);
});

test("a donation without a centre need keeps the original transaction", async () => {
  const client = makeNeedDonationClient(null);
  const db = createDb(client);
  await db.donations.createDonation({
    donorUserId: "donor-1", condition: "GOOD", pickupAddress: "1 Donor Road",
    itemCategory: "SWEATER", quantity: 2, preferredCentreId: "centre-1",
  }, { actorUserId: "donor-1", actorRole: "DONOR" });
  const items = client.calls.find((command) => command instanceof TransactWriteCommand).input.TransactItems;
  assert.equal(items.length, 3);
  assert.equal(items.some((item) => item.Update), false);
});

test("cancelling or rejecting a need-linked donation releases its pledge in the same transaction", async () => {
  const donation = {
    donationId: "donation-1", donorUserId: "donor-1", itemCategory: "SWEATER", quantity: 3,
    preferredCentreId: "centre-1", centreNeedId: "need-1", status: "PENDING",
    statusCreatedAt: "PENDING#2026-12-16T00:00:00.000Z#donation-1", createdAt: "2026-12-16T00:00:00.000Z",
  };
  const need = { requestId: "need-1", recordType: "CENTRE_NEED", centreId: "centre-1", requestedQty: 10, pledgedQty: 5, status: "NEED_OPEN" };
  const client = createMockClient((command) => {
    if (command instanceof GetCommand) {
      return { Item: command.input.Key.donationId ? donation : need };
    }
    return {};
  });
  const db = createDb(client);
  await db.donations.updateStatus({
    donationId: "donation-1", expectedStatus: "PENDING", status: "CANCELLED",
    actor: { actorUserId: "donor-1", actorRole: "DONOR" },
  });
  const items = client.calls.find((command) => command instanceof TransactWriteCommand).input.TransactItems;
  const release = items.find((item) => item.Update && item.Update.TableName === "ShelterRequests").Update;
  assert.equal(release.ExpressionAttributeValues[":qty"], 3);
  assert.match(release.UpdateExpression, /#pledgedQty - :qty/);

  await assert.rejects(db.donations.updateStatus({
    donationId: "donation-1", expectedStatus: "PENDING", status: "APPROVED",
    changes: { preferredCentreId: "centre-2" },
    actor: { actorUserId: "admin-1", actorRole: "ADMIN" },
  }), ValidationError);
});
