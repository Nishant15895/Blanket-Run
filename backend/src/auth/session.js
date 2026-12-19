"use strict";

const { readCookie } = require("../utils/http");

function cookieNames(environment) {
  return {
    access: environment.SESSION_COOKIE_NAME || "blanket_run_access",
    refresh: environment.SESSION_REFRESH_COOKIE_NAME || "blanket_run_refresh",
  };
}

function sameSiteValue(environment) {
  const value = (environment.SESSION_COOKIE_SAME_SITE || "Lax").toLowerCase();
  if (value === "strict") return "Strict";
  if (value === "none") return "None";
  return "Lax";
}

function cookieAttributes(environment, maxAge) {
  const isLambda = Boolean(environment.AWS_LAMBDA_FUNCTION_NAME);
  const isProduction = environment.NODE_ENV === "production" || isLambda;
  const secure = isProduction || environment.SESSION_COOKIE_SECURE !== "false";
  const sameSite = isProduction ? "None" : sameSiteValue(environment);
  const effectiveSameSite = sameSite === "None" && !secure ? "Lax" : sameSite;
  const pieces = ["Path=/", "HttpOnly", `SameSite=${effectiveSameSite}`];
  if (secure) pieces.push("Secure");
  if (maxAge !== undefined) pieces.push(`Max-Age=${Math.max(0, Math.floor(maxAge))}`);
  return pieces.join("; ");
}

function sessionCookies(event, authResult, environment) {
  const names = cookieNames(environment);
  const maxAge = authResult.ExpiresIn || 3600;
  const attributes = cookieAttributes(environment, maxAge);
  const cookies = [`${names.access}=${authResult.AccessToken}; ${attributes}`];
  if (authResult.RefreshToken) {
    cookies.push(`${names.refresh}=${authResult.RefreshToken}; ${cookieAttributes(environment)}`);
  }
  return cookies;
}

function clearSessionCookies(environment) {
  const names = cookieNames(environment);
  const expiredAttributes = `${cookieAttributes(environment, 0)}; Expires=Thu, 01 Jan 1970 00:00:00 GMT`;
  return [
    `${names.access}=; ${expiredAttributes}`,
    `${names.refresh}=; ${expiredAttributes}`,
  ];
}

function sessionTokens(event, environment) {
  const names = cookieNames(environment);
  return {
    accessToken: readCookie(event, names.access),
    refreshToken: readCookie(event, names.refresh),
  };
}

module.exports = {
  clearSessionCookies,
  sessionCookies,
  sessionTokens,
};
