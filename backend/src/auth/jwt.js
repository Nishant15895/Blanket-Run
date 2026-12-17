"use strict";

const crypto = require("node:crypto");
const https = require("node:https");
const { AuthenticationError, ServiceUnavailableError } = require("../utils/errors");

const jwksCache = new Map();
const CACHE_DURATION_MS = 15 * 60 * 1000;
const MAX_JWKS_BYTES = 64 * 1024;
const CLOCK_SKEW_SECONDS = 60;

function readJsonOverHttps(url) {
  return new Promise((resolve, reject) => {
    const request = https.get(url, { timeout: 5000 }, (response) => {
      if (response.statusCode !== 200) {
        response.resume();
        reject(new Error("Unable to retrieve Cognito signing keys"));
        return;
      }
      const chunks = [];
      let totalBytes = 0;
      response.on("data", (chunk) => {
        totalBytes += chunk.length;
        if (totalBytes > MAX_JWKS_BYTES) {
          request.destroy(new Error("Cognito signing key response is too large"));
          return;
        }
        chunks.push(chunk);
      });
      response.on("end", () => {
        try {
          resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
        } catch (error) {
          reject(new Error("Cognito signing key response is invalid"));
        }
      });
    });
    request.on("timeout", () => request.destroy(new Error("Cognito signing key request timed out")));
    request.on("error", reject);
  });
}

async function getJwks(issuer, forceRefresh, fetchJwks = readJsonOverHttps) {
  const cached = jwksCache.get(issuer);
  if (!forceRefresh && cached && cached.expiresAt > Date.now()) return cached.keys;

  const response = await fetchJwks(`${issuer}/.well-known/jwks.json`);
  if (!response || !Array.isArray(response.keys) || response.keys.length === 0) {
    throw new Error("Cognito signing key response contains no keys");
  }
  const keys = response.keys.filter((key) => key.kty === "RSA" && typeof key.kid === "string");
  if (keys.length === 0) throw new Error("Cognito signing key response contains no RSA keys");
  jwksCache.set(issuer, { keys, expiresAt: Date.now() + CACHE_DURATION_MS });
  return keys;
}

function decodeSegment(segment) {
  return JSON.parse(Buffer.from(segment, "base64url").toString("utf8"));
}

async function verifyCognitoJwt(token, options = {}) {
  const region = options.region;
  const userPoolId = options.userPoolId;
  const clientId = options.clientId;
  if (!region || !userPoolId || !clientId) {
    throw new Error("Cognito JWT verification configuration is incomplete");
  }

  let header;
  let claims;
  let signature;
  const segments = typeof token === "string" ? token.split(".") : [];
  if (segments.length !== 3) throw new AuthenticationError("Invalid or expired authentication token");
  try {
    header = decodeSegment(segments[0]);
    claims = decodeSegment(segments[1]);
    signature = Buffer.from(segments[2], "base64url");
  } catch (error) {
    throw new AuthenticationError("Invalid or expired authentication token");
  }

  if (!header || header.alg !== "RS256" || typeof header.kid !== "string") {
    throw new AuthenticationError("Invalid or expired authentication token");
  }
  const issuer = `https://cognito-idp.${region}.amazonaws.com/${userPoolId}`;
  const nowSeconds = Math.floor(Date.now() / 1000);
  if (
    !claims
    || claims.iss !== issuer
    || claims.token_use !== "access"
    || claims.client_id !== clientId
    || typeof claims.sub !== "string"
    || !Number.isFinite(claims.exp)
    || !Number.isFinite(claims.iat)
    || claims.iat > nowSeconds + CLOCK_SKEW_SECONDS
    || claims.exp <= nowSeconds - CLOCK_SKEW_SECONDS
    || claims.exp < claims.iat
    || (claims.nbf !== undefined && claims.nbf > nowSeconds + CLOCK_SKEW_SECONDS)
  ) {
    throw new AuthenticationError("Invalid or expired authentication token");
  }

  let jwks;
  try {
    jwks = await getJwks(issuer, false, options.fetchJwks);
  } catch (error) {
    throw new ServiceUnavailableError("Authentication verification is temporarily unavailable");
  }
  let key = jwks.find((candidate) => candidate.kid === header.kid);
  if (!key) {
    try {
      jwks = await getJwks(issuer, true, options.fetchJwks);
    } catch (error) {
      throw new ServiceUnavailableError("Authentication verification is temporarily unavailable");
    }
    key = jwks.find((candidate) => candidate.kid === header.kid);
  }
  if (!key) throw new AuthenticationError("Invalid or expired authentication token");
  let valid = false;
  try {
    const publicKey = crypto.createPublicKey({ key, format: "jwk" });
    const signingInput = Buffer.from(`${segments[0]}.${segments[1]}`);
    valid = crypto.verify("RSA-SHA256", signingInput, publicKey, signature);
  } catch (error) {
    throw new AuthenticationError("Invalid or expired authentication token");
  }
  if (!valid) throw new AuthenticationError("Invalid or expired authentication token");
  return claims;
}

function clearJwksCache() {
  jwksCache.clear();
}

module.exports = { clearJwksCache, verifyCognitoJwt };
