import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

const VERIFY_DATABASE_URL = `file:${resolve(dirname(fileURLToPath(import.meta.url)), "../../prisma/environment-media-batch-verify.db")}`;

process.env.DATABASE_URL = VERIFY_DATABASE_URL;
process.env.STORAGE_PROVIDER = "s3";
process.env.STORAGE_BUCKET = "verify-env-media-bucket";
process.env.STORAGE_REGION = "ap-shanghai";
process.env.STORAGE_ACCESS_KEY_ID = "verify-access-key";
process.env.STORAGE_ACCESS_KEY_SECRET = "verify-storage-private-token";
process.env.STORAGE_PUBLIC_BASE_URL = "https://media.verify.example";
process.env.STORAGE_KEY_PREFIX = "verify-env-media";
process.env.STORAGE_MAX_IMAGE_BYTES = "10485760";

rmLocalSqlite(VERIFY_DATABASE_URL);
await ensureLocalSqliteSchema(VERIFY_DATABASE_URL);

const { prisma } = await import("../db/prisma.mjs");
const { verifyImportedImageVariantOutcome } = await import("./imported-image-variant-outcome.verify-helper.mjs");
const { setObjectStorageTestClient } = await import("./object-storage-service.mjs");
const { getFixedPage } = await import("./fixed-page-service.mjs");
const { createMedia, createMediaBinding } = await import("./media-service.mjs");
const {
  EnvironmentMediaBatchImportError,
  assertEnvironmentMediaBatchRuntime,
  createEnvironmentMediaBatchPlan,
  runEnvironmentMediaBatchImport,
  validateEnvironmentMediaSourceFiles,
  validateEnvironmentMediaSourceManifest,
} = await import("./environment-media-batch-importer.mjs");

const RUN_PREFIX = "verify-environment-media-batch";
const SOURCE_BATCH_ID = "environment-media-verify-batch";
const ENVIRONMENT_PAGE_ID = "fixed-page-environment";
const MATERNITY_SLOT = "environment:maternity";
const PUBLIC_SLOT = "environment:public-area";
const MEDICAL_SLOT = "environment:medical";
const sourceDir = mkdtempSync(join(tmpdir(), "starlitsky-env-media-"));
const objectMetadata = new Map();
const putObjectKeys = [];
const deletedObjectKeys = [];
let failPutForSourceItemId = "";

setObjectStorageTestClient({
  headObject({ objectKey }) {
    return objectMetadata.get(objectKey) ?? { exists: false };
  },
  getObject({ objectKey }) {
    const stored = objectMetadata.get(objectKey);
    return stored?.body ? { ...stored, body: stored.body } : { exists: false };
  },
  putObject({ objectKey, body, contentType }) {
    if (objectMetadata.has(objectKey)) throw new Error("object_already_exists");
    objectMetadata.set(objectKey, { exists: true, body, contentLength: body.length, contentType });
    return { written: true };
  },
  deleteObject({ objectKey }) {
    deletedObjectKeys.push(objectKey);
    objectMetadata.delete(objectKey);
    return { deleted: true, missing: false };
  },
});

globalThis.fetch = async (url, options = {}) => {
  assert.equal(options.method, "PUT", "batch importer must only perform presigned PUT requests");
  const uploadUrl = new URL(url);
  const objectKey = decodeURIComponent(uploadUrl.pathname.replace(/^\/+/, ""));
  const body = Buffer.from(options.body);
  const sourceItemId = String(options.headers?.["x-verify-source-item-id"] ?? "");
  if (sourceItemId && sourceItemId === failPutForSourceItemId) {
    return new Response(null, { status: 503 });
  }
  putObjectKeys.push(objectKey);
  objectMetadata.set(objectKey, {
    body,
    contentLength: body.length,
    contentType: options.headers?.["content-type"] ?? "image/jpeg",
    etag: `"${createHash("md5").update(body).digest("hex")}"`,
    exists: true,
  });
  return new Response(null, { status: 200 });
};

try {
  const manifest = await createFixtureManifest(sourceDir);
  assert.equal(validateEnvironmentMediaSourceManifest(manifest), true);
  const pageBindManifest = JSON.parse(readFileSync(resolve(
    dirname(fileURLToPath(import.meta.url)),
    "../../../../docs/media-source-manifests/environment-2026-09-05-page-bind.json",
  ), "utf8"));
  assert.equal(validateEnvironmentMediaSourceManifest(pageBindManifest), true);
  assert.deepEqual(
    pageBindManifest.items.map((item) => item.targetRoomId),
    [
      "environment-room-common-living",
      "environment-room-care-medical",
      "environment-room-nursery-newborn",
      "environment-room-nursery-newborn",
      "environment-room-nursery-newborn",
    ],
  );

  assert.throws(
    () => validateEnvironmentMediaSourceFiles({ manifest }),
    EnvironmentMediaBatchImportError,
    "source-dir missing should fail closed",
  );
  assertSourceValidationFailure(manifest, { filename: "missing-public-area.jpg" }, "filename mismatch");
  assertSourceValidationFailure(manifest, { sha256: "0".repeat(64) }, "SHA mismatch");
  assertSourceValidationFailure(manifest, { sizeBytes: manifest.items[0].sizeBytes + 1 }, "size mismatch");
  assertSourceValidationFailure(manifest, { width: manifest.items[0].width + 1 }, "dimension mismatch");

  assert.throws(
    () => assertEnvironmentMediaBatchRuntime({ databaseUrl: "" }),
    EnvironmentMediaBatchImportError,
    "missing DATABASE_URL must fail",
  );
  assert.throws(
    () => assertEnvironmentMediaBatchRuntime({ databaseUrl: "postgresql://example.invalid/db" }),
    EnvironmentMediaBatchImportError,
    "non-SQLite target must fail",
  );
  assert.throws(
    () =>
      assertEnvironmentMediaBatchRuntime({
        databaseUrl: "file:/opt/starlitsky/data/starlitsky.sqlite",
      }),
    EnvironmentMediaBatchImportError,
    "production-like target must require explicit confirmation",
  );
  assert.equal(
    assertEnvironmentMediaBatchRuntime({
      confirmProduction: true,
      databaseUrl: "file:/opt/starlitsky/data/starlitsky.sqlite",
    }).isProductionTarget,
    true,
    "confirmed production-like target should be classified",
  );
  await assert.rejects(
    () => runEnvironmentMediaBatchImport({ apply: true, client: prisma, manifest, sourceDir, runtimeContext: {} }),
    EnvironmentMediaBatchImportError,
    "apply must require a validated runtime context",
  );

  await cleanup();
  await seedEnvironmentContentJson();
  const beforeDryRun = await countAllTables();
  const existingOnlyFixture = {
    ...manifest,
    items: manifest.items.slice(0, 5).map((item, index) => ({
      ...item,
      contentImageId: pageBindManifest.items[index].contentImageId,
      id: pageBindManifest.items[index].id,
    })),
    reuseExistingOnly: true,
    sourceBatchId: pageBindManifest.sourceBatchId,
  };
  const missingExistingPlan = await createEnvironmentMediaBatchPlan({
    client: prisma, manifest: existingOnlyFixture, sourceDir,
  });
  assert.equal(missingExistingPlan.summary.objectsToUpload, 0);
  assert.equal(missingExistingPlan.conflicts.filter((conflict) =>
    conflict.kind === "existing-only-media-missing").length, 5);
  await assert.rejects(
    () => runEnvironmentMediaBatchImport({
      apply: true,
      client: prisma,
      manifest: existingOnlyFixture,
      runtimeContext: assertEnvironmentMediaBatchRuntime(),
      sourceDir,
    }),
    EnvironmentMediaBatchImportError,
  );
  assert.deepEqual(await countAllTables(), beforeDryRun);
  const dryRun = await runEnvironmentMediaBatchImport({
    client: prisma,
    manifest,
    runtimeContext: assertEnvironmentMediaBatchRuntime(),
    sourceDir,
  });
  assert.equal(dryRun.mode, "dry-run", "normal invocation must default to dry-run");
  assert.equal(dryRun.items.length, 10);
  assert.equal(dryRun.summary.objectsToUpload, 10);
  assert.equal(dryRun.summary.contentJsonReferencesToAppend, 10);
  assert.equal(dryRun.summary.remoteDeletes, 0);
  assert.deepEqual(dryRun.summary.beforeCounts, beforeDryRun);
  assert.deepEqual(await countAllTables(), beforeDryRun, "dry-run must not mutate the DB");
  assert.equal(putObjectKeys.length, 0, "dry-run must not perform network PUT");
  assertNoSecretLikeOutput(dryRun);

  const backupDir = join(sourceDir, "backups");
  const fakeSqlite3 = createFakeSqlite3Command(sourceDir);
  const beforeBackupFailure = await countAllTables();
  await assert.rejects(
    () =>
      runEnvironmentMediaBatchImport({
        apply: true,
        client: prisma,
        manifest,
        putObject: putWithSourceItemHeader,
        runtimeContext: assertEnvironmentMediaBatchRuntime({
          confirmProduction: true,
          databaseUrl: VERIFY_DATABASE_URL,
          nodeEnv: "production",
          sqliteBackupCommand: join(sourceDir, "missing-sqlite3"),
          sqliteBackupDir: backupDir,
        }),
        sourceDir,
      }),
    EnvironmentMediaBatchImportError,
    "backup failure must abort before production mutations",
  );
  assert.deepEqual(await countAllTables(), beforeBackupFailure, "backup failure must not mutate the DB");
  assert.equal(putObjectKeys.length, 0, "backup failure must happen before any COS PUT");

  await seedExistingVisibleBindings();
  const beforeApply = await countAllTables();
  failPutForSourceItemId = "P07";
  await assert.rejects(
    () =>
      runEnvironmentMediaBatchImport({
        apply: true,
        client: prisma,
        manifest,
        putObject: putWithSourceItemHeader,
        runtimeContext: assertEnvironmentMediaBatchRuntime(),
        sourceDir,
      }),
    EnvironmentMediaBatchImportError,
    "partial upload failure should fail closed",
  );
  failPutForSourceItemId = "";
  assert.equal(await countVisibleMaternityBindingsWithPrefix("legacy-maternity"), 1);
  assert.equal(await countImporterBindings(manifest, "hidden"), 0);
  assert.equal(await countImporterBindings(manifest, "visible"), 6);
  assert.equal(await countEnvironmentRoomImages("environment-room-nursery-newborn"), 0);
  assert.equal(deletedObjectKeys.length, 0, "partial failure must not delete remote objects");

  const applyResult = await runEnvironmentMediaBatchImport({
    apply: true,
    client: prisma,
    manifest,
    putObject: putWithSourceItemHeader,
    runtimeContext: assertEnvironmentMediaBatchRuntime({
      confirmProduction: true,
      databaseUrl: VERIFY_DATABASE_URL,
      nodeEnv: "production",
      sqliteBackupCommand: fakeSqlite3.command,
      sqliteBackupCommandArgs: fakeSqlite3.args,
      sqliteBackupDir: backupDir,
    }),
    sourceDir,
  });
  assert.equal(applyResult.mode, "apply");
  assert.equal(applyResult.conflicts.length, 0);
  assert.match(
    applyResult.applyResult.productionBackupPath,
    /environment-media-batch-verify\.db-environment-media-\d{4}-\d{2}-\d{2}T/,
    "production apply must create a named online SQLite backup",
  );
  assertSqliteBackupIntegrity(applyResult.applyResult.productionBackupPath);
  assert.equal(applyResult.applyResult.uploadedCount, 4, "rerun should upload only the missing items");
  assert.equal(applyResult.applyResult.contentJsonReferencesAppended, 10);
  assert.equal(applyResult.summary.remoteDeletes, 0);
  assert.equal(await countVisibleMaternityBindingsWithPrefix("legacy-maternity"), 1);
  assert.equal(await countImporterBindings(manifest, "visible"), 10);
  assert.equal(await prisma.mediaVariant.count({ where: { status: "ready" } }), 20, "all ten imported images need both verified variants");
  assert.deepEqual(await listVisibleMaternitySortOrders(), [110, 120, 130]);
  assert.equal(await countActiveLegacyMaternityAssets(), 1, "old MediaAsset must remain active");
  assert.equal(await countVisibleAboutBindingsOnLegacySharedAsset(), 1);
  assert.equal(await countVisibleSlotBindings(PUBLIC_SLOT), 5, "public-area append semantics must preserve old bindings");
  assert.equal(await countVisibleSlotBindings(MEDICAL_SLOT), 4, "medical append semantics must preserve old bindings");
  assert.equal(await countVisibleSlotBindings(MATERNITY_SLOT), 4, "maternity append semantics must preserve old bindings");
  assert.equal(await countEnvironmentRoomImages("environment-room-common-garden"), 3);
  assert.equal(await countEnvironmentRoomImages("environment-room-common-living"), 1);
  assert.equal(await countEnvironmentRoomImages("environment-room-nursery-newborn"), 3);
  assert.equal(await countEnvironmentRoomImages("environment-room-care-medical"), 1);
  assert.equal(await countEnvironmentRoomImages("environment-room-care-grooming"), 1);
  assert.equal(await countEnvironmentRoomImages("environment-room-care-isolation"), 1);
  assert.equal(deletedObjectKeys.length, 0, "successful append must not delete remote objects");

  const afterFirstApply = await countAllTables();
  const secondApply = await runEnvironmentMediaBatchImport({
    apply: true,
    client: prisma,
    manifest,
    putObject: putWithSourceItemHeader,
    runtimeContext: assertEnvironmentMediaBatchRuntime(),
    sourceDir,
  });
  assert.equal(secondApply.applyResult.uploadedCount, 0, "second apply must be idempotent");
  assert.equal(secondApply.applyResult.imageVariantStatus, "complete");
  const variantMediaId = secondApply.items[0].mediaId;
  await prisma.mediaVariant.updateMany({ where: { media_id: variantMediaId, name: "card-v1" }, data: { status: "failed" } });
  const partialApply = await runEnvironmentMediaBatchImport({ apply: true, client: prisma, manifest, runtimeContext: assertEnvironmentMediaBatchRuntime(), sourceDir });
  assert.equal(partialApply.applyResult.imageVariantStatus, "partial");
  assert.equal(partialApply.applyResult.imageVariantFailedCount, 1);
  assert.deepEqual(partialApply.applyResult.imageVariantFailedMediaIds, [variantMediaId]);
  assert.equal((await prisma.mediaAsset.findUnique({ where: { id: variantMediaId } })).status, "active");
  await prisma.mediaVariant.updateMany({ data: { status: "failed" } });
  const failedApply = await runEnvironmentMediaBatchImport({ apply: true, client: prisma, manifest, runtimeContext: assertEnvironmentMediaBatchRuntime(), sourceDir });
  assert.equal(failedApply.applyResult.imageVariantStatus, "failed");
  assert.equal(failedApply.applyResult.imageVariantFailedCount, 20);
  await prisma.mediaVariant.updateMany({ data: { status: "ready" } });
  assert.equal(secondApply.applyResult.contentJsonReferencesAppended, 0, "second apply must not duplicate content refs");
  assert.deepEqual(await countAllTables(), afterFirstApply, "second apply must not duplicate rows");
  assert.equal(
    secondApply.items.every((item) => item.action === "noop"),
    true,
    "matching active importer identities should become noop",
  );

  const sampleImported = await prisma.mediaAsset.findFirst({
    where: { checksum: manifest.items[0].sha256, deleted_at: null },
  });
  assert.equal(
    sampleImported?.metadata_json?.environmentMediaBatch?.sourceItemId,
    manifest.items[0].id,
    "item provenance metadata must be persisted",
  );
  assert.equal(
    sampleImported?.metadata_json?.upload?.completedAt ? true : false,
    true,
    "upload must complete through pending upload metadata",
  );

  await createConflictingImporterAsset(manifest.items[0]);
  const conflictPlan = await createEnvironmentMediaBatchPlan({ client: prisma, manifest, sourceDir });
  assert.equal(
    conflictPlan.conflicts.some((conflict) => conflict.kind === "same-source-item-different-sha"),
    true,
    "same source item with different SHA must conflict",
  );
  await prisma.mediaAsset.deleteMany({ where: { source_url: "verify-conflict://different-sha" } });

  const environmentPage = await getFixedPage("environment", { includeHidden: true });
  const mapped = mapFixedPageMediaForVerify("environment", environmentPage.mediaAssets);
  assert.equal(mapped.environmentSlots.publicArea.length, 5);
  assert.equal(mapped.environmentSlots.medical.length, 4);
  assert.equal(mapped.environmentSlots.maternity.length, 4);
  assert.deepEqual(
    mapped.environmentSlots.maternity.map((item) => item.sortOrder),
    [5, 110, 120, 130],
    "fixed-page public DTO should keep environment slots sorted",
  );
  assert.equal(
    mapped.galleryMedia.some((item) => item.usage === MATERNITY_SLOT),
    false,
    "ordinary gallery behavior must not duplicate slotted environment media",
  );
  assertNoDisallowedMutation(beforeApply, await countAllTables());
  assertNoSecretLikeOutput(secondApply);

  await verifyImportedImageVariantOutcome({
    client: prisma,
    mediaId: variantMediaId,
    runImport: () => runEnvironmentMediaBatchImport({
      apply: true, client: prisma, manifest,
      runtimeContext: assertEnvironmentMediaBatchRuntime(), sourceDir,
    }),
  });

  const existingMediaIds = [];
  for (const [index, item] of existingOnlyFixture.items.entries()) {
    const media = await prisma.mediaAsset.findFirst({
      where: { checksum: item.sha256, deleted_at: null, status: "active" },
    });
    assert.ok(media, `fixture media ${item.id} must exist`);
    existingMediaIds.push(media.id);
    await prisma.mediaAsset.update({
      where: { id: media.id },
      data: {
        metadata_json: {
          ...media.metadata_json,
          environmentMediaBatch: {
            ...media.metadata_json.environmentMediaBatch,
            sourceBatchId: existingOnlyFixture.sourceBatchId,
            sourceItemId: existingOnlyFixture.items[index].id,
          },
        },
      },
    });
  }
  const pageBeforeBind = await prisma.fixedPage.findUnique({ where: { id: ENVIRONMENT_PAGE_ID } });
  const contentWithoutFive = structuredClone(pageBeforeBind.content_json);
  for (const section of contentWithoutFive.sections) {
    for (const room of section.rooms) {
      room.images = room.images.filter((image) => !existingMediaIds.includes(image.imageId));
    }
  }
  await prisma.fixedPage.update({
    where: { id: ENVIRONMENT_PAGE_ID },
    data: { content_json: contentWithoutFive },
  });
  const existingOnlyPlan = await createEnvironmentMediaBatchPlan({
    client: prisma, manifest: existingOnlyFixture, sourceDir,
  });
  assert.equal(existingOnlyPlan.conflicts.length, 0);
  assert.equal(existingOnlyPlan.summary.assetsToReuse, 5);
  assert.equal(existingOnlyPlan.summary.objectsToUpload, 0);
  assert.equal(existingOnlyPlan.summary.contentJsonReferencesToAppend, 5);
  const beforeExistingOnlyApply = await countAllTables();
  const putCountBeforeExistingOnlyApply = putObjectKeys.length;
  const existingOnlyApply = await runEnvironmentMediaBatchImport({
    apply: true,
    client: prisma,
    manifest: existingOnlyFixture,
    runtimeContext: assertEnvironmentMediaBatchRuntime(),
    sourceDir,
  });
  assert.equal(existingOnlyApply.applyResult.uploadedCount, 0);
  assert.equal(existingOnlyApply.applyResult.contentJsonReferencesAppended, 5);
  assert.equal(putObjectKeys.length, putCountBeforeExistingOnlyApply);
  assert.deepEqual(await countAllTables(), beforeExistingOnlyApply);
  const existingOnlyRepeat = await runEnvironmentMediaBatchImport({
    apply: true,
    client: prisma,
    manifest: existingOnlyFixture,
    runtimeContext: assertEnvironmentMediaBatchRuntime(),
    sourceDir,
  });
  assert.equal(existingOnlyRepeat.applyResult.contentJsonReferencesAppended, 0);
  assert.deepEqual(await countAllTables(), beforeExistingOnlyApply);

  console.info("Environment media batch verification passed");
} finally {
  setObjectStorageTestClient(null);
  await cleanup();
  await prisma.$disconnect();
  rmLocalSqlite(VERIFY_DATABASE_URL);
  rmSync(sourceDir, { recursive: true, force: true });
}

async function createFixtureManifest(dir) {
  const entries = [
    ["P01", "P01-yard-1.jpg", PUBLIC_SLOT, "environment-zone-common", "environment-room-common-garden", 110, 671, 507, 11],
    ["P02", "P02-yard-2.jpg", PUBLIC_SLOT, "environment-zone-common", "environment-room-common-garden", 120, 671, 507, 12],
    ["P03", "P03-yard-3.jpg", PUBLIC_SLOT, "environment-zone-common", "environment-room-common-garden", 130, 1706, 1279, 13],
    ["P04", "P04-first-floor-common-area.jpg", PUBLIC_SLOT, "environment-zone-common", "environment-room-common-living", 140, 1279, 1706, 14],
    ["P05", "P05-maternity-1.jpg", MATERNITY_SLOT, "environment-zone-nursery", "environment-room-nursery-newborn", 110, 1706, 1279, 15],
    ["P06", "P06-maternity-2.jpg", MATERNITY_SLOT, "environment-zone-nursery", "environment-room-nursery-newborn", 120, 1706, 1279, 16],
    ["P07", "P07-maternity-3.jpg", MATERNITY_SLOT, "environment-zone-nursery", "environment-room-nursery-newborn", 130, 1279, 1706, 17],
    ["P08", "P08-medical-room.jpg", MEDICAL_SLOT, "environment-zone-care", "environment-room-care-medical", 110, 1279, 1706, 18],
    ["P09", "P09-grooming-room.jpg", MEDICAL_SLOT, "environment-zone-care", "environment-room-care-grooming", 120, 1706, 1279, 19],
    ["P10", "P10-isolation-room.jpg", MEDICAL_SLOT, "environment-zone-care", "environment-room-care-isolation", 130, 2048, 1536, 20],
  ];
  const items = await Promise.all(entries.map(
    async ([id, filename, businessSlot, targetSectionId, targetRoomId, sortOrder, width, height, pad]) => {
      const buffer = await sharp({ create: { width, height, channels: 3, background: { r: pad, g: 80, b: 120 } } }).jpeg({ quality: 82 }).toBuffer();
      writeFileSync(join(dir, filename), buffer);
      return {
        binaryCommittedToGit: false,
        businessSlot,
        contentImageId: `environment-verify-${id}`,
        filename,
        height,
        id,
        intendedAltLabel: `${id} alt`,
        intendedTitle: `${id} title`,
        replacementMode: "append-or-manual-bind",
        replacementSet: false,
        sha256: createHash("sha256").update(buffer).digest("hex"),
        sizeBytes: buffer.length,
        sortOrder,
        targetRoomId,
        targetSectionId,
        uploadedToCos: false,
        width,
      };
    },
  ));
  return {
    binaryCommittedToGit: false,
    items,
    page: { ownerId: ENVIRONMENT_PAGE_ID, ownerType: "fixed_page", slug: "environment" },
    sourceBatchId: SOURCE_BATCH_ID,
    uploadedToCos: false,
    version: 1,
  };
}

function createFakeSqlite3Command(dir) {
  const fakeCliPath = join(dir, "fake-sqlite3.mjs");
  writeFileSync(
    fakeCliPath,
    [
      'import { readFileSync, writeFileSync } from "node:fs";',
      'import { DatabaseSync } from "node:sqlite";',
      "const databasePath = process.argv[2];",
      'const input = readFileSync(0, "utf8");',
      "if (!databasePath) process.exit(2);",
      "if (input.includes('.backup')) {",
      "  const match = input.match(/\\.backup\\s+'([^']+)'/);",
      "  if (!match) process.exit(3);",
      "  const database = new DatabaseSync(databasePath);",
      "  const snapshot = database.serialize();",
      "  database.close();",
      "  writeFileSync(match[1], Buffer.from(snapshot));",
      "  process.exit(0);",
      "}",
      "if (/PRAGMA\\s+quick_check/i.test(input)) {",
      "  const database = new DatabaseSync(databasePath);",
      "  const check = database.prepare('PRAGMA quick_check').get();",
      "  const count = database.prepare('SELECT count(*) AS count FROM sqlite_master').get().count;",
      "  database.close();",
      "  process.stdout.write(`${Object.values(check)[0]}\\n${count}\\n`);",
      "  process.exit(0);",
      "}",
      "process.exit(4);",
      "",
    ].join("\n"),
  );
  chmodSync(fakeCliPath, 0o755);
  return { args: [fakeCliPath], command: process.execPath };
}

function assertSqliteBackupIntegrity(backupPath) {
  assert.equal(typeof backupPath, "string", "production backup path must be returned");
  assert.equal(existsSync(backupPath), true, "production backup file must exist");
  const database = new DatabaseSync(backupPath);
  try {
    assert.equal(Object.values(database.prepare("PRAGMA quick_check").get())[0], "ok");
    assert.equal(
      database.prepare("SELECT count(*) AS count FROM fixed_pages").get().count >= 1,
      true,
      "production backup must be queryable as SQLite",
    );
  } finally {
    database.close();
  }
}

function assertSourceValidationFailure(manifest, patch, label) {
  const changed = structuredClone(manifest);
  Object.assign(changed.items[0], patch);
  assert.throws(
    () => validateEnvironmentMediaSourceFiles({ manifest: changed, sourceDir }),
    EnvironmentMediaBatchImportError,
    `${label} should fail before mutation`,
  );
}

async function seedEnvironmentContentJson() {
  await prisma.fixedPage.update({
    where: { id: ENVIRONMENT_PAGE_ID },
    data: {
      content_json: {
        sections: [
          {
            id: "environment-zone-common",
            rooms: [
              { id: "environment-room-common-living", images: [], title: "客厅活动区" },
              { id: "environment-room-common-garden", images: [], title: "庭院 / 下沉院" },
            ],
            title: "公共活动区",
          },
          {
            id: "environment-zone-nursery",
            rooms: [
              { id: "environment-room-nursery-pregnancy", images: [], title: "孕猫房" },
              { id: "environment-room-nursery-newborn", images: [], title: "育婴房 / 母婴房" },
            ],
            title: "母婴区",
          },
          {
            id: "environment-zone-care",
            rooms: [
              { id: "environment-room-care-isolation", images: [], title: "隔离房" },
              { id: "environment-room-care-medical", images: [], title: "医疗间" },
              { id: "environment-room-care-grooming", images: [], title: "洗护间" },
            ],
            title: "隔离房 · 医疗间 · 洗护间",
          },
        ],
      },
      status: "published",
    },
  });
}

async function seedExistingVisibleBindings() {
  const legacyPublic = await createLegacyImage("legacy-public", PUBLIC_SLOT, 10);
  const legacyMedical = await createLegacyImage("legacy-medical", MEDICAL_SLOT, 10);
  const legacyMaternity = await createLegacyImage("legacy-maternity", MATERNITY_SLOT, 5);
  await createMediaBinding(legacyMaternity.id, {
    ownerId: "fixed-page-about",
    ownerType: "fixed_page",
    sortOrder: 10,
    usage: "gallery",
    visibility: "visible",
  });
  assert.ok(legacyPublic.id && legacyMedical.id);
}

function createLegacyImage(id, usage, sortOrder) {
  return createMedia({
    altText: `${id} alt`,
    kind: "image",
    ownerId: ENVIRONMENT_PAGE_ID,
    ownerType: "fixed_page",
    sourceUrl: `verify-legacy://${id}`,
    sortOrder,
    status: "active",
    title: `${id} title`,
    usage,
  });
}

async function putWithSourceItemHeader({ filePath, mimeType, upload }) {
  const sourceItemId = inferSourceItemId(filePath);
  const response = await fetch(upload.url, {
    body: readFileSync(filePath),
    headers: { ...upload.headers, "content-type": mimeType, "x-verify-source-item-id": sourceItemId },
    method: upload.method,
  });
  if (!response.ok) {
    throw new EnvironmentMediaBatchImportError("Object storage PUT failed.", {
      statusCode: response.status,
    });
  }
}

function inferSourceItemId(filePath) {
  const match = basename(filePath).match(/^(P\d{2})-/);
  return match ? match[1] : "";
}

async function createConflictingImporterAsset(sourceItem) {
  await createMedia({
    checksum: "f".repeat(64),
    kind: "image",
    metadataJson: {
      environmentMediaBatch: {
        businessSlot: sourceItem.businessSlot,
        importer: "environment-media-batch",
        sha256: "f".repeat(64),
        sourceBatchId: SOURCE_BATCH_ID,
        sourceFilename: sourceItem.filename,
        sourceItemId: sourceItem.id,
      },
      upload: {
        objectKey: "verify-env-media/conflict.jpg",
        verifiedAt: new Date().toISOString(),
      },
    },
    mimeType: "image/jpeg",
    ownerId: ENVIRONMENT_PAGE_ID,
    ownerType: "fixed_page",
    sourceUrl: "verify-conflict://different-sha",
    status: "active",
    usage: sourceItem.businessSlot,
  });
}

async function countVisibleSlotBindings(usage) {
  return prisma.mediaBinding.count({
    where: {
      deleted_at: null,
      owner_id: ENVIRONMENT_PAGE_ID,
      owner_type: "fixed_page",
      usage,
      visibility: "visible",
    },
  });
}

async function countImporterBindings(manifest, visibility) {
  const sourceItemIds = manifest.items.map((item) => item.id);
  const assets = await prisma.mediaAsset.findMany({
    where: { deleted_at: null },
    include: { bindings: true },
  });
  return assets.filter((asset) => {
    const sourceItemId = asset.metadata_json?.environmentMediaBatch?.sourceItemId;
    return (
      asset.status === "active" &&
      sourceItemIds.includes(sourceItemId) &&
      asset.bindings.some(
        (binding) =>
          binding.owner_id === ENVIRONMENT_PAGE_ID &&
          binding.visibility === visibility &&
          binding.deleted_at == null,
      )
    );
  }).length;
}

function countVisibleMaternityBindingsWithPrefix(prefix) {
  return prisma.mediaBinding.count({
    where: {
      deleted_at: null,
      owner_id: ENVIRONMENT_PAGE_ID,
      owner_type: "fixed_page",
      usage: MATERNITY_SLOT,
      visibility: "visible",
      media: { source_url: { startsWith: `verify-legacy://${prefix}` } },
    },
  });
}

function countArchivedMaternityBindingsWithPrefix(prefix) {
  return prisma.mediaBinding.count({
    where: {
      deleted_at: { not: null },
      owner_id: ENVIRONMENT_PAGE_ID,
      owner_type: "fixed_page",
      usage: MATERNITY_SLOT,
      visibility: "archived",
      media: { source_url: { startsWith: `verify-legacy://${prefix}` } },
    },
  });
}

function countActiveLegacyMaternityAssets() {
  return prisma.mediaAsset.count({
    where: {
      deleted_at: null,
      source_url: "verify-legacy://legacy-maternity",
      status: "active",
    },
  });
}

function countVisibleAboutBindingsOnLegacySharedAsset() {
  return prisma.mediaBinding.count({
    where: {
      deleted_at: null,
      owner_id: "fixed-page-about",
      owner_type: "fixed_page",
      usage: "gallery",
      visibility: "visible",
      media: { source_url: "verify-legacy://legacy-maternity" },
    },
  });
}

async function listVisibleMaternitySortOrders() {
  const assets = await prisma.mediaAsset.findMany({
    where: { deleted_at: null },
    include: {
      bindings: {
        where: {
          deleted_at: null,
          owner_id: ENVIRONMENT_PAGE_ID,
          owner_type: "fixed_page",
          usage: MATERNITY_SLOT,
          visibility: "visible",
        },
      },
    },
  });
  return assets
    .filter((asset) => asset.status === "active" && asset.metadata_json?.environmentMediaBatch?.sourceBatchId === SOURCE_BATCH_ID)
    .flatMap((asset) => asset.bindings)
    .sort((left, right) => left.sort_order - right.sort_order)
    .map((binding) => binding.sort_order);
}

async function countEnvironmentRoomImages(roomId) {
  const page = await prisma.fixedPage.findUnique({ where: { id: ENVIRONMENT_PAGE_ID } });
  const sections = Array.isArray(page?.content_json?.sections) ? page.content_json.sections : [];
  for (const section of sections) {
    const rooms = Array.isArray(section?.rooms) ? section.rooms : [];
    const room = rooms.find((item) => item?.id === roomId);
    if (room) return Array.isArray(room.images) ? room.images.length : 0;
  }
  return 0;
}

async function countAllTables() {
  const models = [
    "mediaAsset",
    "mediaBinding",
    "user",
    "userRole",
    "userSession",
    "parentProfile",
    "parentInvite",
    "parentApplication",
    "parentCatLink",
    "selectionApplication",
    "post",
    "postCat",
    "postLitter",
    "comment",
    "postLike",
    "cat",
    "breedingCatProfile",
    "kittenProfile",
    "litter",
    "fixedPage",
  ];
  return Object.fromEntries(
    await Promise.all(models.map(async (model) => [model, prisma[model]?.count ? await prisma[model].count() : null])),
  );
}

function assertNoDisallowedMutation(before, after) {
  for (const model of [
    "user",
    "userRole",
    "userSession",
    "parentProfile",
    "parentInvite",
    "parentApplication",
    "parentCatLink",
    "selectionApplication",
    "post",
    "postCat",
    "postLitter",
    "comment",
    "postLike",
    "cat",
    "breedingCatProfile",
    "kittenProfile",
    "litter",
  ]) {
    assert.equal(after[model], before[model], `${model} must not be mutated`);
  }
}

function assertNoSecretLikeOutput(value) {
  const text = JSON.stringify(value);
  assert.equal(text.includes("verify-storage-private-token"), false, "secret key must not appear in plan output");
  assert.equal(text.includes("X-Amz-Signature"), false, "signed URL data must not appear in plan output");
  assert.equal(text.includes("Authorization"), false, "authorization headers must not appear in plan output");
  assert.equal(text.includes("verify-access-key"), false, "access key must not appear in plan output");
}

async function cleanup() {
  await prisma.mediaBinding.deleteMany({
    where: {
      OR: [
        { owner_id: ENVIRONMENT_PAGE_ID },
        { owner_id: "fixed-page-about" },
        { media: { source_url: { startsWith: "verify-legacy://" } } },
        { media: { source_url: { startsWith: "https://media.verify.example/verify-env-media/" } } },
        { media: { source_url: "verify-conflict://different-sha" } },
      ],
    },
  });
  await prisma.mediaAsset.deleteMany({
    where: {
      OR: [
        { source_url: { startsWith: "verify-legacy://" } },
        { source_url: { startsWith: "https://media.verify.example/verify-env-media/" } },
        { source_url: "verify-conflict://different-sha" },
      ],
    },
  });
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

    const migrationsDir = resolve(dirname(fileURLToPath(import.meta.url)), "../../prisma/migrations");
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

function mapFixedPageMediaForVerify(slug, mediaAssets = []) {
  const images = mediaAssets
    .filter((item) => item.kind === "image" && (item.sourceUrl || item.thumbnailUrl))
    .sort(
      (left, right) =>
        left.sortOrder - right.sortOrder ||
        left.usage.localeCompare(right.usage) ||
        left.id.localeCompare(right.id),
    );
  const coverMedia = images.find((item) => item.usage === "cover") ?? null;
  const environmentSlots = {
    maternity: images.filter((item) => item.usage === MATERNITY_SLOT),
    publicArea: images.filter((item) => item.usage === PUBLIC_SLOT),
    medical: images.filter((item) => item.usage === MEDICAL_SLOT),
  };
  const slottedIds = new Set(Object.values(environmentSlots).flat().map((item) => item.id));
  return {
    coverMedia,
    environmentSlots,
    galleryMedia: images.filter((item) => {
      if (coverMedia && item.id === coverMedia.id && item.usage === coverMedia.usage) return false;
      if (slug === "environment" && slottedIds.has(item.id)) return false;
      return ![MATERNITY_SLOT, PUBLIC_SLOT, MEDICAL_SLOT].includes(item.usage);
    }),
  };
}
