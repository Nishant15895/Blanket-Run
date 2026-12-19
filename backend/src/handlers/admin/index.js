"use strict";

const crypto = require("node:crypto");
const { actorFrom } = require("../../auth/authenticate");
const {
  DONATION_STATUSES,
} = require("../../database/donations");
const { TASK_STATUSES } = require("../../database/tasks");
const { REQUEST_STATUSES } = require("../../database/requests");
const { USER_STATUSES } = require("../../database/users");
const {
  donationApprovedEmail,
  donationRejectedEmail,
  registrationApprovedEmail,
  registrationRejectedEmail,
} = require("../../services/email");
const { HttpError } = require("../../utils/errors");
const { encodeCursor, readPage } = require("../../utils/http");

function pageResult(page) {
  return { items: page.items, nextCursor: encodeCursor(page.nextKey) };
}

async function listAcrossStatuses(event, statuses, fetchPage) {
  const { limit, nextKey } = readPage(event);
  const pageSize = limit || 50;
  const perStatusLimit = Math.max(1, Math.floor(pageSize / statuses.length));
  const cursor = nextKey || {};
  const items = [];
  const cursorState = {};
  for (const status of statuses) {
    const page = await fetchPage(status, perStatusLimit, cursor[status]);
    items.push(...page.items);
    if (page.nextKey) cursorState[status] = page.nextKey;
  }
  items.sort((left, right) => String(right.createdAt || "").localeCompare(String(left.createdAt || "")));
  return {
    items,
    nextCursor: Object.keys(cursorState).length ? encodeCursor(cursorState) : null,
  };
}

async function countAll(fetchPage, pageSize = 1000, maximum = 10000) {
  let count = 0;
  let nextKey;
  do {
    const page = await fetchPage(pageSize, nextKey);
    count += page.items.length;
    nextKey = page.nextKey;
  } while (nextKey && count < maximum);
  return { count, truncated: Boolean(nextKey) };
}

async function countStatuses(statuses, fetchPage) {
  const result = {};
  let total = 0;
  let truncated = false;
  for (const status of statuses) {
    const summary = await countAll((limit, nextKey) => fetchPage(status, limit, nextKey));
    result[status] = summary.count;
    total += summary.count;
    truncated = truncated || summary.truncated;
  }
  result.total = total;
  return { counts: result, truncated };
}

function createAdminRoutes({ database, emailService }) {
  return [
    {
      method: "GET",
      pattern: "/admin/dashboard",
      roles: ["ADMIN"],
      run: async ({ event }) => {
        const users = await countStatuses(USER_STATUSES, (status, limit, nextKey) => (
          database.users.listUsers({ status, limit, nextKey })
        ));
        const donations = await countStatuses(DONATION_STATUSES, (status, limit, nextKey) => (
          database.donations.listByStatus({ status, limit, nextKey })
        ));
        const tasks = await countStatuses(TASK_STATUSES, (status, limit, nextKey) => (
          database.tasks.listByStatus({ status, limit, nextKey })
        ));
        const requests = await countStatuses(REQUEST_STATUSES, (status, limit, nextKey) => (
          database.requests.listByStatus({ status, limit, nextKey })
        ));
        const centres = await database.centres.listCentres({
          status: "ACTIVE",
          limit: 1000,
          nextKey: undefined,
        });
        const inventory = await database.inventory.listAcrossCentres({
          limit: 1000,
          nextKey: undefined,
        });
        return {
          data: {
            users: users.counts,
            donations: donations.counts,
            tasks: tasks.counts,
            shelterRequests: requests.counts,
            activeCentresOnFirstPage: centres.items.length,
            inventoryItemsOnFirstPage: inventory.items.length,
            truncated: users.truncated || donations.truncated || tasks.truncated || requests.truncated
              || Boolean(centres.nextKey) || Boolean(inventory.nextKey),
          },
        };
      },
    },
    {
      method: "GET",
      pattern: "/admin/registrations",
      roles: ["ADMIN"],
      run: async ({ event }) => {
        const query = event.queryStringParameters || {};
        const status = query.status || "PENDING";
        const role = query.role;
        if (query.cursor || query.limit) {
          const page = readPage(event);
          return {
            data: pageResult(await database.users.listUsers({
              status,
              role,
              ...page,
            })),
          };
        }
        return {
          data: pageResult(await database.users.listUsers({ status, role })),
        };
      },
    },
    {
      method: "GET",
      pattern: "/admin/users",
      roles: ["ADMIN"],
      run: async ({ event }) => {
        const query = event.queryStringParameters || {};
        if (query.status) {
          return {
            data: pageResult(await database.users.listUsers({
              status: query.status,
              role: query.role,
              ...readPage(event),
            })),
          };
        }
        return {
          data: await listAcrossStatuses(event, USER_STATUSES, (status, limit, nextKey) => (
            database.users.listUsers({ status, role: query.role, limit, nextKey })
          )),
        };
      },
    },
    {
      method: "GET",
      pattern: "/admin/volunteers",
      roles: ["ADMIN"],
      run: async ({ event }) => ({
        data: pageResult(await database.users.listUsers({
          status: (event.queryStringParameters || {}).status || "ACTIVE",
          role: "VOLUNTEER",
          ...readPage(event),
        })),
      }),
    },
    {
      method: "PATCH",
      pattern: "/admin/users/:userId/approve",
      roles: ["ADMIN"],
      run: async ({ body, params, identity }) => {
        const target = await database.users.getUser(params.userId);
        if (!target) throw new HttpError(404, "User not found");
        const approvedRole = body.approvedRole || target.requestedRole;
        if (!["DONOR", "VOLUNTEER", "CENTRE"].includes(approvedRole)) {
          throw new HttpError(400, "Public registration approval cannot provision an ADMIN role");
        }
        const user = await database.users.updateAccountStatus({
          userId: target.userId,
          expectedStatus: "PENDING",
          status: "ACTIVE",
          approvedRole,
          centreId: body.centreId,
          reviewedBy: identity.user.userId,
        });
        await emailService.notifySafely("registration_approved", async () => [
          registrationApprovedEmail(user),
        ]);
        return {
          data: user,
          message: "Registration approved",
        };
      },
    },
    {
      method: "PATCH",
      pattern: "/admin/users/:userId/reject",
      roles: ["ADMIN"],
      run: async ({ body, params, identity }) => {
        const user = await database.users.updateAccountStatus({
          userId: params.userId,
          expectedStatus: "PENDING",
          status: "REJECTED",
          reviewedBy: identity.user.userId,
          rejectionReason: body.reason,
        });
        await emailService.notifySafely("registration_rejected", async () => [
          registrationRejectedEmail(user),
        ]);
        return { data: user, message: "Registration rejected" };
      },
    },
    {
      method: "PATCH",
      pattern: "/admin/users/:userId/suspend",
      roles: ["ADMIN"],
      run: async ({ params, identity }) => ({
        data: await database.users.updateAccountStatus({
          userId: params.userId,
          expectedStatus: "ACTIVE",
          status: "SUSPENDED",
          reviewedBy: identity.user.userId,
        }),
        message: "Account suspended",
      }),
    },
    {
      method: "PATCH",
      pattern: "/admin/users/:userId/reactivate",
      roles: ["ADMIN"],
      run: async ({ params, identity }) => ({
        data: await database.users.updateAccountStatus({
          userId: params.userId,
          expectedStatus: "SUSPENDED",
          status: "ACTIVE",
          reviewedBy: identity.user.userId,
        }),
        message: "Account reactivated",
      }),
    },
    {
      method: "GET",
      pattern: "/admin/donations",
      roles: ["ADMIN"],
      run: async ({ event }) => {
        const query = event.queryStringParameters || {};
        if (query.status) {
          return {
            data: pageResult(await database.donations.listByStatus({
              status: query.status,
              ...readPage(event),
            })),
          };
        }
        return {
          data: await listAcrossStatuses(event, DONATION_STATUSES, (status, limit, nextKey) => (
            database.donations.listByStatus({ status, limit, nextKey })
          )),
        };
      },
    },
    {
      method: "GET",
      pattern: "/admin/users/:userId",
      roles: ["ADMIN"],
      run: async ({ params }) => {
        const user = await database.users.getUser(params.userId);
        if (!user) throw new HttpError(404, "User not found");
        return { data: user };
      },
    },
    {
      method: "PATCH",
      pattern: "/admin/donations/:donationId/status",
      roles: ["ADMIN"],
      run: async ({ body, params, identity }) => {
        const donation = await database.donations.getDonation(params.donationId);
        if (!donation) throw new HttpError(404, "Donation not found");
        if (body.status === "APPROVED") {
          if (["PICKUP_ASSIGNED", "PICKED_UP", "RECEIVED"].includes(donation.status)) {
            return {
              data: donation,
              message: "Donation is already approved and its pickup task has been created",
            };
          }
          if (donation.status === "PENDING") {
            const result = await database.donations.approveAndAssignPickupTask({
              donationId: donation.donationId,
              actor: actorFrom(identity),
              changes: body.changes || {},
            });
            await emailService.notifySafely("donation_approved", async () => {
              const donor = result.donation && result.donation.donorUserId
                ? await database.users.getUser(result.donation.donorUserId)
                : null;
              return [donationApprovedEmail(donor, result.donation)];
            });
            return {
              data: result.donation,
              message: "Donation approved and pickup task created",
            };
          }
        }
        const updatedDonation = await database.donations.updateStatus({
          donationId: donation.donationId,
          expectedStatus: donation.status,
          status: body.status,
          changes: body.changes || {},
          actor: actorFrom(identity),
        });
        if (body.status === "REJECTED") {
          await emailService.notifySafely("donation_rejected", async () => {
            const donor = updatedDonation.donorUserId
              ? await database.users.getUser(updatedDonation.donorUserId)
              : null;
            return [donationRejectedEmail(donor, updatedDonation)];
          });
        }
        return {
          data: updatedDonation,
          message: "Donation status updated",
        };
      },
    },
    {
      method: "POST",
      pattern: "/admin/donations/:donationId/pickup-task",
      roles: ["ADMIN"],
      run: async ({ body, params, identity }) => {
        const donation = await database.donations.getDonation(params.donationId);
        if (!donation) throw new HttpError(404, "Donation not found");
        return {
          data: await database.donations.assignPickupTask({
            donationId: donation.donationId,
            centreId: body.centreId || donation.preferredCentreId,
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
      pattern: "/admin/tasks/:taskId/cancel",
      roles: ["ADMIN"],
      run: async ({ params, identity }) => {
        const task = await database.tasks.getTask(params.taskId);
        if (!task) throw new HttpError(404, "Task not found");
        const actor = actorFrom(identity);
        if (task.taskType === "DONATION_PICKUP") {
          return {
            data: await database.tasks.cancelDonationPickup({ taskId: task.taskId, actor }),
            message: "Pickup task cancelled and donation returned to approved status",
          };
        }
        return {
          data: await database.requests.cancelDeliveryAllocation({ taskId: task.taskId, actor }),
          message: "Unstarted delivery allocation cancelled",
        };
      },
    },
    {
      method: "GET",
      pattern: "/admin/tasks",
      roles: ["ADMIN"],
      run: async ({ event }) => {
        const query = event.queryStringParameters || {};
        if (!query.status) throw new HttpError(400, "status is required");
        return {
          data: pageResult(await database.tasks.listDetailedByStatus({
            status: query.status,
            ...readPage(event),
          })),
        };
      },
    },
    {
      method: "GET",
      pattern: "/admin/tasks/discrepancies",
      roles: ["ADMIN"],
      run: async ({ event }) => ({
        data: pageResult(await database.tasks.listDiscrepancies(readPage(event))),
      }),
    },
    {
      method: "GET",
      pattern: "/admin/centres",
      roles: ["ADMIN"],
      run: async ({ event }) => ({
        data: pageResult(await database.centres.listCentres({
          status: (event.queryStringParameters || {}).status,
          ...readPage(event),
        })),
      }),
    },
    {
      method: "POST",
      pattern: "/admin/centres",
      roles: ["ADMIN"],
      run: async ({ body, identity }) => ({
        data: await database.centres.createCentre({
          ...body,
          centreId: body.centreId || crypto.randomUUID(),
        }, actorFrom(identity)),
        message: "Collection centre created",
        statusCode: 201,
      }),
    },
    {
      method: "PATCH",
      pattern: "/admin/centres/:centreId",
      roles: ["ADMIN"],
      run: async ({ body, params, identity }) => ({
        data: await database.centres.updateCentre({
          centreId: params.centreId,
          updates: body,
          actor: actorFrom(identity),
        }),
        message: "Collection centre updated",
      }),
    },
    {
      method: "GET",
      pattern: "/admin/inventory",
      roles: ["ADMIN"],
      run: async ({ event }) => {
        const query = event.queryStringParameters || {};
        return {
          data: pageResult(await database.inventory.listAcrossCentres({
            centreId: query.centreId,
            itemCategory: query.itemCategory,
            ...readPage(event),
          })),
        };
      },
    },
    {
      method: "GET",
      pattern: "/admin/requests",
      roles: ["ADMIN"],
      run: async ({ event }) => {
        const query = event.queryStringParameters || {};
        if (query.status) {
          return {
            data: pageResult(await database.requests.listByStatus({
              status: query.status,
              ...readPage(event),
            })),
          };
        }
        return {
          data: await listAcrossStatuses(event, REQUEST_STATUSES, (status, limit, nextKey) => (
            database.requests.listByStatus({ status, limit, nextKey })
          )),
        };
      },
    },
    {
      method: "PATCH",
      pattern: "/admin/requests/:requestId/status",
      roles: ["ADMIN"],
      run: async ({ body, params, identity }) => {
        const request = await database.requests.getRequest(params.requestId);
        if (!request) throw new HttpError(404, "Shelter request not found");
        return {
          data: await database.requests.updateStatus({
            requestId: request.requestId,
            expectedStatus: request.status,
            status: body.status,
            assignedCentreId: body.assignedCentreId,
            actor: actorFrom(identity),
          }),
          message: "Shelter request status updated",
        };
      },
    },
    {
      method: "GET",
      pattern: "/admin/activity",
      roles: ["ADMIN"],
      run: async ({ event }) => ({
        data: pageResult(await database.activityLogs.listFeed(readPage(event))),
      }),
    },
    {
      method: "GET",
      pattern: "/admin/activity/:targetType/:targetId",
      roles: ["ADMIN"],
      run: async ({ event, params }) => ({
        data: pageResult(await database.activityLogs.listByTarget({
          targetKey: `${params.targetType.toUpperCase()}#${params.targetId}`,
          ...readPage(event),
        })),
      }),
    },
  ];
}

module.exports = { createAdminRoutes };
