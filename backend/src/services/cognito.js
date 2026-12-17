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

function createCognitoService({ client, database, environment = process.env }) {
  const clientId = environment.COGNITO_CLIENT_ID;
  const userPoolId = environment.COGNITO_USER_POOL_ID;

  function requireClientId() {
    if (!clientId) throw new Error("COGNITO_CLIENT_ID is not configured");
  }

  async function signUp(input) {
    requireClientId();
    return client.send(new SignUpCommand(input));
  }

  async function deleteUser(username) {
    if (!userPoolId) throw new Error("COGNITO_USER_POOL_ID is not configured");
    try {
      return await client.send(new AdminDeleteUserCommand({
        UserPoolId: userPoolId,
        Username: username,
      }));
    } catch (error) {
      if (isCognitoError(error, "UserNotFoundException")) return;
      throw error;
    }
  }

  async function register(input) {
    requireClientId();
    const email = normalizeEmail(input.email);
    const fullName = requireString(input.fullName, "fullName", { maxLength: 160 });
    const address = validateAddress(input.address, "address");
    const phone = requireString(input.phone, "phone", { maxLength: 40 });
    if (!/^\+[1-9]\d{7,14}$/.test(phone)) {
      throw new HttpError(400, "phone must use international E.164 format");
    }
    const passwordSetupRequired = input.password === undefined;
    const password = passwordSetupRequired
      ? `${crypto.randomBytes(48).toString("base64url")}Aa1!`
      : input.password;
    if (typeof password !== "string" || password.length < 8 || password.length > 256) {
      throw new HttpError(400, "password must be between 8 and 256 characters");
    }

    const requestedRole = input.requestedRole;
    if (!["DONOR", "VOLUNTEER", "CENTRE"].includes(requestedRole)) {
      throw new HttpError(400, "requestedRole must be DONOR, VOLUNTEER, or CENTRE");
    }
    const organisationName = input.organisationName === undefined
      ? undefined
      : requireString(input.organisationName, "organisationName", { maxLength: 180 });
    if (requestedRole === "CENTRE" && !organisationName) {
      throw new HttpError(400, "organisationName is required for CENTRE registration");
    }

    const recovery = await database.users.getRegistrationRecovery(email);
    if (recovery) {
      if (
        recovery.fullName !== fullName
        || recovery.phone !== phone
        || recovery.requestedRole !== requestedRole
        || JSON.stringify(recovery.address) !== JSON.stringify(address)
        || (recovery.organisationName || undefined) !== organisationName
      ) {
        throw new ConflictError("A previous registration is being reconciled; retry with the original details");
      }
      const user = await database.users.createPendingUser({
        userId: recovery.cognitoUserId,
        fullName: recovery.fullName,
        email,
        phone: recovery.phone,
        address: recovery.address,
        requestedRole: recovery.requestedRole,
        ...(recovery.organisationName ? { organisationName: recovery.organisationName } : {}),
      });
      await database.users.deleteRegistrationRecovery(email);
      return { user, recovered: true, passwordSetupRequired: recovery.passwordSetupRequired };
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
            Value: typeof address === "string"
              ? address
              : [address.line1, address.city, address.region, address.postalCode, address.country].join(", "),
          },
        ],
      });
    } catch (error) {
      if (isCognitoError(error, "UsernameExistsException")) {
        throw new ConflictError("An account already exists for this email");
      }
      if (isCognitoError(error, "InvalidPasswordException")) {
        throw new HttpError(400, "Password does not meet the user-pool policy");
      }
      throw error;
    }

    if (!result || !result.UserSub) throw new Error("Cognito did not return a user identifier");
    try {
      const user = await database.users.createPendingUser({
        userId: result.UserSub,
        fullName,
        email,
        phone,
        address,
        requestedRole,
        ...(organisationName ? { organisationName } : {}),
      });
      return { user, recovered: false, passwordSetupRequired };
    } catch (databaseError) {
      let existingUser;
      let readFailed = false;
      try {
        existingUser = await database.users.getUser(result.UserSub);
      } catch (readError) {
        readFailed = true;
      }
      if (
        existingUser
        && existingUser.email === email
        && existingUser.requestedRole === requestedRole
      ) {
        return { user: existingUser, recovered: true, passwordSetupRequired };
      }
      if (readFailed) {
        try {
          await database.users.saveRegistrationRecovery({
            email,
            userId: result.UserSub,
            registration: {
              fullName,
              phone,
              address,
              requestedRole,
              passwordSetupRequired,
              ...(organisationName ? { organisationName } : {}),
            },
          });
        } catch (recoveryError) {
          console.error("Registration reconciliation record could not be persisted", {
            databaseErrorName: databaseError.name || "Error",
            recoveryErrorName: recoveryError.name || "Error",
          });
        }
        throw new HttpError(503, "Registration is being reconciled; retry later or contact support");
      }
      try {
        await deleteUser(result.UserSub);
      } catch (compensationError) {
        try {
          await database.users.saveRegistrationRecovery({
            email,
            userId: result.UserSub,
            registration: {
              fullName,
              phone,
              address,
              requestedRole,
              passwordSetupRequired,
              ...(organisationName ? { organisationName } : {}),
            },
          });
        } catch (recoveryError) {
          console.error("Registration compensation and recovery persistence failed", {
            databaseErrorName: databaseError.name || "Error",
            compensationErrorName: compensationError.name || "Error",
            recoveryErrorName: recoveryError.name || "Error",
          });
        }
        throw new HttpError(503, "Registration could not be completed; retry later or contact support", {
          expose: true,
        });
      }
      throw databaseError;
    }
  }

  async function confirmRegistration({ email, code }) {
    requireClientId();
    const normalizedEmail = normalizeEmail(email);
    const confirmationCode = requireString(code, "code", { maxLength: 32 });
    try {
      await client.send(new ConfirmSignUpCommand({
        ClientId: clientId,
        Username: normalizedEmail,
        ConfirmationCode: confirmationCode,
      }));
    } catch (error) {
      if (isCognitoError(error, "CodeMismatchException") || isCognitoError(error, "ExpiredCodeException")) {
        throw new HttpError(400, "The confirmation code is invalid or expired");
      }
      if (isCognitoError(error, "UserNotFoundException")) {
        throw new HttpError(404, "Registration could not be found");
      }
      throw error;
    }
  }

  async function login({ email, password }) {
    requireClientId();
    const normalizedEmail = normalizeEmail(email);
    if (typeof password !== "string" || password.length === 0 || password.length > 256) {
      throw new HttpError(400, "password is required");
    }
    try {
      const result = await client.send(new InitiateAuthCommand({
        AuthFlow: "USER_PASSWORD_AUTH",
        ClientId: clientId,
        AuthParameters: { USERNAME: normalizedEmail, PASSWORD: password },
      }));
      if (!result.AuthenticationResult || !result.AuthenticationResult.AccessToken) {
        throw new HttpError(409, "Additional account verification is required");
      }
      return result.AuthenticationResult;
    } catch (error) {
      if (isCognitoError(error, "NotAuthorizedException") || isCognitoError(error, "UserNotFoundException")) {
        throw new AuthenticationError("Email or password is incorrect");
      }
      if (isCognitoError(error, "UserNotConfirmedException")) {
        throw new HttpError(403, "Confirm your email before signing in");
      }
      throw error;
    }
  }

  async function refresh(refreshToken) {
    requireClientId();
    if (!refreshToken) throw new AuthenticationError("Authentication session has expired");
    const result = await client.send(new InitiateAuthCommand({
      AuthFlow: "REFRESH_TOKEN_AUTH",
      ClientId: clientId,
      AuthParameters: { REFRESH_TOKEN: refreshToken },
    }));
    if (!result.AuthenticationResult || !result.AuthenticationResult.AccessToken) {
      throw new AuthenticationError("Authentication session has expired");
    }
    return result.AuthenticationResult;
  }

  async function logout(accessToken) {
    if (!accessToken) return;
    try {
      await client.send(new GlobalSignOutCommand({ AccessToken: accessToken }));
    } catch (error) {
      if (!isCognitoError(error, "NotAuthorizedException")) throw error;
    }
  }

  async function requestPasswordReset(email) {
    requireClientId();
    const normalizedEmail = normalizeEmail(email);
    try {
      await client.send(new ForgotPasswordCommand({
        ClientId: clientId,
        Username: normalizedEmail,
      }));
    } catch (error) {
      if (isCognitoError(error, "UserNotFoundException")) return;
      throw error;
    }
  }

  async function confirmPasswordReset({ email, code, newPassword }) {
    requireClientId();
    if (typeof newPassword !== "string" || newPassword.length < 8 || newPassword.length > 256) {
      throw new HttpError(400, "newPassword must be between 8 and 256 characters");
    }
    try {
      await client.send(new ConfirmForgotPasswordCommand({
        ClientId: clientId,
        Username: normalizeEmail(email),
        ConfirmationCode: requireString(code, "code", { maxLength: 32 }),
        Password: newPassword,
      }));
    } catch (error) {
      if (isCognitoError(error, "CodeMismatchException") || isCognitoError(error, "ExpiredCodeException")) {
        throw new HttpError(400, "The reset code is invalid or expired");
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
