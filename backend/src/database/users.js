"use strict";

const { PutCommand } = require("@aws-sdk/lib-dynamodb");
const {
  DeleteCommand,
  activityPut,
  asConflict,
  getByKey,
  isoTimestamp,
  makeActivityLog,
  normalizeEmail,
  PUBLIC_ROLES,
  queryPage,
  requireEnum,
  requireString,
  sendTransactionOrConflict,
  validateAddress,
} = require("./shared");
const { ConflictError, NotFoundError, ValidationError } = require("./errors");

const USER_STATUSES = Object.freeze(["PENDING", "ACTIVE", "REJECTED", "SUSPENDED"]);
const USER_STATUS_TRANSITIONS = Object.freeze({
  PENDING: ["ACTIVE", "REJECTED"],
  ACTIVE: ["SUSPENDED"],
  SUSPENDED: ["ACTIVE"],
  REJECTED: [],
});

function roleCreatedAt(user, approvedRole = user.approvedRole) {
  const role = approvedRole || user.requestedRole;
  return `${role}#${user.createdAt}#${user.userId}`;
}

function createUsersRepository(dependencies) {
  const { client, tables, now, id } = dependencies;
  const tableName = tables.users;

  async function getUser(userId) {
    const item = await getByKey(client, tableName, { userId });
    return item && !["EMAIL_RESERVATION", "REGISTRATION_RECOVERY"].includes(item.itemType) ? item : null;
  }

  async function getRegistrationRecovery(emailValue) {
    const email = normalizeEmail(emailValue);
    const item = await getByKey(client, tableName, { userId: `RECONCILE#${email}` });
    return item && item.itemType === "REGISTRATION_RECOVERY" ? item : null;
  }

  async function saveRegistrationRecovery({ email: emailValue, userId, registration }) {
    const email = normalizeEmail(emailValue);
    const cognitoUserId = requireString(userId, "userId");
    const savedRegistration = {
      fullName: requireString(registration.fullName, "fullName", { maxLength: 160 }),
      phone: requireString(registration.phone, "phone", { maxLength: 40 }),
      requestedRole: requireEnum(registration.requestedRole, "requestedRole", PUBLIC_ROLES),
      address: validateAddress(registration.address, "address"),
      passwordSetupRequired: registration.passwordSetupRequired === true,
    };
    if (registration.organisationName !== undefined) {
      savedRegistration.organisationName = requireString(
        registration.organisationName,
        "organisationName",
        { maxLength: 180 },
      );
    }
    const createdAt = isoTimestamp(now);
    await client.send(new PutCommand({
      TableName: tableName,
      Item: {
        userId: `RECONCILE#${email}`,
        itemType: "REGISTRATION_RECOVERY",
        email,
        cognitoUserId,
        ...savedRegistration,
        createdAt,
      },
      ConditionExpression: "attribute_not_exists(#userId) OR #itemType = :recovery",
      ExpressionAttributeNames: { "#userId": "userId", "#itemType": "itemType" },
      ExpressionAttributeValues: { ":recovery": "REGISTRATION_RECOVERY" },
    }));
  }

  async function deleteRegistrationRecovery(emailValue) {
    const email = normalizeEmail(emailValue);
    try {
      await client.send(new DeleteCommand({
        TableName: tableName,
        Key: { userId: `RECONCILE#${email}` },
        ConditionExpression: "#itemType = :recovery",
        ExpressionAttributeNames: { "#itemType": "itemType" },
        ExpressionAttributeValues: { ":recovery": "REGISTRATION_RECOVERY" },
      }));
    } catch (error) {
      if (error.name !== "ConditionalCheckFailedException") throw error;
    }
  }

  async function createPendingUser(input) {
    const userId = requireString(input.userId, "userId");
    const fullName = requireString(input.fullName, "fullName", { maxLength: 160 });
    const email = normalizeEmail(input.email);
    const address = validateAddress(input.address, "address");
    const requestedRole = requireEnum(input.requestedRole, "requestedRole", PUBLIC_ROLES);
    const createdAt = isoTimestamp(now);
    const user = {
      userId,
      fullName,
      email,
      address,
      requestedRole,
      accountStatus: "PENDING",
      createdAt,
      updatedAt: createdAt,
      roleCreatedAt: `${requestedRole}#${createdAt}#${userId}`,
    };

    if (input.phone !== undefined) user.phone = requireString(input.phone, "phone", { maxLength: 40 });
    if (input.organisationName !== undefined) {
      user.organisationName = requireString(input.organisationName, "organisationName", { maxLength: 180 });
    }
    if (requestedRole === "CENTRE" && !user.organisationName) {
      throw new ValidationError("organisationName is required for CENTRE registration");
    }
    if (input.centreId !== undefined) user.centreId = requireString(input.centreId, "centreId");

    const reservation = {
      userId: `EMAIL#${email}`,
      itemType: "EMAIL_RESERVATION",
      email,
      ownerUserId: userId,
      createdAt,
    };
    const activity = makeActivityLog({
      actorUserId: userId,
      actorRole: requestedRole,
      eventType: "USER_REGISTERED",
      targetType: "USER",
      targetId: userId,
      summary: "User registration submitted for review",
    }, dependencies);

    try {
      await sendTransactionOrConflict(client, [
        {
          Put: {
            TableName: tableName,
            Item: reservation,
            ConditionExpression: "attribute_not_exists(#userId)",
            ExpressionAttributeNames: { "#userId": "userId" },
          },
        },
        {
          Put: {
            TableName: tableName,
            Item: user,
            ConditionExpression: "attribute_not_exists(#userId)",
            ExpressionAttributeNames: { "#userId": "userId" },
          },
        },
        activityPut(tables.activityLogs, activity),
      ], "A user with this email or identity is already registered");
      return user;
    } catch (error) {
      if (error.name !== "ConflictError") throw error;

      const existingReservation = await getByKey(client, tableName, { userId: reservation.userId });
      if (existingReservation && existingReservation.ownerUserId === userId) {
        const existingUser = await getUser(userId);
        if (existingUser && existingUser.email === email && existingUser.requestedRole === requestedRole) {
          return existingUser;
        }
      }
      throw error;
    }
  }

  async function listUsers({ status, role, limit, nextKey }) {
    requireEnum(status, "status", USER_STATUSES);
    const params = {
      TableName: tableName,
      IndexName: "account-status-role-index",
      KeyConditionExpression: "#status = :status",
      ExpressionAttributeNames: { "#status": "accountStatus" },
      ExpressionAttributeValues: { ":status": status },
    };

    if (role !== undefined) {
      requireEnum(role, "role", ["ADMIN", ...PUBLIC_ROLES]);
      params.KeyConditionExpression += " AND begins_with(#roleCreatedAt, :rolePrefix)";
      params.ExpressionAttributeNames["#roleCreatedAt"] = "roleCreatedAt";
      params.ExpressionAttributeValues[":rolePrefix"] = `${role}#`;
    }

    return queryPage(client, params, { limit, nextKey });
  }

  async function updateAccountStatus({
    userId,
    expectedStatus,
    status,
    approvedRole,
    centreId,
    reviewedBy,
    rejectionReason,
  }) {
    requireEnum(expectedStatus, "expectedStatus", USER_STATUSES);
    requireEnum(status, "status", USER_STATUSES);
    if (!USER_STATUS_TRANSITIONS[expectedStatus].includes(status)) {
      throw new ValidationError(`Unsupported user status transition: ${expectedStatus} -> ${status}`);
    }

    const current = await getUser(requireString(userId, "userId"));
    if (!current) throw new NotFoundError("User not found");
    if (current.accountStatus !== expectedStatus) {
      throw new ConflictError("User status has changed; reload before reviewing");
    }

    if (approvedRole !== undefined && !(expectedStatus === "PENDING" && status === "ACTIVE")) {
      throw new ValidationError("approvedRole can only be assigned while approving a pending user");
    }
    const nextRole = approvedRole === undefined ? current.approvedRole : requireEnum(
      approvedRole,
      "approvedRole",
      ["ADMIN", ...PUBLIC_ROLES],
    );
    if (status === "ACTIVE" && !nextRole) {
      throw new ValidationError("approvedRole is required when activating a user");
    }
    if (centreId !== undefined && nextRole !== "CENTRE") {
      throw new ValidationError("centreId can only be assigned to CENTRE users");
    }

    const updatedAt = isoTimestamp(now);
    const roleKey = roleCreatedAt(current, nextRole);
    const names = {
      "#accountStatus": "accountStatus",
      "#updatedAt": "updatedAt",
      "#roleCreatedAt": "roleCreatedAt",
    };
    const values = {
      ":nextStatus": status,
      ":updatedAt": updatedAt,
      ":roleCreatedAt": roleKey,
      ":expectedStatus": expectedStatus,
      ":expectedRoleCreatedAt": current.roleCreatedAt,
    };
    let updateExpression = "SET #accountStatus = :nextStatus, #updatedAt = :updatedAt, #roleCreatedAt = :roleCreatedAt";
    if (nextRole) {
      names["#approvedRole"] = "approvedRole";
      values[":approvedRole"] = nextRole;
      updateExpression += ", #approvedRole = :approvedRole";
    }
    if (centreId !== undefined) {
      names["#centreId"] = "centreId";
      values[":centreId"] = requireString(centreId, "centreId");
      updateExpression += ", #centreId = :centreId";
    }
    if (reviewedBy !== undefined) {
      names["#reviewedBy"] = "reviewedBy";
      names["#reviewedAt"] = "reviewedAt";
      values[":reviewedBy"] = requireString(reviewedBy, "reviewedBy");
      values[":reviewedAt"] = updatedAt;
      updateExpression += ", #reviewedBy = :reviewedBy, #reviewedAt = :reviewedAt";
    }
    if (rejectionReason !== undefined) {
      names["#rejectionReason"] = "rejectionReason";
      values[":rejectionReason"] = requireString(rejectionReason, "rejectionReason", { maxLength: 500 });
      updateExpression += ", #rejectionReason = :rejectionReason";
    }

    const activity = makeActivityLog({
      actorUserId: requireString(reviewedBy, "reviewedBy"),
      actorRole: "ADMIN",
      eventType: status === "ACTIVE"
        ? expectedStatus === "SUSPENDED" ? "USER_REACTIVATED" : "USER_APPROVED"
        : status === "REJECTED" ? "USER_REJECTED" : "USER_SUSPENDED",
      targetType: "USER",
      targetId: userId,
      summary: `User account status changed to ${status}`,
    }, dependencies);

    try {
      await sendTransactionOrConflict(client, [
        {
          Update: {
            TableName: tableName,
            Key: { userId },
            UpdateExpression: updateExpression,
            ConditionExpression: "#accountStatus = :expectedStatus AND #roleCreatedAt = :expectedRoleCreatedAt",
            ExpressionAttributeNames: names,
            ExpressionAttributeValues: values,
          },
        },
        activityPut(tables.activityLogs, activity),
      ], "User status changed concurrently");
    } catch (error) {
      asConflict(error, "User status changed concurrently");
    }

    return getUser(userId);
  }

  async function changeEmail({ userId, email }) {
    const current = await getUser(requireString(userId, "userId"));
    if (!current) throw new NotFoundError("User not found");
    const nextEmail = normalizeEmail(email);
    if (nextEmail === current.email) return current;

    const updatedAt = isoTimestamp(now);
    const nextReservation = {
      userId: `EMAIL#${nextEmail}`,
      itemType: "EMAIL_RESERVATION",
      email: nextEmail,
      ownerUserId: current.userId,
      createdAt: updatedAt,
    };
    const oldReservationId = `EMAIL#${current.email}`;
    const activity = makeActivityLog({
      actorUserId: current.userId,
      actorRole: current.approvedRole || current.requestedRole,
      eventType: "USER_EMAIL_CHANGED",
      targetType: "USER",
      targetId: current.userId,
      summary: "User email address changed",
    }, dependencies);

    await sendTransactionOrConflict(client, [
      {
        Put: {
          TableName: tableName,
          Item: nextReservation,
          ConditionExpression: "attribute_not_exists(#userId)",
          ExpressionAttributeNames: { "#userId": "userId" },
        },
      },
      {
        Update: {
          TableName: tableName,
          Key: { userId: current.userId },
          UpdateExpression: "SET #email = :email, #updatedAt = :updatedAt",
          ConditionExpression: "#email = :oldEmail",
          ExpressionAttributeNames: { "#email": "email", "#updatedAt": "updatedAt" },
          ExpressionAttributeValues: { ":email": nextEmail, ":updatedAt": updatedAt, ":oldEmail": current.email },
        },
      },
      {
        Delete: {
          TableName: tableName,
          Key: { userId: oldReservationId },
          ConditionExpression: "#ownerUserId = :ownerUserId",
          ExpressionAttributeNames: { "#ownerUserId": "ownerUserId" },
          ExpressionAttributeValues: { ":ownerUserId": current.userId },
        },
      },
      activityPut(tables.activityLogs, activity),
    ], "Email address is already registered");

    return getUser(current.userId);
  }

  return {
    changeEmail,
    createPendingUser,
    deleteRegistrationRecovery,
    getRegistrationRecovery,
    getUser,
    listUsers,
    saveRegistrationRecovery,
    updateAccountStatus,
  };
}

module.exports = {
  createUsersRepository,
  USER_STATUSES,
  USER_STATUS_TRANSITIONS,
};
