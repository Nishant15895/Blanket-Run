"use strict";

const {
  activityPut,
  compositeStatusKey,
  getByKey,
  isoTimestamp,
  makeActivityLog,
  queryPage,
  requireEnum,
  requirePositiveInteger,
  requireString,
  sendTransactionOrConflict,
} = require("./shared");
const { ConflictError, NotFoundError, ValidationError } = require("./errors");

const TASK_STATUSES = Object.freeze(["OPEN", "CLAIMED", "IN_PROGRESS", "COMPLETED", "CANCELLED"]);
const TASK_TRANSITIONS = Object.freeze({
  OPEN: ["CANCELLED"],
  CLAIMED: ["IN_PROGRESS", "CANCELLED"],
  IN_PROGRESS: ["COMPLETED", "CANCELLED"],
  COMPLETED: [],
  CANCELLED: [],
});

function createTasksRepository(dependencies) {
  const { client, tables, now, id } = dependencies;
  const tableName = tables.tasks;

  async function getTask(taskId) {
    return getByKey(client, tableName, { taskId: requireString(taskId, "taskId") });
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

  async function listByVolunteer({ volunteerUserId, status, limit, nextKey }) {
    const params = {
      TableName: tableName,
      IndexName: "volunteer-status-created-index",
      KeyConditionExpression: "#volunteerUserId = :volunteerUserId",
      ExpressionAttributeNames: { "#volunteerUserId": "volunteerUserId" },
      ExpressionAttributeValues: { ":volunteerUserId": requireString(volunteerUserId, "volunteerUserId") },
      ScanIndexForward: false,
    };
    if (status !== undefined) {
      requireEnum(status, "status", TASK_STATUSES);
      params.KeyConditionExpression += " AND begins_with(#statusCreatedAt, :statusPrefix)";
      params.ExpressionAttributeNames["#statusCreatedAt"] = "statusCreatedAt";
      params.ExpressionAttributeValues[":statusPrefix"] = `${status}#`;
    }
    return queryPage(client, params, { limit, nextKey });
  }

  async function listByCentreStatus({ centreId, status, limit, nextKey }) {
    requireEnum(status, "status", TASK_STATUSES);
    return queryPage(client, {
      TableName: tableName,
      IndexName: "centre-status-created-index",
      KeyConditionExpression: "#centreId = :centreId AND begins_with(#statusCreatedAt, :statusPrefix)",
      ExpressionAttributeNames: { "#centreId": "centreId", "#statusCreatedAt": "statusCreatedAt" },
      ExpressionAttributeValues: {
        ":centreId": requireString(centreId, "centreId"),
        ":statusPrefix": `${status}#`,
      },
      ScanIndexForward: false,
    }, { limit, nextKey });
  }

  async function claimTask({ taskId, volunteerUserId, actor }) {
    const idValue = requireString(taskId, "taskId");
    const volunteerId = requireString(volunteerUserId, "volunteerUserId");
    if (!actor || actor.actorUserId !== volunteerId || actor.actorRole !== "VOLUNTEER") {
      throw new ValidationError("Claiming volunteer must match the authenticated volunteer actor");
    }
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

  async function completeDonationPickup({ taskId, actor }) {
    const currentTask = await getTask(taskId);
    if (!currentTask) throw new NotFoundError("Task not found");
    if (currentTask.taskType !== "DONATION_PICKUP") {
      throw new ValidationError("This completion operation only supports donation pickup tasks");
    }

    if (currentTask.status !== "IN_PROGRESS") {
      throw new ConflictError("Only in-progress pickup tasks can be completed");
    }
    if (!actor || actor.actorRole !== "VOLUNTEER" || actor.actorUserId !== currentTask.volunteerUserId) {
      throw new ValidationError("Only the assigned volunteer can complete this pickup task");
    }

    const donation = await getByKey(client, tables.donations, { donationId: currentTask.relatedRecordId });
    if (!donation) throw new NotFoundError("Related donation not found");
    if (donation.status !== "PICKUP_ASSIGNED") {
      throw new ConflictError("Donation is no longer assigned for pickup");
    }

    const updatedAt = isoTimestamp(now);
    const taskActivity = makeActivityLog({
      ...actor,
      eventType: "TASK_COMPLETED",
      targetType: "TASK",
      targetId: currentTask.taskId,
      summary: "Donation pickup task completed",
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

    await sendTransactionOrConflict(client, [
      {
        Update: {
          TableName: tableName,
          Key: { taskId: currentTask.taskId },
          UpdateExpression: "SET #status = :completed, #statusCreatedAt = :taskStatusCreatedAt, #completedAt = :updatedAt, #updatedAt = :updatedAt",
          ConditionExpression: "#status = :inProgress AND #volunteerUserId = :volunteerUserId AND #statusCreatedAt = :expectedTaskStatusCreatedAt",
          ExpressionAttributeNames: {
            "#status": "status",
            "#statusCreatedAt": "statusCreatedAt",
            "#completedAt": "completedAt",
            "#updatedAt": "updatedAt",
            "#volunteerUserId": "volunteerUserId",
          },
          ExpressionAttributeValues: {
            ":completed": "COMPLETED",
            ":inProgress": "IN_PROGRESS",
            ":volunteerUserId": actor.actorUserId,
            ":taskStatusCreatedAt": compositeStatusKey("COMPLETED", currentTask.createdAt, currentTask.taskId),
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
            ":pickupAssigned": "PICKUP_ASSIGNED",
            ":donationStatusCreatedAt": compositeStatusKey("PICKED_UP", donation.createdAt, donation.donationId),
            ":expectedDonationStatusCreatedAt": donation.statusCreatedAt,
            ":updatedAt": updatedAt,
          },
        },
      },
      activityPut(tables.activityLogs, taskActivity),
      activityPut(tables.activityLogs, donationActivity),
    ], "Task or donation changed before pickup completion");

    return {
      task: await getTask(currentTask.taskId),
      donation: await getByKey(client, tables.donations, { donationId: donation.donationId }),
    };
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
    if (status === "COMPLETED" || status === "CANCELLED") {
      throw new ValidationError("Task completion or cancellation requires a coordinated domain transaction");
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
    if (status === "COMPLETED") {
      names["#completedAt"] = "completedAt";
      values[":completedAt"] = updatedAt;
      updateExpression += ", #completedAt = :completedAt";
    }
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
    completeDonationPickup,
    createTask,
    getTask,
    listByCentreStatus,
    listByStatus,
    listByVolunteer,
    updateStatus,
  };
}

module.exports = { createTasksRepository, TASK_STATUSES, TASK_TRANSITIONS };
