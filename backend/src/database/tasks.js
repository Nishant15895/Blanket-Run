"use strict";

const { QueryCommand } = require("@aws-sdk/lib-dynamodb");
const {
  activityPut,
  compositeStatusKey,
  getByKey,
  isoTimestamp,
  makeActivityLog,
  queryPage,
  requireEnum,
  requireNonNegativeInteger,
  requirePositiveInteger,
  requireString,
  sendTransactionOrConflict,
} = require("./shared");
const { ConflictError, NotFoundError, ValidationError } = require("./errors");

const TASK_STATUSES = Object.freeze([
  "OPEN",
  "CLAIMED",
  "IN_PROGRESS",
  "PICKED_UP",
  "AWAITING_CENTRE_CONFIRMATION",
  "COMPLETED",
  "CANCELLED",
]);
const TASK_TRANSITIONS = Object.freeze({
  OPEN: ["CANCELLED"],
  CLAIMED: ["IN_PROGRESS", "PICKED_UP", "CANCELLED"],
  IN_PROGRESS: ["COMPLETED", "CANCELLED"],
  PICKED_UP: ["AWAITING_CENTRE_CONFIRMATION"],
  AWAITING_CENTRE_CONFIRMATION: ["COMPLETED"],
  COMPLETED: [],
  CANCELLED: [],
});

function createTasksRepository(dependencies) {
  const { client, tables, now, id } = dependencies;
  const tableName = tables.tasks;

  async function getTask(taskId) {
    return getByKey(client, tableName, { taskId: requireString(taskId, "taskId") });
  }

  async function getCompleteActivityHistory(targetType, targetId) {
    const items = [];
    let nextKey;
    do {
      const remaining = 100 - items.length;
      if (remaining <= 0) {
        throw new ConflictError("Activity history exceeds the safe repair review limit");
      }
      const result = await client.send(new QueryCommand({
        TableName: tables.activityLogs,
        KeyConditionExpression: "#targetKey = :targetKey",
        ExpressionAttributeNames: { "#targetKey": "targetKey" },
        ExpressionAttributeValues: { ":targetKey": `${targetType}#${targetId}` },
        ConsistentRead: true,
        Limit: remaining,
        ...(nextKey ? { ExclusiveStartKey: nextKey } : {}),
      }));
      items.push(...(result.Items || []));
      nextKey = result.LastEvaluatedKey;
    } while (nextKey);
    return items;
  }

  function snapshotCondition(snapshot, fields, prefix) {
    const names = {};
    const values = {};
    const conditions = fields.map((field, index) => {
      const name = `#${prefix}${index}`;
      names[name] = field;
      if (!Object.prototype.hasOwnProperty.call(snapshot, field)) {
        return `attribute_not_exists(${name})`;
      }
      const value = `:${prefix}${index}`;
      values[value] = snapshot[field];
      return `${name} = ${value}`;
    });
    return {
      ConditionExpression: conditions.join(" AND "),
      ExpressionAttributeNames: names,
      ExpressionAttributeValues: values,
    };
  }

  async function repairInProgressDonationPickupTask({
    taskId,
    expectedTask,
    expectedDonation,
    verifiedCognitoSub,
    reviewedActivityLogIds,
    approval,
    actor,
  }) {
    const idValue = requireString(taskId, "taskId");
    if (!actor || actor.actorRole !== "ADMIN") {
      throw new ValidationError("Only an authenticated administrator can repair a pickup task");
    }
    const actorUserId = requireString(actor.actorUserId, "actor.actorUserId");
    const approvalReference = requireString(approval && approval.reference, "approval.reference", {
      maxLength: 160,
    });
    if (
      !approval
      || approval.confirmation !== `REPAIR ${idValue}`
      || approval.taskId !== idValue
      || approval.approvedByUserId !== actorUserId
      || approval.taskType !== "DONATION_PICKUP"
      || approval.taskStatus !== "IN_PROGRESS"
    ) {
      throw new ValidationError("Explicit administrator approval for this exact task is required");
    }
    if (!expectedTask || !expectedDonation || !Array.isArray(reviewedActivityLogIds)) {
      throw new ValidationError("Verified task, donation, and reviewed activity snapshots are required");
    }

    const expectedVolunteerUserId = requireString(expectedTask.volunteerUserId, "expectedTask.volunteerUserId");
    if (requireString(verifiedCognitoSub, "verifiedCognitoSub") !== expectedVolunteerUserId) {
      throw new ConflictError("Verified Cognito identity does not match the assigned database user");
    }
    for (const [field, value] of [
      ["taskId", idValue],
      ["taskType", "DONATION_PICKUP"],
      ["status", "IN_PROGRESS"],
    ]) {
      if (expectedTask[field] !== value) {
        throw new ConflictError(`Expected task snapshot has an unexpected ${field}`);
      }
    }
    for (const field of ["statusCreatedAt", "createdAt", "updatedAt", "relatedRecordId", "centreId"]) {
      requireString(expectedTask[field], `expectedTask.${field}`);
    }
    for (const field of ["donationId", "status", "statusCreatedAt", "createdAt", "updatedAt", "preferredCentreId"]) {
      requireString(expectedDonation[field], `expectedDonation.${field}`);
    }
    if (
      !Number.isFinite(Date.parse(expectedTask.createdAt))
      || !Number.isFinite(Date.parse(expectedTask.updatedAt))
      || expectedTask.statusCreatedAt !== compositeStatusKey("IN_PROGRESS", expectedTask.createdAt, idValue)
      || !Number.isFinite(Date.parse(expectedDonation.createdAt))
      || !Number.isFinite(Date.parse(expectedDonation.updatedAt))
      || expectedDonation.statusCreatedAt !== compositeStatusKey(
        expectedDonation.status,
        expectedDonation.createdAt,
        expectedDonation.donationId
      )
    ) {
      throw new ConflictError("Task or donation status key does not match its stored status and creation time");
    }
    if (!["PICKUP_ASSIGNED", "PICKED_UP", "RECEIVED"].includes(expectedDonation.status)) {
      throw new ConflictError("Donation status is not a reconcilable pickup status");
    }
    if (
      expectedDonation.donationId !== expectedTask.relatedRecordId
      || expectedDonation.preferredCentreId !== expectedTask.centreId
      || (
        expectedDonation.pickupTaskId !== undefined
        && expectedDonation.pickupTaskId !== expectedTask.taskId
      )
    ) {
      throw new ConflictError("Task and donation snapshots do not identify the same centre pickup");
    }
    if (
      approval.taskStatusCreatedAt !== expectedTask.statusCreatedAt
      || approval.taskUpdatedAt !== expectedTask.updatedAt
      || approval.volunteerUserId !== expectedVolunteerUserId
      || approval.verifiedCognitoSub !== verifiedCognitoSub
      || approval.donationId !== expectedDonation.donationId
      || approval.centreId !== expectedTask.centreId
      || approval.donationStatus !== expectedDonation.status
      || approval.donationStatusCreatedAt !== expectedDonation.statusCreatedAt
      || approval.donationUpdatedAt !== expectedDonation.updatedAt
    ) {
      throw new ValidationError("Administrator approval must match the reviewed task and donation snapshots");
    }

    const [task, donation, volunteer, administrator] = await Promise.all([
      getTask(idValue),
      getByKey(client, tables.donations, { donationId: expectedDonation.donationId }),
      getByKey(client, tables.users, { userId: expectedVolunteerUserId }),
      getByKey(client, tables.users, { userId: actorUserId }),
    ]);
    if (!task || !donation) throw new NotFoundError("Pickup task or related donation not found");
    if (!volunteer || volunteer.userId !== expectedVolunteerUserId) {
      throw new ConflictError("Assigned volunteer database user could not be verified");
    }
    if (volunteer.accountStatus !== "ACTIVE" || volunteer.approvedRole !== "VOLUNTEER") {
      throw new ConflictError("Assigned volunteer is not an active approved volunteer");
    }
    if (!administrator || administrator.accountStatus !== "ACTIVE" || administrator.approvedRole !== "ADMIN") {
      throw new ConflictError("Repairing administrator is not an active approved administrator");
    }

    const taskSnapshotFields = [
      "taskId",
      "taskType",
      "relatedRecordId",
      "centreId",
      "status",
      "statusCreatedAt",
      "createdAt",
      "updatedAt",
      "volunteerUserId",
      "pickedUpAt",
      "pickedUpByUserId",
      "deliveredAt",
      "deliveredByUserId",
      "receivedAt",
      "receivedByUserId",
      "completedAt",
    ];
    const donationSnapshotFields = [
      "donationId",
      "status",
      "statusCreatedAt",
      "createdAt",
      "updatedAt",
      "preferredCentreId",
      "pickupTaskId",
      "actualReceivedQty",
    ];
    for (const [record, snapshot, fields, label] of [
      [task, expectedTask, taskSnapshotFields, "task"],
      [donation, expectedDonation, donationSnapshotFields, "donation"],
    ]) {
      for (const field of fields) {
        const expectedHasField = Object.prototype.hasOwnProperty.call(snapshot, field);
        const actualHasField = Object.prototype.hasOwnProperty.call(record, field);
        if (
          expectedHasField !== actualHasField
          || (expectedHasField && snapshot[field] !== record[field])
        ) {
          throw new ConflictError(`The ${label} changed after its repair snapshot was reviewed`);
        }
      }
    }
    if (task.status !== "IN_PROGRESS" || task.taskType !== "DONATION_PICKUP") {
      throw new ConflictError("Only an inconsistent IN_PROGRESS donation pickup can be repaired");
    }
    if (task.discrepancy !== undefined) {
      throw new ConflictError("Pickup with a receipt discrepancy requires manual reconciliation");
    }

    const [taskHistory, donationHistory] = await Promise.all([
      getCompleteActivityHistory("TASK", task.taskId),
      getCompleteActivityHistory("DONATION", donation.donationId),
    ]);
    const history = [...taskHistory, ...donationHistory];
    if (
      history.some((event) => (
        typeof event.logId !== "string"
        || !event.logId
        || !["TASK", "DONATION"].includes(event.targetType)
        || event.targetId !== (event.targetType === "TASK" ? task.taskId : donation.donationId)
      ))
    ) {
      throw new ConflictError("Pickup activity history contains incomplete or mismatched records");
    }
    const actualLogIds = history.map((event) => event.logId).sort();
    const reviewedLogIds = reviewedActivityLogIds
      .map((logId) => requireString(logId, "reviewedActivityLogIds[]"))
      .sort();
    if (
      new Set(reviewedLogIds).size !== reviewedLogIds.length
      || actualLogIds.length !== reviewedLogIds.length
      || actualLogIds.some((logId, index) => logId !== reviewedLogIds[index])
    ) {
      throw new ConflictError("Activity history changed or was not completely reviewed");
    }

    const taskEvents = taskHistory.map((event) => event.eventType);
    const donationEvents = donationHistory.map((event) => event.eventType);
    const allowedTaskEvents = new Set([
      "TASK_CREATED",
      "TASK_CLAIMED",
      "TASK_IN_PROGRESS",
      "TASK_PICKED_UP",
      "DONATION_DELIVERED_TO_CENTRE",
      "CENTRE_RECEIPT_CONFIRMED",
    ]);
    const allowedDonationEvents = new Set([
      "DONATION_CREATED",
      "DONATION_APPROVED",
      "DONATION_PICKUP_ASSIGNED",
      "DONATION_PICKED_UP",
      "DONATION_RECEIVED",
    ]);
    if (
      taskEvents.some((eventType) => !allowedTaskEvents.has(eventType))
      || donationEvents.some((eventType) => !allowedDonationEvents.has(eventType))
    ) {
      throw new ConflictError("Pickup history contains an event that requires manual reconciliation");
    }
    const matches = (events, eventType) => events.filter((event) => event.eventType === eventType);
    const exactlyOne = (events, eventType) => {
      const found = matches(events, eventType);
      if (found.length !== 1) {
        throw new ConflictError(`Pickup history must contain exactly one ${eventType} event`);
      }
      return found[0];
    };
    const zeroOrOne = (events, eventType) => {
      const found = matches(events, eventType);
      if (found.length > 1) throw new ConflictError(`Pickup history contains duplicate ${eventType} events`);
      return found[0] || null;
    };
    const timestamp = (event, label) => {
      if (!event || typeof event.createdAt !== "string" || !Number.isFinite(Date.parse(event.createdAt))) {
        throw new ConflictError(`${label} activity timestamp is missing or invalid`);
      }
      return Date.parse(event.createdAt);
    };
    const assertDetails = (event, details, label) => {
      if (!event.details || Object.entries(details).some(([key, value]) => event.details[key] !== value)) {
        throw new ConflictError(`${label} activity details do not match the task and donation`);
      }
    };
    const assertActor = (event, userId, role, label) => {
      if (!event || event.actorUserId !== userId || event.actorRole !== role) {
        throw new ConflictError(`${label} activity actor does not match the verified assignment`);
      }
    };
    const taskCreated = exactlyOne(taskHistory, "TASK_CREATED");
    const taskClaimed = exactlyOne(taskHistory, "TASK_CLAIMED");
    const pickupAssigned = exactlyOne(donationHistory, "DONATION_PICKUP_ASSIGNED");
    const taskInProgress = zeroOrOne(taskHistory, "TASK_IN_PROGRESS");
    assertDetails(taskCreated, { donationId: donation.donationId, centreId: task.centreId }, "Task creation");
    assertDetails(pickupAssigned, { taskId: task.taskId, centreId: task.centreId }, "Pickup assignment");
    assertActor(taskClaimed, expectedVolunteerUserId, "VOLUNTEER", "Claim");
    if (taskInProgress) assertActor(taskInProgress, expectedVolunteerUserId, "VOLUNTEER", "In-progress transition");
    if (
      timestamp(taskCreated, "Task creation") > timestamp(taskClaimed, "Claim")
      || timestamp(pickupAssigned, "Pickup assignment") > timestamp(taskClaimed, "Claim")
      || (taskInProgress && timestamp(taskClaimed, "Claim") > timestamp(taskInProgress, "In-progress transition"))
    ) {
      throw new ConflictError("Pickup claim activity predates task assignment");
    }

    const taskPickedUp = zeroOrOne(taskHistory, "TASK_PICKED_UP");
    const donationPickedUp = zeroOrOne(donationHistory, "DONATION_PICKED_UP");
    const taskDelivered = zeroOrOne(taskHistory, "DONATION_DELIVERED_TO_CENTRE");
    const taskReceived = zeroOrOne(taskHistory, "CENTRE_RECEIPT_CONFIRMED");
    const donationReceived = zeroOrOne(donationHistory, "DONATION_RECEIVED");
    let repairedStatus;

    if (!taskPickedUp && !donationPickedUp) {
      if (
        taskDelivered
        || taskReceived
        || donationReceived
        || donation.status !== "PICKUP_ASSIGNED"
        || task.pickedUpAt !== undefined
        || task.pickedUpByUserId !== undefined
        || task.deliveredAt !== undefined
        || task.deliveredByUserId !== undefined
        || task.receivedAt !== undefined
        || task.receivedByUserId !== undefined
        || task.completedAt !== undefined
      ) {
        throw new ConflictError("Pickup records contain evidence that cannot prove pickup was never confirmed");
      }
      repairedStatus = "CLAIMED";
    } else {
      if (!taskPickedUp || !donationPickedUp) {
        throw new ConflictError("Task and donation pickup activity is incomplete or contradictory");
      }
      assertActor(taskPickedUp, expectedVolunteerUserId, "VOLUNTEER", "Pickup");
      assertActor(donationPickedUp, expectedVolunteerUserId, "VOLUNTEER", "Donation pickup");
      assertDetails(donationPickedUp, { taskId: task.taskId }, "Donation pickup");
      if (
        task.pickedUpByUserId !== expectedVolunteerUserId
        || task.pickedUpAt !== taskPickedUp.createdAt
        || task.pickedUpAt !== donationPickedUp.createdAt
        || timestamp(taskClaimed, "Claim") > timestamp(taskPickedUp, "Pickup")
      ) {
        throw new ConflictError("Pickup timestamps or actor IDs conflict with the task history");
      }

      if (taskDelivered) {
        assertActor(taskDelivered, expectedVolunteerUserId, "VOLUNTEER", "Delivery");
        assertDetails(taskDelivered, { donationId: donation.donationId, centreId: task.centreId }, "Delivery");
        if (
          task.deliveredByUserId !== expectedVolunteerUserId
          || task.deliveredAt !== taskDelivered.createdAt
          || timestamp(taskPickedUp, "Pickup") > timestamp(taskDelivered, "Delivery")
        ) {
          throw new ConflictError("Delivery timestamps or actor IDs conflict with the task history");
        }
      } else if (task.deliveredAt !== undefined || task.deliveredByUserId !== undefined) {
        throw new ConflictError("Delivery timestamps exist without a matching delivery event");
      }

      if (taskReceived || donationReceived) {
        if (!taskReceived || !donationReceived || !taskDelivered) {
          throw new ConflictError("Centre receipt history is incomplete or contradictory");
        }
        assertActor(taskReceived, task.receivedByUserId, "CENTRE", "Centre receipt");
        assertActor(donationReceived, task.receivedByUserId, "CENTRE", "Donation receipt");
        assertDetails(taskReceived, { donationId: donation.donationId, centreId: task.centreId }, "Centre receipt");
        assertDetails(donationReceived, {
          taskId: task.taskId,
          centreId: task.centreId,
          actualReceivedQty: donation.actualReceivedQty,
        }, "Donation receipt");
        if (
          donation.status !== "RECEIVED"
          || !task.receivedByUserId
          || task.receivedAt !== taskReceived.createdAt
          || task.completedAt !== task.receivedAt
          || taskReceived.createdAt !== donationReceived.createdAt
          || !Number.isSafeInteger(donation.quantity)
          || donation.actualReceivedQty !== donation.quantity
          || timestamp(taskDelivered, "Delivery") > timestamp(taskReceived, "Receipt")
        ) {
          throw new ConflictError("Centre receipt records conflict with the activity history");
        }
        repairedStatus = "COMPLETED";
      } else if (taskDelivered) {
        if (
          donation.status !== "PICKED_UP"
          || task.receivedAt !== undefined
          || task.receivedByUserId !== undefined
          || task.completedAt !== undefined
        ) {
          throw new ConflictError("Delivered pickup is not consistently awaiting centre confirmation");
        }
        repairedStatus = "AWAITING_CENTRE_CONFIRMATION";
      } else {
        if (
          donation.status !== "PICKED_UP"
          || task.receivedAt !== undefined
          || task.receivedByUserId !== undefined
          || task.completedAt !== undefined
        ) {
          throw new ConflictError("Confirmed pickup records do not match the donation status");
        }
        repairedStatus = "PICKED_UP";
      }
    }

    const updatedAt = isoTimestamp(now);
    const repairActivity = makeActivityLog({
      ...actor,
      eventType: "TASK_STATUS_RECONCILED",
      targetType: "TASK",
      targetId: task.taskId,
      summary: "Administrator reconciled an inconsistent donation pickup task status",
      details: {
        donationId: donation.donationId,
        previousStatus: task.status,
        repairedStatus,
        volunteerUserId: expectedVolunteerUserId,
        verifiedCognitoSub,
        approvalReference,
        reviewedActivityLogIds: actualLogIds,
      },
    }, dependencies);
    const taskSnapshot = snapshotCondition(expectedTask, taskSnapshotFields, "taskSnapshot");
    const donationSnapshot = snapshotCondition(expectedDonation, donationSnapshotFields, "donationSnapshot");
    const transaction = [
      {
        Update: {
          TableName: tableName,
          Key: { taskId: task.taskId },
          UpdateExpression: "SET #status = :repairedStatus, #statusCreatedAt = :nextTaskKey, #updatedAt = :updatedAt",
          ConditionExpression: `${taskSnapshot.ConditionExpression} AND attribute_not_exists(#taskDiscrepancy)`,
          ExpressionAttributeNames: {
            ...taskSnapshot.ExpressionAttributeNames,
            "#taskDiscrepancy": "discrepancy",
          },
          ExpressionAttributeValues: {
            ...taskSnapshot.ExpressionAttributeValues,
            ":repairedStatus": repairedStatus,
            ":nextTaskKey": compositeStatusKey(repairedStatus, task.createdAt, task.taskId),
            ":updatedAt": updatedAt,
          },
        },
      },
      {
        ConditionCheck: {
          TableName: tables.donations,
          Key: { donationId: donation.donationId },
          ConditionExpression: donationSnapshot.ConditionExpression,
          ExpressionAttributeNames: donationSnapshot.ExpressionAttributeNames,
          ExpressionAttributeValues: donationSnapshot.ExpressionAttributeValues,
        },
      },
      {
        ConditionCheck: {
          TableName: tables.users,
          Key: { userId: expectedVolunteerUserId },
          ConditionExpression: "#accountStatus = :active AND #approvedRole = :volunteer",
          ExpressionAttributeNames: { "#accountStatus": "accountStatus", "#approvedRole": "approvedRole" },
          ExpressionAttributeValues: { ":active": "ACTIVE", ":volunteer": "VOLUNTEER" },
        },
      },
      {
        ConditionCheck: {
          TableName: tables.users,
          Key: { userId: actorUserId },
          ConditionExpression: "#accountStatus = :active AND #approvedRole = :admin",
          ExpressionAttributeNames: { "#accountStatus": "accountStatus", "#approvedRole": "approvedRole" },
          ExpressionAttributeValues: { ":active": "ACTIVE", ":admin": "ADMIN" },
        },
      },
      activityPut(tables.activityLogs, repairActivity),
    ];
    await sendTransactionOrConflict(
      client,
      transaction,
      "Pickup task, donation, identity, or approval changed before repair"
    );
    return {
      taskId: task.taskId,
      donationId: donation.donationId,
      previousStatus: task.status,
      repairedStatus,
      volunteerUserId: task.volunteerUserId,
      auditLogId: repairActivity.logId,
    };
  }

  async function createTask(input, actor) {
    const taskId = requireString(input.taskId || id(), "taskId");
    const taskType = requireEnum(input.taskType, "taskType", ["DONATION_PICKUP", "DONATION_DELIVERY"]);
    const relatedRecordId = requireString(input.relatedRecordId, "relatedRecordId");
    const centreId = requireString(input.centreId, "centreId");
    if (!input.locations || typeof input.locations !== "object" || Array.isArray(input.locations)) {
      throw new ValidationError("locations must be a structured object");
    }

    const createdAt = isoTimestamp(now);
    const task = {
      taskId,
      taskType,
      relatedRecordId,
      centreId,
      status: "OPEN",
      statusCreatedAt: compositeStatusKey("OPEN", createdAt, taskId),
      locations: input.locations,
      createdAt,
      updatedAt: createdAt,
    };
    if (input.quantity !== undefined) task.quantity = requirePositiveInteger(input.quantity, "quantity");

    const activity = makeActivityLog({
      ...actor,
      eventType: "TASK_CREATED",
      targetType: "TASK",
      targetId: taskId,
      summary: "Volunteer task created",
      details: { taskType, relatedRecordId, centreId },
    }, dependencies);
    await sendTransactionOrConflict(client, [
      {
        Put: {
          TableName: tableName,
          Item: task,
          ConditionExpression: "attribute_not_exists(#taskId)",
          ExpressionAttributeNames: { "#taskId": "taskId" },
        },
      },
      activityPut(tables.activityLogs, activity),
    ], "Task already exists");
    return task;
  }

  async function listByStatus({ status, limit, nextKey }) {
    requireEnum(status, "status", TASK_STATUSES);
    return queryPage(client, {
      TableName: tableName,
      IndexName: "status-created-index",
      KeyConditionExpression: "#status = :status",
      ExpressionAttributeNames: { "#status": "status" },
      ExpressionAttributeValues: { ":status": status },
      ScanIndexForward: false,
    }, { limit, nextKey });
  }

  async function hydrateTaskPage(page) {
    const items = await Promise.all(page.items.map((item) => getTask(item.taskId)));
    return { ...page, items: items.filter(Boolean) };
  }

  async function listDetailedByStatus({ status, limit, nextKey, taskType }) {
    const page = await listByStatus({ status, limit, nextKey });
    const hydrated = await hydrateTaskPage(page);
    const items = hydrated.items.filter((task) => task.status === status);
    if (!taskType) return { ...hydrated, items };
    requireEnum(taskType, "taskType", ["DONATION_PICKUP", "DONATION_DELIVERY"]);
    return {
      ...hydrated,
      items: items.filter((task) => task.taskType === taskType),
    };
  }

  async function listByVolunteer({ volunteerUserId, status, limit, nextKey }) {
    const assignedVolunteerId = requireString(volunteerUserId, "volunteerUserId");
    const params = {
      TableName: tableName,
      IndexName: "volunteer-status-created-index",
      KeyConditionExpression: "#volunteerUserId = :volunteerUserId",
      ExpressionAttributeNames: { "#volunteerUserId": "volunteerUserId" },
      ExpressionAttributeValues: { ":volunteerUserId": assignedVolunteerId },
      ScanIndexForward: false,
    };
    if (status !== undefined) {
      requireEnum(status, "status", TASK_STATUSES);
      params.KeyConditionExpression += " AND begins_with(#statusCreatedAt, :statusPrefix)";
      params.ExpressionAttributeNames["#statusCreatedAt"] = "statusCreatedAt";
      params.ExpressionAttributeValues[":statusPrefix"] = `${status}#`;
    }
    const hydrated = await hydrateTaskPage(await queryPage(client, params, { limit, nextKey }));
    return {
      ...hydrated,
      items: hydrated.items.filter((task) => (
        task.volunteerUserId === assignedVolunteerId
        && (status === undefined || task.status === status)
      )),
    };
  }

  async function listByCentreStatus({ centreId, status, limit, nextKey, taskType }) {
    requireEnum(status, "status", TASK_STATUSES);
    const assignedCentreId = requireString(centreId, "centreId");
    const params = {
      TableName: tableName,
      IndexName: "centre-status-created-index",
      KeyConditionExpression: "#centreId = :centreId AND begins_with(#statusCreatedAt, :statusPrefix)",
      ExpressionAttributeNames: { "#centreId": "centreId", "#statusCreatedAt": "statusCreatedAt" },
      ExpressionAttributeValues: {
        ":centreId": assignedCentreId,
        ":statusPrefix": `${status}#`,
      },
      ScanIndexForward: false,
    };
    if (taskType !== undefined) {
      requireEnum(taskType, "taskType", ["DONATION_PICKUP", "DONATION_DELIVERY"]);
      params.FilterExpression = "#taskType = :taskType";
      params.ExpressionAttributeNames["#taskType"] = "taskType";
      params.ExpressionAttributeValues[":taskType"] = taskType;
    }
    const hydrated = await hydrateTaskPage(await queryPage(client, params, { limit, nextKey }));
    return {
      ...hydrated,
      items: hydrated.items.filter((task) => (
        task.centreId === assignedCentreId
        && task.status === status
        && (taskType === undefined || task.taskType === taskType)
      )),
    };
  }

  async function findDonationPickupTask({ centreId, donationId, statuses }) {
    const keyCentreId = requireString(centreId, "centreId");
    const relatedRecordId = requireString(donationId, "donationId");
    for (const status of statuses) {
      requireEnum(status, "status", TASK_STATUSES);
      let nextKey;
      do {
        const page = await queryPage(client, {
          TableName: tableName,
          IndexName: "centre-status-created-index",
          KeyConditionExpression: "#centreId = :centreId AND begins_with(#statusCreatedAt, :statusPrefix)",
          FilterExpression: "#taskType = :taskType AND #relatedRecordId = :relatedRecordId",
          ExpressionAttributeNames: {
            "#centreId": "centreId",
            "#statusCreatedAt": "statusCreatedAt",
            "#taskType": "taskType",
            "#relatedRecordId": "relatedRecordId",
          },
          ExpressionAttributeValues: {
            ":centreId": keyCentreId,
            ":statusPrefix": `${status}#`,
            ":taskType": "DONATION_PICKUP",
            ":relatedRecordId": relatedRecordId,
          },
          ScanIndexForward: false,
        }, { limit: 100, nextKey });
        if (page.items.length > 0) return getTask(page.items[0].taskId);
        nextKey = page.nextKey;
      } while (nextKey);
    }
    return null;
  }

  async function claimTask({ taskId, actor }) {
    const idValue = requireString(taskId, "taskId");
    if (!actor || actor.actorRole !== "VOLUNTEER") {
      throw new ValidationError("Only an authenticated volunteer can claim a task");
    }
    const volunteerId = requireString(actor.actorUserId, "actor.actorUserId");
    const current = await getTask(idValue);
    if (!current) throw new NotFoundError("Task not found");
    if (current.status !== "OPEN") throw new ConflictError("Task is no longer available");

    const updatedAt = isoTimestamp(now);
    const activity = makeActivityLog({
      ...actor,
      eventType: "TASK_CLAIMED",
      targetType: "TASK",
      targetId: current.taskId,
      summary: "Volunteer claimed a task",
      details: { centreId: current.centreId, taskType: current.taskType },
    }, dependencies);

    await sendTransactionOrConflict(client, [
      {
        Update: {
          TableName: tableName,
          Key: { taskId: current.taskId },
          UpdateExpression: "SET #status = :claimed, #volunteerUserId = :volunteerUserId, #updatedAt = :updatedAt, #statusCreatedAt = :statusCreatedAt",
          ConditionExpression: "#status = :open AND attribute_not_exists(#volunteerUserId) AND #statusCreatedAt = :expectedStatusCreatedAt",
          ExpressionAttributeNames: {
            "#status": "status",
            "#volunteerUserId": "volunteerUserId",
            "#updatedAt": "updatedAt",
            "#statusCreatedAt": "statusCreatedAt",
          },
          ExpressionAttributeValues: {
            ":claimed": "CLAIMED",
            ":open": "OPEN",
            ":volunteerUserId": volunteerId,
            ":updatedAt": updatedAt,
            ":statusCreatedAt": compositeStatusKey("CLAIMED", current.createdAt, current.taskId),
            ":expectedStatusCreatedAt": current.statusCreatedAt,
          },
        },
      },
      activityPut(tables.activityLogs, activity),
    ], "Task was claimed by another volunteer");

    return getTask(current.taskId);
  }

  function requireAssignedVolunteer(task, actor, status) {
    if (!actor || actor.actorRole !== "VOLUNTEER" || actor.actorUserId !== task.volunteerUserId) {
      throw new ConflictError("Only the assigned volunteer can update this pickup task at its current status");
    }
    if (task.status !== status) {
      throw new ConflictError(`Pickup task must be ${status} before this action`);
    }
  }

  async function confirmDonationPickup({ taskId, actor }) {
    const currentTask = await getTask(taskId);
    if (!currentTask) throw new NotFoundError("Task not found");
    if (currentTask.taskType !== "DONATION_PICKUP") {
      throw new ValidationError("This pickup confirmation only supports donation pickup tasks");
    }
    if (!["CLAIMED", "IN_PROGRESS"].includes(currentTask.status)) {
      throw new ConflictError("Pickup task is no longer awaiting pickup confirmation");
    }
    requireAssignedVolunteer(currentTask, actor, currentTask.status);

    const donation = await getByKey(client, tables.donations, { donationId: currentTask.relatedRecordId });
    if (!donation) throw new NotFoundError("Related donation not found");
    if (!["PICKUP_ASSIGNED", "PICKED_UP"].includes(donation.status)) {
      throw new ConflictError("Donation is no longer assigned for pickup");
    }

    const updatedAt = isoTimestamp(now);
    const taskActivity = makeActivityLog({
      ...actor,
      eventType: "TASK_PICKED_UP",
      targetType: "TASK",
      targetId: currentTask.taskId,
      summary: "Volunteer confirmed donation pickup",
      details: { donationId: donation.donationId },
    }, dependencies);
    const donationActivity = makeActivityLog({
      ...actor,
      eventType: "DONATION_PICKED_UP",
      targetType: "DONATION",
      targetId: donation.donationId,
      summary: "Donation picked up by volunteer",
      details: { taskId: currentTask.taskId },
    }, dependencies);
    const centreNotification = makeActivityLog({
      ...actor,
      eventType: "DONATION_ON_THE_WAY",
      targetType: "CENTRE_NOTIFICATION",
      targetId: currentTask.centreId,
      summary: "A volunteer picked up a donation and is bringing it to your centre",
      details: {
        taskId: currentTask.taskId,
        donationId: donation.donationId,
        volunteerUserId: actor.actorUserId,
      },
    }, dependencies);

    await sendTransactionOrConflict(client, [
      {
        Update: {
          TableName: tableName,
          Key: { taskId: currentTask.taskId },
          UpdateExpression: `SET #status = :pickedUp, #statusCreatedAt = :taskStatusCreatedAt, #pickedUpAt = ${currentTask.pickedUpAt ? "if_not_exists(#pickedUpAt, :updatedAt)" : ":updatedAt"}, #pickedUpByUserId = :volunteerUserId, #updatedAt = :updatedAt`,
          ConditionExpression: "#status = :expectedStatus AND #taskType = :donationPickup AND #volunteerUserId = :volunteerUserId AND #statusCreatedAt = :expectedTaskStatusCreatedAt",
          ExpressionAttributeNames: {
            "#status": "status",
            "#taskType": "taskType",
            "#statusCreatedAt": "statusCreatedAt",
            "#pickedUpAt": "pickedUpAt",
            "#pickedUpByUserId": "pickedUpByUserId",
            "#updatedAt": "updatedAt",
            "#volunteerUserId": "volunteerUserId",
          },
          ExpressionAttributeValues: {
            ":pickedUp": "PICKED_UP",
            ":expectedStatus": currentTask.status,
            ":donationPickup": "DONATION_PICKUP",
            ":volunteerUserId": actor.actorUserId,
            ":taskStatusCreatedAt": compositeStatusKey("PICKED_UP", currentTask.createdAt, currentTask.taskId),
            ":expectedTaskStatusCreatedAt": currentTask.statusCreatedAt,
            ":updatedAt": updatedAt,
          },
        },
      },
      {
        Update: {
          TableName: tables.donations,
          Key: { donationId: donation.donationId },
          UpdateExpression: "SET #status = :pickedUp, #statusCreatedAt = :donationStatusCreatedAt, #updatedAt = :updatedAt",
          ConditionExpression: "#status = :pickupAssigned AND #statusCreatedAt = :expectedDonationStatusCreatedAt",
          ExpressionAttributeNames: {
            "#status": "status",
            "#statusCreatedAt": "statusCreatedAt",
            "#updatedAt": "updatedAt",
          },
          ExpressionAttributeValues: {
            ":pickedUp": "PICKED_UP",
            ":pickupAssigned": donation.status,
            ":donationStatusCreatedAt": compositeStatusKey("PICKED_UP", donation.createdAt, donation.donationId),
            ":expectedDonationStatusCreatedAt": donation.statusCreatedAt,
            ":updatedAt": updatedAt,
          },
        },
      },
      activityPut(tables.activityLogs, taskActivity),
      ...(donation.status === "PICKUP_ASSIGNED" ? [
        activityPut(tables.activityLogs, donationActivity),
        activityPut(tables.activityLogs, centreNotification),
      ] : []),
    ], "Task or donation changed before pickup confirmation");

    return {
      task: await getTask(currentTask.taskId),
      donation: await getByKey(client, tables.donations, { donationId: donation.donationId }),
    };
  }

  async function markDonationDelivered({ taskId, actor }) {
    const task = await getTask(taskId);
    if (!task) throw new NotFoundError("Task not found");
    if (task.taskType !== "DONATION_PICKUP") {
      throw new ValidationError("This delivery confirmation only supports donation pickup tasks");
    }
    requireAssignedVolunteer(task, actor, "PICKED_UP");

    const donation = await getByKey(client, tables.donations, { donationId: task.relatedRecordId });
    if (!donation) throw new NotFoundError("Related donation not found");
    if (donation.status !== "PICKED_UP") {
      throw new ConflictError("Donation is not in the picked-up status");
    }

    const updatedAt = isoTimestamp(now);
    const taskActivity = makeActivityLog({
      ...actor,
      eventType: "DONATION_DELIVERED_TO_CENTRE",
      targetType: "TASK",
      targetId: task.taskId,
      summary: "Volunteer delivered the donation to its assigned centre",
      details: { donationId: donation.donationId, centreId: task.centreId },
    }, dependencies);
    await sendTransactionOrConflict(client, [
      {
        Update: {
          TableName: tableName,
          Key: { taskId: task.taskId },
          UpdateExpression: "SET #status = :awaiting, #statusCreatedAt = :nextTaskKey, #deliveredAt = :updatedAt, #deliveredByUserId = :volunteerUserId, #updatedAt = :updatedAt",
          ConditionExpression: "#status = :pickedUp AND #taskType = :donationPickup AND #volunteerUserId = :volunteerUserId AND #statusCreatedAt = :expectedTaskKey",
          ExpressionAttributeNames: {
            "#status": "status",
            "#taskType": "taskType",
            "#statusCreatedAt": "statusCreatedAt",
            "#deliveredAt": "deliveredAt",
            "#deliveredByUserId": "deliveredByUserId",
            "#updatedAt": "updatedAt",
            "#volunteerUserId": "volunteerUserId",
          },
          ExpressionAttributeValues: {
            ":awaiting": "AWAITING_CENTRE_CONFIRMATION",
            ":pickedUp": "PICKED_UP",
            ":donationPickup": "DONATION_PICKUP",
            ":volunteerUserId": actor.actorUserId,
            ":nextTaskKey": compositeStatusKey("AWAITING_CENTRE_CONFIRMATION", task.createdAt, task.taskId),
            ":expectedTaskKey": task.statusCreatedAt,
            ":updatedAt": updatedAt,
          },
        },
      },
      activityPut(tables.activityLogs, taskActivity),
    ], "Pickup task changed before delivery confirmation");

    return {
      task: await getTask(task.taskId),
      donation: await getByKey(client, tables.donations, { donationId: donation.donationId }),
    };
  }

  async function confirmDonationReceipt({
    taskId,
    centreId,
    actualReceivedQty,
    actor,
  }) {
    if (!actor || actor.actorRole !== "CENTRE") {
      throw new ValidationError("Only a centre manager can confirm donation receipt");
    }
    const centreUserId = requireString(actor.actorUserId, "actor.actorUserId");
    const assignedCentreId = requireString(centreId, "centreId");
    const task = await getTask(taskId);
    if (!task || task.centreId !== assignedCentreId) throw new NotFoundError("Pickup task not found");
    if (task.taskType !== "DONATION_PICKUP") {
      throw new ValidationError("Receipt confirmation only supports donation pickup tasks");
    }
    if (task.status !== "AWAITING_CENTRE_CONFIRMATION") {
      throw new ConflictError("Only delivered donations can be confirmed as received");
    }

    const donation = await getByKey(client, tables.donations, { donationId: task.relatedRecordId });
    if (!donation) throw new NotFoundError("Related donation not found");
    if (donation.status !== "PICKED_UP" || donation.preferredCentreId !== assignedCentreId) {
      throw new ConflictError("Donation is not awaiting receipt at this centre");
    }
    const receivedQty = actualReceivedQty === undefined
      ? donation.quantity
      : requireNonNegativeInteger(actualReceivedQty, "actualReceivedQty");
    if (receivedQty !== donation.quantity) {
      throw new ValidationError("Report a discrepancy when the received quantity differs from the donation quantity");
    }

    const updatedAt = isoTimestamp(now);
    const taskActivity = makeActivityLog({
      ...actor,
      eventType: "CENTRE_RECEIPT_CONFIRMED",
      targetType: "TASK",
      targetId: task.taskId,
      summary: "Centre confirmed receipt of the donation",
      details: { donationId: donation.donationId, centreId: assignedCentreId },
    }, dependencies);
    const donationActivity = makeActivityLog({
      ...actor,
      eventType: "DONATION_RECEIVED",
      targetType: "DONATION",
      targetId: donation.donationId,
      summary: "Centre confirmed donation receipt",
      details: { actualReceivedQty: receivedQty, centreId: assignedCentreId, taskId: task.taskId },
    }, dependencies);
    const transaction = [
      {
        Update: {
          TableName: tableName,
          Key: { taskId: task.taskId },
          UpdateExpression: "SET #status = :completed, #statusCreatedAt = :nextTaskKey, #completedAt = :updatedAt, #receivedAt = :updatedAt, #receivedByUserId = :centreUserId, #updatedAt = :updatedAt",
          ConditionExpression: "#status = :awaiting AND #taskType = :donationPickup AND #centreId = :centreId AND #statusCreatedAt = :expectedTaskKey",
          ExpressionAttributeNames: {
            "#status": "status",
            "#taskType": "taskType",
            "#centreId": "centreId",
            "#statusCreatedAt": "statusCreatedAt",
            "#completedAt": "completedAt",
            "#receivedAt": "receivedAt",
            "#receivedByUserId": "receivedByUserId",
            "#updatedAt": "updatedAt",
          },
          ExpressionAttributeValues: {
            ":completed": "COMPLETED",
            ":awaiting": "AWAITING_CENTRE_CONFIRMATION",
            ":donationPickup": "DONATION_PICKUP",
            ":centreId": assignedCentreId,
            ":nextTaskKey": compositeStatusKey("COMPLETED", task.createdAt, task.taskId),
            ":expectedTaskKey": task.statusCreatedAt,
            ":centreUserId": centreUserId,
            ":updatedAt": updatedAt,
          },
        },
      },
      {
        Update: {
          TableName: tables.donations,
          Key: { donationId: donation.donationId },
          UpdateExpression: "SET #status = :received, #statusCreatedAt = :nextDonationKey, #actualReceivedQty = :actualReceivedQty, #updatedAt = :updatedAt",
          ConditionExpression: "#status = :pickedUp AND #statusCreatedAt = :expectedDonationKey",
          ExpressionAttributeNames: {
            "#status": "status",
            "#statusCreatedAt": "statusCreatedAt",
            "#actualReceivedQty": "actualReceivedQty",
            "#updatedAt": "updatedAt",
          },
          ExpressionAttributeValues: {
            ":received": "RECEIVED",
            ":pickedUp": "PICKED_UP",
            ":nextDonationKey": compositeStatusKey("RECEIVED", donation.createdAt, donation.donationId),
            ":expectedDonationKey": donation.statusCreatedAt,
            ":actualReceivedQty": receivedQty,
            ":updatedAt": updatedAt,
          },
        },
      },
      {
        ConditionCheck: {
          TableName: tables.centres,
          Key: { centreId: assignedCentreId },
          ConditionExpression: "#status = :active AND (attribute_not_exists(#managerUserId) OR #managerUserId = :centreUserId)",
          ExpressionAttributeNames: {
            "#status": "status",
            "#managerUserId": "managerUserId",
          },
          ExpressionAttributeValues: {
            ":active": "ACTIVE",
            ":centreUserId": centreUserId,
          },
        },
      },
      {
        ConditionCheck: {
          TableName: tables.users,
          Key: { userId: centreUserId },
          ConditionExpression: "#accountStatus = :active AND #approvedRole = :centre AND #centreId = :centreId",
          ExpressionAttributeNames: {
            "#accountStatus": "accountStatus",
            "#approvedRole": "approvedRole",
            "#centreId": "centreId",
          },
          ExpressionAttributeValues: {
            ":active": "ACTIVE",
            ":centre": "CENTRE",
            ":centreId": assignedCentreId,
          },
        },
      },
    ];
    if (receivedQty > 0) {
      transaction.push({
        Update: {
          TableName: tables.inventory,
          Key: { centreId: assignedCentreId, itemCategory: donation.itemCategory },
          UpdateExpression: "SET #inventoryScope = if_not_exists(#inventoryScope, :inventoryScope), #centreCategoryKey = if_not_exists(#centreCategoryKey, :centreCategoryKey), #availableQty = if_not_exists(#availableQty, :zero) + :quantity, #reservedQty = if_not_exists(#reservedQty, :zero), #freeQty = if_not_exists(#freeQty, :zero) + :quantity, #updatedAt = :updatedAt",
          ConditionExpression: "attribute_not_exists(#centreId) OR (attribute_exists(#availableQty) AND attribute_exists(#reservedQty) AND attribute_exists(#freeQty))",
          ExpressionAttributeNames: {
            "#centreId": "centreId",
            "#inventoryScope": "inventoryScope",
            "#centreCategoryKey": "centreCategoryKey",
            "#availableQty": "availableQty",
            "#reservedQty": "reservedQty",
            "#freeQty": "freeQty",
            "#updatedAt": "updatedAt",
          },
          ExpressionAttributeValues: {
            ":inventoryScope": "ALL",
            ":centreCategoryKey": `${assignedCentreId}#${donation.itemCategory}`,
            ":zero": 0,
            ":quantity": receivedQty,
            ":updatedAt": updatedAt,
          },
        },
      });
    }
    transaction.push(
      activityPut(tables.activityLogs, taskActivity),
      activityPut(tables.activityLogs, donationActivity),
    );

    await sendTransactionOrConflict(
      client,
      transaction,
      "Pickup task, donation, centre, or inventory changed before receipt confirmation"
    );
    return {
      task: await getTask(task.taskId),
      donation: await getByKey(client, tables.donations, { donationId: donation.donationId }),
    };
  }

  async function reportDonationDiscrepancy({
    taskId,
    centreId,
    actualReceivedQty,
    description,
    actor,
  }) {
    if (!actor || actor.actorRole !== "CENTRE") {
      throw new ValidationError("Only a centre manager can report a donation discrepancy");
    }
    const assignedCentreId = requireString(centreId, "centreId");
    const reason = requireString(description, "description", { maxLength: 1000 });
    const actualQty = requireNonNegativeInteger(actualReceivedQty, "actualReceivedQty");
    const task = await getTask(taskId);
    if (!task || task.centreId !== assignedCentreId) throw new NotFoundError("Pickup task not found");
    if (task.taskType !== "DONATION_PICKUP") {
      throw new ValidationError("Discrepancies are only supported for donation pickup tasks");
    }
    if (task.status !== "AWAITING_CENTRE_CONFIRMATION") {
      throw new ConflictError("Only delivered donations can have a receipt discrepancy reported");
    }
    const donation = await getByKey(client, tables.donations, { donationId: task.relatedRecordId });
    if (!donation || donation.status !== "PICKED_UP" || donation.preferredCentreId !== assignedCentreId) {
      throw new ConflictError("Donation is not awaiting receipt at this centre");
    }

    const updatedAt = isoTimestamp(now);
    const discrepancy = {
      description: reason,
      expectedQty: donation.quantity,
      actualReceivedQty: actualQty,
      reportedAt: updatedAt,
      reportedByUserId: actor.actorUserId,
      status: "OPEN",
    };
    const activity = makeActivityLog({
      ...actor,
      eventType: "DONATION_RECEIPT_DISCREPANCY_REPORTED",
      targetType: "TASK",
      targetId: task.taskId,
      summary: "Centre reported a donation receipt discrepancy for admin review",
      details: {
        donationId: donation.donationId,
        centreId: assignedCentreId,
        expectedQty: donation.quantity,
        actualReceivedQty: actualQty,
        description: reason,
      },
    }, dependencies);

    await sendTransactionOrConflict(client, [
      {
        Update: {
          TableName: tableName,
          Key: { taskId: task.taskId },
          UpdateExpression: "SET #discrepancy = :discrepancy, #updatedAt = :updatedAt",
          ConditionExpression: "#status = :awaiting AND #taskType = :donationPickup AND #centreId = :centreId AND #statusCreatedAt = :expectedTaskKey AND attribute_not_exists(#discrepancy)",
          ExpressionAttributeNames: {
            "#status": "status",
            "#taskType": "taskType",
            "#centreId": "centreId",
            "#statusCreatedAt": "statusCreatedAt",
            "#discrepancy": "discrepancy",
            "#updatedAt": "updatedAt",
          },
          ExpressionAttributeValues: {
            ":awaiting": "AWAITING_CENTRE_CONFIRMATION",
            ":donationPickup": "DONATION_PICKUP",
            ":centreId": assignedCentreId,
            ":expectedTaskKey": task.statusCreatedAt,
            ":discrepancy": discrepancy,
            ":updatedAt": updatedAt,
          },
        },
      },
      {
        ConditionCheck: {
          TableName: tables.centres,
          Key: { centreId: assignedCentreId },
          ConditionExpression: "#status = :active",
          ExpressionAttributeNames: { "#status": "status" },
          ExpressionAttributeValues: { ":active": "ACTIVE" },
        },
      },
      activityPut(tables.activityLogs, activity),
    ], "Pickup task changed or a discrepancy was already reported");

    return getTask(task.taskId);
  }

  async function listDiscrepancies({ limit, nextKey }) {
    const statuses = ["AWAITING_CENTRE_CONFIRMATION", "COMPLETED"];
    const pageSize = limit || 50;
    const cursor = nextKey || {};
    const items = [];
    const nextKeys = {};
    for (const status of statuses) {
      let statusNextKey = cursor[status];
      while (items.length < pageSize) {
        const page = await listDetailedByStatus({
          status,
          limit: Math.max(1, pageSize - items.length),
          nextKey: statusNextKey,
          taskType: "DONATION_PICKUP",
        });
        items.push(...page.items.filter((task) => task.discrepancy?.status === "OPEN"));
        statusNextKey = page.nextKey;
        if (!statusNextKey) break;
      }
      if (statusNextKey) nextKeys[status] = statusNextKey;
    }
    items.sort((left, right) => (
      String(right.discrepancy.reportedAt).localeCompare(String(left.discrepancy.reportedAt))
    ));
    return { items, nextKey: Object.keys(nextKeys).length ? nextKeys : undefined };
  }

  async function cancelDonationPickup({ taskId, actor }) {
    const task = await getTask(taskId);
    if (!task) throw new NotFoundError("Task not found");
    if (task.taskType !== "DONATION_PICKUP" || !["OPEN", "CLAIMED"].includes(task.status)) {
      throw new ConflictError("Only an open or claimed donation pickup can be cancelled");
    }
    if (
      actor.actorRole === "VOLUNTEER"
      && (task.status !== "CLAIMED" || task.volunteerUserId !== actor.actorUserId)
    ) {
      throw new ValidationError("Only the assigned volunteer can cancel this pickup task");
    }
    if (!["ADMIN", "CENTRE", "VOLUNTEER"].includes(actor.actorRole)) {
      throw new ValidationError("This actor cannot cancel pickup tasks");
    }
    const donation = await getByKey(client, tables.donations, { donationId: task.relatedRecordId });
    if (!donation) throw new NotFoundError("Related donation not found");
    if (donation.status !== "PICKUP_ASSIGNED") {
      throw new ConflictError("Donation is no longer assigned for pickup");
    }

    const updatedAt = isoTimestamp(now);
    const taskActivity = makeActivityLog({
      ...actor,
      eventType: "TASK_CANCELLED",
      targetType: "TASK",
      targetId: task.taskId,
      summary: "Donation pickup task cancelled",
      details: { donationId: donation.donationId },
    }, dependencies);
    const donationActivity = makeActivityLog({
      ...actor,
      eventType: "DONATION_PICKUP_UNASSIGNED",
      targetType: "DONATION",
      targetId: donation.donationId,
      summary: "Donation returned to approved status after pickup cancellation",
      details: { taskId: task.taskId },
    }, dependencies);
    await sendTransactionOrConflict(client, [
      {
        Update: {
          TableName: tableName,
          Key: { taskId: task.taskId },
          UpdateExpression: "SET #status = :cancelled, #statusCreatedAt = :nextTaskKey, #updatedAt = :updatedAt REMOVE #volunteerUserId",
          ConditionExpression: "#status = :expectedTaskStatus AND #statusCreatedAt = :expectedTaskKey",
          ExpressionAttributeNames: {
            "#status": "status",
            "#statusCreatedAt": "statusCreatedAt",
            "#updatedAt": "updatedAt",
            "#volunteerUserId": "volunteerUserId",
          },
          ExpressionAttributeValues: {
            ":cancelled": "CANCELLED",
            ":expectedTaskStatus": task.status,
            ":nextTaskKey": compositeStatusKey("CANCELLED", task.createdAt, task.taskId),
            ":expectedTaskKey": task.statusCreatedAt,
            ":updatedAt": updatedAt,
          },
        },
      },
      {
        Update: {
          TableName: tables.donations,
          Key: { donationId: donation.donationId },
          UpdateExpression: "SET #status = :approved, #statusCreatedAt = :nextDonationKey, #updatedAt = :updatedAt",
          ConditionExpression: "#status = :pickupAssigned AND #statusCreatedAt = :expectedDonationKey",
          ExpressionAttributeNames: {
            "#status": "status",
            "#statusCreatedAt": "statusCreatedAt",
            "#updatedAt": "updatedAt",
          },
          ExpressionAttributeValues: {
            ":approved": "APPROVED",
            ":pickupAssigned": "PICKUP_ASSIGNED",
            ":nextDonationKey": compositeStatusKey("APPROVED", donation.createdAt, donation.donationId),
            ":expectedDonationKey": donation.statusCreatedAt,
            ":updatedAt": updatedAt,
          },
        },
      },
      activityPut(tables.activityLogs, taskActivity),
      activityPut(tables.activityLogs, donationActivity),
    ], "Pickup task or donation changed before cancellation");
    return {
      task: await getTask(task.taskId),
      donation: await getByKey(client, tables.donations, { donationId: donation.donationId }),
    };
  }

  async function updateStatus({ taskId, expectedStatus, status, actor }) {
    requireEnum(expectedStatus, "expectedStatus", TASK_STATUSES);
    requireEnum(status, "status", TASK_STATUSES);
    if (!TASK_TRANSITIONS[expectedStatus].includes(status)) {
      throw new ValidationError(`Unsupported task status transition: ${expectedStatus} -> ${status}`);
    }
    if ([
      "IN_PROGRESS",
      "PICKED_UP",
      "AWAITING_CENTRE_CONFIRMATION",
      "COMPLETED",
      "CANCELLED",
    ].includes(status)) {
      throw new ValidationError("This task transition requires a coordinated domain transaction");
    }
    const current = await getTask(taskId);
    if (!current) throw new NotFoundError("Task not found");
    if (current.status !== expectedStatus) throw new ConflictError("Task status changed; reload before updating");
    const updatedAt = isoTimestamp(now);
    const names = {
      "#status": "status",
      "#statusCreatedAt": "statusCreatedAt",
      "#updatedAt": "updatedAt",
      "#taskId": "taskId",
    };
    const values = {
      ":status": status,
      ":statusCreatedAt": compositeStatusKey(status, current.createdAt, current.taskId),
      ":updatedAt": updatedAt,
      ":expectedStatus": expectedStatus,
      ":expectedStatusCreatedAt": current.statusCreatedAt,
    };
    let updateExpression = "SET #status = :status, #statusCreatedAt = :statusCreatedAt, #updatedAt = :updatedAt";
    const activity = makeActivityLog({
      ...actor,
      eventType: `TASK_${status}`,
      targetType: "TASK",
      targetId: current.taskId,
      summary: `Task status changed to ${status}`,
    }, dependencies);

    await sendTransactionOrConflict(client, [
      {
        Update: {
          TableName: tableName,
          Key: { taskId: current.taskId },
          UpdateExpression: updateExpression,
          ConditionExpression: "#status = :expectedStatus AND #statusCreatedAt = :expectedStatusCreatedAt AND attribute_exists(#taskId)",
          ExpressionAttributeNames: names,
          ExpressionAttributeValues: values,
        },
      },
      activityPut(tables.activityLogs, activity),
    ], "Task status changed concurrently");
    return getTask(current.taskId);
  }

  return {
    claimTask,
    cancelDonationPickup,
    confirmDonationPickup,
    confirmDonationReceipt,
    createTask,
    findDonationPickupTask,
    getTask,
    listDetailedByStatus,
    listDiscrepancies,
    listByCentreStatus,
    listByStatus,
    listByVolunteer,
    markDonationDelivered,
    repairInProgressDonationPickupTask,
    reportDonationDiscrepancy,
    updateStatus,
  };
}

module.exports = { createTasksRepository, TASK_STATUSES, TASK_TRANSITIONS };
