import assert from "node:assert/strict";
import sharp from "sharp";
import { auditHistoricalImages, auditOneImage } from "./historical-image-inventory.mjs";
import { sha256 } from "./image-variant-service.mjs";

const original = await sharp({ create: { width: 900, height: 600, channels: 3, background: "#778899" } }).jpeg().toBuffer();
const card = await sharp(original).resize(560).jpeg().toBuffer();
const display = await sharp(original).jpeg().toBuffer();
const blobs = new Map([
  ["original", { body: original, mime: "image/jpeg" }],
  ["card", { body: card, mime: "image/jpeg" }],
  ["display", { body: display, mime: "image/jpeg" }],
]);
const storage = {
  head: async ({ objectKey }) => {
    const object = blobs.get(objectKey);
    return object ? { exists: true, contentLength: object.body.length, contentType: object.mime } : { exists: false };
  },
  get: async ({ objectKey }) => {
    const object = blobs.get(objectKey);
    return object ? { exists: true, body: object.body } : { exists: false };
  },
};
function variant(name, key, body) {
  return {
    id: `${name}-${key}`,
    name,
    source_checksum: sha256(original),
    status: "ready",
    object_key: key,
    bucket: "bucket",
    checksum: sha256(body),
    size_bytes: body.length,
    mime_type: "image/jpeg",
    width: name === "card-v1" ? 560 : 900,
    height: name === "card-v1" ? 373 : 600,
  };
}
function asset(id, overrides = {}) {
  return {
    id,
    kind: "image",
    status: "active",
    deleted_at: null,
    checksum: sha256(original),
    size_bytes: original.length,
    mime_type: "image/jpeg",
    metadata_json: { upload: { objectKey: "original", bucket: "bucket" } },
    bindings: [{ id: `binding-${id}`, deleted_at: null, visibility: "visible" }],
    variants: [variant("card-v1", "card", card), variant("display-v1", "display", display)],
    ...overrides,
  };
}

assert.equal((await auditOneImage(asset("complete"), storage)).category, "complete");
assert.equal((await auditOneImage(asset("card", { variants: [variant("display-v1", "display", display)] }), storage)).category, "card_missing");
assert.equal((await auditOneImage(asset("display", { variants: [variant("card-v1", "card", card)] }), storage)).category, "display_missing");
assert.equal((await auditOneImage(asset("both", { variants: [] }), storage)).category, "both_missing");
assert.equal((await auditOneImage(asset("metadata", { metadata_json: null }), storage)).category, "metadata_insufficient");
const corruptKnown = await auditOneImage(asset("eabd2079-a1ca-4772-a70c-e10736b533a9", {
  bindings: [{ id: "hidden", deleted_at: null, visibility: "hidden" }],
}), storage);
assert.equal(corruptKnown.category, "quarantined_corrupt_png");
assert.equal(corruptKnown.visibleBindingCount, 0);
const missingHistoricalChecksum = await auditOneImage(asset("7360238e-6956-4d04-a4fa-415eb3fcb744", { checksum: null }), storage);
assert.equal(missingHistoricalChecksum.category, "quarantined_missing_historical_checksum");
assert.equal(missingHistoricalChecksum.observedCurrentSha256, sha256(original));
assert.match(missingHistoricalChecksum.observedChecksumMeaning, /not the historical upload checksum/);
assert.equal((await auditOneImage(asset("missing", { metadata_json: { upload: { objectKey: "absent", bucket: "bucket" } } }), storage)).category, "original_missing");
assert.equal((await auditOneImage(asset("checksum", { checksum: "0".repeat(64) }), storage)).category, "original_checksum_failed");
const stale = asset("stale", { variants: [{ ...variant("card-v1", "card", card), source_checksum: "old" }] });
const staleResult = await auditOneImage(stale, storage);
assert.equal(staleResult.category, "both_missing");
assert.equal(staleResult.staleVariantCount, 1);
const inconsistent = asset("inconsistent", { variants: [variant("card-v1", "lost", card), variant("display-v1", "display", display)] });
assert.equal((await auditOneImage(inconsistent, storage)).category, "variant_inconsistent");
const failedDisplay = asset("failed-display", { variants: [{ ...variant("display-v1", "display", display), status: "failed" }] });
assert.equal((await auditOneImage(failedDisplay, storage)).category, "retryable_variant_failure");

const items = [asset("a"), asset("b", { variants: [] }), asset("c", { metadata_json: null })];
let calls = 0;
const client = { mediaAsset: { findMany: async ({ cursor, take }) => {
  const start = cursor ? items.findIndex((row) => row.id === cursor.id) + 1 : 0;
  return items.slice(start, start + take);
} } };
const report = await auditHistoricalImages({ client, ...storage, pageSize: 2, onAsset: async () => { calls += 1; } });
assert.equal(report.totalImages, 3);
assert.equal(report.counts.complete, 1);
assert.equal(report.counts.both_missing, 1);
assert.equal(report.counts.metadata_insufficient, 1);
assert.equal(report.estimatedVariantCount, 2);
assert.ok(report.estimatedVariantBytes > 0);
assert.equal(calls, 3);
const previous = new Map(report.assets.map((row) => [row.mediaId, row]));
const resumed = await auditHistoricalImages({ client, ...storage, pageSize: 2, previous });
assert.equal(resumed.resumedCount, 3);
assert.equal(calls, 3);
console.info("Historical image inventory verification passed");
