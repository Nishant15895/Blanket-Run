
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
      try {
        await deleteUser(result.UserSub);
      } catch (deleteError) {
        console.error(
          "Could not remove Cognito user after registration staging failed",
          {
            databaseErrorName: databaseError.name || "Error",
            deleteErrorName: deleteError.name || "Error",
          }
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
  async function confirmRegistration({ email, code }) {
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
          await database.users.deleteRegistrationRecovery(
            normalizedEmail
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
      console.error("Failed to create pending user after OTP verification", {
        email: normalizedEmail,
        errorName: error.name || "Error",
      });

      // Keep the recovery record so the registration is not lost.
      throw new HttpError(
        503,
        "Email verified, but registration could not be completed. Please contact support."
      );
    }

    // Remove temporary registration data only after user creation.
    await database.users.deleteRegistrationRecovery(normalizedEmail);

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
