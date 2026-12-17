"use strict";

const { actorFrom } = require("../../auth/authenticate");
const { HttpError } = require("../../utils/errors");
const { pageResult } = require("../donations");
const { readPage } = require("../../utils/http");

function createRequestRoutes({ database }) {
  return [
    {
      method: "POST",
      pattern: "/requests",
      roles: ["CENTRE"],
      run: async ({ body, identity }) => {
        if (!identity.user.organisationName) {
          throw new HttpError(400, "An organisation name is required to submit shelter requests");
        }
        return {
          data: await database.requests.createRequest({
            ...body,
            itemCategory: body.itemCategory || body.category,
            requestedQty: body.requestedQty === undefined ? body.quantity : body.requestedQty,
            deliveryAddress: body.deliveryAddress || body.address,
            shelterUserId: identity.user.userId,
            shelterName: identity.user.organisationName,
          }, actorFrom(identity)),
          message: "Shelter request submitted",
          statusCode: 201,
        };
      },
    },
    {
      method: "GET",
      pattern: "/requests",
      roles: ["CENTRE"],
      run: async ({ event, identity }) => ({
        data: pageResult(await database.requests.listByShelter({
          shelterUserId: identity.user.userId,
          ...readPage(event),
        })),
      }),
    },
    {
      method: "GET",
      pattern: "/requests/:requestId",
      roles: ["CENTRE"],
      run: async ({ params, identity }) => {
        const request = await database.requests.getRequest(params.requestId);
        if (!request || request.shelterUserId !== identity.user.userId) {
          throw new HttpError(404, "Shelter request not found");
        }
        return { data: request };
      },
    },
    {
      method: "PATCH",
      pattern: "/requests/:requestId/cancel",
      roles: ["CENTRE"],
      run: async ({ params, identity }) => {
        const request = await database.requests.getRequest(params.requestId);
        if (!request || request.shelterUserId !== identity.user.userId) {
          throw new HttpError(404, "Shelter request not found");
        }
        return {
          data: await database.requests.updateStatus({
            requestId: request.requestId,
            expectedStatus: request.status,
            status: "CANCELLED",
            actor: actorFrom(identity),
          }),
          message: "Shelter request cancelled",
        };
      },
    },
  ];
}

module.exports = { createRequestRoutes };
