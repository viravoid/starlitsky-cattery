import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import sharp from "sharp";
import { config } from "../config/env.mjs";
import { prisma } from "../db/prisma.mjs";
import { badRequest, tooManyRequests } from "../utils/errors.mjs";
import { logger } from "../utils/logger.mjs";
import { getObject, headObject, putObject } from "./object-storage-service.mjs";

const MAX_PIXELS = 24_000_000;
const MAX_ANIMATED_PIXELS = 48_000_000;
const MAX_FRAMES = 40;
const PROCESSING_LEASE_MS = 15 * 60_000;
const SPECS = Object.freeze({ "card-v1": 560, "display-v1": 1280 });
const MIME_BY_FORMAT = Object.freeze({
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
  gif: "image/gif",
  heif: "image/heif",
});
const queue = [];
const queuedIds = new Set();
const retryAfterCurrent = new Set();
let running = 0;
const MAX_RUNNING = 2;
const MAX_WAITING = 8;
let inspecting = 0;
const inspectionWaiters = [];

export async function withImageInspectionSlot(work) {
  if (inspecting >= MAX_RUNNING) {
    if (inspectionWaiters.length >= MAX_WAITING)
      throw tooManyRequests("Image processing queue is full");
    await new Promise((resolve) => inspectionWaiters.push(resolve));
  } else inspecting += 1;
  try {
    return await work();
  } finally {
    const next = inspectionWaiters.shift();
    if (next) next();
    else inspecting -= 1;
  }
}

export function sha256(body) {
  return createHash("sha256").update(body).digest("hex");
}

export async function inspectImage(body, declaredMime, declaredChecksum = null) {
  if (!Buffer.isBuffer(body) || body.length === 0 || body.length > config.storage.maxImageBytes) {
    throw badRequest("Invalid image byte length");
  }
  const checksum = sha256(body);
  if (declaredChecksum && declaredChecksum.toLowerCase() !== checksum) {
    throw badRequest("Image SHA-256 does not match uploaded bytes");
  }
  let metadata;
  try {
    metadata = await sharp(body, { animated: true, limitInputPixels: MAX_PIXELS }).metadata();
  } catch {
    throw badRequest("Image content could not be decoded on this server");
  }
  const format = metadata.format;
  const expectedMime = MIME_BY_FORMAT[format];
  if (
    !expectedMime ||
    (format === "heif"
      ? !["image/heic", "image/heif"].includes(declaredMime)
      : declaredMime !== expectedMime)
  ) {
    throw badRequest("Image content format does not match MIME type");
  }
  if (!hasExpectedMagic(body, format)) throw badRequest("Image magic bytes do not match MIME type");
  const frames = metadata.pages || 1;
  const width = metadata.width;
  const height = metadata.pageHeight || metadata.height;
  if (
    !Number.isSafeInteger(width) ||
    !Number.isSafeInteger(height) ||
    width <= 0 ||
    height <= 0 ||
    width * height > MAX_PIXELS
  ) {
    throw badRequest("Image dimensions exceed the pixel limit");
  }
  if (frames > MAX_FRAMES || width * height * frames > MAX_ANIMATED_PIXELS) {
    throw badRequest("Animated image exceeds the frame or pixel limit");
  }
  if (format === "heif" && frames !== 1) throw badRequest("Multi-image HEIC/HEIF is unsupported");
  try {
    await sharp(body, { animated: true, limitInputPixels: MAX_PIXELS }).stats();
  } catch {
    throw badRequest("Image pixel data could not be decoded on this server");
  }
  const rotated = [5, 6, 7, 8].includes(metadata.orientation);
  return {
    checksum,
    width: rotated ? height : width,
    height: rotated ? width : height,
    format,
    frames,
    hasAlpha: Boolean(metadata.hasAlpha),
    orientation: metadata.orientation || 1,
  };
}

function hasExpectedMagic(body, format) {
  if (format === "jpeg") return body.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]));
  if (format === "png") return body.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex"));
  if (format === "gif") return ["GIF87a", "GIF89a"].includes(body.toString("ascii", 0, 6));
  if (format === "webp")
    return body.toString("ascii", 0, 4) === "RIFF" && body.toString("ascii", 8, 12) === "WEBP";
  if (format === "heif")
    return (
      body.toString("ascii", 4, 8) === "ftyp" &&
      /^(hei[cfmx]|hevc|mif1|msf1)$/.test(body.toString("ascii", 8, 12))
    );
  return false;
}

function outputFormat(info) {
  if (info.format === "gif" && info.frames > 1)
    return { format: "gif", mime: "image/gif", extension: "gif" };
  if (info.hasAlpha) return { format: "png", mime: "image/png", extension: "png" };
  return { format: "jpeg", mime: "image/jpeg", extension: "jpg" };
}

export async function renderImageVariant(body, info, name) {
  const maxEdge = SPECS[name];
  if (!maxEdge) throw badRequest("Unknown image variant");
  const output = outputFormat(info);
  let pipeline = sharp(body, { animated: output.format === "gif", limitInputPixels: MAX_PIXELS })
    .rotate()
    .toColourspace("srgb")
    .resize({ width: maxEdge, height: maxEdge, fit: "inside", withoutEnlargement: true });
  if (output.format === "gif") pipeline = pipeline.gif({ effort: 4, reuse: true });
  else if (output.format === "png") pipeline = pipeline.png({ compressionLevel: 8 });
  else pipeline = pipeline.jpeg({ quality: name === "card-v1" ? 82 : 86, mozjpeg: true });
  const { data, info: encoded } = await pipeline.toBuffer({ resolveWithObject: true });
  return {
    body: data,
    mime: output.mime,
    extension: output.extension,
    width: encoded.width,
    height: encoded.pageHeight || encoded.height,
    checksum: sha256(data),
  };
}

export async function registerImageVariants(mediaId, checksum, bucket, { local = false } = {}) {
  for (const name of Object.keys(SPECS)) {
    const extension = "auto"; // resolved format is stored after decoding; key remains immutable for this source revision.
    const objectKey = local
      ? `${mediaId}-${checksum}-${name}.${extension}`
      : `media/${mediaId}/${checksum}/${name}.${extension}`;
    await prisma.mediaVariant.upsert({
      where: {
        media_id_source_checksum_name: { media_id: mediaId, source_checksum: checksum, name },
      },
      create: {
        media_id: mediaId,
        source_checksum: checksum,
        name,
        object_key: objectKey,
        bucket: local ? "local" : bucket,
      },
      update: {},
    });
  }
  return enqueueImageVariants(mediaId);
}

export function enqueueImageVariants(mediaId, { retryFailed = false } = {}) {
  if (queuedIds.has(mediaId)) {
    if (retryFailed) retryAfterCurrent.add(mediaId);
    return true;
  }
  if (queue.length >= MAX_WAITING) return false;
  queuedIds.add(mediaId);
  queue.push({ mediaId, retryFailed });
  drainQueue();
  return true;
}

function drainQueue() {
  while (running < MAX_RUNNING && queue.length > 0) {
    const { mediaId, retryFailed } = queue.shift();
    running += 1;
    void processImageVariants(mediaId, { retryFailed })
      .catch((error) => logger.error(`Image variant processing failed for ${mediaId}`, error))
      .finally(() => {
        queuedIds.delete(mediaId);
        running -= 1;
        if (retryAfterCurrent.delete(mediaId)) enqueueImageVariants(mediaId, { retryFailed: true });
        drainQueue();
      });
  }
}

export async function processImageVariants(mediaId, { retryFailed = false } = {}) {
  return withImageInspectionSlot(async () => {
    const media = await prisma.mediaAsset.findUnique({
      where: { id: mediaId },
      include: { variants: true },
    });
    if (!media || media.kind !== "image" || media.deleted_at || media.status !== "active") return;
    const upload = media.metadata_json?.upload;
    if (!upload?.objectKey || !upload?.bucket) return;
    const variants = media.variants.filter(
      (row) =>
        row.source_checksum === media.checksum &&
        (row.status === "pending" ||
          (retryFailed && row.status === "failed") ||
          (row.status === "processing" &&
            row.processing_at < new Date(Date.now() - PROCESSING_LEASE_MS))),
    );
    if (variants.length === 0) return;
    let body;
    let info;
    try {
      body =
        upload.provider === "local"
          ? await readFile(join(localAvatarDirectory(), basename(upload.objectKey)))
          : (
              await getObject({
                bucket: upload.bucket,
                objectKey: upload.objectKey,
                maxBytes: config.storage.maxImageBytes,
              })
            ).body;
      info = await inspectImage(body, media.mime_type, media.checksum);
    } catch (error) {
      await Promise.all(variants.map((row) => markFailed(row, error, {
        status: row.status, updated_at: row.updated_at,
      })));
      return;
    }
    for (const row of variants) {
      const processingAt = new Date();
      const claimed = await prisma.mediaVariant.updateMany({
        where: { id: row.id, status: row.status, updated_at: row.updated_at },
        data: {
          status: "processing",
          processing_at: processingAt,
          attempts: { increment: 1 },
          error_code: null,
        },
      });
      if (claimed.count !== 1) continue;
      try {
        const rendered = await renderImageVariant(body, info, row.name);
      if (rendered.body.length > config.storage.maxImageBytes) {
        throw new Error("variant_exceeds_storage_byte_limit");
      }
        // Each attempt has its own immutable destination. A failed attempt can leave
        // corrupt bytes behind, so a retry must never reuse that object's key.
        const baseKey = upload.provider === "local"
          ? `${mediaId}-${media.checksum}-${row.name}`
          : `media/${mediaId}/${media.checksum}/${row.name}`;
        const destinationKey = `${baseKey}${row.attempts ? `-retry-${row.attempts + 1}` : ""}.${rendered.extension}`;
        if (upload.provider === "local") {
          const filePath = join(localAvatarDirectory(), basename(destinationKey));
          try {
            await writeFile(filePath, rendered.body, { flag: "wx" });
          } catch (error) {
            if (error?.code !== "EEXIST") throw error;
          }
        } else {
          const existing = await headObject({ bucket: row.bucket, objectKey: destinationKey });
          if (!existing.exists) {
            try {
              await putObject({
                bucket: row.bucket,
                objectKey: destinationKey,
                body: rendered.body,
                contentType: rendered.mime,
                forbidOverwrite: true,
              });
            } catch (error) {
              const raced = await headObject({ bucket: row.bucket, objectKey: destinationKey });
              if (!raced.exists) throw error;
            }
          }
        }
        const stored =
          upload.provider === "local"
            ? await readFile(join(localAvatarDirectory(), basename(destinationKey)))
            : (
                await getObject({
                  bucket: row.bucket,
                  objectKey: destinationKey,
                  maxBytes: config.storage.maxImageBytes,
                })
              ).body;
        const storedInfo = await inspectImage(stored, rendered.mime, rendered.checksum);
        const head =
          upload.provider === "local"
            ? { exists: true, contentLength: stored.length, contentType: rendered.mime }
            : await headObject({ bucket: row.bucket, objectKey: destinationKey });
        if (
          !head.exists ||
          head.contentLength !== stored.length ||
          head.contentType?.split(";")[0] !== rendered.mime ||
          storedInfo.width !== rendered.width ||
          storedInfo.height !== rendered.height
        ) {
          throw new Error("variant_storage_verification_failed");
        }
        await prisma.mediaVariant.updateMany({
          where: { id: row.id, status: "processing", processing_at: processingAt },
          data: {
            status: "ready",
            object_key: destinationKey,
            mime_type: rendered.mime,
            size_bytes: stored.length,
            width: rendered.width,
            height: rendered.height,
            checksum: rendered.checksum,
            processed_at: new Date(),
            error_code: null,
          },
        });
      } catch (error) {
        await markFailed(row, error, { status: "processing", processing_at: processingAt });
      }
    }
  });
}

function localAvatarDirectory() {
  if (!config.avatar.localStorageDir) throw new Error("local_avatar_storage_not_configured");
  return config.avatar.localStorageDir;
}

async function markFailed(row, error, claim) {
  await prisma.mediaVariant.updateMany({
    where: { id: row.id, ...claim },
    data: {
      status: "failed",
      error_code: String(error?.code || error?.message || "processing_failed").slice(0, 160),
      processed_at: new Date(),
    },
  });
}

export async function retryImageVariants(mediaId) {
  const count = await prisma.mediaVariant.count({ where: { media_id: mediaId, status: "failed" } });
  const queued = count > 0 && enqueueImageVariants(mediaId, { retryFailed: true });
  return { queued, failedCount: count };
}

export async function resumePendingImageVariants({ limit = 8 } = {}) {
  const rows = await prisma.mediaVariant.findMany({
    where: {
      OR: [
        { status: "pending" },
        { status: "processing", processing_at: { lt: new Date(Date.now() - PROCESSING_LEASE_MS) } },
      ],
    },
    select: { media_id: true },
    distinct: ["media_id"],
    take: limit,
  });
  for (const row of rows) enqueueImageVariants(row.media_id);
  return rows.length;
}

export async function waitForImageVariants(mediaId, { timeoutMs = 120_000 } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const rows = await prisma.mediaVariant.findMany({
      where: { media_id: mediaId },
      select: { name: true, status: true, error_code: true },
    });
    if (
      rows.length === Object.keys(SPECS).length &&
      rows.every((row) => row.status === "ready" || row.status === "failed")
    )
      return rows;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error("image_variant_processing_timeout");
}
