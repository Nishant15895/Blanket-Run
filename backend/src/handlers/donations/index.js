"use strict";

const { ValidationError } = require("../../database/errors");
const { actorFrom } = require("../../auth/authenticate");
const { encodeCursor, readPage } = require("../../utils/http");

function pageResult(page) {
  return { items: page.items, nextCursor: encodeCursor(page.nextKey) };
}

function createDonationRoutes({ database, uploads }) {
  return [
    {
      method: "POST",
      pattern: "/donations",
      roles: ["DONOR"],
      run: async ({ body, identity }) => {
        const userId = identity.user.userId;
        const photoUrls = body.photoUrls || [];
        if (!Array.isArray(photoUrls) || photoUrls.some((key) => (
          typeof key !== "string" || !key.startsWith(`donations/${userId}/`)
        ))) {
          throw new ValidationError("photoUrls may only contain uploads created for this donor");
        }
        const donation = await database.donations.createDonation({
          ...body,
          itemCategory: body.itemCategory || body.category,
          pickupAddress: body.pickupAddress || body.address,
          donorUserId: userId,
        }, actorFrom(identity));
        return { data: donation, message: "Donation submitted for review", statusCode: 201 };
      },
    },
    {
      method: "GET",
      pattern: "/donations",
      roles: ["DONOR"],
      run: async ({ event, identity }) => ({
        data: pageResult(await database.donations.listByDonor({
          donorUserId: identity.user.userId,
          ...readPage(event),
        })),
      }),
    },
    {
      method: "GET",
      pattern: "/donations/:donationId",
      roles: ["DONOR"],
      run: async ({ params, identity }) => {
        const donation = await database.donations.getDonation(params.donationId);
        if (!donation || donation.donorUserId !== identity.user.userId) {
          const error = new Error("Donation not found");
          error.name = "NotFoundError";
          error.statusCode = 404;
          throw error;
        }
        return { data: donation };
      },
    },
    {
      method: "PATCH",
      pattern: "/donations/:donationId/cancel",
      roles: ["DONOR"],
      run: async ({ params, identity }) => {
        const donation = await database.donations.getDonation(params.donationId);
        if (!donation || donation.donorUserId !== identity.user.userId) {
          const error = new Error("Donation not found");
          error.name = "NotFoundError";
          error.statusCode = 404;
          throw error;
        }
        const updated = await database.donations.updateStatus({
          donationId: donation.donationId,
          expectedStatus: donation.status,
          status: "CANCELLED",
          actor: actorFrom(identity),
        });
        return { data: updated, message: "Donation cancelled" };
      },
    },
    {
      method: "POST",
      pattern: "/donations/uploads",
      roles: ["DONOR"],
      run: async ({ body, identity }) => ({
        data: await uploads.createDonationUpload({
          userId: identity.user.userId,
          contentType: body.contentType,
          sizeBytes: body.sizeBytes,
        }),
        message: "Secure upload URL created",
        statusCode: 201,
      }),
    },
  ];
}

module.exports = { createDonationRoutes, pageResult };
