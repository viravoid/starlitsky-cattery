import assert from "node:assert/strict";

process.env.STORAGE_PROVIDER = "s3";
process.env.STORAGE_BUCKET = "test-bucket";
process.env.STORAGE_REGION = "us-east-1";
process.env.STORAGE_ENDPOINT = "https://test-bucket.s3.us-east-1.amazonaws.com";
process.env.STORAGE_PUBLIC_BASE_URL = process.env.STORAGE_ENDPOINT;
process.env.STORAGE_ACCESS_KEY_ID = "test-key";
process.env.STORAGE_ACCESS_KEY_SECRET = "test-secret";

const { getMediaOriginalAccess, getMediaVariantAccess } = await import("./media-access-service.mjs");

function asset(ownerType, ownerId, visibility = "visible") {
  return {
    id: "image-1",
    kind: "image",
    status: "active",
    deleted_at: null,
    checksum: "a".repeat(64),
    source_url: "https://test-bucket.s3.us-east-1.amazonaws.com/original.jpg",
    metadata_json: { upload: { objectKey: "original.jpg", bucket: "test-bucket" } },
    variants: [{ name: "display-v1", status: "ready", source_checksum: "a".repeat(64),
      checksum: "b".repeat(64), object_key: "display.jpg", bucket: "test-bucket", width: 900, height: 600 }],
    bindings: [{ owner_type: ownerType, owner_id: ownerId, visibility, deleted_at: null }],
  };
}
function client(image, { catVisibility = "visible", pageStatus = "published", postVisibility = "visible", postAuthor = "author" } = {}) {
  return {
    mediaAsset: {
      findMany: async () => [image],
      findFirst: async () => image,
    },
    cat: { findFirst: async () => ({ visibility: catVisibility }) },
    litter: { findFirst: async () => ({ id: "litter" }) },
    fixedPage: { findFirst: async () => pageStatus === "published" ? { id: "page" } : null },
    post: { findFirst: async () => ({ visibility: postVisibility, author_user_id: postAuthor }) },
    parentCatLink: { findFirst: async () => null },
  };
}
const publicClient = client(asset("cat", "cat-1"));
const ready = await getMediaVariantAccess(["image-1"], "display-v1", null, publicClient);
assert.equal(ready[0].status, "ready");
assert.ok(ready[0].url.includes("X-Amz-Signature="));
assert.equal(ready[0].sourceChecksum, "a".repeat(64));
const original = await getMediaOriginalAccess("image-1", null, publicClient);
assert.ok(original.url.includes("X-Amz-Signature="));
assert.ok(Date.parse(original.expiresAt) - Date.now() <= 601_000);
await assert.rejects(() => getMediaVariantAccess(["image-1", "image-1"], "card-v1", null, publicClient), { statusCode: 400 });
await assert.rejects(() => getMediaVariantAccess(["image-1"], "original", null, publicClient), { statusCode: 400 });

const hiddenCat = client(asset("cat", "cat-1"), { catVisibility: "hidden" });
await assert.rejects(() => getMediaOriginalAccess("image-1", null, hiddenCat), { statusCode: 404 });
assert.equal((await getMediaVariantAccess(["image-1"], "display-v1", { roles: ["admin"] }, hiddenCat))[0].status, "ready");
const privatePage = client(asset("fixed_page", "page-1"), { pageStatus: "draft" });
await assert.rejects(() => getMediaOriginalAccess("image-1", null, privatePage), { statusCode: 404 });
const hiddenPost = client(asset("post", "post-1", "hidden"), { postVisibility: "hidden" });
await assert.rejects(() => getMediaOriginalAccess("image-1", { id: "other", roles: ["parent"] }, hiddenPost), { statusCode: 404 });
assert.ok((await getMediaOriginalAccess("image-1", { id: "author", roles: ["parent"] }, hiddenPost)).url);
const parentMedia = client(asset("parent_profile", "parent-1", "hidden"));
await assert.rejects(() => getMediaOriginalAccess("image-1", { id: "other", roles: ["parent"], parentProfile: { id: "parent-2", status: "active" } }, parentMedia), { statusCode: 404 });
assert.ok((await getMediaOriginalAccess("image-1", { id: "owner", roles: ["parent"], parentProfile: { id: "parent-1", status: "active" } }, parentMedia)).url);
const missingVariant = client({ ...asset("cat", "cat-1"), variants: [] });
assert.deepEqual((await getMediaVariantAccess(["image-1"], "display-v1", null, missingVariant)).map((row) => [row.status, row.url]), [["missing", null]]);

console.info("Media access permissions and signing verification passed");
