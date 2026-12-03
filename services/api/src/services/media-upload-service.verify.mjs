import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { dirname, isAbsolute, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

process.env.DATABASE_URL = "file:media-upload-integrity-verify.db";
process.env.STORAGE_PROVIDER = "s3";
process.env.STORAGE_BUCKET = "verify-media-bucket";
process.env.STORAGE_REGION = "ap-shanghai";
process.env.STORAGE_ACCESS_KEY_ID = "verify-access-key";
process.env.STORAGE_ACCESS_KEY_SECRET = "verify-secret-key";
process.env.STORAGE_PUBLIC_BASE_URL = "https://media.verify.example";
process.env.STORAGE_KEY_PREFIX = "verify-media";
process.env.STORAGE_MAX_IMAGE_BYTES = "1024";
process.env.STORAGE_READ_BUCKETS_JSON = JSON.stringify([
  { bucket: "verify-legacy-media-bucket", provider: "s3", region: "ap-shanghai" },
]);

rmLocalSqlite(process.env.DATABASE_URL);
await ensureLocalSqliteSchema(process.env.DATABASE_URL);

const { prisma } = await import("../db/prisma.mjs");
const { completeMediaUpload, expireStalePendingImageUploads, requestImageUpload } =
  await import("./media-upload-service.mjs");
const { createPendingMediaUploadMaintenance } =
  await import("./media-upload-maintenance-service.mjs");
const { setObjectStorageTestClient, createPresignedPutUpload, putObject } = await import("./object-storage-service.mjs");
const { config } = await import("../config/env.mjs");
const { inspectImage, renderImageVariant, resumePendingImageVariants, retryImageVariants, sha256 } = await import("./image-variant-service.mjs");

const RUN_PREFIX = "verify-media-upload";
const objectMetadata = new Map();
const fixturePng = await sharp({ create: { width: 1, height: 1, channels: 4, background: { r: 120, g: 80, b: 40, alpha: 1 } } }).png().toBuffer();
const fixtureJpeg = await sharp(fixturePng).jpeg().toBuffer();
const fixtureWebp = await sharp(fixturePng).webp().toBuffer();
let failNextVariantPut = false;
const deletedObjectKeys = [];
const variantPutKeys = [];
const variantAttemptKeys = [];
const headRequests = [];
const silentLogger = {
  info() {},
  error() {},
};

setObjectStorageTestClient({
  headObject({ bucket, objectKey }) {
    headRequests.push({ bucket, objectKey });
    return objectMetadata.get(objectKey) ?? { exists: false };
  },
  getObject({ objectKey }) {
    const record = objectMetadata.get(objectKey);
    if (!record?.exists) return { exists: false };
    const mime = record.contentType?.split(";")[0];
    const fixture = mime === "image/jpeg" ? fixtureJpeg : mime === "image/webp" ? fixtureWebp : fixturePng;
    const body = record.body ?? Buffer.concat([fixture, Buffer.alloc(Math.max(0, record.contentLength - fixture.length))]);
    return { exists: true, body, contentLength: body.length, contentType: record.contentType };
  },
  putObject({ objectKey, body, contentType }) {
    variantAttemptKeys.push(objectKey);
    if (failNextVariantPut && objectKey.includes("card-v1")) {
      failNextVariantPut = false;
      throw new Error("transient_variant_write_failure");
    }
    if (objectMetadata.has(objectKey)) throw new Error("object_already_exists");
    variantPutKeys.push(objectKey);
    objectMetadata.set(objectKey, { exists: true, body, contentLength: body.length, contentType });
    return { written: true };
  },
  deleteObject({ objectKey }) {
    deletedObjectKeys.push(objectKey);
    objectMetadata.delete(objectKey);
    return { deleted: true, missing: false };
  },
});

await cleanup();

try {
  const cat = await prisma.cat.create({
    data: {
      id: `${RUN_PREFIX}-cat`,
      name: "Media Verify Cat",
      lifecycle_status: "growing",
      visibility: "visible",
    },
  });
  const fixedPage = await prisma.fixedPage.create({
    data: {
      id: `${RUN_PREFIX}-fixed-page`,
      slug: `${RUN_PREFIX}-page`,
      title: "Media Verify Page",
      status: "published",
    },
  });

  await assert.rejects(
    () =>
      requestImageUpload({
        fileName: "too-large.jpg",
        mimeType: "image/jpeg",
        ownerId: cat.id,
        ownerType: "cat",
        sizeBytes: 1025,
        usage: "gallery",
      }),
    (error) => error?.statusCode === 400,
    "oversized upload should be rejected before presign",
  );
  assert.equal(await countRunMedia(), 0, "oversize rejection must not create pending media");

  await assert.rejects(
    () =>
      requestImageUpload({
        fileName: "not-image.txt",
        mimeType: "text/plain",
        ownerId: cat.id,
        ownerType: "cat",
        sizeBytes: 10,
        usage: "gallery",
      }),
    (error) => error?.statusCode === 400,
    "invalid MIME should be rejected before presign",
  );
  assert.equal(await countRunMedia(), 0, "invalid MIME rejection must not create pending media");

  for (const [fileName, mimeType] of [["phone.heic", "image/heic"], ["phone.heif", "image/jpeg"]]) {
    await assert.rejects(
      () => requestImageUpload({ fileName, mimeType, ownerId: cat.id, ownerType: "cat", sizeBytes: 100 }),
      (error) => error?.statusCode === 400 && /HEIC\/HEIF/.test(error.message),
      "HEIC/HEIF must be rejected before issuing an upload URL",
    );
  }
  assert.equal(await countRunMedia(), 0);

  await assert.rejects(
    () =>
      requestImageUpload({
        fileName: "../escape.jpg",
        mimeType: "image/jpeg",
        ownerId: cat.id,
        ownerType: "cat",
        sizeBytes: 10,
        usage: "gallery",
      }),
    (error) => error?.statusCode === 400,
    "file names with path traversal should be rejected before presign",
  );
  assert.equal(
    await countRunMedia(),
    0,
    "unsafe file name rejection must not create pending media",
  );

  await assert.rejects(
    () =>
      requestImageUpload({
        bucket: "verify-legacy-media-bucket",
        fileName: "client-selected-bucket.jpg",
        mimeType: "image/jpeg",
        ownerId: cat.id,
        ownerType: "cat",
        sizeBytes: 128,
        usage: "gallery",
      }),
    (error) => error?.statusCode === 400 && error?.details?.fields?.includes("bucket") === true,
    "upload requests must reject client-selected buckets",
  );
  assert.equal(await countRunMedia(), 0, "client bucket rejection must not create pending media");

  await assert.rejects(
    () => requestImageUpload({
      fileName: "contract.pdf",
      mimeType: "application/pdf",
      ownerId: cat.id,
      ownerType: "cat",
      sizeBytes: 128,
      usage: "contract",
    }),
    (error) => error?.statusCode === 400,
    "PDF uploads must be limited to fixed-page contract bindings",
  );

  const contractUpload = await requestImageUpload({
    fileName: "contract.pdf",
    mimeType: "application/pdf",
    ownerId: fixedPage.id,
    ownerType: "fixed_page",
    sizeBytes: 128,
    usage: "contract",
  });
  assert.equal(contractUpload.media.kind, "document");
  assert.match(contractUpload.objectKey, /\/documents\/.*\.pdf$/);
  objectMetadata.set(contractUpload.objectKey, {
    exists: true,
    contentLength: 128,
    contentType: "application/pdf",
  });
  const completedContract = await completeMediaUpload(contractUpload.media.id, { sizeBytes: 128 });
  assert.equal(completedContract.status, "active", "contract PDF should complete as active media");

  const missingUpload = await requestImageUpload({
    fileName: "missing.jpg",
    mimeType: "image/jpeg",
    ownerId: cat.id,
    ownerType: "cat",
    sizeBytes: 128,
    usage: "gallery",
  });
  await assert.rejects(
    () => completeMediaUpload(missingUpload.media.id, { sizeBytes: 128 }),
    (error) => error?.statusCode === 400,
    "missing object cannot complete",
  );

  const oversizedActualUpload = await requestImageUpload({
    fileName: "actual-too-large.jpg",
    mimeType: "image/jpeg",
    ownerId: cat.id,
    ownerType: "cat",
    sizeBytes: 900,
    usage: "gallery",
  });
  objectMetadata.set(oversizedActualUpload.objectKey, {
    exists: true,
    contentLength: 2048,
    contentType: "image/jpeg",
  });
  await assert.rejects(
    () => completeMediaUpload(oversizedActualUpload.media.id, { sizeBytes: 900 }),
    (error) => error?.statusCode === 400,
    "actual oversized object cannot complete",
  );

  const missingContentTypeUpload = await requestImageUpload({
    fileName: "missing-content-type.jpg",
    mimeType: "image/jpeg",
    ownerId: cat.id,
    ownerType: "cat",
    sizeBytes: 128,
    usage: "gallery",
  });
  objectMetadata.set(missingContentTypeUpload.objectKey, {
    exists: true,
    contentLength: 128,
    contentType: null,
  });
  await assert.rejects(
    () => completeMediaUpload(missingContentTypeUpload.media.id, { sizeBytes: 128 }),
    (error) => error?.statusCode === 400,
    "object without HEAD Content-Type cannot complete",
  );

  const unsupportedContentTypeUpload = await requestImageUpload({
    fileName: "unsupported-content-type.jpg",
    mimeType: "image/jpeg",
    ownerId: cat.id,
    ownerType: "cat",
    sizeBytes: 128,
    usage: "gallery",
  });
  objectMetadata.set(unsupportedContentTypeUpload.objectKey, {
    exists: true,
    contentLength: 128,
    contentType: "text/plain",
  });
  await assert.rejects(
    () => completeMediaUpload(unsupportedContentTypeUpload.media.id, { sizeBytes: 128 }),
    (error) => error?.statusCode === 400,
    "unsupported HEAD Content-Type cannot complete",
  );

  const mismatchedContentTypeUpload = await requestImageUpload({
    fileName: "mismatched-content-type.jpg",
    mimeType: "image/jpeg",
    ownerId: cat.id,
    ownerType: "cat",
    sizeBytes: 128,
    usage: "gallery",
  });
  objectMetadata.set(mismatchedContentTypeUpload.objectKey, {
    exists: true,
    contentLength: 128,
    contentType: "image/png",
  });
  await assert.rejects(
    () => completeMediaUpload(mismatchedContentTypeUpload.media.id, { sizeBytes: 128 }),
    (error) => error?.statusCode === 400,
    "mismatched HEAD Content-Type cannot complete",
  );

  const goodUpload = await requestImageUpload({
    bindingVisibility: "hidden",
    fileName: "good.jpg",
    height: 1,
    mimeType: "image/jpeg",
    ownerId: cat.id,
    ownerType: "cat",
    sizeBytes: 512,
    sortOrder: 7,
    usage: "cover",
    width: 1,
  });
  assert.equal(
    goodUpload.media.metadataJson?.upload?.bucket,
    "verify-media-bucket",
    "new uploads must persist the configured primary bucket",
  );
  assert.equal(
    new URL(goodUpload.upload.url).host,
    "verify-media-bucket.s3.ap-shanghai.amazonaws.com",
    "new upload presigns must target the configured primary bucket",
  );
  assert.equal(goodUpload.upload.headers["if-none-match"], "*", "S3 presigned originals must reject overwrites");
  objectMetadata.set(goodUpload.objectKey, {
    exists: true,
    contentLength: 512,
    contentType: "image/jpeg; charset=binary",
    etag: '"verify-good"',
  });
  const completed = await completeMediaUpload(goodUpload.media.id, {
    height: 1,
    sizeBytes: 512,
    width: 1,
  });
  assert.deepEqual(
    headRequests.find((request) => request.objectKey === goodUpload.objectKey),
    { bucket: "verify-media-bucket", objectKey: goodUpload.objectKey },
    "upload completion HEAD must use the server-recorded primary bucket",
  );
  assert.equal(completed.status, "active", "verified upload should become active");
  assert.equal(completed.sizeBytes, 512, "verified upload should store actual size");
  assert.deepEqual(
    [completed.width, completed.height],
    [1, 1],
    "completed upload should preserve the browser-reported image dimensions",
  );
  assert.equal(completed.bindings[0]?.sortOrder, 7, "upload should preserve initial binding order");
  assert.equal(
    completed.bindings[0]?.visibility,
    "hidden",
    "upload should preserve initial binding visibility",
  );
  assert.equal(
    completed.metadataJson?.upload?.verifiedMimeType,
    "image/jpeg",
    "verified upload should persist HEAD content type",
  );
  const repeated = await completeMediaUpload(goodUpload.media.id, { sizeBytes: 512 });
  assert.equal(repeated.id, completed.id, "repeat completion should be idempotent");
  await assert.rejects(
    () => completeMediaUpload(goodUpload.media.id, { sizeBytes: 129 }),
    (error) => error?.statusCode === 400,
    "completed upload retry cannot mutate stored metadata",
  );
  await assert.rejects(
    () => completeMediaUpload(goodUpload.media.id, { checksum: "0".repeat(64) }),
    (error) => error?.statusCode === 400,
    "repeat completion cannot change the verified checksum",
  );

  const raceUpload = await requestImageUpload({
    fileName: "race.webp",
    mimeType: "image/webp",
    ownerId: cat.id,
    ownerType: "cat",
    sizeBytes: 256,
    usage: "gallery",
  });
  objectMetadata.set(raceUpload.objectKey, {
    exists: true,
    contentLength: 256,
    contentType: "image/webp",
  });
  const [raceA, raceB] = await Promise.all([
    completeMediaUpload(raceUpload.media.id, { sizeBytes: 256 }),
    completeMediaUpload(raceUpload.media.id, { sizeBytes: 256 }),
  ]);
  assert.equal(raceA.id, raceB.id, "concurrent completes should return the same media");
  assert.equal(
    await prisma.mediaBinding.count({ where: { media_id: raceUpload.media.id, deleted_at: null } }),
    1,
    "concurrent completes must not create duplicate bindings",
  );

  const fixedPageUpload = await requestImageUpload({
    fileName: "fixed-page.png",
    mimeType: "image/png",
    ownerId: fixedPage.id,
    ownerType: "fixed_page",
    sizeBytes: 128,
    usage: "gallery",
  });
  objectMetadata.set(fixedPageUpload.objectKey, {
    exists: true,
    contentLength: 128,
    contentType: "image/png",
  });
  const fixedPageCompleted = await completeMediaUpload(fixedPageUpload.media.id, { sizeBytes: 128 });
  assert.equal(fixedPageCompleted.status, "active", "fixed-page media path should still complete");
  assert.equal(
    fixedPageCompleted.bindings.some((binding) => binding.ownerId === fixedPage.id),
    true,
    "fixed-page media binding should remain attached",
  );

  const staleUpload = await requestImageUpload({
    fileName: "stale.jpg",
    mimeType: "image/jpeg",
    ownerId: cat.id,
    ownerType: "cat",
    sizeBytes: 100,
    usage: "gallery",
  });
  await prisma.mediaAsset.update({
    where: { id: staleUpload.media.id },
    data: { created_at: new Date("2026-01-01T00:00:00.000Z") },
  });
  const expired = await expireStalePendingImageUploads({
    now: new Date("2026-01-03T00:00:00.000Z"),
    staleAfterMs: 24 * 60 * 60 * 1000,
  });
  assert.equal(expired.expiredCount, 1, "stale pending upload should be marked rejected");
  const staleAfterExpire = await prisma.mediaAsset.findUnique({
    where: { id: staleUpload.media.id },
  });
  assert.equal(
    staleAfterExpire?.status,
    "rejected",
    "stale pending media should not remain pending",
  );
  assert.equal(
    deletedObjectKeys.length,
    0,
    "stale pending cleanup must not broadly delete objects",
  );

  const staleBatchA = await requestImageUpload({
    fileName: "stale-batch-a.jpg",
    mimeType: "image/jpeg",
    ownerId: cat.id,
    ownerType: "cat",
    sizeBytes: 101,
    usage: "gallery",
  });
  const staleBatchB = await requestImageUpload({
    fileName: "stale-batch-b.jpg",
    mimeType: "image/jpeg",
    ownerId: cat.id,
    ownerType: "cat",
    sizeBytes: 102,
    usage: "gallery",
  });
  const freshUpload = await requestImageUpload({
    fileName: "fresh.jpg",
    mimeType: "image/jpeg",
    ownerId: cat.id,
    ownerType: "cat",
    sizeBytes: 103,
    usage: "gallery",
  });
  await prisma.mediaAsset.updateMany({
    where: { id: { in: [staleBatchA.media.id, staleBatchB.media.id] } },
    data: { created_at: new Date("2026-01-01T00:00:00.000Z") },
  });
  const boundedExpired = await expireStalePendingImageUploads({
    now: new Date("2026-01-03T00:00:00.000Z"),
    staleAfterMs: 24 * 60 * 60 * 1000,
    batchSize: 1,
  });
  assert.equal(
    boundedExpired.expiredCount,
    1,
    "stale cleanup should expire only one bounded batch",
  );
  assert.equal(
    boundedExpired.hasMore,
    true,
    "bounded stale cleanup should report remaining stale rows",
  );
  assert.equal(
    await prisma.mediaAsset.count({
      where: { id: { in: [staleBatchA.media.id, staleBatchB.media.id] }, status: "rejected" },
    }),
    1,
    "bounded cleanup must not process beyond the configured batch",
  );
  const freshAfterExpire = await prisma.mediaAsset.findUnique({
    where: { id: freshUpload.media.id },
  });
  assert.equal(freshAfterExpire?.status, "pending", "fresh pending media should not be expired");
  assert.equal(deletedObjectKeys.length, 0, "bounded stale cleanup must not delete remote objects");

  const lifecycleUpload = await requestImageUpload({
    fileName: "lifecycle-stale.jpg",
    mimeType: "image/jpeg",
    ownerId: cat.id,
    ownerType: "cat",
    sizeBytes: 104,
    usage: "gallery",
  });
  await prisma.mediaAsset.update({
    where: { id: lifecycleUpload.media.id },
    data: { created_at: new Date(Date.now() - 2 * 24 * 60 * 60 * 1000) },
  });
  const maintenance = createPendingMediaUploadMaintenance({
    intervalMs: 60 * 60 * 1000,
    logger: silentLogger,
  });
  maintenance.start();
  await waitFor(async () => {
    const current = await prisma.mediaAsset.findUnique({ where: { id: lifecycleUpload.media.id } });
    return current?.status === "rejected";
  });
  maintenance.stop();

  let releaseOverlapCleanup;
  const overlapMaintenance = createPendingMediaUploadMaintenance({
    cleanup: () =>
      new Promise((resolveCleanup) => {
        releaseOverlapCleanup = () => resolveCleanup({ expiredCount: 0, hasMore: false });
      }),
    logger: silentLogger,
  });
  const firstOverlap = overlapMaintenance.runOnce("overlap-a");
  const secondOverlap = await overlapMaintenance.runOnce("overlap-b");
  assert.deepEqual(
    secondOverlap,
    { skipped: true, reason: "already_running" },
    "maintenance cleanup should skip overlapping runs",
  );
  releaseOverlapCleanup();
  await firstOverlap;

  const failureMaintenance = createPendingMediaUploadMaintenance({
    cleanup: async () => {
      throw new Error("verify cleanup failure");
    },
    logger: silentLogger,
  });
  const failedCleanup = await failureMaintenance.runOnce("failure");
  assert.equal(failedCleanup.failed, true, "maintenance cleanup failure should be reported");

  const newCoverUpload = await requestImageUpload({
    fileName: "new-cover.jpg",
    mimeType: "image/jpeg",
    ownerId: cat.id,
    ownerType: "cat",
    sizeBytes: 300,
    usage: "cover",
  });
  objectMetadata.set(newCoverUpload.objectKey, {
    exists: true,
    contentLength: 300,
    contentType: "image/jpeg",
  });
  await completeMediaUpload(newCoverUpload.media.id, { sizeBytes: 300 });
  assert.equal(
    await countActiveVisibleCatCovers(cat.id),
    1,
    "cat should have exactly one active visible cover",
  );
  assert.equal(
    await countActiveVisibleCatGallery(cat.id),
    1,
    "non-cover cat gallery media should not be deleted by cover replacement",
  );

  await waitFor(async () => (await prisma.mediaVariant.count({ where: { status: { in: ["pending", "processing"] } } })) === 0, { timeoutMs: 5000 });
  assert.equal(await prisma.mediaVariant.count({ where: { status: "failed" } }), 0, "valid uploaded images should have both verified variants");
  assert.equal(await prisma.mediaVariant.count({ where: { status: "ready" } }), 8, "four uploaded images should produce card and display variants");

  const retryUpload = await requestImageUpload({
    fileName: "retry.jpg", mimeType: "image/jpeg", ownerId: cat.id, ownerType: "cat",
    sizeBytes: 300, usage: "gallery", bindingVisibility: "hidden",
  });
  objectMetadata.set(retryUpload.objectKey, { exists: true, contentLength: 300, contentType: "image/jpeg" });
  failNextVariantPut = true;
  await completeMediaUpload(retryUpload.media.id, { sizeBytes: 300 });
  await waitFor(async () => (await prisma.mediaVariant.count({ where: { media_id: retryUpload.media.id, status: { in: ["pending", "processing"] } } })) === 0, { timeoutMs: 5000 });
  assert.equal(await prisma.mediaVariant.count({ where: { media_id: retryUpload.media.id, status: "failed" } }), 1, "failed card should be recorded independently");
  assert.equal((await prisma.mediaAsset.findUnique({ where: { id: retryUpload.media.id } })).status, "active", "variant failure must retain the original");
  assert.equal((await retryImageVariants(retryUpload.media.id)).queued, true);
  await waitFor(async () => (await prisma.mediaVariant.count({ where: { media_id: retryUpload.media.id, status: "ready" } })) === 2, { timeoutMs: 5000 });
  const cardAttempts = variantAttemptKeys.filter((key) => key.includes(retryUpload.media.id) && key.includes("card-v1"));
  assert.equal(cardAttempts.length, 2, "failed write must be retried once");
  assert.equal(new Set(cardAttempts).size, 2, "retry must allocate a distinct object key");
  assert.equal(await prisma.mediaVariant.count({ where: { media_id: retryUpload.media.id } }), 2, "retry must not duplicate variant rows");

  const interrupted = await prisma.mediaVariant.findFirst({ where: { media_id: retryUpload.media.id, name: "card-v1" } });
  const interruptedKey = interrupted.object_key;
  await prisma.mediaVariant.update({
    where: { id: interrupted.id },
    data: { status: "processing", processing_at: new Date(Date.now() - 60 * 60 * 1000) },
  });
  assert.ok((await resumePendingImageVariants()) > 0, "startup scan must find an interrupted variant");
  await waitFor(async () => (await prisma.mediaVariant.findUnique({ where: { id: interrupted.id } })).status === "ready", { timeoutMs: 5000 });
  const resumedVariant = await prisma.mediaVariant.findUnique({ where: { id: interrupted.id } });
  assert.notEqual(resumedVariant.object_key, interruptedKey, "restart recovery must use a fresh immutable object key");
  assert.equal(objectMetadata.get(interruptedKey)?.exists, true, "restart recovery must preserve the old object");

  const existingUpload = await requestImageUpload({
    fileName: "existing.jpg", mimeType: "image/jpeg", ownerId: cat.id, ownerType: "cat",
    sizeBytes: 300, usage: "gallery", bindingVisibility: "hidden",
  });
  const existingSource = Buffer.concat([fixtureJpeg, Buffer.alloc(300 - fixtureJpeg.length)]);
  const sourceChecksum = sha256(existingSource);
  const existingCard = await renderImageVariant(existingSource, await inspectImage(existingSource, "image/jpeg"), "card-v1");
  const cardKey = `media/${existingUpload.media.id}/${sourceChecksum}/card-v1.jpg`;
  const displayKey = `media/${existingUpload.media.id}/${sourceChecksum}/display-v1.jpg`;
  objectMetadata.set(existingUpload.objectKey, { exists: true, contentLength: 300, contentType: "image/jpeg", body: existingSource });
  objectMetadata.set(cardKey, { exists: true, contentLength: existingCard.body.length, contentType: existingCard.mime, body: existingCard.body });
  objectMetadata.set(displayKey, { exists: true, contentLength: 7, contentType: "image/jpeg", body: Buffer.from("corrupt") });
  await completeMediaUpload(existingUpload.media.id, { sizeBytes: 300 });
  await waitFor(async () => (await prisma.mediaVariant.count({ where: { media_id: existingUpload.media.id, status: { in: ["pending", "processing"] } } })) === 0, { timeoutMs: 5000 });
  assert.equal(await prisma.mediaVariant.count({ where: { media_id: existingUpload.media.id, status: "ready" } }), 2, "new attempt keys must avoid all pre-existing objects");
  assert.equal(await prisma.mediaVariant.count({ where: { media_id: existingUpload.media.id, status: "failed" } }), 0);
  assert.equal(variantPutKeys.includes(cardKey) || variantPutKeys.includes(displayKey), false, "existing immutable keys must never be overwritten");
  assert.equal(objectMetadata.get(displayKey).body.toString(), "corrupt");
  const retryRequests = await Promise.all(Array.from({ length: 5 }, () => retryImageVariants(existingUpload.media.id)));
  assert.ok(retryRequests.every((result) => !result.queued), "ready variants must not be retried");
  const recovered = await prisma.mediaVariant.findFirst({ where: { media_id: existingUpload.media.id, name: "display-v1" } });
  assert.notEqual(recovered.object_key, displayKey, "recovery must use a new immutable object key");
  assert.equal(objectMetadata.get(displayKey).body.toString(), "corrupt", "recovery must preserve the old object");
  assert.equal(sha256(objectMetadata.get(recovered.object_key).body), recovered.checksum);
  assert.equal((await retryImageVariants(existingUpload.media.id)).queued, false, "ready variants must not be retried");
  assert.equal(await prisma.mediaVariant.count({ where: { media_id: existingUpload.media.id } }), 2);

  // Inspect the actual signed request path rather than the injected storage client.
  setObjectStorageTestClient(null);
  let versioningState = "never_enabled";
  const originalFetch = globalThis.fetch;
  const originalProvider = config.storage.provider;
  try {
    for (const [provider, header, value] of [
      ["s3", "if-none-match", "*"],
      ["cos", "x-cos-forbid-overwrite", "true"],
    ]) {
      config.storage.provider = provider;
      const signed = createPresignedPutUpload({ objectKey: `verify/${provider}.jpg`, mimeType: "image/jpeg" });
      assert.equal(signed.upload.headers[header], value);
      assert.ok(new URL(signed.upload.url).searchParams.get("X-Amz-SignedHeaders").split(";").includes(header));
      const otherMime = createPresignedPutUpload({ objectKey: `verify/${provider}.jpg`, mimeType: "image/png" });
      assert.notEqual(new URL(signed.upload.url).searchParams.get("X-Amz-Signature"), new URL(otherMime.upload.url).searchParams.get("X-Amz-Signature"), "signed content type must affect the signature");
      let request;
      globalThis.fetch = async (url, options) => {
        if (new URL(url).searchParams.has("versioning")) return new Response("<VersioningConfiguration/>", { status: 200 });
        request = options;
        return new Response(null, { status: 200 });
      };
      await putObject({ objectKey: `verify/${provider}.jpg`, body: fixtureJpeg, contentType: "image/jpeg", forbidOverwrite: true });
      assert.equal(request.headers[header], value);
      assert.ok(request.headers.Authorization.includes(header), "conditional header must participate in internal signing");
      const conditionalSignature = request.headers.Authorization;
      await putObject({ objectKey: `verify/${provider}.jpg`, body: fixtureJpeg, contentType: "image/jpeg" });
      assert.notEqual(request.headers.Authorization, conditionalSignature, "conditional header must change the signature");
      globalThis.fetch = async (url) => new URL(url).searchParams.has("versioning")
        ? new Response("<VersioningConfiguration/>", { status: 200 })
        : new Response(null, { status: 412 });
      await assert.rejects(() => putObject({ objectKey: `verify/${provider}.jpg`, body: fixtureJpeg, contentType: "image/jpeg", forbidOverwrite: true }));
    }
    config.storage.provider = "cos";
    versioningState = "Enabled";
    globalThis.fetch = async (url) => new URL(url).searchParams.has("versioning")
      ? new Response(`<VersioningConfiguration><Status>${versioningState}</Status></VersioningConfiguration>`, { status: 200 })
      : new Response(null, { status: 200 });
    await assert.rejects(() => putObject({ objectKey: "verify/versioned.jpg", body: fixtureJpeg, contentType: "image/jpeg", forbidOverwrite: true }), /versioning prevents conditional immutable writes/);
    versioningState = "denied";
    globalThis.fetch = async (url) => new URL(url).searchParams.has("versioning")
      ? new Response(null, { status: 403 }) : new Response(null, { status: 200 });
    await assert.rejects(() => putObject({ objectKey: "verify/denied.jpg", body: fixtureJpeg, contentType: "image/jpeg", forbidOverwrite: true }), /versioning could not be verified/);
    config.storage.provider = "unsupported";
    assert.throws(() => createPresignedPutUpload({ objectKey: "verify/nope.jpg", mimeType: "image/jpeg" }));
    await assert.rejects(() => putObject({ objectKey: "verify/nope.jpg", body: fixtureJpeg, contentType: "image/jpeg", forbidOverwrite: true }));
  } finally {
    globalThis.fetch = originalFetch;
    config.storage.provider = originalProvider;
  }

  console.info("Media upload integrity verification passed");
} finally {
  setObjectStorageTestClient(null);
  await cleanup();
  await prisma.$disconnect();
}

async function countRunMedia() {
  return prisma.mediaAsset.count({
    where: {
      source_url: { contains: "https://media.verify.example/verify-media/" },
    },
  });
}

async function countActiveVisibleCatCovers(catId) {
  return prisma.mediaBinding.count({
    where: {
      owner_type: "cat",
      owner_id: catId,
      usage: "cover",
      visibility: "visible",
      deleted_at: null,
      media: {
        status: "active",
        deleted_at: null,
      },
    },
  });
}

async function countActiveVisibleCatGallery(catId) {
  return prisma.mediaBinding.count({
    where: {
      owner_type: "cat",
      owner_id: catId,
      usage: "gallery",
      visibility: "visible",
      deleted_at: null,
      media: {
        status: "active",
        deleted_at: null,
      },
    },
  });
}

async function cleanup() {
  await prisma.mediaBinding.deleteMany({
    where: {
      OR: [
        { owner_id: { startsWith: RUN_PREFIX } },
        { media: { source_url: { contains: RUN_PREFIX } } },
      ],
    },
  });
  await prisma.mediaAsset.deleteMany({
    where: { source_url: { contains: "https://media.verify.example/verify-media/" } },
  });
  await prisma.fixedPage.deleteMany({ where: { id: { startsWith: RUN_PREFIX } } });
  await prisma.cat.deleteMany({ where: { id: { startsWith: RUN_PREFIX } } });
}

async function ensureLocalSqliteSchema(databaseUrl) {
  if (!databaseUrl.startsWith("file:")) return;

  const { DatabaseSync } = await import("node:sqlite");
  const sqlitePath = resolveSqlitePath(databaseUrl.slice("file:".length));
  mkdirSync(dirname(sqlitePath), { recursive: true });
  const database = new DatabaseSync(sqlitePath);
  try {
    const hasUsersTable = database
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'users'")
      .get();
    if (hasUsersTable) return;

    const migrationsDir = resolve(
      dirname(fileURLToPath(import.meta.url)),
      "../../prisma/migrations",
    );
    for (const folder of readdirSync(migrationsDir).sort()) {
      const migrationPath = resolve(migrationsDir, folder, "migration.sql");
      if (existsSync(migrationPath)) {
        database.exec(readFileSync(migrationPath, "utf8"));
      }
    }
  } finally {
    database.close();
  }
}

function rmLocalSqlite(databaseUrl) {
  if (!databaseUrl.startsWith("file:")) return;
  const sqlitePath = resolveSqlitePath(databaseUrl.slice("file:".length));
  rmSync(sqlitePath, { force: true });
  rmSync(`${sqlitePath}-journal`, { force: true });
  rmSync(`${sqlitePath}-wal`, { force: true });
  rmSync(`${sqlitePath}-shm`, { force: true });
}

function resolveSqlitePath(rawPath) {
  const normalized = rawPath.trim().replace(/^"|"$/g, "");
  if (isAbsolute(normalized) || /^[A-Za-z]:[\\/]/.test(normalized)) return normalized;

  const prismaDir = resolve(dirname(fileURLToPath(import.meta.url)), "../../prisma");
  return resolve(prismaDir, normalized);
}

async function waitFor(predicate, { timeoutMs = 1000, intervalMs = 10 } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await new Promise((resolveWait) => setTimeout(resolveWait, intervalMs));
  }
  assert.fail("condition was not met before timeout");
}
