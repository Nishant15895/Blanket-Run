"use strict";

const { ValidationError } = require("../../database/errors");
const { actorFrom } = require("../../auth/authenticate");
const { encodeCursor, readPage } = require("../../utils/http");
const { pageResult } = require("../donations");

function createVolunteerRoutes({ database }) {
  // Volunteers see only what they need to do the job: the goods, where to collect them and
  // where to drop them off. Internal record ids and donor/centre account data are not sent.
  async function toVolunteerViews(tasks) {
    const centres = new Map();
    const centreFor = (centreId) => {
      if (!centreId) return Promise.resolve(null);
      if (!centres.has(centreId)) centres.set(centreId, database.centres.getCentre(centreId));
      return centres.get(centreId);
    };
    return Promise.all(tasks.map(async (task) => {
      const locations = task.locations && typeof task.locations === "object" ? task.locations : {};
      const centre = await centreFor(task.centreId);
      const goods = { quantity: task.quantity };
      let pickupAddress = locations.pickup;
      let dropoffAddress = locations.dropoff;
      let pickupName;
      let dropoffName;

      if (task.taskType === "DONATION_PICKUP") {
        const donation = task.relatedRecordId ? await database.donations.getDonation(task.relatedRecordId) : null;
        if (donation) {
          goods.itemCategory = donation.itemCategory;
          goods.quantity = donation.quantity;
          if (donation.condition) goods.condition = donation.condition;
          if (donation.description) goods.description = donation.description;
          pickupAddress = pickupAddress || donation.pickupAddress;
        }
        if (centre && centre.address) dropoffAddress = centre.address;
        dropoffName = centre ? centre.name : undefined;
      } else if (task.taskType === "DONATION_DELIVERY") {
        const request = task.relatedRecordId ? await database.requests.getRequest(task.relatedRecordId) : null;
        if (request) {
          goods.itemCategory = request.itemCategory;
          dropoffAddress = dropoffAddress || request.deliveryAddress;
          dropoffName = request.shelterName;
        }
        if (centre && centre.address) pickupAddress = pickupAddress || centre.address;
        pickupName = centre ? centre.name : undefined;
      }

      const view = {
        taskId: task.taskId,
        taskType: task.taskType,
        status: task.status,
        quantity: goods.quantity,
        goods,
        pickupAddress: pickupAddress || null,
        dropoffAddress: dropoffAddress || null,
        createdAt: task.createdAt,
        updatedAt: task.updatedAt,
      };
      if (pickupName) view.pickupName = pickupName;
      if (dropoffName) view.dropoffName = dropoffName;
      for (const field of ["claimedAt", "pickedUpAt", "deliveredAt", "receivedAt"]) {
        if (task[field]) view[field] = task[field];
      }
      return view;
    }));
  }

  async function listForStatuses(identity, event, statuses) {
    const page = readPage(event);
    const cursor = page.nextKey || {};
    const items = [];
    const nextKeys = {};
    for (const status of statuses) {
      const result = await database.tasks.listByVolunteer({
        volunteerUserId: identity.user.userId,
        status,
        limit: page.limit,
        nextKey: cursor[status],
      });
      items.push(...result.items);
      if (result.nextKey) nextKeys[status] = result.nextKey;
    }
    items.sort((left, right) => right.createdAt.localeCompare(left.createdAt));
    return { items, nextCursor: Object.keys(nextKeys).length ? encodeCursor(nextKeys) : null };
  }

  return [
    {
      method: "GET",
      pattern: "/volunteer/tasks/available",
      roles: ["VOLUNTEER"],
      run: async ({ event }) => {
        const page = await database.tasks.listDetailedByStatus({
          status: "OPEN",
          ...readPage(event),
        });
        return { data: pageResult({ ...page, items: await toVolunteerViews(page.items) }) };
      },
    },
    {
      method: "GET",
      pattern: "/volunteer/tasks/assigned",
      roles: ["VOLUNTEER"],
      run: async ({ event, identity }) => {
        const page = await listForStatuses(identity, event, [
          "CLAIMED",
          "IN_PROGRESS",
          "PICKED_UP",
          "AWAITING_CENTRE_CONFIRMATION",
        ]);
        return { data: { ...page, items: await toVolunteerViews(page.items) } };
      },
    },
    {
      method: "GET",
      pattern: "/volunteer/tasks/history",
      roles: ["VOLUNTEER"],
      run: async ({ event, identity }) => {
        const page = await listForStatuses(identity, event, ["COMPLETED"]);
        return { data: { ...page, items: await toVolunteerViews(page.items) } };
      },
    },
    {
      method: "POST",
      pattern: "/volunteer/tasks/:taskId/claim",
      roles: ["VOLUNTEER"],
      run: async ({ params, identity }) => ({
        data: await database.tasks.claimTask({
          taskId: params.taskId,
          actor: actorFrom(identity),
        }),
        message: "Task claimed",
      }),
    },
    {
      method: "PATCH",
      pattern: "/volunteer/tasks/:taskId/status",
      roles: ["VOLUNTEER"],
      run: async ({ body, params, identity }) => {
        const actor = actorFrom(identity);
        const task = await database.tasks.getTask(params.taskId);
        if (!task || task.volunteerUserId !== identity.user.userId) {
          const error = new Error("Task not found");
          error.name = "NotFoundError";
          error.statusCode = 404;
          throw error;
        }
        if (body.status === "IN_PROGRESS") {
          if (task.taskType === "DONATION_DELIVERY") {
            return {
              data: await database.requests.startDeliveryTask({ taskId: task.taskId, actor }),
              message: "Delivery started",
            };
          }
          throw new ValidationError("Donation pickup tasks require explicit pickup confirmation");
        }
        if (body.status === "PICKED_UP") {
          if (task.taskType !== "DONATION_PICKUP") {
            throw new ValidationError("Only donation pickup tasks can be confirmed as picked up");
          }
          return {
            data: await database.tasks.confirmDonationPickup({
              taskId: task.taskId,
              actor,
            }),
            message: "Donation pickup confirmed",
          };
        }
        if (body.status === "AWAITING_CENTRE_CONFIRMATION") {
          if (task.taskType !== "DONATION_PICKUP") {
            throw new ValidationError("Only donation pickup tasks can be marked delivered to a centre");
          }
          return {
            data: await database.tasks.markDonationDelivered({
              taskId: task.taskId,
              actor,
            }),
            message: "Donation delivered; awaiting centre confirmation",
          };
        }
        if (body.status === "COMPLETED") {
          if (task.taskType === "DONATION_PICKUP") {
            throw new ValidationError("Only the assigned centre can confirm receipt of a donation pickup");
          }
          if (task.taskType === "DONATION_DELIVERY") {
            return {
              data: await database.requests.completeDeliveryTask({ taskId: task.taskId, actor }),
              message: "Delivery completed",
            };
          }
        }
        if (body.status === "CANCELLED") {
          if (task.taskType === "DONATION_DELIVERY") {
            return {
              data: await database.requests.cancelDeliveryAllocation({ taskId: task.taskId, actor }),
              message: "Delivery allocation cancelled",
            };
          }
          return {
            data: await database.tasks.cancelDonationPickup({ taskId: task.taskId, actor }),
            message: "Pickup task cancelled and donation returned to approved status",
          };
        }
        throw new ValidationError(
          "status must be PICKED_UP, AWAITING_CENTRE_CONFIRMATION, IN_PROGRESS, COMPLETED, or CANCELLED"
        );
      },
    },
  ];
}

module.exports = { createVolunteerRoutes };
