"use strict";

const { publicUser } = require("../../auth/authenticate");
const { sessionCookies, sessionTokens, clearSessionCookies } = require("../../auth/session");
const { verifyCognitoJwt } = require("../../auth/jwt");
const {
  AuthenticationError,
  ForbiddenError,
  HttpError,
} = require("../../utils/errors");
const { normalizeEmail } = require("../../database/shared");

function createAuthRoutes(context) {
  const { database, cognito, environment, verifyToken = verifyCognitoJwt } = context;
  const jwtOptions = {
    region: environment.AWS_REGION || "ap-south-1",
    userPoolId: environment.COGNITO_USER_POOL_ID,
    clientId: environment.COGNITO_CLIENT_ID,
  };

  async function resolveLoggedInUser(authResult) {
    const claims = await verifyToken(authResult.AccessToken, jwtOptions);
    const user = await database.users.getUser(claims.sub);
    if (!user) throw new ForbiddenError("The account has not completed registration");
    if (user.accountStatus !== "ACTIVE" || !user.approvedRole) {
      const state = String(user.accountStatus || "PENDING").toLowerCase();
      throw new ForbiddenError(`Account is ${state}; an active, approved account is required`);
    }
    if (claims.email && claims.email.toLowerCase() !== user.email.toLowerCase()) {
      throw new AuthenticationError("Invalid or expired authentication token");
    }
    return publicUser(user);
  }

  return [
    {
      method: "POST",
      pattern: "/auth/register",
      public: true,
      run: async ({ body }) => {
        if (body.details !== undefined && String(body.details).trim() !== "") {
          throw new HttpError(400, "Registration details are not stored by the approved user schema");
        }
        const result = await cognito.register({
          email: body.email,
          password: body.password,
          fullName: body.fullName || body.name,
          phone: body.phone,
          address: body.address,
          requestedRole: body.requestedRole || body.role,
          organisationName: body.organisationName || body.organisation,
        });
        return {
          data: {
            user: {
              userId: result.user.userId,
              id: result.user.userId,
              fullName: result.user.fullName,
              name: result.user.fullName,
              email: result.user.email,
              role: result.user.requestedRole,
              status: result.user.accountStatus,
              organisationName: result.user.organisationName || "",
            },
            status: result.user.accountStatus,
            emailConfirmationRequired: true,
            passwordSetupRequired: result.passwordSetupRequired,
          },
          message: "Registration submitted and awaiting administrator review",
          statusCode: 201,
        };
      },
    },
    {
      method: "POST",
      pattern: "/auth/confirm-registration",
      public: true,
      run: async ({ body }) => {
        await cognito.confirmRegistration({ email: body.email, code: body.code });
        return { data: {}, message: "Email address confirmed" };
      },
    },
    {
      method: "POST",
      pattern: "/auth/login",
      public: true,
      run: async ({ body, event }) => {
        const authResult = await cognito.login({ email: body.email, password: body.password });
        const user = await resolveLoggedInUser(authResult);
        return {
          data: { user },
          user,
          cookies: sessionCookies(event, authResult, environment),
          message: "Signed in successfully",
        };
      },
    },
    {
      method: "POST",
      pattern: "/auth/refresh",
      public: true,
      run: async ({ event }) => {
        const { refreshToken } = sessionTokens(event, environment);
        const authResult = await cognito.refresh(refreshToken);
        const user = await resolveLoggedInUser(authResult);
        const cookies = sessionCookies(event, {
          ...authResult,
          RefreshToken: authResult.RefreshToken || refreshToken,
        }, environment);
        return {
          data: { user },
          user,
          cookies,
          message: "Session refreshed",
        };
      },
    },
    {
      method: "POST",
      pattern: "/auth/logout",
      public: true,
      run: async ({ event }) => {
        const { accessToken } = sessionTokens(event, environment);
        if (accessToken) await cognito.logout(accessToken);
        return {
          data: {},
          cookies: clearSessionCookies(environment),
          message: "Signed out successfully",
        };
      },
    },
    {
      method: "POST",
      pattern: "/auth/forgot-password",
      public: true,
      run: async ({ body }) => {
        await cognito.requestPasswordReset(normalizeEmail(body.email));
        return {
          data: {},
          message: "If the account exists, password reset instructions have been sent",
        };
      },
    },
    {
      method: "POST",
      pattern: "/auth/reset-password",
      public: true,
      run: async ({ body }) => {
        await cognito.confirmPasswordReset({
          email: body.email,
          code: body.code,
          newPassword: body.newPassword,
        });
        return { data: {}, message: "Password has been reset" };
      },
    },
    {
      method: "GET",
      pattern: "/auth/me",
      roles: ["ADMIN", "DONOR", "VOLUNTEER", "CENTRE"],
      run: async ({ identity }) => ({
        data: { user: identity.publicUser },
        user: identity.publicUser,
      }),
    },
  ];
}

module.exports = { createAuthRoutes };
