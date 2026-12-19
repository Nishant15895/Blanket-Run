"use strict";

const { verifyCognitoJwt } = require("./jwt");
const {
  AuthenticationError,
  ForbiddenError,
} = require("../utils/errors");
const { readBearerToken, readCookie } = require("../utils/http");

function publicUser(user) {
  return {
    userId: user.userId,
    id: user.userId,
    fullName: user.fullName,
    name: user.fullName,
    email: user.email,
    role: user.approvedRole,
    status: user.accountStatus,
    organisationName: user.organisationName || "",
    centreId: user.centreId || null,
  };
}

function gatewayClaims(event, options) {
  const claims = event.requestContext
    && event.requestContext.authorizer
    && event.requestContext.authorizer.jwt
    && event.requestContext.authorizer.jwt.claims;
  if (!claims) return null;
  const expectedIssuer = `https://cognito-idp.${options.region}.amazonaws.com/${options.userPoolId}`;
  if (
    claims.iss !== expectedIssuer
    || claims.token_use !== "access"
    || claims.client_id !== options.clientId
    || typeof claims.sub !== "string"
  ) {
    throw new AuthenticationError("Invalid or expired authentication token");
  }
  return claims;
}

function createAuthenticator({ users, environment = process.env, verifyToken = verifyCognitoJwt }) {
  return async function authenticate(event) {
    const jwtOptions = {
      region: environment.AWS_REGION || "ap-southeast-2",
      userPoolId: environment.COGNITO_USER_POOL_ID,
      clientId: environment.COGNITO_CLIENT_ID,
    };
    const trustedGatewayClaims = gatewayClaims(event, jwtOptions);
    let claims = trustedGatewayClaims;
    if (!claims) {
      const token = readCookie(event, environment.SESSION_COOKIE_NAME || "blanket_run_access")
        || readBearerToken(event);
      if (!token) throw new AuthenticationError();
      claims = await verifyToken(token, jwtOptions);
    }

    const user = await users.getUser(claims.sub);
    if (!user) throw new ForbiddenError("The authenticated account is not registered");
    if (user.accountStatus !== "ACTIVE") {
      throw new ForbiddenError(`Account is ${String(user.accountStatus || "unverified").toLowerCase()}`);
    }
    if (!user.approvedRole) throw new ForbiddenError("The account has no approved role");
    if (
      (claims.email !== undefined && typeof claims.email !== "string")
      || (claims.email && claims.email.toLowerCase() !== user.email.toLowerCase())
    ) {
      throw new AuthenticationError("Invalid or expired authentication token");
    }
    return { claims, user, publicUser: publicUser(user) };
  };
}

function requireRoles(identity, roles) {
  if (!identity || !roles.includes(identity.user.approvedRole)) {
    throw new ForbiddenError("You are not allowed to perform this operation");
  }
  return identity;
}

function actorFrom(identity) {
  return {
    actorUserId: identity.user.userId,
    actorRole: identity.user.approvedRole,
  };
}

module.exports = {
  actorFrom,
  createAuthenticator,
  publicUser,
  requireRoles,
};
