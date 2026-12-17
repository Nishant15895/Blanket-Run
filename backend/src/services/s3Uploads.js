"use strict";

const crypto = require("node:crypto");
const { PutObjectCommand } = require("@aws-sdk/client-s3");
const { getSignedUrl } = require("@aws-sdk/s3-request-presigner");
const { HttpError } = require("../utils/errors");

const IMAGE_TYPES = Object.freeze({
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
});
const MAX_FILE_SIZE_BYTES = 10 * 1024 * 1024;
const URL_EXPIRY_SECONDS = 300;

function createUploadService({ s3Client, environment = process.env, presign = getSignedUrl, id = crypto.randomUUID }) {
  async function createDonationUpload({ userId, contentType, sizeBytes }) {
    const bucket = environment.S3_BUCKET_NAME;
    if (!bucket) throw new Error("S3_BUCKET_NAME is not configured");
    if (!IMAGE_TYPES[contentType]) {
      throw new HttpError(400, "contentType must be JPEG, PNG, or WebP");
    }
    if (!Number.isSafeInteger(sizeBytes) || sizeBytes < 1 || sizeBytes > MAX_FILE_SIZE_BYTES) {
      throw new HttpError(400, "sizeBytes must be between 1 byte and 10 MB");
    }
    if (typeof userId !== "string" || !userId.trim()) {
      throw new HttpError(400, "userId is required");
    }

    const key = `donations/${userId}/${id()}.${IMAGE_TYPES[contentType]}`;
    const uploadUrl = await presign(
      s3Client,
      new PutObjectCommand({
        Bucket: bucket,
        Key: key,
        ContentType: contentType,
        ContentLength: sizeBytes,
      }),
      {
        expiresIn: URL_EXPIRY_SECONDS,
        unhoistableHeaders: new Set(["content-length"]),
      },
    );
    return {
      uploadUrl,
      objectKey: key,
      contentType,
      sizeBytes,
      expiresIn: URL_EXPIRY_SECONDS,
    };
  }

  return { createDonationUpload };
}

module.exports = { MAX_FILE_SIZE_BYTES, createUploadService };
