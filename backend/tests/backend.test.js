"use strict";

const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const test = require("node:test");
const { SignUpCommand, ConfirmSignUpCommand } = require("@aws-sdk/client-cognito-identity-provider");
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
const { ForbiddenError, HttpError, ServiceUnavailableError } = require("../src/utils/errors");
const { decodeCursor, encodeCursor, parseBody, readPage } = require("../src/utils/http");
const { errorResponse, successResponse } = require("../src/utils/response");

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
    async listByStatus() {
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
    { status: "IN_PROGRESS" }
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
      SESSION_COOKIE_SECURE: "true",
    },
    verifyToken: async () => cognitoClaims(),
    logger: { error() {} },
  });
  const response = await handler({
    version: "2.0",
    rawPath: "/auth/login",
    headers: { origin: "http://localhost:5173" },
    requestContext: { http: { method: "POST" } },
    body: JSON.stringify({ email: "user@example.org", password: "example-password" }),
  });
  const payload = JSON.parse(response.body);
  assert.equal(response.statusCode, 200);
  assert.equal(payload.success, true);
  assert.equal(payload.user.role, "DONOR");
  assert.equal(payload.user.status, "ACTIVE");
  assert.equal(payload.data.user.userId, "cognito-user-1");
  assert.equal(response.cookies.length, 2);
  assert.match(response.cookies[0], /HttpOnly/);
  assert.match(response.cookies[0], /Secure/);
  assert.equal(response.body.includes("access.jwt.token"), false);
  assert.equal(response.body.includes("refresh-token"), false);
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
