"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { GetObjectCommand } = require("@aws-sdk/client-s3");
const { createUploadService } = require("../src/services/s3Uploads");
const { createHandler } = require("../src/handlers/api");

const donation = {
  donationId: "donation-1",
  donorUserId: "donor-1",
  preferredCentreId: "centre-1",
  status: "PICKED_UP",
  photoUrls: ["donations/donor-1/image.jpg"],
};
const users = {
  owner: { userId: "donor-1", approvedRole: "DONOR" },
  other: { userId: "donor-2", approvedRole: "DONOR" },
  admin: { userId: "admin-1", approvedRole: "ADMIN" },
  centre: { userId: "manager-1", approvedRole: "CENTRE", centreId: "centre-1" },
  wrongCentre: { userId: "manager-2", approvedRole: "CENTRE", centreId: "centre-2" },
  wrongManager: { userId: "manager-3", approvedRole: "CENTRE", centreId: "centre-1" },
  volunteer: { userId: "volunteer-1", approvedRole: "VOLUNTEER" },
};

function setup(record = donation) {
  const signed = [];
  const handler = createHandler({
    aws: {},
    cognito: {},
    emailService: {},
    database: {
      users: { getUser: async (id) => users[id] && { ...users[id], accountStatus: "ACTIVE" } },
      donations: { getDonation: async (id) => id === record.donationId ? record : null },
      centres: { getCentre: async (id) => ({
        centreId: id, status: "ACTIVE", managerUserId: id === "centre-1" ? "manager-1" : "manager-2",
      }) },
    },
    environment: { S3_BUCKET_NAME: "private-test-bucket" },
    verifyToken: async (token) => ({ sub: token }),
    presign: async (_client, command, options) => {
      assert.ok(command instanceof GetObjectCommand);
      signed.push({ input: command.input, expiresIn: options.expiresIn });
      return "https://example.invalid/signed-photo";
    },
    logger: { error() {} },
  });
  const request = (token, id = donation.donationId) => handler({
    rawPath: `/donations/${id}/photos`,
    requestContext: { http: { method: "GET" } },
    headers: token ? { authorization: `Bearer ${token}` } : {},
  });
  return { signed, request };
}

test("owner, admin and assigned active centre can view stored donation photos", async () => {
  const { request, signed } = setup();
  for (const role of ["owner", "admin", "centre"]) {
    const response = await request(role);
    assert.equal(response.statusCode, 200);
    assert.equal(response.headers["cache-control"], "private, no-store");
    assert.deepEqual(JSON.parse(response.body).data, {
      photos: [{ url: "https://example.invalid/signed-photo" }], expiresIn: 300,
    });
  }
  assert.equal(signed.length, 3);
  assert.deepEqual(signed[0], {
    input: { Bucket: "private-test-bucket", Key: donation.photoUrls[0] }, expiresIn: 300,
  });
});

test("unauthorized users cannot obtain signed image links", async () => {
  const { request, signed } = setup();
  for (const [token, code] of [[null, 401], ["other", 404], ["wrongCentre", 404],
    ["wrongManager", 403], ["volunteer", 403]]) {
    assert.equal((await request(token)).statusCode, code);
  }
  assert.equal((await request("admin", "missing")).statusCode, 404);
  assert.equal(signed.length, 0);
});

test("a centre cannot view a pending donation", async () => {
  const { request, signed } = setup({ ...donation, status: "PENDING" });
  assert.equal((await request("centre")).statusCode, 404);
  assert.equal(signed.length, 0);
});

test("empty and invalid stored keys never generate read links", async () => {
  const { request, signed } = setup({ ...donation, photoUrls: [
    "donations/another-user/photo.jpg",
    "donations/donor-1/../photo.jpg",
    "https://example.invalid/photo.jpg",
  ] });
  const response = await request("owner");
  assert.equal(response.statusCode, 200);
  assert.deepEqual(JSON.parse(response.body).data.photos, []);
  assert.equal(signed.length, 0);
  const service = createUploadService({ environment: {} });
  assert.deepEqual(await service.createDonationPhotoLinks({ donorUserId: "donor-1" }), {
    photos: [], expiresIn: 300,
  });
});
