"use strict";

const { actorFrom } = require("../../auth/authenticate");
const { ValidationError } = require("../../database/errors");
const { getActiveCentre } = require("../inventory");

function createCentreNeedRoutes({ database }) {
  return [
    {
      // A centre publishes what it needs. One item per goods type; each becomes its own request.
      method: "POST",
      pattern: "/centre/needs",
      roles: ["CENTRE"],
      run: async ({ body, identity }) => {
        const centre = await getActiveCentre(database, identity);
        const items = Array.isArray(body.items)
          ? body.items
          : [{ itemCategory: body.itemCategory, requestedQty: body.requestedQty, description: body.description }];
        const needs = await database.centreNeeds.createNeeds({
          centreId: centre.centreId,
          items,
          actor: actorFrom(identity),
        });
        return {
          data: { items: needs.map((need) => ({ ...need, centreName: centre.name })) },
          message: needs.length === 1 ? "Request sent" : `${needs.length} requests sent`,
          statusCode: 201,
        };
      },
    },
    {
      method: "GET",
      pattern: "/centre/needs",
      roles: ["CENTRE"],
      run: async ({ event, identity }) => {
        const centre = await getActiveCentre(database, identity);
        const status = (event.queryStringParameters || {}).status;
        if (status !== undefined && !["OPEN", "CLOSED"].includes(status)) {
          throw new ValidationError("status must be OPEN or CLOSED");
        }
        const needs = await database.centreNeeds.listByCentre({ centreId: centre.centreId, status });
        return { data: { items: needs, nextCursor: null } };
      },
    },
    {
      method: "PATCH",
      pattern: "/centre/needs/:needId/close",
      roles: ["CENTRE"],
      run: async ({ params, identity }) => {
        const centre = await getActiveCentre(database, identity);
        return {
          data: await database.centreNeeds.closeNeed({
            needId: params.needId,
            centreId: centre.centreId,
            actor: actorFrom(identity),
          }),
          message: "Request closed",
        };
      },
    },
    {
      // Only donors browse open centre requests.
      method: "GET",
      pattern: "/needs",
      roles: ["DONOR"],
      run: async () => ({
        data: { items: await database.centreNeeds.listOpen(), nextCursor: null },
      }),
    },
  ];
}

module.exports = { createCentreNeedRoutes };
