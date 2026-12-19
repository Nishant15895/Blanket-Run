"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { SESClient, SendEmailCommand } = require("@aws-sdk/client-ses");
const { sesClient } = require("../src/config/aws");
const { createEmailService } = require("../src/services/email");
const { createHandler } = require("../src/handlers/api");
const { HttpError } = require("../src/utils/errors");

const SES_FROM_EMAIL = "blanket-run@example.org";

test("AWS configuration initializes the SES client with the configured region", async () => {
  assert.ok(sesClient instanceof SESClient);
  assert.equal(await sesClient.config.region(), process.env.AWS_REGION || "ap-southeast-2");
});

function makeNotificationHandler({ failEmail = false, failBusinessOperations = [] } = {}) {
  const users = {
    "admin-1": {
      userId: "admin-1",
      email: "admin@example.org",
      approvedRole: "ADMIN",
      accountStatus: "ACTIVE",
    },
    "centre-manager-1": {
      userId: "centre-manager-1",
      email: "manager@example.org",
      approvedRole: "CENTRE",
      accountStatus: "ACTIVE",
      centreId: "centre-1",
    },
    "donor-1": {
      userId: "donor-1",
      email: "donor@example.org",
      fullName: "Donor One",
      approvedRole: "DONOR",
      accountStatus: "ACTIVE",
    },
    "volunteer-1": {
      userId: "volunteer-1",
      email: "volunteer@example.org",
      fullName: "Volunteer One",
      approvedRole: "VOLUNTEER",
      accountStatus: "ACTIVE",
    },
    "approve-target": {
      userId: "approve-target",
      email: "approved@example.org",
      fullName: "Approved User",
      requestedRole: "DONOR",
      accountStatus: "PENDING",
    },
    "reject-target": {
      userId: "reject-target",
      email: "rejected@example.org",
      fullName: "Rejected User",
      requestedRole: "CENTRE",
      accountStatus: "PENDING",
    },
  };
  const donations = {
    "donation-approved": {
      donationId: "donation-approved",
      donorUserId: "donor-1",
      itemCategory: "BLANKET",
      quantity: 2,
      status: "PENDING",
    },
    "donation-rejected": {
      donationId: "donation-rejected",
      donorUserId: "donor-1",
      itemCategory: "JACKET",
      quantity: 1,
      rejectionReason: "Condition did not meet the requirements",
      status: "PENDING",
    },
    "donation-received": {
      donationId: "donation-received",
      donorUserId: "donor-1",
      preferredCentreId: "centre-1",
      pickupTaskId: "task-1",
      itemCategory: "BLANKET",
      quantity: 1,
      status: "PICKED_UP",
    },
    "donation-legacy": {
      donationId: "donation-legacy",
      donorUserId: "donor-1",
      preferredCentreId: "centre-1",
      itemCategory: "BLANKET",
      quantity: 1,
      status: "PICKED_UP",
    },
    "donation-failed-receipt": {
      donationId: "donation-failed-receipt",
      donorUserId: "donor-1",
      preferredCentreId: "centre-1",
      itemCategory: "BLANKET",
      quantity: 1,
      status: "PICKED_UP",
    },
  };
  const task = {
    taskId: "task-1",
    taskType: "DONATION_PICKUP",
    relatedRecordId: "donation-received",
    centreId: "centre-1",
    volunteerUserId: "volunteer-1",
    status: "AWAITING_CENTRE_CONFIRMATION",
  };
  const emails = [];
  const logs = [];
  const fail = (operation) => failBusinessOperations.includes(operation);
  const database = {
    users: {
      async getUser(userId) {
        return users[userId] ? { ...users[userId] } : null;
      },
      async updateAccountStatus(input) {
        if (fail("user-update")) throw new HttpError(409, "User update failed");
        const user = users[input.userId];
        if (!user || user.accountStatus !== input.expectedStatus) {
          throw new HttpError(409, "User status changed");
        }
        user.accountStatus = input.status;
        if (input.approvedRole) user.approvedRole = input.approvedRole;
        if (input.rejectionReason !== undefined) user.rejectionReason = input.rejectionReason;
        return { ...user };
      },
    },
    donations: {
      async getDonation(donationId) {
        return donations[donationId] ? { ...donations[donationId] } : null;
      },
      async approveAndAssignPickupTask({ donationId }) {
        if (fail("donation-approval")) throw new HttpError(409, "Donation approval failed");
        donations[donationId].status = "PICKUP_ASSIGNED";
        return { donation: { ...donations[donationId] }, task: { taskId: "new-task" } };
      },
      async updateStatus({ donationId, expectedStatus, status }) {
        const donation = donations[donationId];
        if (donation.status !== expectedStatus || status !== "REJECTED") {
          throw new HttpError(409, "Donation status changed");
        }
        donation.status = status;
        return { ...donation };
      },
      async confirmReceived({ donationId }) {
        if (fail("legacy-receipt")) throw new HttpError(409, "Receipt confirmation failed");
        if (donations[donationId].status !== "PICKED_UP") {
          throw new HttpError(409, "Only picked-up donations can be confirmed as received");
        }
        donations[donationId].status = "RECEIVED";
        return { ...donations[donationId] };
      },
    },
    tasks: {
      async getTask(taskId) {
        return taskId === task.taskId ? { ...task } : null;
      },
      async findDonationPickupTask({ centreId, donationId, statuses }) {
        return task.centreId === centreId
          && task.relatedRecordId === donationId
          && statuses.includes(task.status)
          ? { ...task }
          : null;
      },
      async confirmDonationReceipt({ taskId, centreId }) {
        if (fail("receipt-confirmation")) throw new HttpError(409, "Receipt confirmation failed");
        if (
          taskId !== task.taskId
          || centreId !== task.centreId
          || task.status !== "AWAITING_CENTRE_CONFIRMATION"
        ) {
          throw new HttpError(409, "Receipt is no longer awaiting confirmation");
        }
        task.status = "COMPLETED";
        donations[task.relatedRecordId].status = "RECEIVED";
        return {
          task: { ...task },
          donation: { ...donations[task.relatedRecordId] },
        };
      },
    },
    centres: {
      async getCentre(centreId) {
        return centreId === "centre-1"
          ? { centreId, managerUserId: "centre-manager-1", status: "ACTIVE" }
          : null;
      },
    },
  };
  const emailService = createEmailService({
    client: {
      async send(command) {
        if (failEmail) throw new Error("SES rejected test message for donor@example.org");
        emails.push(command.input);
      },
    },
    environment: { SES_FROM_EMAIL },
    logger: { error(entry) { logs.push(entry); } },
  });
  const handler = createHandler({
    aws: {},
    database,
    cognito: {},
    uploads: {},
    emailService,
    environment: { AWS_REGION: "ap-southeast-2" },
    verifyToken: async (token) => {
      const user = users[token];
      if (!user) throw new Error("Invalid test token");
      return { sub: user.userId, email: user.email };
    },
    logger: { error() {} },
  });

  async function request(method, rawPath, token, body) {
    return handler({
      version: "2.0",
      rawPath,
      headers: { authorization: `Bearer ${token}` },
      requestContext: { http: { method } },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  }

  return { database, donations, emails, logs, request, task, users };
}

test("SES email service validates addresses and sends text and HTML through SES v3", async () => {
  const sent = [];
  const service = createEmailService({
    client: { async send(command) { sent.push(command); } },
    environment: { SES_FROM_EMAIL },
    logger: { error() {} },
  });

  const succeeded = await service.sendEmail({
    to: "recipient@example.org",
    subject: "Blanket Run update",
    text: "Plain text",
    html: "<p>HTML</p>",
  });

  assert.equal(succeeded, true);
  assert.equal(sent.length, 1);
  assert.ok(sent[0] instanceof SendEmailCommand);
  assert.equal(sent[0].input.Source, SES_FROM_EMAIL);
  assert.deepEqual(sent[0].input.Destination, { ToAddresses: ["recipient@example.org"] });
  assert.deepEqual(sent[0].input.Message.Body.Text, { Data: "Plain text", Charset: "UTF-8" });
  assert.deepEqual(sent[0].input.Message.Body.Html, { Data: "<p>HTML</p>", Charset: "UTF-8" });
});

test("SES email service rejects invalid configuration and logs errors without recipient data", async () => {
  const sent = [];
  const logs = [];
  const service = createEmailService({
    client: { async send(command) { sent.push(command); } },
    environment: { SES_FROM_EMAIL: "not-an-email" },
    logger: { error(entry) { logs.push(entry); } },
  });

  const succeeded = await service.sendEmail({
    to: "recipient@example.org",
    subject: "Update",
    text: "Plain text",
  });

  assert.equal(succeeded, false);
  assert.equal(sent.length, 0);
  assert.equal(logs.length, 1);
  assert.equal(logs[0].includes("recipient@example.org"), false);
});

test("SES email service rejects an invalid recipient without sending", async () => {
  const sent = [];
  const service = createEmailService({
    client: { async send(command) { sent.push(command); } },
    environment: { SES_FROM_EMAIL },
    logger: { error() {} },
  });

  const succeeded = await service.sendEmail({
    to: "not-an-email",
    subject: "Update",
    text: "Plain text",
  });

  assert.equal(succeeded, false);
  assert.equal(sent.length, 0);
});

test("SES send failures are logged safely and do not throw", async () => {
  const logs = [];
  const service = createEmailService({
    client: { async send() { throw new Error("SES failure for sensitive@example.org"); } },
    environment: { SES_FROM_EMAIL },
    logger: { error(entry) { logs.push(entry); } },
  });

  const succeeded = await service.sendEmail({
    to: "recipient@example.org",
    subject: "Update",
    text: "Plain text",
    html: "<p>Update</p>",
  });

  assert.equal(succeeded, false);
  assert.equal(logs.length, 1);
  assert.equal(logs[0].includes("sensitive@example.org"), false);
  assert.equal(logs[0].includes("recipient@example.org"), false);
});

test("admin and centre receipt transitions send notifications once to the relevant users", async () => {
  const context = makeNotificationHandler();
  const { request } = context;

  assert.equal((await request("PATCH", "/admin/users/approve-target/approve", "admin-1", {})).statusCode, 200);
  const sentAfterUserApproval = context.emails.length;
  assert.equal((await request("PATCH", "/admin/users/approve-target/approve", "admin-1", {})).statusCode, 409);
  assert.equal(context.emails.length, sentAfterUserApproval);
  assert.equal((await request("PATCH", "/admin/users/reject-target/reject", "admin-1", {
    reason: "Registration information could not be verified",
  })).statusCode, 200);
  assert.equal((await request("PATCH", "/admin/donations/donation-approved/status", "admin-1", {
    status: "APPROVED",
  })).statusCode, 200);
  const sentAfterDonationApproval = context.emails.length;
  assert.equal((await request("PATCH", "/admin/donations/donation-approved/status", "admin-1", {
    status: "APPROVED",
  })).statusCode, 200);
  assert.equal(context.emails.length, sentAfterDonationApproval);
  assert.equal((await request("PATCH", "/admin/donations/donation-rejected/status", "admin-1", {
    status: "REJECTED",
  })).statusCode, 200);
  assert.equal((await request(
    "POST",
    "/centre/pickup-tasks/task-1/confirm-receipt",
    "centre-manager-1",
    {},
  )).statusCode, 200);
  const sentAfterReceipt = context.emails.length;
  assert.equal((await request(
    "POST",
    "/centre/pickup-tasks/task-1/confirm-receipt",
    "centre-manager-1",
    {},
  )).statusCode, 409);
  assert.equal(context.emails.length, sentAfterReceipt);
  assert.equal((await request("PATCH", "/admin/users/approve-target/approve", "donor-1", {})).statusCode, 403);

  assert.deepEqual(context.emails.map((email) => email.Destination.ToAddresses[0]), [
    "approved@example.org",
    "rejected@example.org",
    "donor@example.org",
    "donor@example.org",
    "donor@example.org",
    "volunteer@example.org",
  ]);
  assert.match(context.emails[1].Message.Body.Text.Data, /Registration information could not be verified/);
  assert.match(context.emails[3].Message.Body.Text.Data, /Condition did not meet the requirements/);
  assert.match(context.emails[4].Message.Body.Text.Data, /confirmed as received/);
  assert.equal(context.users["approve-target"].accountStatus, "ACTIVE");
  assert.equal(context.users["reject-target"].accountStatus, "REJECTED");
  assert.equal(context.donations["donation-approved"].status, "PICKUP_ASSIGNED");
  assert.equal(context.task.status, "COMPLETED");
});

test("legacy centre receipt sends the donor one email after a successful confirmation", async () => {
  const context = makeNotificationHandler();
  const path = "/centre/donations/donation-legacy/receive";

  const firstResponse = await context.request("POST", path, "centre-manager-1", {});
  assert.equal(firstResponse.statusCode, 200);
  assert.equal(context.donations["donation-legacy"].status, "RECEIVED");
  assert.deepEqual(context.emails.map((email) => email.Destination.ToAddresses[0]), [
    "donor@example.org",
  ]);

  const repeatedResponse = await context.request("POST", path, "centre-manager-1", {});
  assert.equal(repeatedResponse.statusCode, 409);
  assert.equal(context.emails.length, 1);
});

test("legacy centre receipt also notifies the pickup task's assigned volunteer", async () => {
  const context = makeNotificationHandler();
  const path = "/centre/donations/donation-received/receive";

  const response = await context.request("POST", path, "centre-manager-1", {});

  assert.equal(response.statusCode, 200);
  assert.equal(context.donations["donation-received"].status, "RECEIVED");
  assert.equal(context.task.status, "COMPLETED");
  assert.deepEqual(context.emails.map((email) => email.Destination.ToAddresses[0]), [
    "donor@example.org",
    "volunteer@example.org",
  ]);

  const repeatedResponse = await context.request("POST", path, "centre-manager-1", {});
  assert.equal(repeatedResponse.statusCode, 409);
  assert.equal(context.emails.length, 2);
});

test("legacy centre receipt sends no email when receipt confirmation fails", async () => {
  const context = makeNotificationHandler({
    failBusinessOperations: ["legacy-receipt"],
  });

  const response = await context.request(
    "POST",
    "/centre/donations/donation-failed-receipt/receive",
    "centre-manager-1",
    {},
  );

  assert.equal(response.statusCode, 409);
  assert.equal(context.donations["donation-failed-receipt"].status, "PICKED_UP");
  assert.equal(context.emails.length, 0);
});

test("failed business operations do not send email notifications", async () => {
  const context = makeNotificationHandler({
    failBusinessOperations: ["user-update", "donation-approval", "receipt-confirmation"],
  });

  assert.equal((await context.request(
    "PATCH",
    "/admin/users/approve-target/approve",
    "admin-1",
    {},
  )).statusCode, 409);
  assert.equal((await context.request(
    "PATCH",
    "/admin/donations/donation-approved/status",
    "admin-1",
    { status: "APPROVED" },
  )).statusCode, 409);
  assert.equal((await context.request(
    "POST",
    "/centre/pickup-tasks/task-1/confirm-receipt",
    "centre-manager-1",
    {},
  )).statusCode, 409);
  assert.equal(context.emails.length, 0);
});

test("email failures do not change successful account approval responses", async () => {
  const context = makeNotificationHandler({ failEmail: true });

  const response = await context.request(
    "PATCH",
    "/admin/users/approve-target/approve",
    "admin-1",
    {},
  );

  assert.equal(response.statusCode, 200);
  assert.equal(context.users["approve-target"].accountStatus, "ACTIVE");
  assert.equal(context.logs.length, 1);
  assert.equal(context.logs[0].includes("donor@example.org"), false);
  assert.equal(context.logs[0].includes("approved@example.org"), false);
});

test("SES failures do not change successful donation approval responses", async () => {
  const context = makeNotificationHandler({ failEmail: true });

  const response = await context.request(
    "PATCH",
    "/admin/donations/donation-approved/status",
    "admin-1",
    { status: "APPROVED" },
  );

  assert.equal(response.statusCode, 200);
  assert.equal(context.donations["donation-approved"].status, "PICKUP_ASSIGNED");
  assert.equal(context.logs.length, 1);
});

test("SES failures do not change successful pickup-task receipt responses", async () => {
  const context = makeNotificationHandler({ failEmail: true });

  const response = await context.request(
    "POST",
    "/centre/pickup-tasks/task-1/confirm-receipt",
    "centre-manager-1",
    {},
  );

  assert.equal(response.statusCode, 200);
  assert.equal(context.task.status, "COMPLETED");
  assert.equal(context.donations["donation-received"].status, "RECEIVED");
  assert.equal(context.logs.length, 2);
});
