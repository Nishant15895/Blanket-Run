
"use strict";

const { publicUser } = require("../../auth/authenticate");
const {
  sessionCookies,
  sessionTokens,
  clearSessionCookies,
} = require("../../auth/session");
const { verifyCognitoJwt } = require("../../auth/jwt");
const {
  AuthenticationError,
  ForbiddenError,
  HttpError,
} = require("../../utils/errors");
const { normalizeEmail } = require("../../database/shared");

function registrationLogContext(event) {
  const context = event && event.requestContext;
  const http = context && context.http;
  const result = {};
  if (context && typeof context.requestId === "string") {
    result.requestId = context.requestId;
  }
  if (context && typeof context.routeKey === "string") {
    result.routeKey = context.routeKey;
  }
  if (http && typeof http.method === "string") result.method = http.method;
  return Object.keys(result).length ? result : undefined;
}

function createAuthRoutes(context) {
  const {
    database,
    cognito,
    environment,
    verifyToken = verifyCognitoJwt,
  } = context;

  const jwtOptions = {
    region: environment.AWS_REGION || "ap-southeast-2",
    userPoolId: environment.COGNITO_USER_POOL_ID,
    clientId: environment.COGNITO_CLIENT_ID,
  };

  async function resolveLoggedInUser(authResult) {
    const claims = await verifyToken(authResult.AccessToken, jwtOptions);
    const user = await database.users.getUser(claims.sub);

    if (!user) {
      throw new ForbiddenError(
        "The account has not completed registration"
      );
    }

    if (user.accountStatus !== "ACTIVE" || !user.approvedRole) {
      const state = String(user.accountStatus || "PENDING").toLowerCase();

      throw new ForbiddenError(
        `Account is ${state}; an active, approved account is required`
      );
    }

    if (
      claims.email &&
      claims.email.toLowerCase() !== user.email.toLowerCase()
    ) {
      throw new AuthenticationError(
        "Invalid or expired authentication token"
      );
    }

    return publicUser(user);
  }

  return [
    {
      method: "POST",
      pattern: "/auth/register",
      public: true,
      run: async ({ body, event }) => {
        if (
          body.details !== undefined &&
          String(body.details).trim() !== ""
        ) {
          throw new HttpError(
            400,
            "Registration details are not stored by the approved user schema"
          );
        }

        const result = await cognito.register({
          email: body.email,
          password: body.password,
          fullName: body.fullName || body.name,
          phone: body.phone,
          address: body.address,
          requestedRole: body.requestedRole || body.role,
          organisationName:
            body.organisationName || body.organisation,
          requestContext: registrationLogContext(event),
        });

        return {
          data: {
            email: normalizeEmail(body.email),
            emailConfirmationRequired: true,
            passwordSetupRequired: result.passwordSetupRequired,
          },
          message:
            "Verification code sent. Confirm your email to submit your registration for administrator review.",
          statusCode: 202,
        };
      },
    },

    {
      method: "POST",
      pattern: "/auth/confirm-registration",
      public: true,
      run: async ({ body, event }) => {
        const result = await cognito.confirmRegistration({
          email: body.email,
          code: body.code,
          requestContext: registrationLogContext(event),
        });

        const user = result.user;

        return {
          data: {
            user: {
              userId: user.userId,
              id: user.userId,
              fullName: user.fullName,
              name: user.fullName,
              email: user.email,
              role: user.requestedRole,
              requestedRole: user.requestedRole,
              status: user.accountStatus,
              accountStatus: user.accountStatus,
              organisationName: user.organisationName || "",
            },
            passwordSetupRequired: result.passwordSetupRequired,
          },
          message:
            "Email verified successfully. Your registration is now awaiting administrator approval.",
        };
      },
    },

    {
      method: "POST",
      pattern: "/auth/login",
      public: true,
      run: async ({ body, event }) => {
        const authResult = await cognito.login({
          email: body.email,
          password: body.password,
        });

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

        const cookies = sessionCookies(
          event,
          {
            ...authResult,
            RefreshToken: authResult.RefreshToken || refreshToken,
          },
          environment
        );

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

        if (accessToken) {
          await cognito.logout(accessToken);
        }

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
        await cognito.requestPasswordReset(
          normalizeEmail(body.email)
        );

        return {
          data: {},
          message:
            "If the account exists, password reset instructions have been sent",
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

        return {
          data: {},
          message: "Password has been reset",
        };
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
