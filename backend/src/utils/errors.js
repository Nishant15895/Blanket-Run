"use strict";

class HttpError extends Error {
  constructor(statusCode, message, options = {}) {
    super(message);
    this.name = "HttpError";
    this.statusCode = statusCode;
    this.expose = options.expose !== false;
  }
}

class AuthenticationError extends HttpError {
  constructor(message = "Authentication is required") {
    super(401, message);
    this.name = "AuthenticationError";
  }
}

class ForbiddenError extends HttpError {
  constructor(message = "You are not allowed to perform this operation") {
    super(403, message);
    this.name = "ForbiddenError";
  }
}

class ServiceUnavailableError extends HttpError {
  constructor(message = "The service is temporarily unavailable") {
    super(503, message);
    this.name = "ServiceUnavailableError";
  }
}

module.exports = {
  AuthenticationError,
  ForbiddenError,
  HttpError,
  ServiceUnavailableError,
};
