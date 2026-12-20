"use strict";

const {
  activityPut,
  asConflict,
  compositeStatusKey,
  getByKey,
  isoTimestamp,
  makeActivityLog,
  normalizeCondition,
  normalizeItemCategory,
  queryPage,
  requireEnum,
  requireNonNegativeInteger,
  requirePositiveInteger,
  requireString,
  sendTransactionOrConflict,
  validateAddress,
  validatePhotoKeys,
} = require("./shared");
const { ConflictError, NotFoundError, ValidationError } = require("./errors");
const { NEED_STORED_STATUSES, isCentreNeed } = require("./centreNeeds");

const DONATION_STATUSES = Object.freeze([
  "PENDING",
  "APPROVED",
  "PICKUP_ASSIGNED",
  "PICKED_UP",
  "RECEIVED",
  "REJECTED",
  "CANCELLED",
]);
const DONATION_TRANSITIONS = Object.freeze({
  PENDING: ["APPROVED", "REJECTED", "CANCELLED"],
  APPROVED: ["PICKUP_ASSIGNED", "CANCELLED"],
  PICKUP_ASSIGNED: ["PICKED_UP", "CANCELLED"],
  PICKED_UP: ["RECEIVED"],
  RECEIVED: [],
  REJECTED: [],
  CANCELLED: [],
});

function createDonationsRepository(dependencies) {
  const { client, tables, now, id } = dependencies;
  const tableName = tables.donations;

  async function getDonation(donationId) {
    return getByKey(client, tableName, { donationId: requireString(donationId, "donationId") });
  }

  // A donation made against a centre request must stay with that centre.
  function assertCentreUnchangedForNeed(current, validatedChanges) {
    if (
      current.centreNeedId
      && validatedChanges.preferredCentreId !== undefined
      && validatedChanges.preferredCentreId !== current.preferredCentreId
    ) {
      throw new ValidationError("This donation was made for a centre request, so its centre cannot be changed");
    }
  }

  // Transaction item that returns a donation's pledged quantity to its centre request
  // (used when the donation is rejected or cancelled). Returns null when nothing to release.
  async function pledgeReleaseItem(donation) {
    if (!donation.centreNeedId) return null;
    const need = await getByKey(client, tables.shelterRequests, { requestId: donation.centreNeedId });
    if (!isCentreNeed(need) || !Number.isSafeInteger(need.pledgedQty) || need.pledgedQty < donation.quantity) {
      return null;
    }
    return {
      Update: {
        TableName: tables.shelterRequests,
        Key: { requestId: need.requestId },
        UpdateExpression: "SET #pledgedQty = #pledgedQty - :qty, #updatedAt = :updatedAt",
        ConditionExpression: "#recordType = :recordType AND #pledgedQty >= :qty",
        ExpressionAttributeNames: {
          "#pledgedQty": "pledgedQty",
          "#updatedAt": "updatedAt",
          "#recordType": "recordType",
        },
        ExpressionAttributeValues: {
          ":qty": donation.quantity,
          ":updatedAt": isoTimestamp(now),
          ":recordType": need.recordType,
        },
      },
    };
  }

  function validateDonationChanges(changes) {
    if (!changes || typeof changes !== "object" || Array.isArray(changes)) {
      throw new ValidationError("changes must be an object");
    }

    const validated = {};
    for (const [field, value] of Object.entries(changes)) {
      if (!["description", "condition", "preferredCentreId", "pickupAddress", "photoUrls"].includes(field)) {
        throw new ValidationError(`Unsupported donation field: ${field}`);
      }
      if (field === "description") {
        validated[field] = requireString(value, field, { maxLength: 2000 });
      } else if (field === "condition") {
        validated[field] = normalizeCondition(value);
      } else if (field === "preferredCentreId") {
        validated[field] = requireString(value, field);
      } else if (field === "pickupAddress") {
        validated[field] = validateAddress(value, field);
      } else {
        validated[field] = validatePhotoKeys(value);
      }
    }
    return validated;
  }

  async function createDonation(input, actor) {
    const donationId = requireString(input.donationId || id(), "donationId");
    const donorUserId = requireString(input.donorUserId, "donorUserId");
    const itemCategory = normalizeItemCategory(input.itemCategory);
    const quantity = requirePositiveInteger(input.quantity, "quantity");
    const condition = normalizeCondition(input.condition);
    const preferredCentreId = requireString(input.preferredCentreId, "preferredCentreId");
    const pickupAddress = validateAddress(input.pickupAddress, "pickupAddress");
    const centre = await getByKey(client, tables.centres, { centreId: preferredCentreId });
    if (!centre || centre.status !== "ACTIVE") {
      throw new ValidationError("preferredCentreId must reference an active collection centre");
    }

    let need = null;
    if (input.centreNeedId !== undefined && input.centreNeedId !== null && input.centreNeedId !== "") {
      const centreNeedId = requireString(input.centreNeedId, "centreNeedId");
      need = await getByKey(client, tables.shelterRequests, { requestId: centreNeedId });
      if (!isCentreNeed(need)) throw new NotFoundError("Centre request not found");
      if (need.status !== NEED_STORED_STATUSES.OPEN) {
        throw new ConflictError("This centre request is closed");
      }
      if (need.centreId !== preferredCentreId) {
        throw new ValidationError("The donation must go to the centre that made the request");
      }
      if (need.itemCategory !== itemCategory) {
        throw new ValidationError("The donation item type must match the centre request");
      }
      const pledged = Number.isSafeInteger(need.pledgedQty) ? need.pledgedQty : 0;
      const remaining = need.requestedQty - pledged;
      if (remaining <= 0) throw new ConflictError("This centre request has already been filled");
      if (quantity > remaining) {
        throw new ConflictError(`This centre request only needs ${remaining} more`);
      }
    }

    const createdAt = isoTimestamp(now);
    const donation = {
      donationId,
      donorUserId,
      itemCategory,
      quantity,
      condition,
      pickupAddress,
      preferredCentreId,
      status: "PENDING",
      statusCreatedAt: compositeStatusKey("PENDING", createdAt, donationId),
      createdAt,
      updatedAt: createdAt,
    };
    if (input.description !== undefined) {
      donation.description = requireString(input.description, "description", { maxLength: 2000 });
    }
    if (input.photoUrls !== undefined) {
      donation.photoUrls = validatePhotoKeys(input.photoUrls);
    }
    if (need) donation.centreNeedId = need.requestId;

    const activity = makeActivityLog({
      ...actor,
      eventType: "DONATION_CREATED",
      targetType: "DONATION",
      targetId: donationId,
      summary: "Donation submitted",
      details: { itemCategory, quantity, ...(need ? { centreNeedId: need.requestId } : {}) },
    }, dependencies);
    const transactItems = [
      {
        ConditionCheck: {
          TableName: tables.centres,
          Key: { centreId: preferredCentreId },
          ConditionExpression: "#status = :active",
          ExpressionAttributeNames: { "#status": "status" },
          ExpressionAttributeValues: { ":active": "ACTIVE" },
        },
      },
      {
        Put: {
          TableName: tableName,
          Item: donation,
          ConditionExpression: "attribute_not_exists(#donationId)",
          ExpressionAttributeNames: { "#donationId": "donationId" },
        },
      },
      activityPut(tables.activityLogs, activity),
    ];
    if (need) {
      // Reserve the pledge atomically: fails if the request was closed or another donor
      // pledged enough in the meantime to leave less than this quantity.
      transactItems.push({
        Update: {
          TableName: tables.shelterRequests,
          Key: { requestId: need.requestId },
          UpdateExpression: "SET #pledgedQty = if_not_exists(#pledgedQty, :zero) + :qty, #updatedAt = :updatedAt",
          ConditionExpression: "#status = :open AND #recordType = :recordType AND (attribute_not_exists(#pledgedQty) OR #pledgedQty <= :maxPledgedBefore)",
          ExpressionAttributeNames: {
            "#pledgedQty": "pledgedQty",
            "#updatedAt": "updatedAt",
            "#status": "status",
            "#recordType": "recordType",
          },
          ExpressionAttributeValues: {
            ":zero": 0,
            ":qty": quantity,
            ":updatedAt": createdAt,
            ":open": NEED_STORED_STATUSES.OPEN,
            ":recordType": need.recordType,
            ":maxPledgedBefore": need.requestedQty - quantity,
          },
        },
      });
    }
    await sendTransactionOrConflict(
      client,
      transactItems,
      need
        ? "The centre request was filled or closed while you were donating; refresh and try again"
        : "Donation or preferred centre changed while submitting",
    );
    return donation;
  }

  function byIndex(indexName, keyCondition, names, values, options) {
    const params = {
      TableName: tableName,
      IndexName: indexName,
      KeyConditionExpression: keyCondition,
      ExpressionAttributeNames: names,
      ExpressionAttributeValues: values,
      ScanIndexForward: options.scanIndexForward === true,
    };
    return queryPage(client, params, options);
  }

  async function listByDonor({ donorUserId, limit, nextKey }) {
    return byIndex(
      "donor-created-index",
      "#donorUserId = :donorUserId",
      { "#donorUserId": "donorUserId" },
      { ":donorUserId": requireString(donorUserId, "donorUserId") },
      { limit, nextKey },
    );
  }

  async function listByStatus({ status, limit, nextKey }) {
    requireEnum(status, "status", DONATION_STATUSES);
    return byIndex(
      "status-created-index",
      "#status = :status",
      { "#status": "status" },
      { ":status": status },
      { limit, nextKey },
    );
  }

  async function listByCentreStatus({ preferredCentreId, status, limit, nextKey }) {
    requireEnum(status, "status", DONATION_STATUSES);
    return byIndex(
      "centre-status-created-index",
      "#preferredCentreId = :preferredCentreId AND begins_with(#statusCreatedAt, :statusPrefix)",
      { "#preferredCentreId": "preferredCentreId", "#statusCreatedAt": "statusCreatedAt" },
      {
        ":preferredCentreId": requireString(preferredCentreId, "preferredCentreId"),
        ":statusPrefix": `${status}#`,
      },
      { limit, nextKey },
    );
  }

  async function createPickupTask({
    current,
    centreId,
    taskInput,
    actor,
    expectedStatus,
    changes = {},
  }) {
    const validatedChanges = validateDonationChanges(changes);
    assertCentreUnchangedForNeed(current, validatedChanges);
    const donation = { ...current, ...validatedChanges };
    const assignedCentreId = requireString(centreId || donation.preferredCentreId, "centreId");
    if (donation.preferredCentreId !== assignedCentreId) {
      throw new ValidationError("MVP pickup assignment must use the donor's preferred centre");
    }
    if (!taskInput || !taskInput.locations || typeof taskInput.locations !== "object" || Array.isArray(taskInput.locations)) {
      throw new ValidationError("taskInput.locations must be a structured object");
    }
    if (current.status !== expectedStatus) {
      throw new ConflictError("Donation status changed; reload before assigning pickup");
    }

    const createdAt = isoTimestamp(now);
    const taskId = requireString(taskInput.taskId || id(), "taskId");
    const task = {
      taskId,
      taskType: "DONATION_PICKUP",
      relatedRecordId: current.donationId,
      centreId: assignedCentreId,
      status: "OPEN",
      statusCreatedAt: compositeStatusKey("OPEN", createdAt, taskId),
      locations: taskInput.locations,
      quantity: donation.quantity,
      createdAt,
      updatedAt: createdAt,
    };
    const assignmentActivity = makeActivityLog({
      ...actor,
      eventType: "DONATION_PICKUP_ASSIGNED",
      targetType: "DONATION",
      targetId: current.donationId,
      summary: "Pickup task assigned to a collection centre",
      details: { centreId: assignedCentreId, taskId },
    }, dependencies);
    const activities = expectedStatus === "PENDING"
      ? [
          makeActivityLog({
            ...actor,
            eventType: "DONATION_APPROVED",
            targetType: "DONATION",
            targetId: current.donationId,
            summary: "Donation approved",
            details: { taskId },
          }, dependencies),
          assignmentActivity,
        ]
      : [assignmentActivity];
    const taskActivity = makeActivityLog({
      ...actor,
      eventType: "TASK_CREATED",
      targetType: "TASK",
      targetId: taskId,
      summary: "Donation pickup task created",
      details: { donationId: current.donationId, centreId: assignedCentreId },
    }, dependencies);

    const updateNames = {
      "#status": "status",
      "#preferredCentreId": "preferredCentreId",
      "#statusCreatedAt": "statusCreatedAt",
      "#updatedAt": "updatedAt",
      "#donationId": "donationId",
      "#pickupTaskId": "pickupTaskId",
    };
    const updateValues = {
      ":status": "PICKUP_ASSIGNED",
      ":statusCreatedAt": compositeStatusKey("PICKUP_ASSIGNED", current.createdAt, current.donationId),
      ":updatedAt": createdAt,
      ":pickupTaskId": taskId,
      ":expectedStatus": expectedStatus,
      ":expectedPreferredCentreId": current.preferredCentreId,
      ":expectedStatusCreatedAt": current.statusCreatedAt,
    };
    let updateExpression = "SET #status = :status, #statusCreatedAt = :statusCreatedAt, #pickupTaskId = :pickupTaskId, #updatedAt = :updatedAt";
    for (const [field, value] of Object.entries(validatedChanges)) {
      const nameKey = `#${field}`;
      const valueKey = `:${field}`;
      updateNames[nameKey] = field;
      updateValues[valueKey] = value;
      updateExpression += `, ${nameKey} = ${valueKey}`;
    }

    const transaction = [
      {
        Update: {
          TableName: tableName,
          Key: { donationId: current.donationId },
          UpdateExpression: updateExpression,
          ConditionExpression: "#status = :expectedStatus AND #preferredCentreId = :expectedPreferredCentreId AND #statusCreatedAt = :expectedStatusCreatedAt AND attribute_exists(#donationId)",
          ExpressionAttributeNames: updateNames,
          ExpressionAttributeValues: updateValues,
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
      {
        Put: {
          TableName: tables.tasks,
          Item: task,
          ConditionExpression: "attribute_not_exists(#taskId)",
          ExpressionAttributeNames: { "#taskId": "taskId" },
        },
      },
      ...activities.map((activity) => activityPut(tables.activityLogs, activity)),
      activityPut(tables.activityLogs, taskActivity),
    ];
    await sendTransactionOrConflict(
      client,
      transaction,
      "Donation or centre changed before pickup assignment"
    );

    return { donation: await getDonation(current.donationId), task };
  }

  async function assignPickupTask({ donationId, centreId, taskInput, actor }) {
    const current = await getDonation(donationId);
    if (!current) throw new NotFoundError("Donation not found");
    if (current.status !== "APPROVED") {
      throw new ConflictError("Only approved donations can be assigned for pickup");
    }
    return createPickupTask({
      current,
      centreId,
      taskInput,
      actor,
      expectedStatus: "APPROVED",
    });
  }

  async function approveAndAssignPickupTask({ donationId, actor, changes = {} }) {
    const current = await getDonation(donationId);
    if (!current) throw new NotFoundError("Donation not found");
    if (current.status !== "PENDING") {
      throw new ConflictError("Only pending donations can be approved");
    }
    const approvalChanges = validateDonationChanges(changes);
    assertCentreUnchangedForNeed(current, approvalChanges);
    const updatedDonation = {
      ...current,
      ...approvalChanges,
    };
    if (
      !DONATION_TRANSITIONS.PENDING.includes("APPROVED")
      || !DONATION_TRANSITIONS.APPROVED.includes("PICKUP_ASSIGNED")
    ) {
      throw new ValidationError("Donation approval cannot create a pickup task from the current status rules");
    }

    const centreId = requireString(updatedDonation.preferredCentreId, "preferredCentreId");
    const centre = await getByKey(client, tables.centres, {
      centreId,
    });
    if (!centre || centre.status !== "ACTIVE") {
      throw new ConflictError("The donation's preferred centre is no longer active");
    }

    return createPickupTask({
      current,
      centreId,
      taskInput: {
        locations: {
          pickup: updatedDonation.pickupAddress,
          dropoff: centre.address || centre.centreId,
        },
      },
      actor,
      expectedStatus: "PENDING",
      changes,
    });
  }

  async function updateStatus({ donationId, expectedStatus, status, changes = {}, actor }) {
    requireEnum(expectedStatus, "expectedStatus", DONATION_STATUSES);
    requireEnum(status, "status", DONATION_STATUSES);
    if (!DONATION_TRANSITIONS[expectedStatus].includes(status)) {
      throw new ValidationError(`Unsupported donation status transition: ${expectedStatus} -> ${status}`);
    }
    const current = await getDonation(donationId);
    if (!current) throw new NotFoundError("Donation not found");
    if (current.status !== expectedStatus) throw new ConflictError("Donation status changed; reload before updating");
    if (["PICKUP_ASSIGNED", "PICKED_UP", "RECEIVED"].includes(status)) {
      throw new ValidationError("Use the coordinated pickup/receipt transaction for this donation transition");
    }
    if (expectedStatus === "PICKUP_ASSIGNED" && status === "CANCELLED") {
      throw new ValidationError("Assigned pickup cancellation requires a coordinated task transaction");
    }

    const updatedAt = isoTimestamp(now);
    const names = {
      "#status": "status",
      "#statusCreatedAt": "statusCreatedAt",
      "#updatedAt": "updatedAt",
      "#donationId": "donationId",
    };
    const values = {
      ":status": status,
      ":statusCreatedAt": compositeStatusKey(status, current.createdAt, current.donationId),
      ":updatedAt": updatedAt,
      ":expectedStatus": expectedStatus,
      ":expectedStatusCreatedAt": current.statusCreatedAt,
    };
    let updateExpression = "SET #status = :status, #statusCreatedAt = :statusCreatedAt, #updatedAt = :updatedAt";
    const statusChanges = validateDonationChanges(changes);
    assertCentreUnchangedForNeed(current, statusChanges);
    for (const [field, value] of Object.entries(statusChanges)) {
      const nameKey = `#${field}`;
      const valueKey = `:${field}`;
      names[nameKey] = field;
      values[valueKey] = value;
      updateExpression += `, ${nameKey} = ${valueKey}`;
    }

    const eventTypes = {
      APPROVED: "DONATION_APPROVED",
      REJECTED: "DONATION_REJECTED",
      CANCELLED: "DONATION_CANCELLED",
      PICKUP_ASSIGNED: "DONATION_PICKUP_ASSIGNED",
      PICKED_UP: "DONATION_PICKED_UP",
      RECEIVED: "DONATION_RECEIVED",
    };
    const activity = makeActivityLog({
      ...actor,
      eventType: eventTypes[status],
      targetType: "DONATION",
      targetId: current.donationId,
      summary: `Donation status changed to ${status}`,
    }, dependencies);

    const releaseItem = ["REJECTED", "CANCELLED"].includes(status) ? await pledgeReleaseItem(current) : null;
    try {
      await sendTransactionOrConflict(client, [
        {
          Update: {
            TableName: tableName,
            Key: { donationId: current.donationId },
            UpdateExpression: updateExpression,
            ConditionExpression: "#status = :expectedStatus AND #statusCreatedAt = :expectedStatusCreatedAt AND attribute_exists(#donationId)",
            ExpressionAttributeNames: names,
            ExpressionAttributeValues: values,
          },
        },
        activityPut(tables.activityLogs, activity),
        ...(releaseItem ? [releaseItem] : []),
      ], "Donation status changed concurrently");
    } catch (error) {
      asConflict(error, "Donation status changed concurrently");
    }
    return getDonation(current.donationId);
  }

  async function confirmReceived({ donationId, actualReceivedQty, actor }) {
    const amount = requireNonNegativeInteger(actualReceivedQty, "actualReceivedQty");
    const current = await getDonation(donationId);
    if (!current) throw new NotFoundError("Donation not found");
    if (current.status !== "PICKED_UP") {
      throw new ConflictError("Only picked-up donations can be confirmed as received");
    }
    if (amount > current.quantity) {
      throw new ValidationError("actualReceivedQty cannot exceed the donated quantity");
    }

    const updatedAt = isoTimestamp(now);
    const nextStatus = "RECEIVED";
    const activity = makeActivityLog({
      ...actor,
      eventType: "DONATION_RECEIVED",
      targetType: "DONATION",
      targetId: current.donationId,
      summary: "Centre confirmed donation receipt",
      details: { actualReceivedQty: amount, centreId: current.preferredCentreId },
    }, dependencies);
    const transactItems = [
      {
        Update: {
          TableName: tableName,
          Key: { donationId: current.donationId },
          UpdateExpression: "SET #status = :nextStatus, #statusCreatedAt = :statusCreatedAt, #actualReceivedQty = :actualReceivedQty, #updatedAt = :updatedAt",
          ConditionExpression: "#status = :expectedStatus AND #statusCreatedAt = :expectedStatusCreatedAt",
          ExpressionAttributeNames: {
            "#status": "status",
            "#statusCreatedAt": "statusCreatedAt",
            "#actualReceivedQty": "actualReceivedQty",
            "#updatedAt": "updatedAt",
          },
          ExpressionAttributeValues: {
            ":nextStatus": nextStatus,
            ":statusCreatedAt": compositeStatusKey(nextStatus, current.createdAt, current.donationId),
            ":actualReceivedQty": amount,
            ":updatedAt": updatedAt,
            ":expectedStatus": "PICKED_UP",
            ":expectedStatusCreatedAt": current.statusCreatedAt,
          },
        },
      },
    ];

    if (amount > 0) {
      transactItems.push({
        Update: {
          TableName: tables.inventory,
          Key: { centreId: current.preferredCentreId, itemCategory: current.itemCategory },
          UpdateExpression: "SET #availableQty = #availableQty + :quantity, #freeQty = #freeQty + :quantity, #updatedAt = :updatedAt",
          ConditionExpression: "attribute_exists(#centreId) AND attribute_exists(#freeQty)",
          ExpressionAttributeNames: {
            "#centreId": "centreId",
            "#availableQty": "availableQty",
            "#freeQty": "freeQty",
            "#updatedAt": "updatedAt",
          },
          ExpressionAttributeValues: { ":quantity": amount, ":updatedAt": updatedAt },
        },
      });
    }
    transactItems.push(activityPut(tables.activityLogs, activity));

    await sendTransactionOrConflict(client, transactItems, "Donation receipt or inventory changed concurrently");
    return getDonation(current.donationId);
  }

  return {
    confirmReceived,
    createDonation,
    getDonation,
    assignPickupTask,
    approveAndAssignPickupTask,
    listByCentreStatus,
    listByDonor,
    listByStatus,
    updateStatus,
  };
}

module.exports = { createDonationsRepository, DONATION_STATUSES, DONATION_TRANSITIONS };
