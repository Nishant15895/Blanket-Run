"use strict";

const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const test = require("node:test");
const {
  AdminDeleteUserCommand,
  SignUpCommand,
  ConfirmSignUpCommand,
} = require("@aws-sdk/client-cognito-identity-provider");
const { PutObjectCommand } = require("@aws-sdk/client-s3");
const {
  actorFrom,
  createAuthenticator,
  requireRoles,
} = require("../src/auth/authenticate");
const { clearJwksCache, verifyCognitoJwt } = require("../src/auth/jwt");
const { createHandler } = require("../src/handlers/api");
const { createCognitoService } = require("../src/services/cognito");
const { createUploadService } = require("../src/services/s3Uploads");
const { sessionCookies } = require("../src/auth/session");
const { ForbiddenError, HttpError, ServiceUnavailableError } = require("../src/utils/errors");
const { decodeCursor, encodeCursor, parseBody, readPage } = require("../src/utils/http");
const {
  errorResponse,
  isAllowedOrigin,
  successResponse,
} = require("../src/utils/response");

const PRODUCTION_FRONTEND_ORIGIN = "https://blanket-run-imwgqe.amplify.app";

function makeJwt(privateKey, header, claims) {
  const encodedHeader = Buffer.from(JSON.stringify(header)).toString("base64url");
  const encodedClaims = Buffer.from(JSON.stringify(claims)).toString("base64url");
  const signingInput = `${encodedHeader}.${encodedClaims}`;
  const signature = crypto.sign("RSA-SHA256", Buffer.from(signingInput), privateKey).toString("base64url");
  return `${signingInput}.${signature}`;
}

function cognitoClaims(overrides = {}) {
  return {
    iss: "https://cognito-idp.ap-south-1.amazonaws.com/ap-south-1_testpool",
    token_use: "access",
    client_id: "client-id",
    sub: "cognito-user-1",
    email: "user@example.org",
    iat: Math.floor(Date.now() / 1000) - 10,
    exp: Math.floor(Date.now() / 1000) + 3600,
    ...overrides,
  };
}

function volunteerManagementHandler({ users, tasks }) {
  const statusUpdates = [];
  const database = {
    users: {
      async getUser(userId) {
        return users[userId] ? { ...users[userId] } : null;
      },
      async updateAccountStatus(input) {
        statusUpdates.push(input);
        const user = users[input.userId];
        if (!user || user.accountStatus !== input.expectedStatus) {
          throw new Error("User status changed concurrently");
        }
        user.accountStatus = input.status;
        return { ...user };
      },
    },
    tasks,
  };
  const tokenUsers = {
    "admin-token": "admin-1",
    "volunteer-token": "volunteer-1",
  };
  const handler = createHandler({
    aws: {},
    database,
    cognito: {
      async login() {
        return {
          AccessToken: "volunteer-token",
          RefreshToken: "test-refresh-token",
          ExpiresIn: 3600,
        };
      },
    },
    uploads: {},
    environment: {
      AWS_REGION: "ap-southeast-2",
      COGNITO_USER_POOL_ID: "ap-southeast-2_testpool",
      COGNITO_CLIENT_ID: "test-client",
      SESSION_COOKIE_SECURE: "true",
    },
    verifyToken: async (token) => {
      const userId = tokenUsers[token];
      if (!userId || !users[userId]) throw new Error("Invalid test token");
      return cognitoClaims({ sub: userId, email: users[userId].email });
    },
    logger: { error() {} },
  });

  function request(method, rawPath, token, body) {
    return handler({
      version: "2.0",
      rawPath,
      headers: token ? { authorization: `Bearer ${token}` } : {},
      requestContext: { http: { method } },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  }

  return { database, request, statusUpdates };
}

test("success and error responses use a consistent envelope without exposing stack details", () => {
  const success = successResponse({ userId: "user-1" }, "Loaded", {
    event: { headers: { origin: "https://app.example.org" } },
    environment: { CORS_ALLOWED_ORIGINS: "https://app.example.org" },
  });
  assert.deepEqual(JSON.parse(success.body), {
    success: true,
    message: "Loaded",
    data: { userId: "user-1" },
  });
  assert.equal(success.headers["access-control-allow-credentials"], "true");
  assert.equal(success.headers["access-control-allow-origin"], "https://app.example.org");

  const wildcardOverride = successResponse({}, "Loaded", {
    event: { headers: { origin: PRODUCTION_FRONTEND_ORIGIN } },
    headers: { "access-control-allow-origin": "*" },
  });
  assert.equal(wildcardOverride.headers["access-control-allow-origin"], PRODUCTION_FRONTEND_ORIGIN);
  const wildcardConfigured = successResponse({}, "Loaded", {
    event: { headers: { origin: "*" } },
    environment: { CORS_ALLOWED_ORIGINS: "*" },
  });
  assert.equal(wildcardConfigured.headers["access-control-allow-origin"], undefined);

  const internal = new Error("database endpoint password=secret");
  internal.stack = "private stack trace";
  const failure = errorResponse(internal);
  assert.equal(failure.statusCode, 500);
  assert.deepEqual(JSON.parse(failure.body), {
    success: false,
    message: "Something went wrong",
  });
  assert.equal(failure.body.includes("private stack trace"), false);
  assert.equal(failure.body.includes("secret"), false);

  const unavailable = errorResponse(new ServiceUnavailableError(
    "Authentication verification is temporarily unavailable",
  ));
  assert.equal(unavailable.statusCode, 503);
  assert.equal(JSON.parse(unavailable.body).message, "Authentication verification is temporarily unavailable");
});

test("production Amplify origin receives credentialed CORS on preflight, success, and error responses", async () => {
  const environment = { CORS_ALLOWED_ORIGINS: "http://localhost:5173" };
  assert.equal(isAllowedOrigin(PRODUCTION_FRONTEND_ORIGIN, environment), true);
  assert.equal(isAllowedOrigin("https://unapproved.example.org", environment), false);
  assert.equal(isAllowedOrigin("*", environment), false);
  assert.equal(isAllowedOrigin("*", { CORS_ALLOWED_ORIGINS: "*" }), false);

  const handler = createHandler({
    aws: {},
    database: {
      users: { async getUser() { return null; } },
      centres: {
        async listCentres(query) {
          assert.equal(query.status, "ACTIVE");
          return { items: [], nextKey: undefined };
        },
      },
    },
    cognito: {},
    uploads: {},
    environment,
    logger: { error() {} },
  });
  const corsHeaders = {
    origin: PRODUCTION_FRONTEND_ORIGIN,
    "access-control-request-method": "POST",
    "access-control-request-headers": "content-type",
  };

  const preflight = await handler({
    version: "2.0",
    rawPath: "/auth/login",
    headers: corsHeaders,
    requestContext: { http: { method: "OPTIONS" } },
  });
  assert.equal(preflight.statusCode, 204);
  assert.equal(preflight.headers["access-control-allow-origin"], PRODUCTION_FRONTEND_ORIGIN);
  assert.equal(preflight.headers["access-control-allow-credentials"], "true");
  assert.equal(preflight.headers["access-control-allow-methods"], "GET, POST, PATCH, PUT, DELETE, OPTIONS");
  assert.equal(preflight.headers["access-control-allow-headers"], "Authorization, Content-Type");

  const getPreflight = await handler({
    version: "2.0",
    rawPath: "/auth/me",
    headers: {
      ...corsHeaders,
      "access-control-request-method": "GET",
    },
    requestContext: { http: { method: "OPTIONS" } },
  });
  assert.equal(getPreflight.statusCode, 204);
  assert.equal(getPreflight.headers["access-control-allow-origin"], PRODUCTION_FRONTEND_ORIGIN);

  const rejectedOrigin = await handler({
    version: "2.0",
    rawPath: "/centres",
    headers: { origin: "https://unapproved.example.org" },
    requestContext: { http: { method: "GET" } },
  });
  assert.equal(rejectedOrigin.statusCode, 403);
  assert.equal(rejectedOrigin.headers["access-control-allow-origin"], undefined);

  const success = await handler({
    version: "2.0",
    rawPath: "/centres",
    headers: { origin: PRODUCTION_FRONTEND_ORIGIN },
    requestContext: { http: { method: "GET" } },
  });
  assert.equal(success.statusCode, 200);
  assert.equal(success.headers["access-control-allow-origin"], PRODUCTION_FRONTEND_ORIGIN);
  assert.equal(success.headers["access-control-allow-credentials"], "true");

  const failure = await handler({
    version: "2.0",
    rawPath: "/auth/me",
    headers: { origin: PRODUCTION_FRONTEND_ORIGIN },
    requestContext: { http: { method: "GET" } },
  });
  assert.equal(failure.statusCode, 401);
  assert.equal(failure.headers["access-control-allow-origin"], PRODUCTION_FRONTEND_ORIGIN);
  assert.equal(failure.headers["access-control-allow-credentials"], "true");
});

test("HTTP request helpers validate JSON, pagination cursors, and page limits", () => {
  assert.deepEqual(parseBody({ body: '{"name":"Blanket Run"}' }), { name: "Blanket Run" });
  assert.throws(() => parseBody({ body: "not-json" }), /valid JSON/);
  assert.throws(() => parseBody({ body: "[]" }), /JSON object/);

  const cursor = { donationId: "donation-1" };
  assert.deepEqual(decodeCursor(encodeCursor(cursor)), cursor);
  assert.throws(() => decodeCursor("not-a-cursor"), /cursor is invalid/);
  assert.throws(() => readPage({ queryStringParameters: { limit: "1000" } }), /between 1 and 100/);
});

test("Cognito JWT verification validates signature, issuer, expiry, token type, and client", async () => {
  clearJwksCache();
  const { privateKey, publicKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
  const jwk = { ...publicKey.export({ format: "jwk" }), kid: "key-1", alg: "RS256", use: "sig" };
  const options = {
    region: "ap-south-1",
    userPoolId: "ap-south-1_testpool",
    clientId: "client-id",
    fetchJwks: async () => ({ keys: [jwk] }),
  };
  const token = makeJwt(privateKey, { alg: "RS256", kid: "key-1" }, cognitoClaims());
  const verified = await verifyCognitoJwt(token, options);
  assert.equal(verified.sub, "cognito-user-1");

  const otherKey = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey;
  const forged = makeJwt(otherKey, { alg: "RS256", kid: "key-1" }, cognitoClaims());
  await assert.rejects(verifyCognitoJwt(forged, options), (error) => error.name === "AuthenticationError");

  await assert.rejects(verifyCognitoJwt(
    makeJwt(privateKey, { alg: "RS256", kid: "key-1" }, cognitoClaims({ exp: 1 })),
    options,
  ), (error) => error.name === "AuthenticationError");
  await assert.rejects(verifyCognitoJwt(
    makeJwt(privateKey, { alg: "RS256", kid: "key-1" }, cognitoClaims({ token_use: "id" })),
    options,
  ), (error) => error.name === "AuthenticationError");
  clearJwksCache();
});

test("temporary Cognito JWKS retrieval failures are not reported as valid identity or bad credentials", async () => {
  clearJwksCache();
  const { privateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
  const token = makeJwt(privateKey, { alg: "RS256", kid: "missing" }, cognitoClaims());
  await assert.rejects(verifyCognitoJwt(token, {
    region: "ap-south-1",
    userPoolId: "ap-south-1_testpool",
    clientId: "client-id",
    fetchJwks: async () => {
      throw new Error("network unavailable");
    },
  }), ServiceUnavailableError);
  clearJwksCache();
});

test("authorization derives roles and account status from the user record, not JWT role claims", async () => {
  const user = {
    userId: "cognito-user-1",
    email: "user@example.org",
    approvedRole: "DONOR",
    accountStatus: "ACTIVE",
  };
  const authenticate = createAuthenticator({
    users: { getUser: async () => user },
    environment: {
      AWS_REGION: "ap-south-1",
      COGNITO_USER_POOL_ID: "ap-south-1_testpool",
      COGNITO_CLIENT_ID: "client-id",
    },
    verifyToken: async () => ({ ...cognitoClaims(), role: "ADMIN" }),
  });
  const identity = await authenticate({ headers: { authorization: "Bearer valid-token" } });
  assert.equal(identity.user.approvedRole, "DONOR");
  assert.deepEqual(actorFrom(identity), { actorUserId: "cognito-user-1", actorRole: "DONOR" });
  assert.throws(() => requireRoles(identity, ["ADMIN"]), ForbiddenError);
  assert.equal(requireRoles(identity, ["DONOR"]), identity);

  const pendingAuthenticator = createAuthenticator({
    users: { getUser: async () => ({ ...user, accountStatus: "PENDING" }) },
    environment: {
      AWS_REGION: "ap-south-1",
      COGNITO_USER_POOL_ID: "ap-south-1_testpool",
      COGNITO_CLIENT_ID: "client-id",
    },
    verifyToken: async () => cognitoClaims(),
  });
  await assert.rejects(
    pendingAuthenticator({ headers: { authorization: "Bearer valid-token" } }),
    ForbiddenError,
  );
});

test("admin suspension and reactivation gate volunteer login and task access", async () => {
  const users = {
    "admin-1": {
      userId: "admin-1",
      email: "admin@example.org",
      approvedRole: "ADMIN",
      accountStatus: "ACTIVE",
    },
    "volunteer-1": {
      userId: "volunteer-1",
      email: "volunteer@example.org",
      approvedRole: "VOLUNTEER",
      accountStatus: "ACTIVE",
    },
  };
  const taskCalls = {
    available: 0,
    assigned: 0,
    history: 0,
    claim: 0,
    getTask: 0,
    updateStatus: 0,
  };
  const tasks = {
    async listDetailedByStatus() {
      taskCalls.available += 1;
      return { items: [], nextKey: undefined };
    },
    async listByVolunteer({ status }) {
      taskCalls[status === "COMPLETED" ? "history" : "assigned"] += 1;
      return { items: [], nextKey: undefined };
    },
    async claimTask(input) {
      taskCalls.claim += 1;
      return { taskId: input.taskId, volunteerUserId: input.volunteerUserId };
    },
    async getTask(taskId) {
      taskCalls.getTask += 1;
      return {
        taskId,
        taskType: "DONATION_PICKUP",
        volunteerUserId: "volunteer-1",
        status: "CLAIMED",
      };
    },
    async updateStatus(input) {
      taskCalls.updateStatus += 1;
      return { taskId: input.taskId, status: input.status };
    },
    async confirmDonationPickup(input) {
      taskCalls.updateStatus += 1;
      return { taskId: input.taskId, status: "PICKED_UP" };
    },
  };
  const { request, statusUpdates } = volunteerManagementHandler({ users, tasks });

  const suspended = await request(
    "PATCH",
    "/admin/users/volunteer-1/suspend",
    "admin-token"
  );
  assert.equal(suspended.statusCode, 200);
  assert.equal(JSON.parse(suspended.body).data.accountStatus, "SUSPENDED");
  assert.deepEqual(statusUpdates[0], {
    userId: "volunteer-1",
    expectedStatus: "ACTIVE",
    status: "SUSPENDED",
    reviewedBy: "admin-1",
  });

  const rejectedLogin = await request("POST", "/auth/login", undefined, {
    email: "volunteer@example.org",
    password: "fake-test-password",
  });
  assert.equal(rejectedLogin.statusCode, 403);
  assert.equal((rejectedLogin.cookies || []).length, 0);

  const suspendedRequests = [
    ["GET", "/volunteer/tasks/available"],
    ["GET", "/volunteer/tasks/assigned"],
    ["GET", "/volunteer/tasks/history"],
    ["POST", "/volunteer/tasks/task-1/claim"],
    ["PATCH", "/volunteer/tasks/task-1/status", { status: "IN_PROGRESS" }],
  ];
  for (const [method, path, body] of suspendedRequests) {
    const response = await request(method, path, "volunteer-token", body);
    assert.equal(response.statusCode, 403, `${method} ${path} should be forbidden`);
  }
  assert.deepEqual(taskCalls, {
    available: 0,
    assigned: 0,
    history: 0,
    claim: 0,
    getTask: 0,
    updateStatus: 0,
  });

  const reactivated = await request(
    "PATCH",
    "/admin/users/volunteer-1/reactivate",
    "admin-token"
  );
  assert.equal(reactivated.statusCode, 200);
  assert.equal(JSON.parse(reactivated.body).data.accountStatus, "ACTIVE");
  assert.deepEqual(statusUpdates[1], {
    userId: "volunteer-1",
    expectedStatus: "SUSPENDED",
    status: "ACTIVE",
    reviewedBy: "admin-1",
  });

  const acceptedLogin = await request("POST", "/auth/login", undefined, {
    email: "volunteer@example.org",
    password: "fake-test-password",
  });
  assert.equal(acceptedLogin.statusCode, 200);
  assert.equal((acceptedLogin.cookies || []).length, 2);

  const available = await request(
    "GET",
    "/volunteer/tasks/available",
    "volunteer-token"
  );
  const claim = await request(
    "POST",
    "/volunteer/tasks/task-1/claim",
    "volunteer-token"
  );
  const update = await request(
    "PATCH",
    "/volunteer/tasks/task-1/status",
    "volunteer-token",
    { status: "PICKED_UP" }
  );
  assert.equal(available.statusCode, 200);
  assert.equal(claim.statusCode, 200);
  assert.equal(update.statusCode, 200);
  assert.equal(taskCalls.available, 1);
  assert.equal(taskCalls.claim, 1);
  assert.equal(taskCalls.getTask, 1);
  assert.equal(taskCalls.updateStatus, 1);
});

test("non-admin users cannot suspend or reactivate accounts", async () => {
  const users = {
    "admin-1": {
      userId: "admin-1",
      email: "admin@example.org",
      approvedRole: "ADMIN",
      accountStatus: "ACTIVE",
    },
    "volunteer-1": {
      userId: "volunteer-1",
      email: "volunteer@example.org",
      approvedRole: "VOLUNTEER",
      accountStatus: "ACTIVE",
    },
    "volunteer-target": {
      userId: "volunteer-target",
      email: "target@example.org",
      approvedRole: "VOLUNTEER",
      accountStatus: "ACTIVE",
    },
    "volunteer-suspended": {
      userId: "volunteer-suspended",
      email: "suspended@example.org",
      approvedRole: "VOLUNTEER",
      accountStatus: "SUSPENDED",
    },
  };
  const { request, statusUpdates } = volunteerManagementHandler({
    users,
    tasks: {},
  });

  for (const path of [
    "/admin/users/volunteer-target/suspend",
    "/admin/users/volunteer-suspended/reactivate",
  ]) {
    const response = await request("PATCH", path, "volunteer-token");
    assert.equal(response.statusCode, 403, `${path} should be admin-only`);
  }
  assert.equal(statusUpdates.length, 0);
  assert.equal(users["volunteer-target"].accountStatus, "ACTIVE");
  assert.equal(users["volunteer-suspended"].accountStatus, "SUSPENDED");
});

test("admin approval creates one pickup task that volunteers claim and complete through centre confirmation", async () => {
  const users = {
    "admin-1": {
      userId: "admin-1",
      email: "admin@example.org",
      approvedRole: "ADMIN",
      accountStatus: "ACTIVE",
    },
    "donor-1": {
      userId: "donor-1",
      email: "donor@example.org",
      approvedRole: "DONOR",
      accountStatus: "ACTIVE",
    },
    "volunteer-1": {
      userId: "volunteer-1",
      email: "volunteer@example.org",
      approvedRole: "VOLUNTEER",
      accountStatus: "ACTIVE",
    },
    "volunteer-2": {
      userId: "volunteer-2",
      email: "volunteer2@example.org",
      approvedRole: "VOLUNTEER",
      accountStatus: "ACTIVE",
    },
  };
  const donations = {
    "donation-1": {
      donationId: "donation-1",
      donorUserId: "donor-1",
      preferredCentreId: "centre-1",
      itemCategory: "BLANKET",
      quantity: 2,
      pickupAddress: "1 Donor Road",
      description: "Two wool blankets",
      status: "PENDING",
    },
    "donation-rejected": {
      donationId: "donation-rejected",
      donorUserId: "donor-1",
      preferredCentreId: "centre-1",
      itemCategory: "JACKET",
      quantity: 1,
      status: "PENDING",
    },
    "donation-approved-before-deploy": {
      donationId: "donation-approved-before-deploy",
      donorUserId: "donor-1",
      preferredCentreId: "centre-1",
      itemCategory: "SWEATER",
      quantity: 1,
      status: "APPROVED",
    },
  };
  const tasks = [];
  let approvalCalls = 0;
  const database = {
    users: {
      async getUser(userId) {
        return users[userId] || null;
      },
    },
    centres: {
      async getCentre(centreId) {
        return {
          centreId,
          name: `Centre ${centreId}`,
          status: "ACTIVE",
          address: { line1: "9 Centre St", city: "Sydney", region: "NSW", postalCode: "2000", country: "AU" },
        };
      },
    },
    donations: {
      async getDonation(donationId) {
        return donations[donationId] ? { ...donations[donationId] } : null;
      },
      async approveAndAssignPickupTask({ donationId }) {
        approvalCalls += 1;
        const donation = donations[donationId];
        donation.status = "PICKUP_ASSIGNED";
        const task = {
          taskId: `pickup-${donationId}`,
          taskType: "DONATION_PICKUP",
          relatedRecordId: donationId,
          centreId: donation.preferredCentreId,
          status: "OPEN",
          createdAt: "2026-12-19T10:00:00.000Z",
        };
        tasks.push(task);
        return { donation: { ...donation }, task: { ...task } };
      },
      async assignPickupTask({ donationId, centreId }) {
        const donation = donations[donationId];
        donation.status = "PICKUP_ASSIGNED";
        const task = {
          taskId: `pickup-${donationId}`,
          taskType: "DONATION_PICKUP",
          relatedRecordId: donationId,
          centreId,
          status: "OPEN",
          createdAt: "2026-12-19T10:00:00.000Z",
        };
        tasks.push(task);
        return { donation: { ...donation }, task: { ...task } };
      },
      async updateStatus({ donationId, status }) {
        donations[donationId].status = status;
        return { ...donations[donationId] };
      },
      async listByDonor({ donorUserId }) {
        return {
          items: Object.values(donations).filter((donation) => donation.donorUserId === donorUserId),
          nextKey: undefined,
        };
      },
    },
    tasks: {
      async listByStatus({ status }) {
        return { items: tasks.filter((task) => task.status === status), nextKey: undefined };
      },
      async listDetailedByStatus({ status }) {
        return { items: tasks.filter((task) => task.status === status), nextKey: undefined };
      },
      async listByVolunteer({ volunteerUserId, status }) {
        return {
          items: tasks.filter((task) => (
            task.volunteerUserId === volunteerUserId && task.status === status
          )),
          nextKey: undefined,
        };
      },
      async claimTask({ taskId, actor }) {
        const task = tasks.find((item) => item.taskId === taskId);
        if (
          !task
          || task.status !== "OPEN"
          || task.volunteerUserId
          || !actor
          || actor.actorRole !== "VOLUNTEER"
        ) {
          throw new HttpError(409, "Task is no longer available");
        }
        task.status = "CLAIMED";
        task.volunteerUserId = actor.actorUserId;
        return { ...task };
      },
      async getTask(taskId) {
        const task = tasks.find((item) => item.taskId === taskId);
        return task ? { ...task } : null;
      },
      async updateStatus({ taskId, status }) {
        const task = tasks.find((item) => item.taskId === taskId);
        task.status = status;
        return { ...task };
      },
      async confirmDonationPickup({ taskId, actor }) {
        const task = tasks.find((item) => item.taskId === taskId);
        if (
          task.status !== "CLAIMED"
          || task.volunteerUserId !== actor.actorUserId
          || actor.actorRole !== "VOLUNTEER"
        ) {
          throw new HttpError(409, "Only the assigned volunteer can confirm pickup");
        }
        task.status = "PICKED_UP";
        task.pickedUpByUserId = actor.actorUserId;
        donations[task.relatedRecordId].status = "PICKED_UP";
        return { task: { ...task }, donation: { ...donations[task.relatedRecordId] } };
      },
      async markDonationDelivered({ taskId }) {
        const task = tasks.find((item) => item.taskId === taskId);
        task.status = "AWAITING_CENTRE_CONFIRMATION";
        return { task: { ...task }, donation: { ...donations[task.relatedRecordId] } };
      },
    },
    requests: {
      async getRequest(requestId) {
        return requestId === "request-1"
          ? { requestId, itemCategory: "JACKET", shelterName: "Hope Shelter", deliveryAddress: "5 Shelter Lane" }
          : null;
      },
      async startDeliveryTask({ taskId }) {
        const task = tasks.find((item) => item.taskId === taskId);
        task.status = "IN_PROGRESS";
        return { task: { ...task } };
      },
      async completeDeliveryTask({ taskId }) {
        const task = tasks.find((item) => item.taskId === taskId);
        task.status = "COMPLETED";
        return { task: { ...task } };
      },
    },
  };
  const tokenUsers = {
    "admin-token": "admin-1",
    "donor-token": "donor-1",
    "volunteer-token": "volunteer-1",
    "other-volunteer-token": "volunteer-2",
  };
  const handler = createHandler({
    aws: {},
    database,
    cognito: {},
    uploads: {},
    environment: {},
    verifyToken: async (token) => {
      const user = users[tokenUsers[token]];
      return cognitoClaims({ sub: user.userId, email: user.email });
    },
    logger: { error() {} },
  });
  function request(method, rawPath, token, body) {
    return handler({
      version: "2.0",
      rawPath,
      headers: { authorization: `Bearer ${token}` },
      requestContext: { http: { method } },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  }

  const forbiddenApproval = await request(
    "PATCH",
    "/admin/donations/donation-1/status",
    "volunteer-token",
    { status: "APPROVED" }
  );
  assert.equal(forbiddenApproval.statusCode, 403);
  assert.equal(approvalCalls, 0);

  const approval = await request(
    "PATCH",
    "/admin/donations/donation-1/status",
    "admin-token",
    { status: "APPROVED" }
  );
  assert.equal(approval.statusCode, 200);
  assert.equal(JSON.parse(approval.body).data.status, "PICKUP_ASSIGNED");
  assert.equal(tasks.length, 1);

  const approvalRetry = await request(
    "PATCH",
    "/admin/donations/donation-1/status",
    "admin-token",
    { status: "APPROVED" }
  );
  assert.equal(approvalRetry.statusCode, 200);
  assert.equal(approvalCalls, 1);
  assert.equal(tasks.length, 1);

  const rejection = await request(
    "PATCH",
    "/admin/donations/donation-rejected/status",
    "admin-token",
    { status: "REJECTED" }
  );
  assert.equal(rejection.statusCode, 200);
  assert.equal(JSON.parse(rejection.body).data.status, "REJECTED");
  assert.equal(tasks.length, 1);

  const legacyPickup = await request(
    "POST",
    "/admin/donations/donation-approved-before-deploy/pickup-task",
    "admin-token",
    { locations: { pickup: "Donor address", dropoff: "centre-1" } }
  );
  assert.equal(legacyPickup.statusCode, 201);
  assert.equal(JSON.parse(legacyPickup.body).data.donation.status, "PICKUP_ASSIGNED");
  assert.equal(tasks.length, 2);

  const available = await request(
    "GET",
    "/volunteer/tasks/available",
    "volunteer-token"
  );
  assert.deepEqual(
    JSON.parse(available.body).data.items.map((task) => task.taskId).sort(),
    ["pickup-donation-1", "pickup-donation-approved-before-deploy"].sort()
  );
  const volunteerView = JSON.parse(available.body).data.items
    .find((task) => task.taskId === "pickup-donation-1");
  assert.equal(volunteerView.goods.itemCategory, donations["donation-1"].itemCategory);
  assert.equal(volunteerView.goods.quantity, donations["donation-1"].quantity);
  assert.deepEqual(volunteerView.pickupAddress, donations["donation-1"].pickupAddress);
  assert.equal(volunteerView.goods.description, "Two wool blankets");
  assert.equal(volunteerView.dropoffAddress.line1, "9 Centre St");
  assert.equal(volunteerView.dropoffName, "Centre centre-1");
  for (const hidden of ["relatedRecordId", "centreId", "volunteerUserId", "donorUserId", "locations"]) {
    assert.equal(hidden in volunteerView, false, `${hidden} must not be shown to volunteers`);
  }

  const unauthorizedTasks = await request(
    "GET",
    "/volunteer/tasks/available",
    "admin-token"
  );
  assert.equal(unauthorizedTasks.statusCode, 403);

  const pickupTaskId = "pickup-donation-1";
  const claim = await request(
    "POST",
    `/volunteer/tasks/${pickupTaskId}/claim`,
    "volunteer-token"
  );
  assert.equal(claim.statusCode, 200);
  assert.equal(JSON.parse(claim.body).data.volunteerUserId, users["volunteer-1"].userId);
  assert.equal(tasks[0].volunteerUserId, users["volunteer-1"].userId);
  const availableAfterClaim = await request(
    "GET",
    "/volunteer/tasks/available",
    "volunteer-token"
  );
  const availableTaskIds = JSON.parse(availableAfterClaim.body).data.items
    .map((task) => task.taskId);
  assert.equal(availableTaskIds.includes(pickupTaskId), false);
  assert.deepEqual(availableTaskIds, ["pickup-donation-approved-before-deploy"]);
  const assigned = await request(
    "GET",
    "/volunteer/tasks/assigned",
    "volunteer-token"
  );
  const myTasks = JSON.parse(assigned.body).data.items;
  assert.equal(myTasks.filter((task) => task.taskId === pickupTaskId).length, 1);
  assert.equal(myTasks[0].status, "CLAIMED");
  const otherVolunteerClaim = await request(
    "POST",
    `/volunteer/tasks/${pickupTaskId}/claim`,
    "other-volunteer-token"
  );
  assert.equal(otherVolunteerClaim.statusCode, 409);

  const startPickup = await request(
    "PATCH",
    `/volunteer/tasks/${pickupTaskId}/status`,
    "volunteer-token",
    { status: "IN_PROGRESS" }
  );
  assert.equal(startPickup.statusCode, 400);
  const completePickup = await request(
    "PATCH",
    `/volunteer/tasks/${pickupTaskId}/status`,
    "volunteer-token",
    { status: "COMPLETED" }
  );
  assert.equal(completePickup.statusCode, 400);
  assert.equal(tasks[0].status, "CLAIMED");
  const otherVolunteerPickup = await request(
    "PATCH",
    `/volunteer/tasks/${pickupTaskId}/status`,
    "other-volunteer-token",
    { status: "PICKED_UP" }
  );
  assert.equal(otherVolunteerPickup.statusCode, 404);
  assert.equal(tasks[0].status, "CLAIMED");
  assert.equal(donations["donation-1"].status, "PICKUP_ASSIGNED");
  const pickup = await request(
    "PATCH",
    `/volunteer/tasks/${pickupTaskId}/status`,
    "volunteer-token",
    { status: "PICKED_UP" }
  );
  assert.equal(pickup.statusCode, 200);
  assert.equal(donations["donation-1"].status, "PICKED_UP");
  assert.equal(tasks[0].status, "PICKED_UP");
  assert.equal(tasks[0].pickedUpByUserId, users["volunteer-1"].userId);
  const duplicatePickup = await request(
    "PATCH",
    `/volunteer/tasks/${pickupTaskId}/status`,
    "volunteer-token",
    { status: "PICKED_UP" }
  );
  assert.equal(duplicatePickup.statusCode, 409);
  assert.equal(tasks[0].status, "PICKED_UP");
  assert.equal(donations["donation-1"].status, "PICKED_UP");
  const deliveryToCentre = await request(
    "PATCH",
    `/volunteer/tasks/${pickupTaskId}/status`,
    "volunteer-token",
    { status: "AWAITING_CENTRE_CONFIRMATION" }
  );
  assert.equal(deliveryToCentre.statusCode, 200);
  assert.equal(tasks[0].status, "AWAITING_CENTRE_CONFIRMATION");

  tasks.push({
    taskId: "delivery-1",
    taskType: "DONATION_DELIVERY",
    relatedRecordId: "request-1",
    centreId: "centre-1",
    status: "OPEN",
    createdAt: "2026-12-19T10:01:00.000Z",
  });
  const deliveryAvailable = await request(
    "GET",
    "/volunteer/tasks/available",
    "volunteer-token"
  );
  const deliveryView = JSON.parse(deliveryAvailable.body).data.items.find((task) => task.taskId === "delivery-1");
  assert.ok(deliveryView);
  assert.equal(deliveryView.goods.itemCategory, "JACKET");
  assert.equal(deliveryView.pickupAddress.line1, "9 Centre St");
  assert.equal(deliveryView.dropoffAddress, "5 Shelter Lane");
  assert.equal(deliveryView.dropoffName, "Hope Shelter");
  await request("POST", "/volunteer/tasks/delivery-1/claim", "volunteer-token");
  const startDelivery = await request(
    "PATCH",
    "/volunteer/tasks/delivery-1/status",
    "volunteer-token",
    { status: "IN_PROGRESS" }
  );
  assert.equal(startDelivery.statusCode, 200);
  const completeDelivery = await request(
    "PATCH",
    "/volunteer/tasks/delivery-1/status",
    "volunteer-token",
    { status: "COMPLETED" }
  );
  assert.equal(completeDelivery.statusCode, 200);
  const history = await request(
    "GET",
    "/volunteer/tasks/history",
    "volunteer-token"
  );
  assert.deepEqual(
    JSON.parse(history.body).data.items.map((task) => task.taskId).sort(),
    ["delivery-1"]
  );

  const donorDonations = await request("GET", "/donations", "donor-token");
  assert.equal(JSON.parse(donorDonations.body).data.items[0].status, "PICKED_UP");
});

test("pickup workflow enforces volunteer and centre roles through centre receipt and discrepancy review", async () => {
  const users = {
    "admin-1": {
      userId: "admin-1",
      email: "admin@example.org",
      approvedRole: "ADMIN",
      accountStatus: "ACTIVE",
    },
    "volunteer-1": {
      userId: "volunteer-1",
      email: "volunteer@example.org",
      fullName: "Volunteer One",
      phone: "+910000000001",
      approvedRole: "VOLUNTEER",
      accountStatus: "ACTIVE",
    },
    "volunteer-2": {
      userId: "volunteer-2",
      email: "volunteer2@example.org",
      approvedRole: "VOLUNTEER",
      accountStatus: "ACTIVE",
    },
    "centre-manager-1": {
      userId: "centre-manager-1",
      email: "centre1@example.org",
      approvedRole: "CENTRE",
      accountStatus: "ACTIVE",
      centreId: "centre-1",
    },
    "centre-manager-2": {
      userId: "centre-manager-2",
      email: "centre2@example.org",
      approvedRole: "CENTRE",
      accountStatus: "ACTIVE",
      centreId: "centre-2",
    },
    "former-centre-manager": {
      userId: "former-centre-manager",
      email: "former-centre-manager@example.org",
      approvedRole: "CENTRE",
      accountStatus: "ACTIVE",
      centreId: "centre-1",
    },
  };
  const donations = {
    "donation-1": {
      donationId: "donation-1",
      donorUserId: "donor-1",
      itemCategory: "BLANKET",
      quantity: 2,
      condition: "GOOD",
      pickupAddress: "1 Donor Road",
      preferredCentreId: "centre-1",
      status: "PICKUP_ASSIGNED",
    },
    "donation-2": {
      donationId: "donation-2",
      donorUserId: "donor-2",
      itemCategory: "JACKET",
      quantity: 3,
      preferredCentreId: "centre-1",
      status: "PICKED_UP",
    },
  };
  const tasks = [
    {
      taskId: "pickup-1",
      taskType: "DONATION_PICKUP",
      relatedRecordId: "donation-1",
      centreId: "centre-1",
      volunteerUserId: "volunteer-1",
      quantity: 2,
      status: "CLAIMED",
      createdAt: "2026-12-19T10:00:00.000Z",
    },
    {
      taskId: "pickup-2",
      taskType: "DONATION_PICKUP",
      relatedRecordId: "donation-2",
      centreId: "centre-1",
      volunteerUserId: "volunteer-1",
      quantity: 3,
      status: "AWAITING_CENTRE_CONFIRMATION",
      createdAt: "2026-12-19T09:00:00.000Z",
    },
  ];
  const notificationState = {};
  const database = {
    users: {
      async getUser(userId) {
        return users[userId] || null;
      },
    },
    centres: {
      async getCentre(centreId) {
        const managerUserId = centreId === "centre-1"
          ? "centre-manager-1"
          : "centre-manager-2";
        return {
          centreId,
          name: `Centre ${centreId}`,
          status: "ACTIVE",
          managerUserId,
          ...(notificationState[centreId] || {}),
        };
      },
      async updateNotificationState({ centreId, logIds, state }) {
        const attribute = state === "READ" ? "notificationReadIds" : "notificationDismissedIds";
        notificationState[centreId] = notificationState[centreId] || {};
        const ids = notificationState[centreId][attribute] || new Set();
        logIds.forEach((logId) => ids.add(logId));
        notificationState[centreId][attribute] = ids;
        return { logIds, state };
      },
    },
    donations: {
      async getDonation(donationId) {
        return donations[donationId] || null;
      },
    },
    tasks: {
      async getTask(taskId) {
        return tasks.find((task) => task.taskId === taskId) || null;
      },
      async listByCentreStatus({ centreId, status, taskType }) {
        return {
          items: tasks.filter((task) => (
            task.centreId === centreId
            && task.status === status
            && task.taskType === taskType
          )),
          nextKey: undefined,
        };
      },
      async listDetailedByStatus({ status }) {
        return { items: tasks.filter((task) => task.status === status), nextKey: undefined };
      },
      async listDiscrepancies() {
        return {
          items: tasks.filter((task) => task.discrepancy?.status === "OPEN"),
          nextKey: undefined,
        };
      },
      async listByVolunteer({ volunteerUserId, status }) {
        return {
          items: tasks.filter((task) => task.volunteerUserId === volunteerUserId && task.status === status),
          nextKey: undefined,
        };
      },
      async confirmDonationPickup({ taskId, actor }) {
        const task = tasks.find((item) => item.taskId === taskId);
        if (task.status !== "CLAIMED" || task.volunteerUserId !== actor.actorUserId) {
          throw new HttpError(409, "Task status changed");
        }
        task.status = "PICKED_UP";
        task.pickedUpByUserId = actor.actorUserId;
        donations[task.relatedRecordId].status = "PICKED_UP";
        return { task, donation: donations[task.relatedRecordId] };
      },
      async markDonationDelivered({ taskId, actor }) {
        const task = tasks.find((item) => item.taskId === taskId);
        if (task.status !== "PICKED_UP" || task.volunteerUserId !== actor.actorUserId) {
          throw new HttpError(409, "Task status changed");
        }
        task.status = "AWAITING_CENTRE_CONFIRMATION";
        task.deliveredByUserId = actor.actorUserId;
        return { task, donation: donations[task.relatedRecordId] };
      },
      async confirmDonationReceipt({ taskId, centreId, actor }) {
        const task = tasks.find((item) => item.taskId === taskId);
        if (task.centreId !== centreId) throw new HttpError(404, "Pickup task not found");
        if (task.status !== "AWAITING_CENTRE_CONFIRMATION") {
          throw new HttpError(409, "Task is not awaiting centre confirmation");
        }
        task.status = "COMPLETED";
        task.receivedByUserId = actor.actorUserId;
        donations[task.relatedRecordId].status = "RECEIVED";
        return { task, donation: donations[task.relatedRecordId] };
      },
      async reportDonationDiscrepancy({ taskId, centreId, description, actualReceivedQty, actor }) {
        const task = tasks.find((item) => item.taskId === taskId);
        if (task.centreId !== centreId) throw new HttpError(404, "Pickup task not found");
        if (task.discrepancy) throw new HttpError(409, "Discrepancy already reported");
        task.discrepancy = {
          description,
          expectedQty: task.quantity,
          actualReceivedQty,
          reportedByUserId: actor.actorUserId,
          status: "OPEN",
        };
        return task;
      },
    },
    activityLogs: {
      async listByTarget() {
        return {
          items: [{
            logId: "notification-1",
            eventType: "DONATION_ON_THE_WAY",
            summary: "A volunteer picked up a donation and is bringing it to your centre",
            createdAt: "2026-12-19T10:00:00.000Z",
          }],
          nextKey: undefined,
        };
      },
    },
  };
  const tokenUsers = {
    "admin-token": "admin-1",
    "volunteer-token": "volunteer-1",
    "other-volunteer-token": "volunteer-2",
    "centre-token": "centre-manager-1",
    "other-centre-token": "centre-manager-2",
    "former-centre-token": "former-centre-manager",
  };
  const handler = createHandler({
    aws: {},
    database,
    cognito: {},
    uploads: {},
    environment: {},
    verifyToken: async (token) => {
      const user = users[tokenUsers[token]];
      return cognitoClaims({ sub: user.userId, email: user.email });
    },
    logger: { error() {} },
  });
  function request(method, rawPath, token, body) {
    const [path, search = ""] = rawPath.split("?");
    return handler({
      version: "2.0",
      rawPath: path,
      headers: { authorization: `Bearer ${token}` },
      requestContext: { http: { method } },
      ...(search
        ? { queryStringParameters: Object.fromEntries(new URLSearchParams(search)) }
        : {}),
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  }

  const otherVolunteer = await request(
    "PATCH",
    "/volunteer/tasks/pickup-1/status",
    "other-volunteer-token",
    { status: "PICKED_UP" }
  );
  assert.equal(otherVolunteer.statusCode, 404);
  const volunteerCompletion = await request(
    "PATCH",
    "/volunteer/tasks/pickup-1/status",
    "volunteer-token",
    { status: "COMPLETED" }
  );
  assert.equal(volunteerCompletion.statusCode, 400);
  assert.equal(tasks[0].status, "CLAIMED");

  const pickup = await request(
    "PATCH",
    "/volunteer/tasks/pickup-1/status",
    "volunteer-token",
    { status: "PICKED_UP" }
  );
  assert.equal(pickup.statusCode, 200);
  assert.equal(tasks[0].status, "PICKED_UP");
  assert.equal(donations["donation-1"].status, "PICKED_UP");

  const notification = await request("GET", "/centre/notifications", "centre-token");
  assert.equal(notification.statusCode, 200);
  assert.equal(JSON.parse(notification.body).data.items[0].eventType, "DONATION_ON_THE_WAY");
  assert.equal(JSON.parse(notification.body).data.items[0].read, false);

  const markRead = await request("POST", "/centre/notifications/read", "centre-token", { logIds: ["notification-1"] });
  assert.equal(markRead.statusCode, 200);
  const afterRead = await request("GET", "/centre/notifications", "centre-token");
  assert.equal(JSON.parse(afterRead.body).data.items[0].read, true);
  const otherCentreList = await request("GET", "/centre/notifications", "other-centre-token");
  assert.equal(JSON.parse(otherCentreList.body).data.items[0].read, false);
  const volunteerRead = await request("POST", "/centre/notifications/read", "volunteer-token", { logIds: ["notification-1"] });
  assert.equal(volunteerRead.statusCode, 403);

  const dismiss = await request("POST", "/centre/notifications/dismiss", "centre-token", { logIds: ["notification-1"] });
  assert.equal(dismiss.statusCode, 200);
  const afterDismiss = await request("GET", "/centre/notifications", "centre-token");
  assert.equal(JSON.parse(afterDismiss.body).data.items.length, 0);
  assert.equal(tasks[0].status, "PICKED_UP", "notification state must not touch the pickup task");

  const delivered = await request(
    "PATCH",
    "/volunteer/tasks/pickup-1/status",
    "volunteer-token",
    { status: "AWAITING_CENTRE_CONFIRMATION" }
  );
  assert.equal(delivered.statusCode, 200);
  assert.equal(tasks[0].status, "AWAITING_CENTRE_CONFIRMATION");

  const awaiting = await request("GET", "/centre/pickup-tasks", "centre-token");
  assert.equal(awaiting.statusCode, 200);
  assert.equal(JSON.parse(awaiting.body).data.items[0].volunteer.fullName, "Volunteer One");
  assert.equal(JSON.parse(awaiting.body).data.items[0].donation.pickupAddress, "1 Donor Road");

  const wrongCentre = await request(
    "POST",
    "/centre/pickup-tasks/pickup-1/confirm-receipt",
    "other-centre-token",
    { actualReceivedQty: 2 }
  );
  assert.equal(wrongCentre.statusCode, 404);
  const volunteerCentreAction = await request(
    "POST",
    "/centre/pickup-tasks/pickup-1/confirm-receipt",
    "volunteer-token",
    { actualReceivedQty: 2 }
  );
  assert.equal(volunteerCentreAction.statusCode, 403);
  const formerManagerAction = await request(
    "POST",
    "/centre/pickup-tasks/pickup-1/confirm-receipt",
    "former-centre-token",
    { actualReceivedQty: 2 }
  );
  assert.equal(formerManagerAction.statusCode, 403);

  const confirmed = await request(
    "POST",
    "/centre/pickup-tasks/pickup-1/confirm-receipt",
    "centre-token",
    { actualReceivedQty: 2 }
  );
  assert.equal(confirmed.statusCode, 200);
  assert.equal(tasks[0].status, "COMPLETED");
  assert.equal(donations["donation-1"].status, "RECEIVED");
  const duplicateConfirmation = await request(
    "POST",
    "/centre/pickup-tasks/pickup-1/confirm-receipt",
    "centre-token",
    { actualReceivedQty: 2 }
  );
  assert.equal(duplicateConfirmation.statusCode, 409);

  const discrepancy = await request(
    "POST",
    "/centre/pickup-tasks/pickup-2/report-discrepancy",
    "centre-token",
    { actualReceivedQty: 2, description: "One jacket was missing" }
  );
  assert.equal(discrepancy.statusCode, 200);
  assert.equal(tasks[1].status, "AWAITING_CENTRE_CONFIRMATION");
  const duplicateDiscrepancy = await request(
    "POST",
    "/centre/pickup-tasks/pickup-2/report-discrepancy",
    "centre-token",
    { actualReceivedQty: 2, description: "Duplicate report" }
  );
  assert.equal(duplicateDiscrepancy.statusCode, 409);

  const adminDiscrepancies = await request(
    "GET",
    "/admin/tasks/discrepancies",
    "admin-token"
  );
  assert.equal(adminDiscrepancies.statusCode, 200);
  assert.equal(JSON.parse(adminDiscrepancies.body).data.items[0].taskId, "pickup-2");
  const completedTasks = await request(
    "GET",
    "/admin/tasks?status=COMPLETED",
    "admin-token"
  );
  assert.equal(completedTasks.statusCode, 200);
  assert.equal(JSON.parse(completedTasks.body).data.items[0].taskId, "pickup-1");
  const volunteerAdminAccess = await request(
    "GET",
    "/admin/tasks/discrepancies",
    "volunteer-token"
  );
  assert.equal(volunteerAdminAccess.statusCode, 403);
});

test("registration creates a pending user only after successful OTP verification", async () => {
  let recovery = null;
  let createCount = 0;
  const savedUsers = [];
  const database = {
    users: {
      async getRegistrationRecovery() {
        return recovery;
      },
      async createPendingUser(input) {
        savedUsers.push(input);
        createCount += 1;
        return { ...input, accountStatus: "PENDING" };
      },
      async getUser() {
        return null;
      },
      async saveRegistrationRecovery(input) {
        recovery = {
          itemType: "REGISTRATION_RECOVERY",
          cognitoUserId: input.userId,
          email: input.email,
          ...input.registration,
        };
      },
      async deleteRegistrationRecovery() {
        recovery = null;
      },
    },
  };

  const cognitoCalls = [];
  const cognitoClient = {
    async send(command) {
      cognitoCalls.push(command);

      if (command instanceof SignUpCommand) {
        return { UserSub: "cognito-user-1" };
      }

      if (command instanceof ConfirmSignUpCommand) {
        if (command.input.ConfirmationCode === "123456") {
          return {};
        }
        const error = new Error("Invalid confirmation code");
        error.name = "CodeMismatchException";
        throw error;
      }

      throw new Error(`Unexpected command ${command.constructor.name}`);
    },
  };

  const service = createCognitoService({
    client: cognitoClient,
    database,
    environment: {
      COGNITO_CLIENT_ID: "client-id",
      COGNITO_USER_POOL_ID: "pool-id",
    },
  });

  const input = {
    email: "user@example.org",
    fullName: "A User",
    phone: "+14155550123",
    address: "San Francisco",
    requestedRole: "DONOR",
  };

  // Signup creates a Cognito account and temporary registration record only.
  const registration = await service.register(input);
  assert.equal(registration.emailConfirmationRequired, true);
  assert.equal(registration.passwordSetupRequired, true);
  assert.equal(createCount, 0);
  assert.ok(recovery);
  assert.equal(recovery.cognitoUserId, "cognito-user-1");
  assert.equal(Object.prototype.hasOwnProperty.call(recovery, "password"), false);

  // An invalid OTP must not create a pending user.
  await assert.rejects(
    service.confirmRegistration({ email: input.email, code: "000000" }),
    (error) => error instanceof HttpError && error.statusCode === 400,
  );
  assert.equal(createCount, 0);
  assert.ok(recovery);

  // A valid OTP creates the pending user and removes the temporary record.
  const confirmed = await service.confirmRegistration({
    email: input.email,
    code: "123456",
  });
  assert.equal(createCount, 1);
  assert.equal(confirmed.user.accountStatus, "PENDING");
  assert.equal(confirmed.user.requestedRole, "DONOR");
  assert.equal(recovery, null);

  assert.equal(
    cognitoCalls.filter((command) => command instanceof SignUpCommand).length,
    1,
  );
  assert.equal(
    savedUsers.every((userInput) => !Object.hasOwn(userInput, "password")),
    true,
  );
});

test("confirmed registration succeeds when temporary recovery cleanup fails", async () => {
  const email = "centre-owner@example.org";
  const code = "654321";
  const recovery = {
    email,
    cognitoUserId: "cognito-centre-1",
    fullName: "Centre Owner",
    phone: "+14155550123",
    address: "San Francisco",
    requestedRole: "CENTRE",
    organisationName: "Winter Centre",
    passwordSetupRequired: false,
  };
  const cleanupError = new Error(`Recovery cleanup failed for ${email}, code=${code}`);
  cleanupError.name = "ProvisionedThroughputExceededException";
  cleanupError.$metadata = { requestId: "ddb-cleanup-request" };
  const logEntries = [];
  let pendingUserCreated = false;
  const handler = createHandler({
    aws: {},
    database: {
      users: {
        async getRegistrationRecovery() {
          return recovery;
        },
        async createPendingUser(input) {
          pendingUserCreated = true;
          return {
            userId: input.userId,
            fullName: input.fullName,
            email: input.email,
            requestedRole: input.requestedRole,
            accountStatus: "PENDING",
            organisationName: input.organisationName,
          };
        },
        async deleteRegistrationRecovery() {
          throw cleanupError;
        },
      },
    },
    cognitoClient: {
      async send(command) {
        if (command instanceof ConfirmSignUpCommand) return {};
        throw new Error(`Unexpected command ${command.constructor.name}`);
      },
    },
    uploads: {},
    environment: { COGNITO_CLIENT_ID: "client-id" },
    logger: {
      error(message) {
        logEntries.push(message);
      },
    },
  });

  const response = await handler({
    version: "2.0",
    rawPath: "/auth/confirm-registration",
    requestContext: {
      requestId: "api-confirm-request",
      routeKey: "POST /auth/confirm-registration",
      http: { method: "POST", path: "/auth/confirm-registration" },
    },
    body: JSON.stringify({ email, code }),
  });

  assert.equal(response.statusCode, 200);
  assert.equal(pendingUserCreated, true);
  assert.equal(JSON.parse(response.body).data.user.status, "PENDING");
  assert.equal(response.body.includes("Recovery cleanup failed"), false);
  assert.equal(response.body.includes(code), false);
  assert.equal(logEntries.length, 1);
  const log = JSON.parse(logEntries[0]);
  assert.equal(log.event, "registration_recovery_cleanup_failed");
  assert.equal(log.errorName, "ProvisionedThroughputExceededException");
  assert.equal(log.awsService, "DynamoDB");
  assert.equal(log.awsRequestId, "ddb-cleanup-request");
  assert.equal(log.requestContext.requestId, "api-confirm-request");
  assert.equal(logEntries[0].includes(email), false);
  assert.equal(logEntries[0].includes(code), false);
});

test("admin can approve a centre registration without assigning a physical centre", async () => {
  const admin = {
    userId: "admin-1",
    email: "admin@example.org",
    approvedRole: "ADMIN",
    accountStatus: "ACTIVE",
  };
  const applicant = {
    userId: "centre-owner-1",
    email: "centre-owner@example.org",
    fullName: "Centre Owner",
    requestedRole: "CENTRE",
    accountStatus: "PENDING",
    organisationName: "Winter Centre",
  };
  let approval;
  const handler = createHandler({
    aws: {},
    database: {
      users: {
        async getUser(userId) {
          return userId === admin.userId ? admin : applicant;
        },
        async updateAccountStatus(input) {
          approval = input;
          return {
            ...applicant,
            accountStatus: input.status,
            approvedRole: input.approvedRole,
          };
        },
      },
      centres: {},
    },
    cognito: {},
    uploads: {},
    environment: {},
    verifyToken: async () => cognitoClaims({
      sub: admin.userId,
      email: admin.email,
    }),
    logger: { error() {} },
  });

  const response = await handler({
    version: "2.0",
    rawPath: "/admin/users/centre-owner-1/approve",
    headers: {
      authorization: "Bearer admin-token",
      origin: PRODUCTION_FRONTEND_ORIGIN,
    },
    requestContext: { http: { method: "PATCH" } },
    body: JSON.stringify({ approvedRole: "CENTRE" }),
  });

  assert.equal(response.statusCode, 200);
  assert.equal(JSON.parse(response.body).data.accountStatus, "ACTIVE");
  assert.equal(JSON.parse(response.body).data.approvedRole, "CENTRE");
  assert.equal(approval.centreId, undefined);
  assert.equal(approval.reviewedBy, admin.userId);
});

test("centre profile API is Centre-only and creates profiles through the owner association", async () => {
  const centreOwner = {
    userId: "centre-owner-1",
    email: "centre-owner@example.org",
    fullName: "Centre Owner",
    approvedRole: "CENTRE",
    accountStatus: "ACTIVE",
  };
  const admin = {
    userId: "admin-1",
    email: "admin@example.org",
    approvedRole: "ADMIN",
    accountStatus: "ACTIVE",
  };
  let profileInput;
  const handler = createHandler({
    aws: {},
    database: {
      users: {
        async getUser(userId) {
          return userId === admin.userId ? admin : centreOwner;
        },
      },
      centres: {
        async getCentreProfile(input) {
          assert.equal(input.managerUserId, centreOwner.userId);
          return null;
        },
        async createCentreProfile(input, ownerUserId, actor) {
          profileInput = { input, ownerUserId, actor };
          return {
            centreId: "centre-location-1",
            ...input,
            managerUserId: ownerUserId,
            status: "INACTIVE",
            createdAt: "2026-12-19T00:00:00.000Z",
            updatedAt: "2026-12-19T00:00:00.000Z",
          };
        },
      },
    },
    cognito: {},
    uploads: {},
    environment: {},
    verifyToken: async (token) => token === "admin-token"
      ? cognitoClaims({ sub: admin.userId, email: admin.email })
      : cognitoClaims({ sub: centreOwner.userId, email: centreOwner.email }),
    logger: { error() {} },
  });
  const ownerHeaders = {
    authorization: "Bearer centre-token",
    origin: PRODUCTION_FRONTEND_ORIGIN,
  };
  const profile = await handler({
    version: "2.0",
    rawPath: "/centre/profile",
    headers: ownerHeaders,
    requestContext: { http: { method: "GET" } },
  });
  assert.equal(profile.statusCode, 200);
  assert.equal(JSON.parse(profile.body).data, null);

  const request = {
    name: "Winter Distribution Centre",
    address: {
      line1: "12 Example Road",
      city: "Bengaluru",
      region: "Karnataka",
      postalCode: "560001",
      country: "IN",
    },
    contact: {
      name: "Centre Owner",
      phone: "+14155550123",
      email: centreOwner.email,
    },
  };
  const created = await handler({
    version: "2.0",
    rawPath: "/centre/profile",
    headers: ownerHeaders,
    requestContext: { http: { method: "POST" } },
    body: JSON.stringify(request),
  });
  assert.equal(created.statusCode, 201);
  assert.equal(JSON.parse(created.body).data.status, "INACTIVE");
  assert.equal(profileInput.ownerUserId, centreOwner.userId);
  assert.equal(profileInput.actor.actorRole, "CENTRE");

  const denied = await handler({
    version: "2.0",
    rawPath: "/centre/profile",
    headers: {
      authorization: "Bearer admin-token",
      origin: PRODUCTION_FRONTEND_ORIGIN,
    },
    requestContext: { http: { method: "POST" } },
    body: JSON.stringify(request),
  });
  assert.equal(denied.statusCode, 403);
});

test("admin can activate an owner-submitted centre using the existing management endpoint", async () => {
  const admin = {
    userId: "admin-1",
    email: "admin@example.org",
    approvedRole: "ADMIN",
    accountStatus: "ACTIVE",
  };
  const centre = {
    centreId: "centre-location-1",
    managerUserId: "centre-owner-1",
    name: "Winter Centre",
    status: "INACTIVE",
  };
  let update;
  const handler = createHandler({
    aws: {},
    database: {
      users: {
        async getUser() {
          return admin;
        },
      },
      centres: {
        async updateCentre(input) {
          update = input;
          return { ...centre, ...input.updates };
        },
      },
    },
    cognito: {},
    uploads: {},
    environment: {},
    verifyToken: async () => cognitoClaims({
      sub: admin.userId,
      email: admin.email,
    }),
    logger: { error() {} },
  });

  const response = await handler({
    version: "2.0",
    rawPath: "/admin/centres/centre-location-1",
    headers: {
      authorization: "Bearer admin-token",
      origin: PRODUCTION_FRONTEND_ORIGIN,
    },
    requestContext: { http: { method: "PATCH" } },
    body: JSON.stringify({ status: "ACTIVE" }),
  });

  assert.equal(response.statusCode, 200);
  assert.equal(JSON.parse(response.body).data.status, "ACTIVE");
  assert.equal(update.centreId, centre.centreId);
  assert.deepEqual(update.updates, { status: "ACTIVE" });
});

test("registration staging logs a redacted original database error and returns a generic response", async () => {
  const registration = {
    email: "private@example.org",
    password: "PasswordNeverLog!",
    fullName: "Private Person",
    phone: "+61400000000",
    address: {
      line1: "12 Example Road",
      city: "Sydney",
      region: "NSW",
      postalCode: "2000",
      country: "AU",
    },
    requestedRole: "DONOR",
  };
  const databaseError = new Error(
    `Write failed for ${registration.email}, ${registration.fullName}, ${registration.phone}, ${registration.address.line1}, and password=${registration.password}`,
  );
  databaseError.name = "ConditionalCheckFailedException";
  databaseError.$metadata = { requestId: "ddb-request-123" };
  const logEntries = [];
  let cognitoCleanupCalled = false;
  const handler = createHandler({
    aws: {},
    database: {
      users: {
        async getRegistrationRecovery() {
          return null;
        },
        async saveRegistrationRecovery() {
          throw databaseError;
        },
      },
    },
    cognitoClient: {
      async send(command) {
        if (command instanceof SignUpCommand) return { UserSub: "cognito-user-id" };
        if (command instanceof AdminDeleteUserCommand) {
          cognitoCleanupCalled = true;
          return {};
        }
        throw new Error(`Unexpected command ${command.constructor.name}`);
      },
    },
    uploads: {},
    environment: {
      COGNITO_CLIENT_ID: "client-id",
      COGNITO_USER_POOL_ID: "pool-id",
      CORS_ALLOWED_ORIGINS: "http://localhost:5173",
    },
    logger: {
      error(message) {
        logEntries.push(message);
      },
    },
  });

  const response = await handler({
    version: "2.0",
    rawPath: "/auth/register",
    headers: { origin: PRODUCTION_FRONTEND_ORIGIN },
    requestContext: {
      requestId: "api-request-123",
      routeKey: "POST /auth/register",
      http: { method: "POST", path: "/auth/register" },
    },
    body: JSON.stringify(registration),
  });

  assert.equal(response.statusCode, 503);
  assert.deepEqual(JSON.parse(response.body), {
    success: false,
    message: "Registration could not be saved. Please try again.",
  });
  assert.equal(cognitoCleanupCalled, true);
  assert.equal(logEntries.length, 1);
  const log = JSON.parse(logEntries[0]);
  assert.equal(log.event, "registration_recovery_save_failed");
  assert.equal(log.errorName, "ConditionalCheckFailedException");
  assert.match(log.errorMessage, /Write failed/);
  assert.equal(log.awsService, "DynamoDB");
  assert.equal(log.awsRequestId, "ddb-request-123");
  assert.deepEqual(log.requestContext, {
    requestId: "api-request-123",
    routeKey: "POST /auth/register",
    method: "POST",
  });
  for (const sensitiveValue of [
    registration.email,
    registration.password,
    registration.fullName,
    registration.phone,
    registration.address.line1,
  ]) {
    assert.equal(logEntries[0].includes(sensitiveValue), false);
    assert.equal(response.body.includes(sensitiveValue), false);
  }
});

test("S3 upload URLs are scoped, short-lived, and bound to declared image size and type", async () => {
  let signedCommand;
  let signedOptions;
  const service = createUploadService({
    s3Client: {},
    environment: { S3_BUCKET_NAME: "blanket-run-uploads" },
    id: () => "image-id",
    presign: async (_client, command, options) => {
      signedCommand = command;
      signedOptions = options;
      return "https://signed.example/upload";
    },
  });
  const upload = await service.createDonationUpload({
    userId: "cognito-user-1",
    contentType: "image/png",
    sizeBytes: 1234,
  });
  assert.equal(signedCommand instanceof PutObjectCommand, true);
  assert.equal(signedCommand.input.Key, "donations/cognito-user-1/image-id.png");
  assert.equal(signedCommand.input.ContentLength, 1234);
  assert.equal(signedCommand.input.ContentType, "image/png");
  assert.equal(signedOptions.expiresIn, 300);
  assert.equal(signedOptions.unhoistableHeaders.has("content-length"), true);
  assert.equal(upload.objectKey, signedCommand.input.Key);
  await assert.rejects(service.createDonationUpload({
    userId: "cognito-user-1",
    contentType: "image/png",
    sizeBytes: 10 * 1024 * 1024 + 1,
  }), HttpError);
});

test("HTTP API login returns a compatible user profile and keeps Cognito tokens in cookies", async () => {
  const user = {
    userId: "cognito-user-1",
    fullName: "A User",
    email: "user@example.org",
    approvedRole: "DONOR",
    accountStatus: "ACTIVE",
    organisationName: "",
  };
  const database = { users: { getUser: async () => user } };
  const cognito = {
    async login() {
      return { AccessToken: "access.jwt.token", RefreshToken: "refresh-token", ExpiresIn: 3600 };
    },
    async logout() {},
  };
  const handler = createHandler({
    aws: {},
    database,
    cognito,
    uploads: {},
    environment: {
      AWS_REGION: "ap-south-1",
      COGNITO_USER_POOL_ID: "ap-south-1_testpool",
      COGNITO_CLIENT_ID: "client-id",
      CORS_ALLOWED_ORIGINS: "http://localhost:5173",
      AWS_LAMBDA_FUNCTION_NAME: "blanket-run-api",
      SESSION_COOKIE_SAME_SITE: "Lax",
      SESSION_COOKIE_SECURE: "false",
    },
    verifyToken: async () => cognitoClaims(),
    logger: { error() {} },
  });
  const response = await handler({
    version: "2.0",
    rawPath: "/auth/login",
    headers: { origin: PRODUCTION_FRONTEND_ORIGIN },
    requestContext: { http: { method: "POST" } },
    body: JSON.stringify({ email: "user@example.org", password: "example-password" }),
  });
  const payload = JSON.parse(response.body);
  assert.equal(response.statusCode, 200);
  assert.equal(payload.success, true);
  assert.equal(payload.user.role, "DONOR");
  assert.equal(payload.user.status, "ACTIVE");
  assert.equal(payload.data.user.userId, "cognito-user-1");
  assert.equal(response.headers["access-control-allow-origin"], PRODUCTION_FRONTEND_ORIGIN);
  assert.equal(response.headers["access-control-allow-credentials"], "true");
  assert.equal(response.cookies.length, 2);
  assert.match(response.cookies[0], /^blanket_run_access=/);
  assert.match(response.cookies[1], /^blanket_run_refresh=/);
  for (const cookie of response.cookies) {
    assert.match(cookie, /Path=\//);
    assert.match(cookie, /HttpOnly/);
    assert.match(cookie, /Secure/);
    assert.match(cookie, /SameSite=None/);
  }
  assert.match(response.cookies[0], /Max-Age=3600/);
  assert.doesNotMatch(response.cookies[1], /Max-Age=/);
  assert.equal(response.body.includes("access.jwt.token"), false);
  assert.equal(response.body.includes("refresh-token"), false);
});

test("local session cookie settings retain the existing Lax and Secure overrides", () => {
  const cookies = sessionCookies({}, {
    AccessToken: "access-token",
    RefreshToken: "refresh-token",
    ExpiresIn: 120,
  }, {
    SESSION_COOKIE_NAME: "local_access",
    SESSION_REFRESH_COOKIE_NAME: "local_refresh",
    SESSION_COOKIE_SAME_SITE: "Lax",
    SESSION_COOKIE_SECURE: "false",
  });

  assert.match(cookies[0], /^local_access=/);
  assert.match(cookies[1], /^local_refresh=/);
  assert.match(cookies[0], /Path=\//);
  assert.match(cookies[0], /HttpOnly/);
  assert.match(cookies[0], /SameSite=Lax/);
  assert.doesNotMatch(cookies[0], /Secure/);
  assert.match(cookies[0], /Max-Age=120/);
});

test("cookie-authenticated writes require an allowed Origin", async () => {
  const database = { users: { getUser: async () => null } };
  let logoutCalled = false;
  const handler = createHandler({
    aws: {},
    database,
    cognito: {
      async logout() {
        logoutCalled = true;
      },
    },
    uploads: {},
    environment: { CORS_ALLOWED_ORIGINS: "http://localhost:5173" },
    verifyToken: async () => cognitoClaims(),
    logger: { error() {} },
  });

  const response = await handler({
    version: "2.0",
    rawPath: "/auth/logout",
    cookies: ["blanket_run_access=token"],
    requestContext: { http: { method: "POST" } },
  });
  assert.equal(response.statusCode, 403);
  assert.equal(logoutCalled, false);
});

test("centre needs API: centres publish and close their own needs, only donors browse open needs", async () => {
  const users = {
    "donor-1": { userId: "donor-1", email: "donor@example.org", approvedRole: "DONOR", accountStatus: "ACTIVE" },
    "volunteer-1": { userId: "volunteer-1", email: "volunteer@example.org", approvedRole: "VOLUNTEER", accountStatus: "ACTIVE" },
    "admin-1": { userId: "admin-1", email: "admin@example.org", approvedRole: "ADMIN", accountStatus: "ACTIVE" },
    "centre-manager-1": { userId: "centre-manager-1", email: "centre@example.org", approvedRole: "CENTRE", accountStatus: "ACTIVE", centreId: "centre-1" },
    "shelter-1": { userId: "shelter-1", email: "shelter@example.org", approvedRole: "CENTRE", accountStatus: "ACTIVE", organisationName: "Hope" },
  };
  const created = [];
  const closed = [];
  const database = {
    users: { async getUser(userId) { return users[userId] || null; } },
    centres: {
      async getCentre(centreId) {
        return { centreId, name: "North Centre", status: "ACTIVE", managerUserId: "centre-manager-1" };
      },
    },
    centreNeeds: {
      async createNeeds({ centreId, items }) {
        const needs = items.map((item, index) => ({ needId: `need-${index + 1}`, centreId, ...item, status: "OPEN" }));
        created.push(...needs);
        return needs;
      },
      async listByCentre({ centreId, status }) {
        return created.filter((need) => need.centreId === centreId && (!status || need.status === status));
      },
      async closeNeed({ needId, centreId }) {
        closed.push({ needId, centreId });
        return { needId, status: "CLOSED" };
      },
      async listOpen() {
        return created.map((need) => ({ ...need, centreName: "North Centre", remainingQty: need.requestedQty }));
      },
    },
  };
  const tokenUsers = {
    "donor-token": "donor-1",
    "volunteer-token": "volunteer-1",
    "admin-token": "admin-1",
    "centre-token": "centre-manager-1",
    "shelter-token": "shelter-1",
  };
  const handler = createHandler({
    aws: {},
    database,
    cognito: {},
    uploads: {},
    environment: {},
    verifyToken: async (token) => {
      const user = users[tokenUsers[token]];
      return cognitoClaims({ sub: user.userId, email: user.email });
    },
    logger: { error() {} },
  });
  function request(method, rawPath, token, body) {
    const [path, search = ""] = rawPath.split("?");
    return handler({
      version: "2.0",
      rawPath: path,
      headers: { authorization: `Bearer ${token}` },
      requestContext: { http: { method } },
      ...(search ? { queryStringParameters: Object.fromEntries(new URLSearchParams(search)) } : {}),
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  }

  const sent = await request("POST", "/centre/needs", "centre-token", {
    items: [{ itemCategory: "SWEATER", requestedQty: 10 }, { itemCategory: "BLANKET", requestedQty: 5 }],
  });
  assert.equal(sent.statusCode, 201);
  assert.equal(JSON.parse(sent.body).data.items.length, 2);
  assert.equal(JSON.parse(sent.body).data.items[0].centreName, "North Centre");
  assert.equal(created[0].centreId, "centre-1");

  // A centre account without a physical centre cannot publish needs.
  assert.equal((await request("POST", "/centre/needs", "shelter-token", { itemCategory: "SWEATER", requestedQty: 1 })).statusCode, 403);
  for (const token of ["donor-token", "volunteer-token", "admin-token"]) {
    assert.equal((await request("POST", "/centre/needs", token, { itemCategory: "SWEATER", requestedQty: 1 })).statusCode, 403);
  }

  const own = await request("GET", "/centre/needs", "centre-token");
  assert.equal(own.statusCode, 200);
  assert.equal(JSON.parse(own.body).data.items.length, 2);
  assert.equal((await request("GET", "/centre/needs?status=BAD", "centre-token")).statusCode, 400);

  const donorView = await request("GET", "/needs", "donor-token");
  assert.equal(donorView.statusCode, 200);
  assert.equal(JSON.parse(donorView.body).data.items.length, 2);
  for (const token of ["volunteer-token", "admin-token", "centre-token"]) {
    assert.equal((await request("GET", "/needs", token)).statusCode, 403);
  }

  const close = await request("PATCH", "/centre/needs/need-1/close", "centre-token");
  assert.equal(close.statusCode, 200);
  assert.deepEqual(closed, [{ needId: "need-1", centreId: "centre-1" }]);
  assert.equal((await request("PATCH", "/centre/needs/need-1/close", "donor-token")).statusCode, 403);
});
