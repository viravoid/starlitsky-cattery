import { randomUUID } from "node:crypto";
import { chmod, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { config } from "../config/env.mjs";
import { prisma } from "../db/prisma.mjs";
import { badRequest, serviceUnavailable, unauthorized } from "../utils/errors.mjs";
import { createPresignedGetUrl, createPresignedPutUpload, putObject } from "./object-storage-service.mjs";
import { checkCommunityText, requestCommunityImageCheck } from "./community-content-safety.mjs";
import { toCurrentUserDto } from "./auth-service.mjs";
import { inspectImage, registerImageVariants, withImageInspectionSlot } from "./image-variant-service.mjs";

const PROFILE_FIELDS = new Set(["nickname", "gender", "city", "contactWechat"]);
const MAX_AVATAR_BYTES = 700_000;

export async function updateMyProfile(userId, input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw badRequest("Profile is required");
  if (Object.keys(input).some((field) => !PROFILE_FIELDS.has(field))) throw badRequest("Unsupported profile field");
  const nickname = requiredText(input.nickname, "nickname", 40);
  const gender = optionalText(input.gender, "gender", 20);
  if (gender && !["male", "female"].includes(gender)) throw badRequest("Invalid gender");
  const city = optionalText(input.city, "city", 120);
  const contactWechat = optionalText(input.contactWechat, "contactWechat", 120);
  const profileOwner = await prisma.user.findUnique({ where: { id: userId }, select: { wechat_openid: true } });
  if (!profileOwner) throw unauthorized();
  const safetyResult = await checkCommunityText([nickname, city, contactWechat].filter(Boolean).join(" "), profileOwner, 1);
  if (safetyResult !== "pass") throw badRequest("资料需修改后再提交");

  return prisma.$transaction(async (transaction) => {
    const existing = await transaction.user.findUnique({ where: { id: userId }, select: { id: true } });
    if (!existing) throw unauthorized();
    await transaction.parentProfile.updateMany({
      where: { user_id: userId },
      data: { display_name: nickname, gender, city, contact_wechat: contactWechat },
    });
    const user = await transaction.user.update({
      where: { id: userId },
      data: { nickname, gender, city, contact_wechat: contactWechat },
      include: { roles: true, parent_profile: true },
    });
    return toCurrentUserDto(user);
  });
}

export async function uploadMyAvatar(userId, input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw badRequest("Avatar is required");
  if (Object.keys(input).some((field) => !["mimeType", "dataBase64"].includes(field))) {
    throw badRequest("Unsupported avatar field");
  }
  if (typeof input.dataBase64 !== "string" || !/^[A-Za-z0-9+/]+={0,2}$/.test(input.dataBase64)) {
    throw badRequest("Invalid avatar data");
  }
  const body = Buffer.from(input.dataBase64, "base64");
  if (body.length === 0 || body.length > MAX_AVATAR_BYTES) throw badRequest("Avatar must be at most 700 KB");
  const mimeType = detectImageType(body);
  if (!mimeType || mimeType !== input.mimeType) throw badRequest("Avatar must be a JPEG or PNG image");
  const imageInfo = await withImageInspectionSlot(() => inspectImage(body, mimeType));
  const existing = await prisma.user.findUnique({
    where: { id: userId }, include: { roles: true, parent_profile: true },
  });
  if (!existing) throw unauthorized();

  const avatar = await storeAvatar(userId, body, mimeType);
  const traceId = await requestCommunityImageCheck(avatar.checkUrl, existing, { scene: 1 });
  const media = await prisma.mediaAsset.create({
    data: {
      kind: "image",
      source_url: avatar.publicUrl,
      mime_type: mimeType,
      size_bytes: body.length,
      width: imageInfo.width,
      height: imageInfo.height,
      checksum: imageInfo.checksum,
      status: "active",
      metadata_json: { upload: {
        provider: avatar.provider,
        bucket: avatar.bucket,
        objectKey: avatar.objectKey,
        verifiedAt: new Date().toISOString(),
      }, contentSafety: {
        purpose: "avatar",
        userId,
        traceId,
        suggest: traceId === "development-mock" ? "pass" : "pending",
        requestedAt: new Date().toISOString(),
      } },
    },
  });
  await registerImageVariants(media.id, imageInfo.checksum, avatar.bucket, { local: avatar.provider === "local" });
  if (traceId === "development-mock") {
    const user = await prisma.user.update({
      where: { id: userId }, data: { avatar_url: avatar.publicUrl },
      include: { roles: true, parent_profile: true },
    });
    return toCurrentUserDto(user);
  }
  return toCurrentUserDto(existing);
}

async function storeAvatar(userId, body, mimeType) {
  const extension = mimeType === "image/png" ? "png" : "jpg";
  const fileName = `${randomUUID()}.${extension}`;
  if (config.avatar.localStorageDir || config.avatar.publicBaseUrl) {
    if (!config.avatar.localStorageDir || !config.avatar.publicBaseUrl) {
      throw serviceUnavailable("Local avatar storage is incomplete");
    }
    const baseUrl = new URL(config.avatar.publicBaseUrl.endsWith("/")
      ? config.avatar.publicBaseUrl : `${config.avatar.publicBaseUrl}/`);
    if (baseUrl.protocol !== "https:") throw serviceUnavailable("Avatar URL must use HTTPS");
    await mkdir(config.avatar.localStorageDir, { recursive: true });
    const filePath = join(config.avatar.localStorageDir, fileName);
    await writeFile(filePath, body, { flag: "wx", mode: 0o644 });
    await chmod(filePath, 0o644);
    const publicUrl = new URL(fileName, baseUrl).toString();
    return { publicUrl, checkUrl: publicUrl, provider: "local", bucket: "local", objectKey: fileName };
  }
  const upload = createPresignedPutUpload({ objectKey: `avatars/${userId}/${fileName}`, mimeType });
  await putObject({ objectKey: upload.objectKey, body, contentType: mimeType, forbidOverwrite: true });
  return {
    publicUrl: upload.publicUrl,
    checkUrl: createPresignedGetUrl({ bucket: upload.bucket, objectKey: upload.objectKey }).url,
    provider: upload.provider,
    bucket: upload.bucket,
    objectKey: upload.objectKey,
  };
}

function detectImageType(body) {
  if (body.length >= 3 && body[0] === 0xff && body[1] === 0xd8 && body[2] === 0xff) return "image/jpeg";
  if (body.length >= 8 && body.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex"))) return "image/png";
  return null;
}

function requiredText(value, field, maxLength) {
  if (typeof value !== "string" || !value.trim() || value.trim().length > maxLength) {
    throw badRequest(`${field} must be 1-${maxLength} characters`);
  }
  return value.trim();
}

function optionalText(value, field, maxLength) {
  if (value == null || value === "") return null;
  if (typeof value !== "string" || value.trim().length > maxLength) throw badRequest(`Invalid ${field}`);
  return value.trim() || null;
}
