"use strict";

class ValidationError extends Error {
  constructor(message) {
    super(message);
    this.name = "ValidationError";
    this.statusCode = 400;
  }
}

class NotFoundError extends Error {
  constructor(message) {
    super(message);
    this.name = "NotFoundError";
    this.statusCode = 404;
  }
}

class ConflictError extends Error {
  constructor(message, cause) {
    super(message);
    this.name = "ConflictError";
    this.statusCode = 409;
    if (cause) this.cause = cause;
  }
}

module.exports = { ConflictError, NotFoundError, ValidationError };
