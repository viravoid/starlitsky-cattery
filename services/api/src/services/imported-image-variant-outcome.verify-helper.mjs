import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import {
  imageVariantImportExitCode,
  importedImageVariantOutcome,
} from "./imported-image-variant-outcome.mjs";

export async function verifyImportedImageVariantOutcome({ client, mediaId, runImport }) {
  const media = await client.mediaAsset.findUniqueOrThrow({ where: { id: mediaId } });
  const currentWhere = { media_id: mediaId, source_checksum: media.checksum };
  const original = await client.mediaVariant.findMany({ where: currentWhere });
  assert.deepEqual(original.map((row) => row.name).sort(), ["card-v1", "display-v1"]);
  const baseline = (await runImport()).applyResult;
  assert.equal(baseline.imageVariantStatus, "complete");
  assert.equal(baseline.imageVariantReadyCount, baseline.imageVariantExpectedCount);
  assert.equal(baseline.imageVariantMissingCount, 0);

  const restore = async () => {
    await client.mediaVariant.deleteMany({ where: { media_id: mediaId } });
    await client.mediaVariant.createMany({ data: original });
  };
  const outcome = async () => (await runImport()).applyResult;
  const assertMissing = (result, count) => {
    assert.equal(result.imageVariantStatus, "incomplete");
    assert.equal(result.imageVariantMissingCount, count);
    assert.ok(result.imageVariantMissingMediaIds.includes(mediaId));
    assert.equal(result.imageVariantExpectedCount, baseline.imageVariantExpectedCount);
    assert.equal(imageVariantImportExitCode(result.imageVariantStatus), 1);
  };

  try {
    await client.mediaAsset.update({
      where: { id: mediaId },
      data: {
        metadata_json: {
          ...media.metadata_json,
          upload: { ...media.metadata_json.upload, verifiedAt: null },
        },
      },
    });
    await client.mediaVariant.deleteMany({ where: currentWhere });
    assert.equal(
      (await client.mediaAsset.findUniqueOrThrow({ where: { id: mediaId } })).metadata_json.upload
        .verifiedAt,
      null,
    );
    assert.equal(await client.mediaVariant.count({ where: currentWhere }), 0);
    assertMissing(await outcome(), 2);
    await restore();

    await client.mediaVariant.deleteMany({ where: { ...currentWhere, name: "display-v1" } });
    assertMissing(await outcome(), 1);
    await restore();

    await client.mediaVariant.deleteMany({ where: { ...currentWhere, name: "card-v1" } });
    assertMissing(await outcome(), 1);
    await restore();

    await client.mediaVariant.updateMany({
      where: currentWhere,
      data: { source_checksum: `old-${media.checksum}` },
    });
    assertMissing(await outcome(), 2);
    await restore();

    for (const status of ["pending", "processing"]) {
      await client.mediaVariant.updateMany({
        where: { ...currentWhere, name: "card-v1" },
        data: { status },
      });
      const result = await outcome();
      assert.equal(result.imageVariantStatus, "incomplete");
      assert.equal(result.imageVariantUnfinishedCount, 1);
      assert.equal(imageVariantImportExitCode(result.imageVariantStatus), 1);
      await restore();
    }

    await client.mediaVariant.updateMany({
      where: { ...currentWhere, name: "card-v1" },
      data: { status: "failed" },
    });
    let result = await outcome();
    assert.equal(result.imageVariantStatus, "partial");
    assert.equal(result.imageVariantFailedCount, 1);
    assert.deepEqual(result.imageVariantFailedMediaIds, [mediaId]);
    assert.equal(imageVariantImportExitCode(result.imageVariantStatus), 1);
    await restore();

    await client.mediaVariant.updateMany({ where: currentWhere, data: { status: "failed" } });
    result = await importedImageVariantOutcome(client, [mediaId]);
    assert.equal(result.imageVariantStatus, "failed");
    assert.equal(result.imageVariantFailedCount, 2);
    assert.equal(imageVariantImportExitCode(result.imageVariantStatus), 1);
    await restore();

    const documentId = randomUUID();
    await client.mediaAsset.create({
      data: { id: documentId, kind: "document", source_url: "verify://document.pdf" },
    });
    try {
      result = await importedImageVariantOutcome(client, [documentId]);
      assert.equal(result.imageVariantStatus, "complete");
      assert.equal(result.imageVariantExpectedCount, 0);
      assert.equal(result.imageVariantFailedCount, 0);
    } finally {
      await client.mediaAsset.delete({ where: { id: documentId } });
    }

    await client.mediaAsset.update({
      where: { id: mediaId },
      data: { metadata_json: media.metadata_json },
    });
    const assetBeforeRepair = await client.mediaAsset.findUniqueOrThrow({ where: { id: mediaId } });
    const bindingsBeforeRepair = await client.mediaBinding.findMany({
      where: { media_id: mediaId },
    });
    const readyCard = await client.mediaVariant.findFirstOrThrow({
      where: { ...currentWhere, name: "card-v1" },
    });
    await client.mediaVariant.deleteMany({ where: { ...currentWhere, name: "display-v1" } });
    result = await outcome();
    assert.equal(result.imageVariantStatus, "complete");
    assert.equal(result.imageVariantReadyCount, result.imageVariantExpectedCount);
    const cardAfter = await client.mediaVariant.findFirstOrThrow({
      where: { ...currentWhere, name: "card-v1" },
    });
    assert.equal(cardAfter.status, readyCard.status);
    assert.equal(cardAfter.object_key, readyCard.object_key);
    assert.equal(cardAfter.checksum, readyCard.checksum);
    assert.deepEqual(
      await client.mediaAsset.findUniqueOrThrow({ where: { id: mediaId } }),
      assetBeforeRepair,
    );
    assert.deepEqual(
      await client.mediaBinding.findMany({ where: { media_id: mediaId } }),
      bindingsBeforeRepair,
    );

    await client.mediaVariant.updateMany({
      where: { ...currentWhere, name: "card-v1" },
      data: { status: "failed" },
    });
    const failedCard = await client.mediaVariant.findFirstOrThrow({
      where: { ...currentWhere, name: "card-v1" },
    });
    await client.mediaVariant.deleteMany({ where: { ...currentWhere, name: "display-v1" } });
    result = await outcome();
    assert.equal(result.imageVariantStatus, "partial");
    assert.equal(result.imageVariantFailedCount, 1);
    assert.equal(result.imageVariantMissingCount, 0);
    const failedCardAfter = await client.mediaVariant.findFirstOrThrow({
      where: { ...currentWhere, name: "card-v1" },
    });
    assert.equal(failedCardAfter.status, "failed");
    assert.equal(failedCardAfter.object_key, failedCard.object_key);
    await restore();

    await client.mediaVariant.deleteMany({ where: currentWhere });
    result = await outcome();
    assert.equal(result.imageVariantStatus, "complete");
    assert.equal(result.imageVariantMissingCount, 0);
    assert.equal(result.imageVariantReadyCount, result.imageVariantExpectedCount);
    assert.equal(
      await client.mediaVariant.count({ where: { ...currentWhere, status: "ready" } }),
      2,
    );
    assert.deepEqual(
      await client.mediaAsset.findUniqueOrThrow({ where: { id: mediaId } }),
      assetBeforeRepair,
    );
    assert.deepEqual(
      await client.mediaBinding.findMany({ where: { media_id: mediaId } }),
      bindingsBeforeRepair,
    );
    assert.equal(imageVariantImportExitCode(result.imageVariantStatus), 0);
  } finally {
    await client.mediaAsset.update({
      where: { id: mediaId },
      data: { metadata_json: media.metadata_json },
    });
    await restore();
  }
}
