"use strict";

const { getActiveCentre } = require("../inventory");
const { HttpError } = require("../../utils/errors");

const CENTRE_VISIBLE_STATUSES = new Set(["APPROVED", "PICKUP_ASSIGNED", "PICKED_UP", "RECEIVED"]);

function createDonationPhotoRoutes({ database, uploads }) {
  return [{
    method: "GET",
    pattern: "/donations/:donationId/photos",
    roles: ["DONOR", "ADMIN", "CENTRE"],
    run: async ({ identity, params }) => {
      const user = identity.user;
      const centre = user.approvedRole === "CENTRE" ? await getActiveCentre(database, identity) : null;
      const donation = await database.donations.getDonation(params.donationId);
      const allowed = donation && (
        user.approvedRole === "ADMIN"
        || (user.approvedRole === "DONOR" && donation.donorUserId === user.userId)
        || (centre && donation.preferredCentreId === centre.centreId
          && CENTRE_VISIBLE_STATUSES.has(donation.status))
      );
      // Do not disclose whether another user's donation exists.
      if (!allowed) throw new HttpError(404, "Donation not found");
      return {
        data: await uploads.createDonationPhotoLinks(donation),
        headers: { "cache-control": "private, no-store" },
      };
    },
  }];
}

module.exports = { createDonationPhotoRoutes };
