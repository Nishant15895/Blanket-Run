"use strict";

const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const test = require("node:test");
const { SignUpCommand, AdminDeleteUserCommand } = require("@aws-sdk/client-cognito-identity-provider");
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

test("registration reconciliation retries a Cognito user without persisting passwords", async () => {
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
        if (createCount === 1) throw new Error("DynamoDB write failed");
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
      if (command instanceof SignUpCommand) return { UserSub: "cognito-user-1" };
      if (command instanceof AdminDeleteUserCommand) {
        const error = new Error("Insufficient IAM permission");
        error.name = "AccessDeniedException";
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

  await assert.rejects(service.register(input), (error) => (
    error instanceof HttpError && error.statusCode === 503
  ));
  assert.equal(recovery.cognitoUserId, "cognito-user-1");
  assert.equal(Object.prototype.hasOwnProperty.call(recovery, "password"), false);

  const recovered = await service.register(input);
  assert.equal(recovered.recovered, true);
  assert.equal(recovered.passwordSetupRequired, true);
  assert.equal(recovery, null);
  assert.equal(cognitoCalls.filter((command) => command instanceof SignUpCommand).length, 1);
  assert.equal(savedUsers.every((userInput) => !Object.hasOwn(userInput, "password")), true);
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

