import { registerImageVariants } from "./image-variant-service.mjs";
import { headObject } from "./object-storage-service.mjs";

const REQUIRED_VARIANTS = ["card-v1", "display-v1"];

export function imageVariantImportExitCode(status) {
  return status === "complete" ? 0 : 1;
}

export async function importedImageVariantOutcome(client, mediaIds) {
  const ids = [...new Set(mediaIds.filter(Boolean))];
  const media = await client.mediaAsset.findMany({
    where: { id: { in: ids } },
    select: {
      id: true,
      kind: true,
      status: true,
      deleted_at: true,
      checksum: true,
      mime_type: true,
      size_bytes: true,
      metadata_json: true,
    },
  });
  let images = media.filter((asset) => asset.kind === "image" && !asset.deleted_at);
  const imageIds = images.map((asset) => asset.id);
  let rows = await loadVariants(client, imageIds);

  for (const asset of images) {
    const current = rows.filter(
      (row) => row.media_id === asset.id && row.source_checksum === asset.checksum,
    );
    if (REQUIRED_VARIANTS.every((name) => current.some((row) => row.name === name))) continue;
    if (!(await canRepairMissingVariants(asset))) continue;
    // The service upserts by media ID, current checksum and name with update: {}.
    // Existing ready and failed rows therefore retain their state and object keys.
    try {
      if (
        await registerImageVariants(asset.id, asset.checksum, asset.metadata_json.upload.bucket, {
          local: asset.metadata_json.upload.provider === "local",
        })
      ) {
        await waitForCurrentVariants(client, asset);
      }
    } catch {
      // A failed repair remains visible as missing or unfinished in the final query.
    }
  }

  const currentMedia = await client.mediaAsset.findMany({
    where: { id: { in: ids } },
    select: { id: true, kind: true, deleted_at: true, checksum: true },
  });
  images = currentMedia.filter((asset) => asset.kind === "image" && !asset.deleted_at);
  rows = await loadVariants(
    client,
    images.map((asset) => asset.id),
  );
  const byKey = new Map(
    rows.map((row) => [`${row.media_id}\0${row.source_checksum}\0${row.name}`, row]),
  );
  let readyCount = 0;
  let failedCount = 0;
  let unfinishedCount = 0;
  let missingCount = 0;
  const failedMediaIds = new Set();
  const missingMediaIds = new Set();
  for (const asset of images) {
    for (const name of REQUIRED_VARIANTS) {
      const row = byKey.get(`${asset.id}\0${asset.checksum}\0${name}`);
      if (!row) {
        missingCount += 1;
        missingMediaIds.add(asset.id);
      } else if (row.status === "ready") {
        readyCount += 1;
      } else if (row.status === "failed") {
        failedCount += 1;
        failedMediaIds.add(asset.id);
      } else {
        unfinishedCount += 1;
      }
    }
  }
  const expectedCount = images.length * REQUIRED_VARIANTS.length;
  return {
    imageVariantStatus:
      missingCount || unfinishedCount
        ? "incomplete"
        : failedCount === 0
          ? "complete"
          : readyCount === 0
            ? "failed"
            : "partial",
    imageVariantExpectedCount: expectedCount,
    imageVariantReadyCount: readyCount,
    imageVariantFailedCount: failedCount,
    imageVariantUnfinishedCount: unfinishedCount,
    imageVariantMissingCount: missingCount,
    imageVariantFailedMediaIds: [...failedMediaIds].sort(),
    imageVariantMissingMediaIds: [...missingMediaIds].sort(),
  };
}

async function loadVariants(client, mediaIds) {
  return client.mediaVariant.findMany({
    where: { media_id: { in: mediaIds }, name: { in: REQUIRED_VARIANTS } },
    select: { media_id: true, source_checksum: true, name: true, status: true },
  });
}

async function canRepairMissingVariants(asset) {
  const upload = asset.metadata_json?.upload;
  if (
    asset.status !== "active" ||
    !asset.checksum ||
    !upload?.objectKey ||
    !upload?.bucket ||
    upload.provider === "local" ||
    !upload?.completedAt ||
    !upload?.verifiedAt ||
    !asset.size_bytes ||
    !asset.mime_type
  )
    return false;
  try {
    const head = await headObject({ bucket: upload.bucket, objectKey: upload.objectKey });
    return (
      head.exists &&
      head.contentLength === asset.size_bytes &&
      head.contentType?.split(";")[0]?.toLowerCase() === asset.mime_type.toLowerCase()
    );
  } catch {
    return false;
  }
}

async function waitForCurrentVariants(client, asset) {
  const deadline = Date.now() + 120_000;
  while (Date.now() < deadline) {
    const rows = await client.mediaVariant.findMany({
      where: {
        media_id: asset.id,
        source_checksum: asset.checksum,
        name: { in: REQUIRED_VARIANTS },
      },
      select: { name: true, status: true },
    });
    if (
      REQUIRED_VARIANTS.every((name) =>
        rows.some(
          (row) => row.name === name && (row.status === "ready" || row.status === "failed"),
        ),
      )
    )
      return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}
