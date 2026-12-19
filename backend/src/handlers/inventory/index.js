"use strict";

const { ForbiddenError, HttpError } = require("../../utils/errors");
const { actorFrom } = require("../../auth/authenticate");
const { encodeCursor, readPage } = require("../../utils/http");
const { pageResult } = require("../donations");

async function getActiveCentre(database, identity) {
  const centreId = identity.user.centreId;
  if (!centreId) throw new ForbiddenError("This account is not assigned to a collection centre");
  const centre = await database.centres.getCentre(centreId);
  if (!centre || centre.status !== "ACTIVE") {
    throw new ForbiddenError("The assigned collection centre is not active");
  }
  return centre;
}

function createInventoryRoutes({ database }) {
  return [
    {
      method: "GET",
      pattern: "/centre/profile",
      roles: ["CENTRE"],
      run: async ({ identity }) => ({
        data: await database.centres.getCentreProfile({
          centreId: identity.user.centreId,
          managerUserId: identity.user.userId,
        }),
      }),
    },
    {
      method: "POST",
      pattern: "/centre/profile",
      roles: ["CENTRE"],
      run: async ({ body, identity }) => ({
        data: await database.centres.createCentreProfile(
          body,
          identity.user.userId,
          actorFrom(identity),
        ),
        message: "Centre profile submitted for admin review",
        statusCode: 201,
      }),
    },
    {
      method: "GET",
      pattern: "/centre/donations",
      roles: ["CENTRE"],
      run: async ({ event, identity }) => {
        const centre = await getActiveCentre(database, identity);
        const status = (event.queryStringParameters || {}).status || "PICKUP_ASSIGNED";
        return {
          data: pageResult(await database.donations.listByCentreStatus({
            preferredCentreId: centre.centreId,
            status,
            ...readPage(event),
          })),
        };
      },
    },
    {
      method: "POST",
      pattern: "/centre/donations/:donationId/pickup-task",
      roles: ["CENTRE"],
      run: async ({ body, params, identity }) => {
        const centre = await getActiveCentre(database, identity);
        return {
          data: await database.donations.assignPickupTask({
            donationId: params.donationId,
            centreId: centre.centreId,
            taskInput: { locations: body.locations },
            actor: actorFrom(identity),
          }),
          message: "Pickup task assigned",
          statusCode: 201,
        };
      },
    },
    {
      method: "POST",
      pattern: "/centre/donations/:donationId/receive",
      roles: ["CENTRE"],
      run: async ({ body, params, identity }) => {
        const centre = await getActiveCentre(database, identity);
        const donation = await database.donations.getDonation(params.donationId);
        if (!donation || donation.preferredCentreId !== centre.centreId) {
          throw new HttpError(404, "Donation not found");
        }
        return {
          data: await database.donations.confirmReceived({
            donationId: donation.donationId,
            actualReceivedQty: body.actualReceivedQty,
            actor: actorFrom(identity),
          }),
          message: "Donation receipt confirmed",
        };
      },
    },
    {
      method: "GET",
      pattern: "/centre/inventory",
      roles: ["CENTRE"],
      run: async ({ event, identity }) => {
        const centre = await getActiveCentre(database, identity);
        return {
          data: pageResult(await database.inventory.listByCentre({
            centreId: centre.centreId,
            ...readPage(event),
          })),
        };
      },
    },
    {
      method: "POST",
      pattern: "/centre/inventory",
      roles: ["CENTRE"],
      run: async ({ body, identity }) => {
        const centre = await getActiveCentre(database, identity);
        return {
          data: await database.inventory.createInventoryItem({
            centreId: centre.centreId,
            itemCategory: body.itemCategory,
            availableQty: body.availableQty === undefined ? 0 : body.availableQty,
            actor: actorFrom(identity),
          }),
          message: "Inventory item created",
          statusCode: 201,
        };
      },
    },
    {
      method: "PATCH",
      pattern: "/centre/inventory/:itemCategory",
      roles: ["CENTRE"],
      run: async ({ body, params, identity }) => {
        const centre = await getActiveCentre(database, identity);
        return {
          data: await database.inventory.adjustAvailableQuantity({
            centreId: centre.centreId,
            itemCategory: params.itemCategory,
            delta: body.delta,
            actor: actorFrom(identity),
          }),
          message: "Inventory updated",
        };
      },
    },
    {
      method: "GET",
      pattern: "/centre/requests",
      roles: ["CENTRE"],
      run: async ({ event, identity }) => {
        const centre = await getActiveCentre(database, identity);
        const status = (event.queryStringParameters || {}).status || "SUBMITTED";
        const page = readPage(event);
        const requestPage = ["SUBMITTED", "UNDER_REVIEW"].includes(status)
          ? await database.requests.listByStatus({ status, ...page })
          : await database.requests.listByCentreStatus({
            assignedCentreId: centre.centreId,
            status,
            ...page,
          });
        const visibleItems = requestPage.items.filter((request) => (
          !request.assignedCentreId || request.assignedCentreId === centre.centreId
        ));
        return {
          data: {
            items: visibleItems,
            nextCursor: encodeCursor(requestPage.nextKey),
          },
        };
      },
    },
    {
      method: "POST",
      pattern: "/centre/requests/:requestId/approve",
      roles: ["CENTRE"],
      run: async ({ body, params, identity }) => {
        const centre = await getActiveCentre(database, identity);
        const request = await database.requests.getRequest(params.requestId);
        if (!request) throw new HttpError(404, "Shelter request not found");
        return {
          data: await database.requests.approveAndReserve({
            requestId: request.requestId,
            centreId: centre.centreId,
            quantityToApprove: body.quantityToApprove,
            expectedStatus: request.status,
            expectedApprovedQty: request.approvedQty,
            deliveryTask: { locations: body.locations },
            actor: actorFrom(identity),
          }),
          message: "Request approved and inventory reserved",
        };
      },
    },
    {
      method: "POST",
      pattern: "/centre/delivery-tasks/:taskId/cancel",
      roles: ["CENTRE"],
      run: async ({ params, identity }) => {
        const centre = await getActiveCentre(database, identity);
        const task = await database.tasks.getTask(params.taskId);
        if (!task || task.centreId !== centre.centreId) {
          throw new HttpError(404, "Delivery task not found");
        }
        return {
          data: await database.requests.cancelDeliveryAllocation({
            taskId: task.taskId,
            actor: actorFrom(identity),
          }),
          message: "Unstarted delivery allocation cancelled",
        };
      },
    },
    {
      method: "POST",
      pattern: "/centre/pickup-tasks/:taskId/cancel",
      roles: ["CENTRE"],
      run: async ({ params, identity }) => {
        const centre = await getActiveCentre(database, identity);
        const task = await database.tasks.getTask(params.taskId);
        if (!task || task.centreId !== centre.centreId) {
          throw new HttpError(404, "Pickup task not found");
        }
        return {
          data: await database.tasks.cancelDonationPickup({
            taskId: task.taskId,
            actor: actorFrom(identity),
          }),
          message: "Pickup task cancelled and donation returned to approved status",
        };
      },
    },
  ];
}

module.exports = { createInventoryRoutes, getActiveCentre };
