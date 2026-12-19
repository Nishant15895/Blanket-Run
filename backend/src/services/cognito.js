
"use strict";

const crypto = require("node:crypto");
const {
  AdminDeleteUserCommand,
  ConfirmForgotPasswordCommand,
  ConfirmSignUpCommand,
  ForgotPasswordCommand,
  GlobalSignOutCommand,
  InitiateAuthCommand,
  SignUpCommand,
} = require("@aws-sdk/client-cognito-identity-provider");

const { ConflictError } = require("../database/errors");
const {
  AuthenticationError,
  HttpError,
} = require("../utils/errors");
const {
  normalizeEmail,
  requireString,
  validateAddress,
} = require("../database/shared");

function isCognitoError(error, name) {
  return Boolean(error && (error.name === name || error.Code === name));
}

function collectStrings(value, output = []) {
  if (typeof value === "string") {
    output.push(value);
  } else if (value && typeof value === "object") {
    for (const nestedValue of Object.values(value)) {
      collectStrings(nestedValue, output);
    }
  }
  return output;
}

function safeErrorMessage(error, sensitiveValues = []) {
  let message = error && typeof error.message === "string"
    ? error.message
    : "Unknown error";

  for (const value of new Set(sensitiveValues.filter((item) => item.length >= 2))) {
    const escaped = value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    message = message.replace(new RegExp(escaped, "gi"), "[REDACTED]");
  }

  return message
    .replace(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, "[REDACTED_EMAIL]")
    .replace(/\+?[0-9][0-9(). -]{6,}[0-9]/g, "[REDACTED_PHONE]")
    .replace(/\b(password|passcode|otp|verification code|access token|refresh token|token|secret|authorization)\b\s*[:=]\s*(?:"[^"]*"|'[^']*'|[^\s,;]+)/gi, "$1=[REDACTED]")
    .replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g, "[REDACTED_TOKEN]")
    .slice(0, 1000);
}

function logRegistrationError(logger, eventName, error, awsService, requestContext, sensitiveValues) {
  const metadata = error && error.$metadata;
  const serviceName = error && (error.awsService || error.service || error.$service);
  const record = {
    level: "ERROR",
    event: eventName,
    errorName: error && (error.name || error.Code) || "Error",
    errorMessage: safeErrorMessage(error, sensitiveValues),
    awsService: typeof serviceName === "string" ? serviceName : awsService,
  };
  if (metadata && typeof metadata.requestId === "string") {
    record.awsRequestId = metadata.requestId;
  }
  if (requestContext) record.requestContext = requestContext;
  logger.error(JSON.stringify(record));
}

function createCognitoService({ client, database, environment = process.env, logger = console }) {
  const clientId = environment.COGNITO_CLIENT_ID;
  const userPoolId = environment.COGNITO_USER_POOL_ID;

  function requireClientId() {
    if (!clientId) {
      throw new Error("COGNITO_CLIENT_ID is not configured");
    }
  }

  async function signUp(input) {
    requireClientId();
    return client.send(new SignUpCommand(input));
  }

  async function deleteUser(username) {
    if (!userPoolId) {
      throw new Error("COGNITO_USER_POOL_ID is not configured");
    }

    try {
      return await client.send(
        new AdminDeleteUserCommand({
          UserPoolId: userPoolId,
          Username: username,
        })
      );
    } catch (error) {
      if (isCognitoError(error, "UserNotFoundException")) return;
      throw error;
    }
  }

  async function removeConfirmedRegistrationRecovery(email, requestContext, sensitiveValues) {
    try {
      await database.users.deleteRegistrationRecovery(email);
    } catch (error) {
      logRegistrationError(
        logger,
        "registration_recovery_cleanup_failed",
        error,
        "DynamoDB",
        requestContext,
        sensitiveValues,
      );
    }
  }

  // STEP 1: Register user and save temporary registration details.
  // Do NOT create a PENDING DynamoDB user here.
  async function register(input) {
    requireClientId();

    const email = normalizeEmail(input.email);
    const fullName = requireString(input.fullName, "fullName", {
      maxLength: 160,
    });
    const address = validateAddress(input.address, "address");
    const phone = requireString(input.phone, "phone", {
      maxLength: 40,
    });

    if (!/^\+[1-9]\d{7,14}$/.test(phone)) {
      throw new HttpError(
        400,
        "phone must use international E.164 format"
      );
    }

    const passwordSetupRequired = input.password === undefined;

    const password = passwordSetupRequired
      ? `${crypto.randomBytes(48).toString("base64url")}Aa1!`
      : input.password;

    if (
      typeof password !== "string" ||
      password.length < 8 ||
      password.length > 256
    ) {
      throw new HttpError(
        400,
        "password must be between 8 and 256 characters"
      );
    }

    const requestedRole = input.requestedRole;

    if (!["DONOR", "VOLUNTEER", "CENTRE"].includes(requestedRole)) {
      throw new HttpError(
        400,
        "requestedRole must be DONOR, VOLUNTEER, or CENTRE"
      );
    }

    const organisationName =
      input.organisationName === undefined
        ? undefined
        : requireString(input.organisationName, "organisationName", {
            maxLength: 180,
          });

    if (requestedRole === "CENTRE" && !organisationName) {
      throw new HttpError(
        400,
        "organisationName is required for CENTRE registration"
      );
    }

    const registration = {
      fullName,
      phone,
      address,
      requestedRole,
      passwordSetupRequired,
      ...(organisationName ? { organisationName } : {}),
    };

    // Check whether a registration is already awaiting verification.
    const recovery =
      await database.users.getRegistrationRecovery(email);

    if (recovery) {
      if (
        recovery.fullName !== fullName ||
        recovery.phone !== phone ||
        recovery.requestedRole !== requestedRole ||
        JSON.stringify(recovery.address) !== JSON.stringify(address) ||
        (recovery.organisationName || undefined) !== organisationName
      ) {
        throw new ConflictError(
          "A previous registration is awaiting verification. Use the original registration details."
        );
      }

      return {
        emailConfirmationRequired: true,
        passwordSetupRequired: recovery.passwordSetupRequired,
      };
    }

    let result;

    try {
      result = await signUp({
        ClientId: clientId,
        Username: email,
        Password: password,
        UserAttributes: [
          { Name: "email", Value: email },
          { Name: "name", Value: fullName },
          { Name: "phone_number", Value: phone },
          {
            Name: "address",
            Value:
              typeof address === "string"
                ? address
                : [
                    address.line1,
                    address.city,
                    address.region,
                    address.postalCode,
                    address.country,
                  ].join(", "),
          },
        ],
      });
    } catch (error) {
      if (isCognitoError(error, "UsernameExistsException")) {
        throw new ConflictError(
          "An account already exists for this email"
        );
      }

      if (isCognitoError(error, "InvalidPasswordException")) {
        throw new HttpError(
          400,
          "Password does not meet the user-pool policy"
        );
      }

      throw error;
    }

    if (!result || !result.UserSub) {
      throw new Error("Cognito did not return a user identifier");
    }

    // Store temporary registration data, not a PENDING user.
    try {
      await database.users.saveRegistrationRecovery({
        email,
        userId: result.UserSub,
        registration,
      });
    } catch (databaseError) {
      const sensitiveValues = [
        ...collectStrings(input),
        password,
        result.UserSub,
      ];
      logRegistrationError(
        logger,
        "registration_recovery_save_failed",
        databaseError,
        "DynamoDB",
        input.requestContext,
        sensitiveValues,
      );

      try {
        await deleteUser(result.UserSub);
      } catch (deleteError) {
        logRegistrationError(
          logger,
          "registration_cognito_cleanup_failed",
          deleteError,
          "CognitoIdentityProvider",
          input.requestContext,
          sensitiveValues,
        );
      }

      throw new HttpError(
        503,
        "Registration could not be saved. Please try again."
      );
    }

    return {
      emailConfirmationRequired: true,
      passwordSetupRequired,
    };
  }

  // STEP 2: Verify OTP and only then create the PENDING user.
  async function confirmRegistration({ email, code, requestContext }) {
    requireClientId();

    const normalizedEmail = normalizeEmail(email);
    const confirmationCode = requireString(code, "code", {
      maxLength: 32,
    });

    const recovery =
      await database.users.getRegistrationRecovery(normalizedEmail);

    if (!recovery) {
      throw new HttpError(
        404,
        "Registration could not be found. Please register again."
      );
    }

    try {
      await client.send(
        new ConfirmSignUpCommand({
          ClientId: clientId,
          Username: normalizedEmail,
          ConfirmationCode: confirmationCode,
        })
      );
    } catch (error) {
      if (
        isCognitoError(error, "CodeMismatchException") ||
        isCognitoError(error, "ExpiredCodeException")
      ) {
        throw new HttpError(
          400,
          "The confirmation code is invalid or expired"
        );
      }

      if (isCognitoError(error, "UserNotFoundException")) {
        throw new HttpError(
          404,
          "Registration could not be found"
        );
      }

      // A previously confirmed account may be retrying after a
      // temporary database failure. Accept this only if its user
      // record was already successfully created.
      if (isCognitoError(error, "NotAuthorizedException")) {
        const existingUser = await database.users.getUser(
          recovery.cognitoUserId
        );

        if (
          existingUser &&
          existingUser.email === normalizedEmail &&
          existingUser.requestedRole === recovery.requestedRole
        ) {
          await removeConfirmedRegistrationRecovery(
            normalizedEmail,
            requestContext,
            [...collectStrings(recovery), confirmationCode],
          );

          return {
            user: existingUser,
            passwordSetupRequired: recovery.passwordSetupRequired,
          };
        }

        throw new HttpError(
          409,
          "This registration has already been confirmed or needs support. Please contact the administrator."
        );
      }

      throw error;
    }

    // OTP is valid. Create the actual PENDING user now.
    let user;

    try {
      user = await database.users.createPendingUser({
        userId: recovery.cognitoUserId,
        fullName: recovery.fullName,
        email: normalizedEmail,
        phone: recovery.phone,
        address: recovery.address,
        requestedRole: recovery.requestedRole,
        ...(recovery.organisationName
          ? { organisationName: recovery.organisationName }
          : {}),
      });
    } catch (error) {
      logRegistrationError(
        logger,
        "registration_pending_user_create_failed",
        error,
        "DynamoDB",
        requestContext,
        [
          ...collectStrings(recovery),
          normalizedEmail,
          confirmationCode,
        ],
      );

      // Keep the recovery record so the registration is not lost.
      throw new HttpError(
        503,
        "Email verified, but registration could not be completed. Please contact support."
      );
    }

    // Keep an already-persisted account successful if recovery cleanup is temporarily unavailable.
    await removeConfirmedRegistrationRecovery(
      normalizedEmail,
      requestContext,
      [...collectStrings(recovery), confirmationCode],
    );

    return {
      user,
      passwordSetupRequired: recovery.passwordSetupRequired,
    };
  }

  async function login({ email, password }) {
    requireClientId();

    const normalizedEmail = normalizeEmail(email);

    if (
      typeof password !== "string" ||
      password.length === 0 ||
      password.length > 256
    ) {
      throw new HttpError(400, "password is required");
    }

    try {
      const result = await client.send(
        new InitiateAuthCommand({
          AuthFlow: "USER_PASSWORD_AUTH",
          ClientId: clientId,
          AuthParameters: {
            USERNAME: normalizedEmail,
            PASSWORD: password,
          },
        })
      );

      if (
        !result.AuthenticationResult ||
        !result.AuthenticationResult.AccessToken
      ) {
        throw new HttpError(
          409,
          "Additional account verification is required"
        );
      }

      return result.AuthenticationResult;
    } catch (error) {
      if (
        isCognitoError(error, "NotAuthorizedException") ||
        isCognitoError(error, "UserNotFoundException")
      ) {
        throw new AuthenticationError(
          "Email or password is incorrect"
        );
      }

      if (isCognitoError(error, "UserNotConfirmedException")) {
        throw new HttpError(
          403,
          "Confirm your email before signing in"
        );
      }

      throw error;
    }
  }

  async function refresh(refreshToken) {
    requireClientId();

    if (!refreshToken) {
      throw new AuthenticationError(
        "Authentication session has expired"
      );
    }

    const result = await client.send(
      new InitiateAuthCommand({
        AuthFlow: "REFRESH_TOKEN_AUTH",
        ClientId: clientId,
        AuthParameters: {
          REFRESH_TOKEN: refreshToken,
        },
      })
    );

    if (
      !result.AuthenticationResult ||
      !result.AuthenticationResult.AccessToken
    ) {
      throw new AuthenticationError(
        "Authentication session has expired"
      );
    }

    return result.AuthenticationResult;
  }

  async function logout(accessToken) {
    if (!accessToken) return;

    try {
      await client.send(
        new GlobalSignOutCommand({
          AccessToken: accessToken,
        })
      );
    } catch (error) {
      if (!isCognitoError(error, "NotAuthorizedException")) {
        throw error;
      }
    }
  }

  async function requestPasswordReset(email) {
    requireClientId();

    const normalizedEmail = normalizeEmail(email);

    try {
      await client.send(
        new ForgotPasswordCommand({
          ClientId: clientId,
          Username: normalizedEmail,
        })
      );
    } catch (error) {
      if (isCognitoError(error, "UserNotFoundException")) return;
      throw error;
    }
  }

  async function confirmPasswordReset({
    email,
    code,
    newPassword,
  }) {
    requireClientId();

    if (
      typeof newPassword !== "string" ||
      newPassword.length < 8 ||
      newPassword.length > 256
    ) {
      throw new HttpError(
        400,
        "newPassword must be between 8 and 256 characters"
      );
    }

    try {
      await client.send(
        new ConfirmForgotPasswordCommand({
          ClientId: clientId,
          Username: normalizeEmail(email),
          ConfirmationCode: requireString(code, "code", {
            maxLength: 32,
          }),
          Password: newPassword,
        })
      );
    } catch (error) {
      if (
        isCognitoError(error, "CodeMismatchException") ||
        isCognitoError(error, "ExpiredCodeException")
      ) {
        throw new HttpError(
          400,
          "The reset code is invalid or expired"
        );
      }

      throw error;
    }
  }

  return {
    confirmPasswordReset,
    confirmRegistration,
    login,
    logout,
    refresh,
    register,
    requestPasswordReset,
  };
}

module.exports = { createCognitoService };
