import { prisma } from "../db/prisma.mjs";
import { badRequest, notFound } from "../utils/errors.mjs";
import { createPresignedGetUrl } from "./object-storage-service.mjs";
import { getManagedObjectKey, getManagedStorageBucket } from "./media-delivery-service.mjs";

const ACCESSIBLE_VARIANTS = new Set(["card-v1", "display-v1"]);

export async function getMediaVariantAccess(mediaIds, name, user, client = prisma) {
  if (!Array.isArray(mediaIds) || mediaIds.length < 1 || mediaIds.length > 3 ||
      mediaIds.some((id) => typeof id !== "string" || !id.trim() || id.length > 100) ||
      new Set(mediaIds).size !== mediaIds.length || !ACCESSIBLE_VARIANTS.has(name)) {
    throw badRequest("Request one to three unique media IDs and a supported variant");
  }
  const media = await client.mediaAsset.findMany({
    where: { id: { in: mediaIds }, kind: "image", status: "active", deleted_at: null },
    include: { variants: { where: { name } }, bindings: { where: { deleted_at: null } } },
  });
  const byId = new Map(media.map((item) => [item.id, item]));
  const result = [];
  for (const id of mediaIds) {
    const asset = byId.get(id);
    if (!asset || !(await canReadMedia(asset, user, client))) throw notFound("Media not found");
    const variant = asset.variants.find((item) => item.source_checksum === asset.checksum);
    if (!variant || variant.status !== "ready" || !variant.checksum || !variant.object_key || !variant.bucket) {
      result.push({ mediaId: id, name, sourceChecksum: asset.checksum, status: variant?.status || "missing", url: null });
      continue;
    }
    const signed = createPresignedGetUrl({ bucket: variant.bucket, objectKey: variant.object_key });
    result.push({
      mediaId: id,
      name,
      sourceChecksum: asset.checksum,
      status: "ready",
      checksum: variant.checksum,
      width: variant.width,
      height: variant.height,
      url: signed.url,
      expiresAt: signed.expiresAt,
    });
  }
  return result;
}

export async function getMediaOriginalAccess(mediaId, user, client = prisma) {
  if (typeof mediaId !== "string" || !mediaId.trim() || mediaId.length > 100) throw badRequest("Invalid media ID");
  const asset = await client.mediaAsset.findFirst({
    where: { id: mediaId, kind: "image", status: "active", deleted_at: null },
    include: { bindings: { where: { deleted_at: null } } },
  });
  if (!asset || !(await canReadMedia(asset, user, client))) throw notFound("Media not found");
  const objectKey = getManagedObjectKey(asset);
  const bucket = getManagedStorageBucket(asset);
  if (!objectKey || !bucket) throw notFound("Original is unavailable");
  const signed = createPresignedGetUrl({ bucket, objectKey, maxExpiresSeconds: 600 });
  return {
    mediaId,
    sourceChecksum: asset.checksum,
    url: signed.url,
    expiresAt: signed.expiresAt,
  };
}

async function canReadMedia(asset, user, client) {
  if (user?.roles?.some((role) => role === "admin" || role === "keeper")) return true;
  for (const binding of asset.bindings) {
    if (binding.owner_type === "cat") {
      if (binding.visibility !== "visible") continue;
      const cat = await client.cat.findFirst({ where: { id: binding.owner_id, deleted_at: null }, select: { visibility: true } });
      if (cat?.visibility === "visible") return true;
      if (user?.roles?.includes("parent") && user?.parentProfile?.status === "active") {
        const link = await client.parentCatLink.findFirst({
          where: { cat_id: binding.owner_id, parent_profile_id: user.parentProfile.id, status: "active", deleted_at: null },
          select: { cat_id: true },
        });
        if (link) return true;
      }
    } else if (binding.owner_type === "litter") {
      if (binding.visibility !== "visible") continue;
      const litter = await client.litter.findFirst({ where: { id: binding.owner_id, deleted_at: null, visibility: "visible" }, select: { id: true } });
      if (litter) return true;
    } else if (binding.owner_type === "fixed_page") {
      if (binding.visibility !== "visible") continue;
      const page = await client.fixedPage.findFirst({ where: { id: binding.owner_id, deleted_at: null, status: "published" }, select: { id: true } });
      if (page) return true;
    } else if (binding.owner_type === "post") {
      const post = await client.post.findFirst({ where: { id: binding.owner_id, deleted_at: null }, select: { visibility: true, author_user_id: true } });
      if (post && ((binding.visibility === "visible" && post.visibility === "visible") || (user?.id && post.author_user_id === user.id))) return true;
    } else if (binding.owner_type === "parent_profile") {
      if (user?.roles?.includes("parent") && user?.parentProfile?.status === "active" && user.parentProfile.id === binding.owner_id) return true;
    }
  }
  return false;
}
