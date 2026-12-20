"use strict";

const { ValidationError } = require("../../database/errors");
const { ForbiddenError, HttpError } = require("../../utils/errors");
const { actorFrom } = require("../../auth/authenticate");
const { encodeCursor, readPage } = require("../../utils/http");
const { donationReceiptConfirmedEmail } = require("../../services/email");
const { pageResult } = require("../donations");

async function getActiveCentre(database, identity) {
  const centreId = identity.user.centreId;
  if (!centreId) throw new ForbiddenError("This account is not assigned to a collection centre");
  const centre = await database.centres.getCentre(centreId);
  if (!centre || centre.status !== "ACTIVE") {
    throw new ForbiddenError("The assigned collection centre is not active");
  }
  if (centre.managerUserId && centre.managerUserId !== identity.user.userId) {
    throw new ForbiddenError("This account is not the manager assigned to this collection centre");
  }
  return centre;
}

function idSet(value) {
  if (value instanceof Set) return value;
  return new Set(Array.isArray(value) ? value : []);
}

function createInventoryRoutes({ database, emailService }) {
  async function notifyReceiptConfirmed({ donation, task }) {
    if (!donation) return;
    if (donation.donorUserId) {
      await emailService.notifySafely("centre_receipt_confirmed_donor", async () => {
        const donor = await database.users.getUser(donation.donorUserId);
        return [donationReceiptConfirmedEmail(donor, donation, "DONOR")];
      });
    }
    if (task && task.volunteerUserId) {
      await emailService.notifySafely("centre_receipt_confirmed_volunteer", async () => {
        const volunteer = await database.users.getUser(task.volunteerUserId);
        return [donationReceiptConfirmedEmail(volunteer, donation, "VOLUNTEER")];
      });
    }
  }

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
      method: "GET",
      pattern: "/centre/pickup-tasks",
      roles: ["CENTRE"],
      run: async ({ event, identity }) => {
        const centre = await getActiveCentre(database, identity);
        const query = event.queryStringParameters || {};
        const status = query.status || "AWAITING_CENTRE_CONFIRMATION";
        if (!["AWAITING_CENTRE_CONFIRMATION", "COMPLETED"].includes(status)) {
          throw new ValidationError("status must be AWAITING_CENTRE_CONFIRMATION or COMPLETED");
        }
        const page = await database.tasks.listByCentreStatus({
          centreId: centre.centreId,
          status,
          taskType: "DONATION_PICKUP",
          ...readPage(event),
        });
        const items = await Promise.all(page.items.map(async (task) => {
          const [donation, volunteer] = await Promise.all([
            database.donations.getDonation(task.relatedRecordId),
            task.volunteerUserId
              ? database.users.getUser(task.volunteerUserId)
              : Promise.resolve(null),
          ]);
          return {
            task,
            donation: donation && {
              donationId: donation.donationId,
              itemCategory: donation.itemCategory,
              quantity: donation.quantity,
              condition: donation.condition,
              description: donation.description,
              pickupAddress: donation.pickupAddress,
              preferredCentreId: donation.preferredCentreId,
              status: donation.status,
              createdAt: donation.createdAt,
              actualReceivedQty: donation.actualReceivedQty,
              photoCount: Array.isArray(donation.photoUrls) ? donation.photoUrls.length : 0,
            },
            volunteer: volunteer && {
              userId: volunteer.userId,
              fullName: volunteer.fullName,
              phone: volunteer.phone,
            },
          };
        }));
        return { data: pageResult({ ...page, items }) };
      },
    },
    {
      method: "GET",
      pattern: "/centre/notifications",
      roles: ["CENTRE"],
      run: async ({ event, identity }) => {
        const centre = await getActiveCentre(database, identity);
        const readIds = idSet(centre.notificationReadIds);
        const dismissedIds = idSet(centre.notificationDismissedIds);
        const page = readPage(event);
        const limit = page.limit || 20;
        const items = [];
        let nextKey = page.nextKey;
        // Dismissed entries are skipped, so keep reading (a few pages at most) to fill the page.
        for (let pagesRead = 0; pagesRead < 5 && items.length < limit; pagesRead += 1) {
          const result = await database.activityLogs.listByTarget({
            targetKey: `CENTRE_NOTIFICATION#${centre.centreId}`,
            limit,
            nextKey,
          });
          for (const item of result.items) {
            if (!dismissedIds.has(item.logId)) items.push({ ...item, read: readIds.has(item.logId) });
          }
          nextKey = result.nextKey;
          if (!nextKey) break;
        }
        return { data: pageResult({ items, nextKey }) };
      },
    },
    {
      method: "POST",
      pattern: "/centre/notifications/read",
      roles: ["CENTRE"],
      run: async ({ body, identity }) => {
        const centre = await getActiveCentre(database, identity);
        return {
          data: await database.centres.updateNotificationState({
            centreId: centre.centreId,
            logIds: body.logIds,
            state: "READ",
          }),
          message: "Notifications marked as read",
        };
      },
    },
    {
      method: "POST",
      pattern: "/centre/notifications/dismiss",
      roles: ["CENTRE"],
      run: async ({ body, identity }) => {
        const centre = await getActiveCentre(database, identity);
        return {
          data: await database.centres.updateNotificationState({
            centreId: centre.centreId,
            logIds: body.logIds,
            state: "DISMISSED",
          }),
          message: "Notifications dismissed",
        };
      },
    },
    {
      method: "POST",
      pattern: "/centre/pickup-tasks/:taskId/confirm-receipt",
      roles: ["CENTRE"],
      run: async ({ body, params, identity }) => {
        const centre = await getActiveCentre(database, identity);
        const result = await database.tasks.confirmDonationReceipt({
          taskId: params.taskId,
          centreId: centre.centreId,
          actualReceivedQty: body.actualReceivedQty,
          actor: actorFrom(identity),
        });
        await notifyReceiptConfirmed(result);
        return {
          data: result,
          message: "Donation receipt confirmed",
        };
      },
    },
    {
      method: "POST",
      pattern: "/centre/pickup-tasks/:taskId/report-discrepancy",
      roles: ["CENTRE"],
      run: async ({ body, params, identity }) => {
        const centre = await getActiveCentre(database, identity);
        return {
          data: await database.tasks.reportDonationDiscrepancy({
            taskId: params.taskId,
            centreId: centre.centreId,
            actualReceivedQty: body.actualReceivedQty,
            description: body.description,
            actor: actorFrom(identity),
          }),
          message: "Discrepancy recorded for administrator review",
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
        const pickupTask = donation.pickupTaskId
          ? await database.tasks.getTask(donation.pickupTaskId)
          : await database.tasks.findDonationPickupTask({
            centreId: centre.centreId,
            donationId: donation.donationId,
            statuses: ["PICKED_UP", "AWAITING_CENTRE_CONFIRMATION"],
          });
        if (
          pickupTask
          && (pickupTask.taskType !== "DONATION_PICKUP"
            || pickupTask.relatedRecordId !== donation.donationId
            || pickupTask.centreId !== centre.centreId)
        ) {
          throw new HttpError(409, "The donation pickup task does not belong to this centre");
        }
        if (pickupTask?.status === "PICKED_UP") {
          throw new HttpError(409, "The volunteer must mark the donation delivered before receipt confirmation");
        }
        if (pickupTask?.status === "AWAITING_CENTRE_CONFIRMATION") {
          const result = await database.tasks.confirmDonationReceipt({
            taskId: pickupTask.taskId,
            centreId: centre.centreId,
            actualReceivedQty: body.actualReceivedQty,
            actor: actorFrom(identity),
          });
          await notifyReceiptConfirmed(result);
          return {
            data: result,
            message: "Donation receipt confirmed",
          };
        }
        const receivedDonation = await database.donations.confirmReceived({
          donationId: donation.donationId,
          actualReceivedQty: body.actualReceivedQty,
          actor: actorFrom(identity),
        });
        await notifyReceiptConfirmed({ donation: receivedDonation });
        return {
          data: receivedDonation,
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
