"use strict";

const { ValidationError } = require("../../database/errors");
const { actorFrom } = require("../../auth/authenticate");
const { encodeCursor, readPage } = require("../../utils/http");
const { pageResult } = require("../donations");

function createVolunteerRoutes({ database }) {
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
      run: async ({ event }) => ({
        data: pageResult(await database.tasks.listByStatus({
          status: "OPEN",
          ...readPage(event),
        })),
      }),
    },
    {
      method: "GET",
      pattern: "/volunteer/tasks/assigned",
      roles: ["VOLUNTEER"],
      run: async ({ event, identity }) => ({
        data: await listForStatuses(identity, event, ["CLAIMED", "IN_PROGRESS"]),
      }),
    },
    {
      method: "GET",
      pattern: "/volunteer/tasks/history",
      roles: ["VOLUNTEER"],
      run: async ({ event, identity }) => ({
        data: await listForStatuses(identity, event, ["COMPLETED"]),
      }),
    },
    {
      method: "POST",
      pattern: "/volunteer/tasks/:taskId/claim",
      roles: ["VOLUNTEER"],
      run: async ({ params, identity }) => ({
        data: await database.tasks.claimTask({
          taskId: params.taskId,
          volunteerUserId: identity.user.userId,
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
          return {
            data: await database.tasks.updateStatus({
              taskId: task.taskId,
              expectedStatus: task.status,
              status: "IN_PROGRESS",
              actor,
            }),
            message: "Task started",
          };
        }
        if (body.status === "COMPLETED") {
          if (task.taskType === "DONATION_PICKUP") {
            return {
              data: await database.tasks.completeDonationPickup({ taskId: task.taskId, actor }),
              message: "Pickup completed",
            };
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
        throw new ValidationError("status must be IN_PROGRESS, COMPLETED, or CANCELLED");
      },
    },
  ];
}

module.exports = { createVolunteerRoutes };
