"use strict";

const PRODUCTION_FRONTEND_ORIGIN = "https://blanket-run-imwgqe.amplify.app";
const LOCAL_FRONTEND_ORIGIN = "http://localhost:5173";

function allowedOrigins(environment) {
  const configuredOrigins = environment.CORS_ALLOWED_ORIGINS || environment.FRONTEND_ORIGIN;
  const origins = configuredOrigins
    ? configuredOrigins.split(",")
      .map((origin) => origin.trim())
      .filter((origin) => Boolean(origin) && origin !== "*")
    : [LOCAL_FRONTEND_ORIGIN];
  return [...new Set([...origins, PRODUCTION_FRONTEND_ORIGIN])];
}

function isAllowedOrigin(origin, environment = process.env) {
  return allowedOrigins(environment).includes(origin);
}

function corsHeaders(event, environment = process.env) {
  const requestOrigin = event && event.headers
    ? event.headers.origin || event.headers.Origin
    : undefined;
  const origins = allowedOrigins(environment);
  const headers = {
    "access-control-allow-credentials": "true",
    "access-control-allow-headers": "Authorization, Content-Type",
    "access-control-allow-methods": "GET, POST, PATCH, PUT, DELETE, OPTIONS",
    "content-type": "application/json; charset=utf-8",
    vary: "Origin",
  };
  if (requestOrigin && origins.includes(requestOrigin)) {
    headers["access-control-allow-origin"] = requestOrigin;
  }
  return headers;
}

function gatewayResponse(statusCode, body, options = {}) {
  const response = {
    statusCode,
    headers: {
      ...(options.headers || {}),
      ...corsHeaders(options.event, options.environment),
    },
    body: JSON.stringify(body),
    isBase64Encoded: false,
  };
  if (options.cookies && options.cookies.length > 0) {
    response.cookies = options.cookies;
  }
  return response;
}

function successResponse(data = {}, message = "Operation completed successfully", options = {}) {
  const body = { success: true, message, data };
  if (options.user) body.user = options.user;
  return gatewayResponse(options.statusCode || 200, body, options);
}

function errorResponse(error, options = {}) {
  let statusCode = Number.isInteger(error && error.statusCode) ? error.statusCode : 500;
  let message = error && error.expose === true && statusCode !== 500
    ? error.message
    : statusCode < 500 && error && error.expose !== false
    ? error.message
    : "Something went wrong";

  if (error && error.name === "ValidationError") statusCode = 400;
  if (error && error.name === "NotFoundError") statusCode = 404;
  if (error && error.name === "ConflictError") statusCode = 409;
  if (statusCode === 500 || (statusCode >= 500 && (!error || error.expose !== true))) {
    message = "Something went wrong";
  }
  if (statusCode === 500 && options.logger) {
    options.logger.error("Unhandled API request error", {
      errorName: error && error.name ? error.name : "Error",
    });
  }

  return gatewayResponse(statusCode, {
    success: false,
    message,
  }, options);
}

function preflightResponse(event, environment = process.env) {
  return {
    statusCode: 204,
    headers: corsHeaders(event, environment),
    body: "",
    isBase64Encoded: false,
  };
}

module.exports = {
  corsHeaders,
  errorResponse,
  gatewayResponse,
  isAllowedOrigin,
  preflightResponse,
  successResponse,
};