"use strict";

const { HttpError } = require("./errors");

function parseBody(event) {
  if (!event || event.body === undefined || event.body === null || event.body === "") return {};
  let content = event.body;
  if (event.isBase64Encoded) {
    try {
      content = Buffer.from(content, "base64").toString("utf8");
    } catch (error) {
      throw new HttpError(400, "Request body must be valid JSON");
    }
  }
  let body;
  try {
    body = typeof content === "string" ? JSON.parse(content) : content;
  } catch (error) {
    throw new HttpError(400, "Request body must be valid JSON");
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new HttpError(400, "Request body must be a JSON object");
  }
  return body;
}

function decodeCursor(cursor) {
  if (cursor === undefined || cursor === null || cursor === "") return undefined;
  if (typeof cursor !== "string" || cursor.length > 12000) {
    throw new HttpError(400, "cursor is invalid");
  }
  try {
    const parsed = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("Cursor is not an object");
    }
    return parsed;
  } catch (error) {
    throw new HttpError(400, "cursor is invalid");
  }
}

function encodeCursor(value) {
  if (!value) return null;
  return Buffer.from(JSON.stringify(value)).toString("base64url");
}

function readPage(event) {
  const query = event.queryStringParameters || {};
  let limit;
  if (query.limit !== undefined) {
    if (!/^\d+$/.test(query.limit)) throw new HttpError(400, "limit must be an integer");
    limit = Number(query.limit);
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) {
      throw new HttpError(400, "limit must be between 1 and 100");
    }
  }
  return { limit, nextKey: decodeCursor(query.cursor) };
}

function readCookie(event, cookieName) {
  const cookies = [];
  if (Array.isArray(event.cookies)) cookies.push(...event.cookies);
  const headers = event.headers || {};
  const cookieHeader = headers.cookie || headers.Cookie;
  if (typeof cookieHeader === "string") cookies.push(...cookieHeader.split(";"));
  for (const cookie of cookies) {
    const separator = cookie.indexOf("=");
    if (separator < 0 || cookie.slice(0, separator).trim() !== cookieName) continue;
    try {
      return decodeURIComponent(cookie.slice(separator + 1).trim());
    } catch (error) {
      return undefined;
    }
  }
  return undefined;
}

function readBearerToken(event) {
  const headers = event.headers || {};
  const authorization = headers.authorization || headers.Authorization;
  if (typeof authorization !== "string") return undefined;
  const match = /^Bearer\s+([^\s]+)$/i.exec(authorization.trim());
  return match ? match[1] : undefined;
}

function pathParameters(event, routePattern) {
  const path = event.rawPath || (event.requestContext && event.requestContext.http && event.requestContext.http.path)
    || event.path || "/";
  const actual = path.split("/").filter(Boolean);
  const expected = routePattern.split("/").filter(Boolean);
  if (actual.length !== expected.length) return null;
  const params = {};
  for (let index = 0; index < expected.length; index += 1) {
    if (expected[index].startsWith(":")) {
      try {
        params[expected[index].slice(1)] = decodeURIComponent(actual[index]);
      } catch (error) {
        throw new HttpError(400, "Path parameter is invalid");
      }
    } else if (expected[index] !== actual[index]) {
      return null;
    }
  }
  return params;
}

module.exports = {
  decodeCursor,
  encodeCursor,
  parseBody,
  pathParameters,
  readBearerToken,
  readCookie,
  readPage,
};
