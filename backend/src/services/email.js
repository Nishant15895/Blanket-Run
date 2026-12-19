"use strict";

const { SendEmailCommand } = require("@aws-sdk/client-ses");

const EMAIL_ADDRESS_PATTERN = /^[A-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Z0-9](?:[A-Z0-9-]{0,61}[A-Z0-9])?(?:\.[A-Z0-9](?:[A-Z0-9-]{0,61}[A-Z0-9])?)+$/i;

function isEmailAddress(value) {
  return typeof value === "string"
    && value.length <= 254
    && EMAIL_ADDRESS_PATTERN.test(value);
}

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function userName(user) {
  return user && (user.fullName || user.name) || "there";
}

function registrationApprovedEmail(user) {
  const name = userName(user);
  return {
    to: user && user.email,
    subject: "Your Blanket Run account is approved",
    text: `Hello ${name},\n\nYour Blanket Run account has been approved. You can now sign in.`,
    html: `<p>Hello ${escapeHtml(name)},</p><p>Your Blanket Run account has been approved. You can now sign in.</p>`,
  };
}

function registrationRejectedEmail(user) {
  const name = userName(user);
  const reason = user && typeof user.rejectionReason === "string"
    ? user.rejectionReason.trim()
    : "";
  const reasonText = reason ? `\n\nReason: ${reason}` : "";
  const reasonHtml = reason ? `<p>Reason: ${escapeHtml(reason)}</p>` : "";
  return {
    to: user && user.email,
    subject: "Your Blanket Run registration was not approved",
    text: `Hello ${name},\n\nYour Blanket Run registration was not approved.${reasonText}`,
    html: `<p>Hello ${escapeHtml(name)},</p><p>Your Blanket Run registration was not approved.</p>${reasonHtml}`,
  };
}

function donationApprovedEmail(user, donation) {
  const name = userName(user);
  const category = donation && donation.itemCategory || "donation";
  const quantity = donation && donation.quantity;
  const details = quantity === undefined ? category : `${quantity} ${category}`;
  const idLine = donation && donation.donationId ? `\nDonation ID: ${donation.donationId}` : "";
  const idHtml = donation && donation.donationId
    ? `<p>Donation ID: ${escapeHtml(donation.donationId)}</p>`
    : "";
  return {
    to: user && user.email,
    subject: "Your Blanket Run donation was approved",
    text: `Hello ${name},\n\nYour ${details} donation has been approved. Pickup arrangements will follow.${idLine}`,
    html: `<p>Hello ${escapeHtml(name)},</p><p>Your ${escapeHtml(details)} donation has been approved. Pickup arrangements will follow.</p>${idHtml}`,
  };
}

function donationRejectedEmail(user, donation) {
  const name = userName(user);
  const reason = donation && typeof donation.rejectionReason === "string"
    ? donation.rejectionReason.trim()
    : "";
  const reasonText = reason ? `\n\nReason: ${reason}` : "";
  const reasonHtml = reason ? `<p>Reason: ${escapeHtml(reason)}</p>` : "";
  return {
    to: user && user.email,
    subject: "Your Blanket Run donation was not approved",
    text: `Hello ${name},\n\nYour donation was not approved.${reasonText}`,
    html: `<p>Hello ${escapeHtml(name)},</p><p>Your donation was not approved.</p>${reasonHtml}`,
  };
}

function donationReceiptConfirmedEmail(user, donation, recipientRole) {
  const name = userName(user);
  const donationId = donation && donation.donationId;
  const item = donation && donation.itemCategory || "donation";
  const summary = recipientRole === "VOLUNTEER"
    ? `The ${item} donation you delivered has been confirmed as received by the centre.`
    : `Your ${item} donation has been confirmed as received by the centre.`;
  const idLine = donationId ? `\nDonation ID: ${donationId}` : "";
  const idHtml = donationId ? `<p>Donation ID: ${escapeHtml(donationId)}</p>` : "";
  return {
    to: user && user.email,
    subject: "Donation receipt confirmed",
    text: `Hello ${name},\n\n${summary}${idLine}`,
    html: `<p>Hello ${escapeHtml(name)},</p><p>${escapeHtml(summary)}</p>${idHtml}`,
  };
}

function logSafeError(logger, event, error) {
  if (!logger || typeof logger.error !== "function") return;
  const errorName = error && typeof error.name === "string" ? error.name.slice(0, 60) : "Error";
  try {
    logger.error(JSON.stringify({ event, errorName }));
  } catch {
    // Logging failures must not affect a successful business operation.
  }
}

function createEmailService({ client, environment = process.env, logger = console } = {}) {
  async function sendEmail({ to, subject, text, html } = {}) {
    try {
      const source = environment.SES_FROM_EMAIL;
      if (!isEmailAddress(source)) throw new Error("SES sender address is not configured");
      if (!isEmailAddress(to)) throw new Error("Recipient email address is invalid");
      if (typeof subject !== "string" || !subject.trim() || /[\r\n]/.test(subject)) {
        throw new Error("Email subject is invalid");
      }
      if ((!text || typeof text !== "string") && (!html || typeof html !== "string")) {
        throw new Error("Email content is required");
      }
      if (!client || typeof client.send !== "function") {
        throw new Error("SES client is not configured");
      }

      const body = {};
      if (typeof text === "string" && text) {
        body.Text = { Data: text, Charset: "UTF-8" };
      }
      if (typeof html === "string" && html) {
        body.Html = { Data: html, Charset: "UTF-8" };
      }
      await client.send(new SendEmailCommand({
        Source: source,
        Destination: { ToAddresses: [to] },
        Message: {
          Subject: { Data: subject, Charset: "UTF-8" },
          Body: body,
        },
      }));
      return true;
    } catch (error) {
      logSafeError(logger, "ses_email_send_failed", error);
      return false;
    }
  }

  async function notifySafely(event, resolveMessages) {
    try {
      const messages = await resolveMessages();
      if (!Array.isArray(messages)) throw new TypeError("Email notification resolver must return an array");
      for (const message of messages) {
        if (!message || !message.to) continue;
        try {
          await sendEmail(message);
        } catch (error) {
          logSafeError(logger, `${event}_notification_failed`, error);
        }
      }
    } catch (error) {
      logSafeError(logger, `${event}_notification_failed`, error);
    }
  }

  return { sendEmail, notifySafely };
}

module.exports = {
  createEmailService,
  donationApprovedEmail,
  donationReceiptConfirmedEmail,
  donationRejectedEmail,
  isEmailAddress,
  registrationApprovedEmail,
  registrationRejectedEmail,
};
