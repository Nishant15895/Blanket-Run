"use strict";

const {
  activityPut,
  compositeStatusKey,
  getByKey,
  isoTimestamp,
  makeActivityLog,
  normalizeItemCategory,
  queryPage,
  requireEnum,
  requireNonNegativeInteger,
  requirePositiveInteger,
  requireString,
  sendTransactionOrConflict,
  validateAddress,
} = require("./shared");
const { ConflictError, NotFoundError, ValidationError } = require("./errors");

const REQUEST_STATUSES = Object.freeze([
  "SUBMITTED",
  "UNDER_REVIEW",
  "PARTIALLY_APPROVED",
  "APPROVED",
  "ALLOCATED",
  "OUT_FOR_DELIVERY",
  "FULFILLED",
  "REJECTED",
  "CANCELLED",
]);
const REQUEST_TRANSITIONS = Object.freeze({
  SUBMITTED: ["UNDER_REVIEW", "REJECTED", "CANCELLED"],
  UNDER_REVIEW: ["PARTIALLY_APPROVED", "APPROVED", "REJECTED", "CANCELLED"],
  PARTIALLY_APPROVED: ["APPROVED", "ALLOCATED", "CANCELLED"],
  APPROVED: ["ALLOCATED", "CANCELLED"],
  ALLOCATED: ["OUT_FOR_DELIVERY", "CANCELLED"],
  OUT_FOR_DELIVERY: ["FULFILLED"],
  FULFILLED: [],
  REJECTED: [],
  CANCELLED: [],
});

function createRequestsRepository(dependencies) {
  const { client, tables, now, id } = dependencies;
  const tableName = tables.shelterRequests;

  async function getRequest(requestId) {
    return getByKey(client, tableName, { requestId: requireString(requestId, "requestId") });
  }

  async function createRequest(input, actor) {
    const requestId = requireString(input.requestId || id(), "requestId");
    const shelterUserId = requireString(input.shelterUserId, "shelterUserId");
    const shelterName = requireString(input.shelterName, "shelterName", { maxLength: 180 });
    const itemCategory = normalizeItemCategory(input.itemCategory);
    const requestedQty = requirePositiveInteger(input.requestedQty, "requestedQty");
    const deliveryAddress = validateAddress(input.deliveryAddress, "deliveryAddress");

    const createdAt = isoTimestamp(now);
    const request = {
      requestId,
      shelterUserId,
      shelterName,
      itemCategory,
      requestedQty,
      approvedQty: 0,
      deliveredQty: 0,
      deliveryAddress,
      status: "SUBMITTED",
      statusCreatedAt: compositeStatusKey("SUBMITTED", createdAt, requestId),
      createdAt,
      updatedAt: createdAt,
    };
    const activity = makeActivityLog({
      ...actor,
      eventType: "REQUEST_SUBMITTED",
      targetType: "SHELTER_REQUEST",
      targetId: requestId,
      summary: "Shelter request submitted",
      details: { itemCategory, requestedQty },
    }, dependencies);
    await sendTransactionOrConflict(client, [
      {
        Put: {
          TableName: tableName,
          Item: request,
          ConditionExpression: "attribute_not_exists(#requestId)",
          ExpressionAttributeNames: { "#requestId": "requestId" },
        },
      },
      activityPut(tables.activityLogs, activity),
    ], "Shelter request already exists");
    return request;
  }

  async function listByShelter({ shelterUserId, limit, nextKey }) {
    // shelter-created-index projects only some attributes (no deliveryAddress / deliveredQty),
    // so read each request in full from the base table.
    const page = await queryPage(client, {
      TableName: tableName,
      IndexName: "shelter-created-index",
      KeyConditionExpression: "#shelterUserId = :shelterUserId",
      ExpressionAttributeNames: { "#shelterUserId": "shelterUserId" },
      ExpressionAttributeValues: { ":shelterUserId": requireString(shelterUserId, "shelterUserId") },
      ScanIndexForward: false,
    }, { limit, nextKey });
    const items = await Promise.all(page.items.map(async (item) => (
      (await getRequest(item.requestId)) || item
    )));
    return { ...page, items };
  }

  async function listByStatus({ status, limit, nextKey }) {
    requireEnum(status, "status", REQUEST_STATUSES);
    return queryPage(client, {
      TableName: tableName,
      IndexName: "status-created-index",
      KeyConditionExpression: "#status = :status",
      ExpressionAttributeNames: { "#status": "status" },
      ExpressionAttributeValues: { ":status": status },
      ScanIndexForward: false,
    }, { limit, nextKey });
  }

  async function listByCentreStatus({ assignedCentreId, status, limit, nextKey }) {
    requireEnum(status, "status", REQUEST_STATUSES);
    return queryPage(client, {
      TableName: tableName,
      IndexName: "centre-status-created-index",
      KeyConditionExpression: "#assignedCentreId = :assignedCentreId AND begins_with(#statusCreatedAt, :statusPrefix)",
      ExpressionAttributeNames: {
        "#assignedCentreId": "assignedCentreId",
        "#statusCreatedAt": "statusCreatedAt",
      },
      ExpressionAttributeValues: {
        ":assignedCentreId": requireString(assignedCentreId, "assignedCentreId"),
        ":statusPrefix": `${status}#`,
      },
      ScanIndexForward: false,
    }, { limit, nextKey });
  }

  async function updateStatus({ requestId, expectedStatus, status, assignedCentreId, actor }) {
    requireEnum(expectedStatus, "expectedStatus", REQUEST_STATUSES);
    requireEnum(status, "status", REQUEST_STATUSES);
    if (!REQUEST_TRANSITIONS[expectedStatus].includes(status)) {
      throw new ValidationError(`Unsupported request status transition: ${expectedStatus} -> ${status}`);
    }
    const current = await getRequest(requestId);
    if (!current) throw new NotFoundError("Shelter request not found");
    if (current.status !== expectedStatus) throw new ConflictError("Request status changed; reload before updating");
    if (status === "APPROVED" || status === "PARTIALLY_APPROVED") {
      throw new ValidationError("Request approval must use the inventory reservation transaction");
    }
    if (status === "CANCELLED" && current.approvedQty > 0) {
      throw new ValidationError("Requests with reserved inventory require an allocation cancellation transaction");
    }
    if (status === "FULFILLED") {
      throw new ValidationError("Request fulfillment requires a coordinated inventory transaction");
    }

    const updatedAt = isoTimestamp(now);
    const names = {
      "#status": "status",
      "#statusCreatedAt": "statusCreatedAt",
      "#updatedAt": "updatedAt",
      "#requestId": "requestId",
    };
    const values = {
      ":status": status,
      ":statusCreatedAt": compositeStatusKey(status, current.createdAt, current.requestId),
      ":updatedAt": updatedAt,
      ":expectedStatus": expectedStatus,
      ":expectedStatusCreatedAt": current.statusCreatedAt,
    };
    let updateExpression = "SET #status = :status, #statusCreatedAt = :statusCreatedAt, #updatedAt = :updatedAt";
    if (assignedCentreId !== undefined) {
      names["#assignedCentreId"] = "assignedCentreId";
      values[":assignedCentreId"] = requireString(assignedCentreId, "assignedCentreId");
      updateExpression += ", #assignedCentreId = :assignedCentreId";
    }

    const activity = makeActivityLog({
      ...actor,
      eventType: `REQUEST_${status}`,
      targetType: "SHELTER_REQUEST",
      targetId: current.requestId,
      summary: `Shelter request status changed to ${status}`,
    }, dependencies);
    await sendTransactionOrConflict(client, [
      {
        Update: {
          TableName: tableName,
          Key: { requestId: current.requestId },
          UpdateExpression: updateExpression,
          ConditionExpression: "#status = :expectedStatus AND #statusCreatedAt = :expectedStatusCreatedAt AND attribute_exists(#requestId)",
          ExpressionAttributeNames: names,
          ExpressionAttributeValues: values,
        },
      },
      activityPut(tables.activityLogs, activity),
    ], "Request status changed concurrently");
    return getRequest(current.requestId);
  }

  async function approveAndReserve({
    requestId,
    centreId,
    quantityToApprove,
    expectedStatus,
    expectedApprovedQty,
    deliveryTask,
    actor,
  }) {
    const request = await getRequest(requestId);
    if (!request) throw new NotFoundError("Shelter request not found");
    requireEnum(expectedStatus, "expectedStatus", ["SUBMITTED", "UNDER_REVIEW", "PARTIALLY_APPROVED"]);
    requireNonNegativeInteger(expectedApprovedQty, "expectedApprovedQty");
    if (request.status !== expectedStatus || request.approvedQty !== expectedApprovedQty) {
      throw new ConflictError("Request changed since it was reviewed; reload before approving");
    }
    if (!["SUBMITTED", "UNDER_REVIEW", "PARTIALLY_APPROVED"].includes(request.status)) {
      throw new ConflictError("Shelter request is not available for approval");
    }

    const amount = requirePositiveInteger(quantityToApprove, "quantityToApprove");
    const keyCentreId = requireString(centreId, "centreId");
    if (request.assignedCentreId && request.assignedCentreId !== keyCentreId) {
      throw new ConflictError("An already assigned request cannot be approved by another centre");
    }
    const newApprovedQty = request.approvedQty + amount;
    if (!Number.isSafeInteger(newApprovedQty) || newApprovedQty > request.requestedQty) {
      throw new ValidationError("Approved quantity cannot exceed the requested quantity");
    }
    if (!deliveryTask || !deliveryTask.locations || typeof deliveryTask.locations !== "object") {
      throw new ValidationError("deliveryTask.locations is required");
    }

    const nowValue = isoTimestamp(now);
    const taskId = requireString(deliveryTask.taskId || id(), "deliveryTask.taskId");
    const task = {
      taskId,
      taskType: "DONATION_DELIVERY",
      relatedRecordId: request.requestId,
      centreId: keyCentreId,
      status: "OPEN",
      statusCreatedAt: compositeStatusKey("OPEN", nowValue, taskId),
      locations: deliveryTask.locations,
      quantity: amount,
      createdAt: nowValue,
      updatedAt: nowValue,
    };
    const nextStatus = newApprovedQty === request.requestedQty ? "APPROVED" : "PARTIALLY_APPROVED";
    const activity = makeActivityLog({
      ...actor,
      eventType: "REQUEST_APPROVED",
      targetType: "SHELTER_REQUEST",
      targetId: request.requestId,
      summary: `Shelter request approved for ${amount} additional items`,
      details: { centreId: keyCentreId, quantity: amount, taskId },
    }, dependencies);

    await sendTransactionOrConflict(client, [
      {
        Update: {
          TableName: tables.inventory,
          Key: { centreId: keyCentreId, itemCategory: request.itemCategory },
          UpdateExpression: "SET #reservedQty = #reservedQty + :quantity, #freeQty = #freeQty - :quantity, #updatedAt = :updatedAt",
          ConditionExpression: "attribute_exists(#centreId) AND #freeQty >= :quantity",
          ExpressionAttributeNames: {
            "#centreId": "centreId",
            "#reservedQty": "reservedQty",
            "#freeQty": "freeQty",
            "#updatedAt": "updatedAt",
          },
          ExpressionAttributeValues: { ":quantity": amount, ":updatedAt": nowValue },
        },
      },
      {
        Update: {
          TableName: tableName,
          Key: { requestId: request.requestId },
          UpdateExpression: "SET #approvedQty = :newApprovedQty, #assignedCentreId = :centreId, #status = :status, #statusCreatedAt = :statusCreatedAt, #updatedAt = :updatedAt",
          ConditionExpression: "#status = :expectedStatus AND #approvedQty = :expectedApprovedQty AND #requestedQty >= :newApprovedQty AND (attribute_not_exists(#assignedCentreId) OR #assignedCentreId = :centreId)",
          ExpressionAttributeNames: {
            "#status": "status",
            "#approvedQty": "approvedQty",
            "#requestedQty": "requestedQty",
            "#assignedCentreId": "assignedCentreId",
            "#statusCreatedAt": "statusCreatedAt",
            "#updatedAt": "updatedAt",
          },
          ExpressionAttributeValues: {
            ":expectedStatus": request.status,
            ":expectedApprovedQty": request.approvedQty,
            ":newApprovedQty": newApprovedQty,
            ":centreId": keyCentreId,
            ":status": nextStatus,
            ":statusCreatedAt": compositeStatusKey(nextStatus, request.createdAt, request.requestId),
            ":updatedAt": nowValue,
          },
        },
      },
      {
        Put: {
          TableName: tables.tasks,
          Item: task,
          ConditionExpression: "attribute_not_exists(#taskId)",
          ExpressionAttributeNames: { "#taskId": "taskId" },
        },
      },
      activityPut(tables.activityLogs, activity),
    ], "Insufficient inventory or request changed concurrently");

    return { request: await getRequest(request.requestId), task };
  }

  async function startDeliveryTask({ taskId, actor }) {
    const task = await getByKey(client, tables.tasks, {
      taskId: requireString(taskId, "taskId"),
    });
    if (!task) throw new NotFoundError("Delivery task not found");
    if (task.taskType !== "DONATION_DELIVERY") {
      throw new ValidationError("This operation only supports delivery tasks");
    }
    if (
      task.status !== "CLAIMED"
      || task.volunteerUserId !== actor.actorUserId
      || actor.actorRole !== "VOLUNTEER"
    ) {
      throw new ConflictError("Only the assigned volunteer can start this delivery");
    }

    const request = await getRequest(task.relatedRecordId);
    if (!request) throw new NotFoundError("Related shelter request not found");
    if (request.assignedCentreId !== task.centreId) {
      throw new ConflictError("Delivery task no longer belongs to the assigned centre");
    }
    if (!["APPROVED", "PARTIALLY_APPROVED", "OUT_FOR_DELIVERY"].includes(request.status)) {
      throw new ConflictError("Shelter request is not ready for delivery");
    }
    const updatedAt = isoTimestamp(now);
    const activity = makeActivityLog({
      ...actor,
      eventType: "DELIVERY_STARTED",
      targetType: "SHELTER_REQUEST",
      targetId: request.requestId,
      summary: "Shelter request delivery started",
      details: { taskId: task.taskId },
    }, dependencies);
    const transactItems = [
      {
        Update: {
          TableName: tables.tasks,
          Key: { taskId: task.taskId },
          UpdateExpression: "SET #status = :inProgress, #statusCreatedAt = :nextTaskKey, #updatedAt = :updatedAt",
          ConditionExpression: "#status = :claimed AND #volunteerUserId = :volunteerUserId AND #statusCreatedAt = :expectedTaskKey",
          ExpressionAttributeNames: {
            "#status": "status",
            "#statusCreatedAt": "statusCreatedAt",
            "#updatedAt": "updatedAt",
            "#volunteerUserId": "volunteerUserId",
          },
          ExpressionAttributeValues: {
            ":inProgress": "IN_PROGRESS",
            ":claimed": "CLAIMED",
            ":volunteerUserId": actor.actorUserId,
            ":nextTaskKey": compositeStatusKey("IN_PROGRESS", task.createdAt, task.taskId),
            ":expectedTaskKey": task.statusCreatedAt,
            ":updatedAt": updatedAt,
          },
        },
      },
    ];

    if (request.status !== "OUT_FOR_DELIVERY") {
      transactItems.push({
        Update: {
          TableName: tableName,
          Key: { requestId: request.requestId },
          UpdateExpression: "SET #status = :outForDelivery, #statusCreatedAt = :nextRequestKey, #updatedAt = :updatedAt",
          ConditionExpression: "#status = :expectedStatus AND #statusCreatedAt = :expectedRequestKey",
          ExpressionAttributeNames: {
            "#status": "status",
            "#statusCreatedAt": "statusCreatedAt",
            "#updatedAt": "updatedAt",
          },
          ExpressionAttributeValues: {
            ":outForDelivery": "OUT_FOR_DELIVERY",
            ":expectedStatus": request.status,
            ":nextRequestKey": compositeStatusKey("OUT_FOR_DELIVERY", request.createdAt, request.requestId),
            ":expectedRequestKey": request.statusCreatedAt,
            ":updatedAt": updatedAt,
          },
        },
      });
    }
    transactItems.push(activityPut(tables.activityLogs, activity));
    await sendTransactionOrConflict(client, transactItems, "Delivery task or request changed concurrently");
    return { task: await getByKey(client, tables.tasks, { taskId: task.taskId }), request: await getRequest(request.requestId) };
  }

  async function completeDeliveryTask({ taskId, actor }) {
    const task = await getByKey(client, tables.tasks, {
      taskId: requireString(taskId, "taskId"),
    });
    if (!task) throw new NotFoundError("Delivery task not found");
    if (task.taskType !== "DONATION_DELIVERY") {
      throw new ValidationError("This operation only supports delivery tasks");
    }
    if (
      task.status !== "IN_PROGRESS"
      || task.volunteerUserId !== actor.actorUserId
      || actor.actorRole !== "VOLUNTEER"
    ) {
      throw new ConflictError("Only the assigned volunteer can complete this delivery");
    }
    const request = await getRequest(task.relatedRecordId);
    if (!request) throw new NotFoundError("Related shelter request not found");
    if (request.assignedCentreId !== task.centreId) {
      throw new ConflictError("Delivery task no longer belongs to the assigned centre");
    }
    const quantity = requirePositiveInteger(task.quantity, "task.quantity");
    const deliveredQty = request.deliveredQty || 0;
    const nextDeliveredQty = deliveredQty + quantity;
    if (nextDeliveredQty > request.approvedQty) {
      throw new ConflictError("Delivery quantity exceeds the approved allocation");
    }

    const updatedAt = isoTimestamp(now);
    const nextStatus = nextDeliveredQty >= request.requestedQty
      ? "FULFILLED"
      : nextDeliveredQty >= request.approvedQty
        ? "PARTIALLY_APPROVED"
        : "OUT_FOR_DELIVERY";
    const activity = makeActivityLog({
      ...actor,
      eventType: "DELIVERY_COMPLETED",
      targetType: "SHELTER_REQUEST",
      targetId: request.requestId,
      summary: "Shelter request delivery completed",
      details: { taskId: task.taskId, quantity },
    }, dependencies);

    await sendTransactionOrConflict(client, [
      {
        Update: {
          TableName: tables.tasks,
          Key: { taskId: task.taskId },
          UpdateExpression: "SET #status = :completed, #statusCreatedAt = :nextTaskKey, #completedAt = :updatedAt, #updatedAt = :updatedAt",
          ConditionExpression: "#status = :inProgress AND #volunteerUserId = :volunteerUserId AND #statusCreatedAt = :expectedTaskKey",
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
            ":nextTaskKey": compositeStatusKey("COMPLETED", task.createdAt, task.taskId),
            ":expectedTaskKey": task.statusCreatedAt,
            ":updatedAt": updatedAt,
          },
        },
      },
      {
        Update: {
          TableName: tables.inventory,
          Key: { centreId: task.centreId, itemCategory: request.itemCategory },
          UpdateExpression: "SET #availableQty = #availableQty - :quantity, #reservedQty = #reservedQty - :quantity, #updatedAt = :updatedAt",
          ConditionExpression: "#availableQty >= :quantity AND #reservedQty >= :quantity",
          ExpressionAttributeNames: {
            "#availableQty": "availableQty",
            "#reservedQty": "reservedQty",
            "#updatedAt": "updatedAt",
          },
          ExpressionAttributeValues: { ":quantity": quantity, ":updatedAt": updatedAt },
        },
      },
      {
        Update: {
          TableName: tableName,
          Key: { requestId: request.requestId },
          UpdateExpression: "SET #deliveredQty = :deliveredQty, #status = :status, #statusCreatedAt = :statusCreatedAt, #updatedAt = :updatedAt",
          ConditionExpression: "((attribute_not_exists(#deliveredQty) AND :expectedDeliveredQty = :zero) OR #deliveredQty = :expectedDeliveredQty) AND #approvedQty >= :deliveredQty AND #status IN (:approved, :partial, :outForDelivery)",
          ExpressionAttributeNames: {
            "#deliveredQty": "deliveredQty",
            "#approvedQty": "approvedQty",
            "#status": "status",
            "#statusCreatedAt": "statusCreatedAt",
            "#updatedAt": "updatedAt",
          },
          ExpressionAttributeValues: {
            ":deliveredQty": nextDeliveredQty,
            ":expectedDeliveredQty": deliveredQty,
            ":zero": 0,
            ":approved": "APPROVED",
            ":partial": "PARTIALLY_APPROVED",
            ":outForDelivery": "OUT_FOR_DELIVERY",
            ":status": nextStatus,
            ":statusCreatedAt": compositeStatusKey(nextStatus, request.createdAt, request.requestId),
            ":updatedAt": updatedAt,
          },
        },
      },
      activityPut(tables.activityLogs, activity),
    ], "Delivery, request, or reserved inventory changed concurrently");

    return {
      task: await getByKey(client, tables.tasks, { taskId: task.taskId }),
      request: await getRequest(request.requestId),
    };
  }

  async function cancelDeliveryAllocation({ taskId, actor }) {
    const task = await getByKey(client, tables.tasks, {
      taskId: requireString(taskId, "taskId"),
    });
    if (!task) throw new NotFoundError("Delivery task not found");
    if (
      task.taskType !== "DONATION_DELIVERY"
      || !["OPEN", "CLAIMED"].includes(task.status)
      || (task.status === "CLAIMED" && (
        !["ADMIN", "CENTRE"].includes(actor.actorRole)
        && (actor.actorRole !== "VOLUNTEER" || task.volunteerUserId !== actor.actorUserId)
      ))
    ) {
      throw new ConflictError("Only an open allocation or its assigned volunteer can cancel this delivery");
    }
    const request = await getRequest(task.relatedRecordId);
    if (!request) throw new NotFoundError("Related shelter request not found");
    if (request.assignedCentreId !== task.centreId) {
      throw new ConflictError("Delivery task no longer belongs to the assigned centre");
    }
    if (!["APPROVED", "PARTIALLY_APPROVED"].includes(request.status)) {
      throw new ConflictError("Delivery allocations cannot be cancelled after delivery has started");
    }

    const quantity = requirePositiveInteger(task.quantity, "task.quantity");
    const nextApprovedQty = request.approvedQty - quantity;
    if (nextApprovedQty < (request.deliveredQty || 0) || nextApprovedQty < 0) {
      throw new ConflictError("Allocation is no longer available to cancel");
    }
    const nextStatus = nextApprovedQty === 0
      ? "UNDER_REVIEW"
      : nextApprovedQty === request.requestedQty
        ? "APPROVED"
        : "PARTIALLY_APPROVED";
    const updatedAt = isoTimestamp(now);
    const activity = makeActivityLog({
      ...actor,
      eventType: "DELIVERY_ALLOCATION_CANCELLED",
      targetType: "SHELTER_REQUEST",
      targetId: request.requestId,
      summary: "Unclaimed shelter delivery allocation cancelled",
      details: { taskId: task.taskId, quantity },
    }, dependencies);

    const requestUpdate = {
      Update: {
        TableName: tableName,
        Key: { requestId: request.requestId },
        UpdateExpression: "SET #approvedQty = :approvedQty, #status = :status, #statusCreatedAt = :statusCreatedAt, #updatedAt = :updatedAt",
        ConditionExpression: "#approvedQty = :expectedApprovedQty AND #status IN (:approved, :partial) AND #assignedCentreId = :centreId",
        ExpressionAttributeNames: {
          "#approvedQty": "approvedQty",
          "#status": "status",
          "#statusCreatedAt": "statusCreatedAt",
          "#updatedAt": "updatedAt",
          "#assignedCentreId": "assignedCentreId",
        },
        ExpressionAttributeValues: {
          ":approvedQty": nextApprovedQty,
          ":expectedApprovedQty": request.approvedQty,
          ":approved": "APPROVED",
          ":partial": "PARTIALLY_APPROVED",
          ":centreId": task.centreId,
          ":status": nextStatus,
          ":statusCreatedAt": compositeStatusKey(nextStatus, request.createdAt, request.requestId),
          ":updatedAt": updatedAt,
        },
      },
    };
    if (nextApprovedQty === 0) {
      requestUpdate.Update.UpdateExpression += " REMOVE #assignedCentreId";
    }

    await sendTransactionOrConflict(client, [
      {
        Update: {
          TableName: tables.tasks,
          Key: { taskId: task.taskId },
          UpdateExpression: "SET #status = :cancelled, #statusCreatedAt = :nextTaskKey, #updatedAt = :updatedAt",
          ConditionExpression: "#status = :expectedStatus AND #statusCreatedAt = :expectedTaskKey",
          ExpressionAttributeNames: {
            "#status": "status",
            "#statusCreatedAt": "statusCreatedAt",
            "#updatedAt": "updatedAt",
          },
          ExpressionAttributeValues: {
            ":cancelled": "CANCELLED",
            ":expectedStatus": task.status,
            ":nextTaskKey": compositeStatusKey("CANCELLED", task.createdAt, task.taskId),
            ":expectedTaskKey": task.statusCreatedAt,
            ":updatedAt": updatedAt,
          },
        },
      },
      {
        Update: {
          TableName: tables.inventory,
          Key: { centreId: task.centreId, itemCategory: request.itemCategory },
          UpdateExpression: "SET #reservedQty = #reservedQty - :quantity, #freeQty = #freeQty + :quantity, #updatedAt = :updatedAt",
          ConditionExpression: "#reservedQty >= :quantity",
          ExpressionAttributeNames: {
            "#reservedQty": "reservedQty",
            "#freeQty": "freeQty",
            "#updatedAt": "updatedAt",
          },
          ExpressionAttributeValues: { ":quantity": quantity, ":updatedAt": updatedAt },
        },
      },
      requestUpdate,
      activityPut(tables.activityLogs, activity),
    ], "Delivery allocation, request, or inventory changed concurrently");
    return { task: await getByKey(client, tables.tasks, { taskId: task.taskId }), request: await getRequest(request.requestId) };
  }

  return {
    approveAndReserve,
    cancelDeliveryAllocation,
    completeDeliveryTask,
    createRequest,
    getRequest,
    listByCentreStatus,
    listByShelter,
    listByStatus,
    startDeliveryTask,
    updateStatus,
  };
}

module.exports = { createRequestsRepository, REQUEST_STATUSES, REQUEST_TRANSITIONS };
