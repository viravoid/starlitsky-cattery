import { sha256, inspectImage } from "./image-variant-service.mjs";
import { getObject, headObject } from "./object-storage-service.mjs";

const NAMES = ["card-v1", "display-v1"];
const MAX_OBJECT_BYTES = 256 * 1024 * 1024;

export async function auditHistoricalImages({
  client,
  get = getObject,
  head = headObject,
  inspect = inspectImage,
  onAsset = async () => {},
  previous = new Map(),
  pageSize = 50,
} = {}) {
  const results = [];
  let cursor;
  for (;;) {
    const page = await client.mediaAsset.findMany({
      where: { kind: "image" },
      orderBy: { id: "asc" },
      take: pageSize,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      include: { variants: true, bindings: { select: { id: true, deleted_at: true } } },
    });
    if (page.length === 0) break;
    for (const asset of page) {
      const fingerprint = inventoryFingerprint(asset);
      const cached = previous.get(asset.id);
      const result = cached?.fingerprint === fingerprint
        ? { ...cached, resumed: true }
        : await auditOneImage(asset, { get, head, inspect });
      result.fingerprint = fingerprint;
      results.push(result);
      if (!result.resumed) await onAsset(result);
    }
    cursor = page.at(-1).id;
  }
  return summarizeHistoricalImages(results);
}

export function inventoryFingerprint(asset) {
  return sha256(Buffer.from(JSON.stringify({
    id: asset.id,
    checksum: asset.checksum,
    size: asset.size_bytes,
    mime: asset.mime_type,
    status: asset.status,
    deletedAt: asset.deleted_at,
    upload: asset.metadata_json?.upload,
    variants: asset.variants.map((row) => [row.id, row.name, row.source_checksum, row.status,
      row.object_key, row.bucket, row.checksum, row.size_bytes, row.mime_type, row.width, row.height]),
  })));
}

export async function auditOneImage(asset, { get = getObject, head = headObject, inspect = inspectImage } = {}) {
  const upload = asset.metadata_json?.upload;
  const result = {
    mediaId: asset.id,
    sourceChecksum: asset.checksum ?? null,
    sourceBytes: asset.size_bytes ?? null,
    sourceMime: asset.mime_type ?? null,
    sourceObjectKey: upload?.objectKey ?? null,
    bucket: upload?.bucket ?? null,
    assetStatus: asset.status,
    deleted: Boolean(asset.deleted_at),
    bindingCount: asset.bindings?.filter((row) => !row.deleted_at).length ?? 0,
    staleVariantCount: asset.variants.filter((row) => row.source_checksum !== asset.checksum).length,
    variants: {},
    category: "metadata_insufficient",
    errors: [],
    auditedAt: new Date().toISOString(),
  };
  if (result.deleted) {
    result.category = "deleted";
    return result;
  }
  if (!asset.checksum || !asset.size_bytes || !asset.mime_type || !upload?.objectKey || !upload?.bucket) {
    result.errors.push("missing_source_upload_metadata");
    return result;
  }
  try {
    const h = await head({ bucket: upload.bucket, objectKey: upload.objectKey });
    if (!h.exists) {
      result.category = "original_missing";
      return result;
    }
    if (h.contentLength !== asset.size_bytes || h.contentType?.split(";")[0]?.toLowerCase() !== asset.mime_type.toLowerCase()) {
      result.category = "original_checksum_failed";
      result.errors.push("original_head_mismatch");
      return result;
    }
    if (asset.size_bytes > MAX_OBJECT_BYTES) throw new Error("original_exceeds_audit_byte_limit");
    const object = await get({ bucket: upload.bucket, objectKey: upload.objectKey, maxBytes: asset.size_bytes + 1 });
    if (!object.exists || !Buffer.isBuffer(object.body) || sha256(object.body) !== asset.checksum) {
      result.category = "original_checksum_failed";
      result.errors.push("original_bytes_mismatch");
      return result;
    }
    await inspect(object.body, asset.mime_type, asset.checksum);
  } catch (error) {
    result.category = "original_checksum_failed";
    result.errors.push(`original_read_or_decode:${error?.code || error?.message || "unknown"}`);
    return result;
  }
  for (const name of NAMES) {
    const row = asset.variants.find((variant) => variant.name === name && variant.source_checksum === asset.checksum);
    if (!row) {
      result.variants[name] = { status: "missing" };
      continue;
    }
    const variant = { status: row.status, objectKey: row.object_key, checksum: row.checksum };
    result.variants[name] = variant;
    if (row.status !== "ready") continue;
    if (!row.object_key || !row.bucket || !row.checksum || !row.size_bytes || !row.mime_type || !row.width || !row.height) {
      variant.status = "db_object_mismatch";
      variant.reason = "incomplete_variant_metadata";
      continue;
    }
    try {
      const h = await head({ bucket: row.bucket, objectKey: row.object_key });
      if (!h.exists) {
        variant.status = "db_object_mismatch";
        variant.reason = "variant_object_missing";
        continue;
      }
      if (h.contentLength !== row.size_bytes || h.contentType?.split(";")[0]?.toLowerCase() !== row.mime_type.toLowerCase()) {
        variant.status = "db_object_mismatch";
        variant.reason = "variant_head_mismatch";
        continue;
      }
      if (row.size_bytes > MAX_OBJECT_BYTES) throw new Error("variant_exceeds_audit_byte_limit");
      const object = await get({ bucket: row.bucket, objectKey: row.object_key, maxBytes: row.size_bytes + 1 });
      if (!object.exists || !Buffer.isBuffer(object.body) || sha256(object.body) !== row.checksum) {
        variant.status = "db_object_mismatch";
        variant.reason = "variant_checksum_mismatch";
        continue;
      }
      const info = await inspect(object.body, row.mime_type, row.checksum);
      if (info.width !== row.width || info.height !== row.height) {
        variant.status = "db_object_mismatch";
        variant.reason = "variant_dimensions_mismatch";
      }
    } catch (error) {
      variant.status = "db_object_mismatch";
      variant.reason = `variant_read_or_decode:${error?.code || error?.message || "unknown"}`;
    }
  }
  const card = result.variants["card-v1"].status;
  const display = result.variants["display-v1"].status;
  if (card === "ready" && display === "ready") result.category = "complete";
  else if (card === "missing" && display === "missing") result.category = "both_missing";
  else if (card === "missing" && display === "ready") result.category = "card_missing";
  else if (display === "missing" && card === "ready") result.category = "display_missing";
  else result.category = "variant_inconsistent";
  return result;
}

export function summarizeHistoricalImages(results) {
  const counts = {};
  let originalBytes = 0;
  let staleVariantCount = 0;
  for (const row of results) {
    counts[row.category] = (counts[row.category] ?? 0) + 1;
    originalBytes += row.sourceBytes ?? 0;
    staleVariantCount += row.staleVariantCount;
  }
  return {
    mode: "dry-run",
    auditedAt: new Date().toISOString(),
    totalImages: results.length,
    counts,
    originalBytes,
    staleVariantCount,
    resumedCount: results.filter((row) => row.resumed).length,
    failures: results.filter((row) => !["complete", "card_missing", "display_missing", "both_missing"].includes(row.category)),
    assets: results,
  };
}
