"use strict";

const { createDatabase } = require("../database");
const { createAuthenticator, requireRoles } = require("../auth/authenticate");
const { createCognitoService } = require("../services/cognito");
const { createEmailService } = require("../services/email");
const { createUploadService } = require("../services/s3Uploads");
const { createAdminRoutes } = require("./admin");
const { createAuthRoutes } = require("./auth");
const { createDonationPhotoRoutes } = require("./donationPhotos");
const { createCentreNeedRoutes } = require("./centreNeeds");
const { createDonationRoutes } = require("./donations");
const { createInventoryRoutes } = require("./inventory");
const { createRequestRoutes } = require("./requests");
const { createVolunteerRoutes } = require("./volunteers");
const { HttpError } = require("../utils/errors");
const { ForbiddenError } = require("../utils/errors");
const {
  encodeCursor,
  parseBody,
  pathParameters,
  readCookie,
  readPage,
} = require("../utils/http");
const {
  errorResponse,
  isAllowedOrigin,
  preflightResponse,
  successResponse,
} = require("../utils/response");

function requestMethod(event) {
  return String(
    (event.requestContext && event.requestContext.http && event.requestContext.http.method)
      || event.httpMethod
      || "GET",
  ).toUpperCase();
}

function requestPath(event) {
  const path = event.rawPath
    || (event.requestContext && event.requestContext.http && event.requestContext.http.path)
    || event.path
    || "/";
  return path.length > 1 ? path.replace(/\/+$/, "") : path;
}

function validateOrigin(event, method, environment) {
  const headers = event.headers || {};
  const origin = headers.origin || headers.Origin;
  const accessName = environment.SESSION_COOKIE_NAME || "blanket_run_access";
  const refreshName = environment.SESSION_REFRESH_COOKIE_NAME || "blanket_run_refresh";
  const hasCookie = Boolean(
    readCookie(event, accessName) || readCookie(event, refreshName),
  );
  const mutating = !["GET", "HEAD", "OPTIONS"].includes(method);
  if (origin && !isAllowedOrigin(origin, environment)) {
    throw new ForbiddenError("Request origin is not allowed");
  }
  if (mutating && hasCookie && !origin) {
    throw new ForbiddenError("Origin header is required for cookie-authenticated requests");
  }
}

function createHandler(options = {}) {
  const environment = options.environment || process.env;
  const logger = options.logger || console;
  const aws = options.aws || require("../config/aws");
  const database = options.database || createDatabase({
    client: options.documentClient || aws.documentClient,
    environment,
  });
  const cognito = options.cognito || createCognitoService({
    client: options.cognitoClient || aws.cognitoClient,
    database,
    environment,
    logger,
  });
  const uploads = options.uploads || createUploadService({
    s3Client: options.s3Client || aws.s3Client,
    environment,
    presign: options.presign,
    id: options.id,
  });
  const emailService = options.emailService || createEmailService({
    client: options.sesClient || aws.sesClient,
    environment,
    logger,
  });
  const authenticate = createAuthenticator({
    users: database.users,
    environment,
    verifyToken: options.verifyToken,
  });

  const routeContext = {
    database,
    cognito,
    uploads,
    emailService,
    environment,
    logger,
    verifyToken: options.verifyToken,
  };

  const routes = [
    ...createAuthRoutes(routeContext),
    ...createAdminRoutes(routeContext),
    ...createDonationRoutes(routeContext),
    ...createDonationPhotoRoutes(routeContext),
    ...createInventoryRoutes(routeContext),
    ...createCentreNeedRoutes(routeContext),
    ...createRequestRoutes(routeContext),
    ...createVolunteerRoutes(routeContext),
  ];

  routes.push({
    method: "GET",
    pattern: "/centres",
    public: true,
    run: async ({ event }) => {
      const page = await database.centres.listCentres({
        status: "ACTIVE",
        ...readPage(event),
      });
      return {
        data: {
          items: page.items,
          nextCursor: encodeCursor(page.nextKey),
        },
      };
    },
  });

  return async function handler(event) {
    if (requestMethod(event) === "OPTIONS") {
      return preflightResponse(event, environment);
    }

    try {
      const method = requestMethod(event);
      const path = requestPath(event);
      validateOrigin(event, method, environment);
      let matched;
      let params;

      for (const route of routes) {
        const routeParams = pathParameters(
          { ...event, rawPath: path },
          route.pattern
        );

        if (route.method === method && routeParams) {
          matched = route;
          params = routeParams;
          break;
        }
      }

      if (!matched) throw new HttpError(404, "API route not found");

      const body = ["POST", "PUT", "PATCH", "DELETE"].includes(method)
        ? parseBody(event)
        : {};

      const identity = matched.public
        ? null
        : await authenticate(event);

      if (matched.roles) requireRoles(identity, matched.roles);

      const result = await matched.run({
        body,
        event,
        identity,
        params,
        database,
      });

      return successResponse(result.data, result.message, {
        event,
        environment,
        statusCode: result.statusCode,
        user: result.user,
        cookies: result.cookies,
        headers: result.headers,
      });
    } catch (error) {
      return errorResponse(error, {
        event,
        environment,
        logger,
      });
    }
  };
}

let defaultHandler;

async function handler(event, context) {
  try {
    if (!defaultHandler) defaultHandler = createHandler();
    return await defaultHandler(event, context);
  } catch (error) {
    return errorResponse(error, {
      event,
      environment: process.env,
      logger: console,
    });
  }
}

module.exports = { createHandler, handler };
