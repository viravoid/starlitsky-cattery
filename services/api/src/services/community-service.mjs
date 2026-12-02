import { createHash } from "node:crypto";
import { prisma } from "../db/prisma.mjs";
import { config } from "../config/env.mjs";
import { badRequest, conflict, forbidden, notFound } from "../utils/errors.mjs";
import { buildPaginationMeta, parsePagination } from "../utils/request.mjs";
import { resolveMediaSourceUrl, resolveMediaDeliveryFields } from "./media-delivery-service.mjs";
import { completeMediaUpload, requestImageUpload } from "./media-upload-service.mjs";
import { checkCommunityText, requestCommunityImageCheck } from "./community-content-safety.mjs";

const CATEGORY_VALUES = new Set(["cattery_daily", "parent_share", "personal_thoughts"]);
const PARENT_CATEGORY_VALUES = new Set(["parent_share", "personal_thoughts"]);
const VISIBILITY_VALUES = new Set(["visible", "hidden", "archived"]);
const POST_CREATE_FIELDS = ["category", "content", "catIds", "litterIds", "visibility", "pinned"];
const POST_UPDATE_FIELDS = ["category", "content", "catIds", "litterIds", "visibility", "pinned"];
const POST_MODERATION_FIELDS = ["visibility", "pinned", "deleted", "expectedUpdatedAt", "expectedRevision"];
const COMMENT_MODERATION_FIELDS = ["visibility", "deleted"];
const COMMENT_CREATE_FIELDS = ["content"];

export async function listCommunityPosts(searchParams, viewer = null) {
  const { page, pageSize, skip, take } = parsePagination(searchParams);
  const where = buildPostWhere(searchParams);

  const [items, total] = await prisma.$transaction([
    prisma.post.findMany({
      where,
      include: COMMUNITY_POST_INCLUDE,
      orderBy: [{ pinned: "desc" }, { created_at: "desc" }, { id: "asc" }],
      skip,
      take,
    }),
    prisma.post.count({ where }),
  ]);
  const publicData = await getPublicPostSupplements(
    items.map((post) => post.id),
    { viewer, mediaView: searchParams.get("view") || "legacy" },
  );

  return {
    items: items.map((post) => toCommunityPostDto(post, publicData, { viewer })),
    pagination: buildPaginationMeta({ page, pageSize, total }),
  };
}

export async function listCommunityLitterFilters(searchParams) {
  const category = searchParams.get("category");
  if (category && !CATEGORY_VALUES.has(category)) throw badRequest("category contains an unsupported value");
  const links = await prisma.postLitter.findMany({
    where: {
      post: { deleted_at: null, visibility: "visible", ...(category ? { category } : {}) },
      litter: { deleted_at: null, visibility: "visible" },
    },
    select: { litter: { select: { id: true, name: true } } },
    distinct: ["litter_id"],
  });
  return { items: links.map((link) => link.litter).sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id)) };
}

export async function listAdminCommunityPosts(searchParams, user) {
  ensurePrivilegedUser(user);
  const { page, pageSize, skip, take } = parsePagination(searchParams);
  const where = buildAdminPostWhere(searchParams);

  const [items, total] = await prisma.$transaction([
    prisma.post.findMany({
      where,
      include: COMMUNITY_POST_DETAIL_INCLUDE,
      orderBy: [{ pinned: "desc" }, { created_at: "desc" }, { id: "asc" }],
      skip,
      take,
    }),
    prisma.post.count({ where }),
  ]);
  const publicData = await getPublicPostSupplements(
    items.map((post) => post.id),
    {
      includeComments: true,
      includeHiddenMedia: true,
      relationAccess: { revealAll: true },
      viewer: user,
    },
  );

  return {
    items: items.map((post) => toAdminCommunityPostDto(post, publicData)),
    pagination: buildPaginationMeta({ page, pageSize, total }),
  };
}

export async function listAdminCommunityComments(searchParams, user) {
  ensurePrivilegedUser(user);
  const { page, pageSize, skip, take } = parsePagination(searchParams);
  const where = buildAdminCommentWhere(searchParams);

  const [items, total] = await prisma.$transaction([
    prisma.comment.findMany({
      where,
      include: {
        ...COMMENT_INCLUDE,
        post: true,
      },
      orderBy: [{ created_at: "desc" }, { id: "asc" }],
      skip,
      take,
    }),
    prisma.comment.count({ where }),
  ]);

  return {
    items: items.map((comment) => toAdminCommunityCommentDto(comment, { viewer: user })),
    pagination: buildPaginationMeta({ page, pageSize, total }),
  };
}

export async function getCommunityPost(id, viewer = null, { mediaView = "legacy" } = {}) {
  const post = await prisma.post.findFirst({
    where: {
      id,
      deleted_at: null,
    },
    include: COMMUNITY_POST_DETAIL_INCLUDE,
  });

  if (!post) throw notFound("Community post not found");
  if (!canReadPostDetail(viewer, post)) throw notFound("Community post not found");

  const relationAccess = await getRelationAccessForPostDetail(viewer, post);
  const publicData = await getPublicPostSupplements([post.id], {
    includeComments: true,
    includeHiddenMedia: canManagePost(viewer, post),
    relationAccess,
    viewer,
    mediaView,
  });
  return toCommunityPostDto(post, publicData);
}

export async function getAdminCommunityPost(id, user) {
  ensurePrivilegedUser(user);
  const post = await prisma.post.findFirst({
    where: { id },
    include: COMMUNITY_POST_ADMIN_DETAIL_INCLUDE,
  });
  if (!post) throw notFound("Community post not found");

  const publicData = await getPublicPostSupplements([post.id], {
    includeComments: false,
    includeHiddenMedia: true,
    relationAccess: { revealAll: true },
    viewer: user,
  });
  return toAdminCommunityPostDto(post, {
    ...publicData,
    commentsByPostId: new Map([
      [post.id, post.comments.map((comment) => toCommunityCommentDto(comment, { viewer: user }))],
    ]),
    commentCountByPostId: new Map([
      [post.id, post.comments.filter((comment) => !comment.deleted_at).length],
    ]),
  });
}

export async function listMyCommunityPosts(searchParams, user) {
  const { page, pageSize, skip, take } = parsePagination(searchParams);
  const where = {
    author_user_id: user.id,
    deleted_at: null,
  };

  const [items, total] = await prisma.$transaction([
    prisma.post.findMany({
      where,
      include: COMMUNITY_POST_DETAIL_INCLUDE,
      orderBy: [{ created_at: "desc" }, { id: "asc" }],
      skip,
      take,
    }),
    prisma.post.count({ where }),
  ]);
  const publicData = await getPublicPostSupplements(
    items.map((post) => post.id),
    {
      includeComments: true,
      includeHiddenMedia: true,
      revealHiddenRelations: true,
      viewer: user,
      mediaView: searchParams.get("view") || "legacy",
    },
  );

  return {
    items: items.map((post) =>
      toCommunityPostDto(post, publicData, {
        revealHiddenRelations: true,
        viewer: user,
      }),
    ),
    pagination: buildPaginationMeta({ page, pageSize, total }),
  };
}

export async function getCommunityPostOptions(user) {
  const categories = getAllowedCreateCategories(user);
  if (categories.length === 0) throw forbidden("Current user cannot publish community posts");

  if (isPrivilegedUser(user)) {
    const [cats, litters] = await prisma.$transaction([
      prisma.cat.findMany({
        where: { deleted_at: null },
        select: {
          id: true,
          name: true,
          gender: true,
          color: true,
          lifecycle_status: true,
          visibility: true,
        },
        orderBy: [{ updated_at: "desc" }, { id: "asc" }],
      }),
      prisma.litter.findMany({
        where: { deleted_at: null },
        select: {
          id: true,
          name: true,
          status: true,
          birth_date: true,
          expected_birth_date: true,
          visibility: true,
        },
        orderBy: [{ updated_at: "desc" }, { id: "asc" }],
      }),
    ]);

    return {
      categories,
      cats: cats.map(toPostOptionCatDto),
      litters: litters.map(toPostOptionLitterDto),
    };
  }

  const parentProfileId = getActiveParentProfileId(user);
  const links = await prisma.parentCatLink.findMany({
    where: {
      parent_profile_id: parentProfileId,
      status: "active",
      deleted_at: null,
      cat: { deleted_at: null },
    },
    include: { cat: true },
    orderBy: [{ started_at: "desc" }, { created_at: "desc" }, { id: "asc" }],
  });
  const catIds = links.map((link) => link.cat_id);
  const litters =
    catIds.length === 0
      ? []
      : await prisma.litter.findMany({
          where: {
            deleted_at: null,
            OR: [
              { father_cat_id: { in: catIds } },
              { mother_cat_id: { in: catIds } },
              { kitten_profiles: { some: { cat_id: { in: catIds } } } },
            ],
          },
          select: {
            id: true,
            name: true,
            status: true,
            birth_date: true,
            expected_birth_date: true,
            visibility: true,
          },
          orderBy: [{ updated_at: "desc" }, { id: "asc" }],
        });

  return {
    categories,
    cats: links.map((link) => ({
      ...toPostOptionCatDto(link.cat),
      relationship: link.relationship,
      startedAt: toIsoString(link.started_at),
    })),
    litters: litters.map(toPostOptionLitterDto),
  };
}

export async function createCommunityPost(input, user) {
  assertPlainObject(input);
  assertNoUnknownFields(input, POST_CREATE_FIELDS);
  const data = await normalizePostMutationInput(input, user, { mode: "create" });
  if (!isPrivilegedUser(user)) await checkCommunityText(data.content, user, 3);
  const authorSnapshot = getAuthorSnapshot(user);

  const post = await prisma.$transaction(async (transaction) => {
    const created = await transaction.post.create({
      data: {
        author_user_id: user.id,
        author_role_snapshot: authorSnapshot.role,
        author_name_snapshot: authorSnapshot.name,
        category: data.category,
        content: data.content,
        visibility: isPrivilegedUser(user) ? data.visibility : "hidden",
        pinned: data.pinned,
      },
    });

    await replacePostRelations(transaction, created.id, data.catIds, data.litterIds);
    return transaction.post.findUnique({
      where: { id: created.id },
      include: COMMUNITY_POST_DETAIL_INCLUDE,
    });
  });

  const publicData = await getPublicPostSupplements([post.id], {
    includeComments: true,
    includeHiddenMedia: true,
    revealHiddenRelations: true,
    viewer: user,
  });
  return toCommunityPostDto(post, publicData, {
    revealHiddenRelations: true,
    viewer: user,
  });
}

export async function updateCommunityPost(id, input, user) {
  assertPlainObject(input);
  assertNoUnknownFields(input, POST_UPDATE_FIELDS);
  const existing = await getMutablePost(id);
  ensureCanManagePost(user, existing);
  const data = await normalizePostMutationInput(input, user, { mode: "update", existing });
  if (!isPrivilegedUser(user) && data.content) await checkCommunityText(data.content, user, 3);

  const post = await prisma.$transaction(async (transaction) => {
    await transaction.post.update({
      where: { id },
      data: {
        ...(data.category ? { category: data.category } : {}),
        ...(data.content ? { content: data.content } : {}),
        ...(!isPrivilegedUser(user) ? { visibility: "hidden" } : data.visibility ? { visibility: data.visibility } : {}),
        ...(typeof data.pinned === "boolean" ? { pinned: data.pinned } : {}),
      },
    });
    if (data.catIds) await replacePostCats(transaction, id, data.catIds);
    if (data.litterIds) await replacePostLitters(transaction, id, data.litterIds);
    return transaction.post.findUnique({
      where: { id },
      include: COMMUNITY_POST_DETAIL_INCLUDE,
    });
  });

  const publicData = await getPublicPostSupplements([post.id], {
    includeComments: true,
    includeHiddenMedia: true,
    revealHiddenRelations: true,
    viewer: user,
  });
  return toCommunityPostDto(post, publicData, {
    revealHiddenRelations: true,
    viewer: user,
  });
}

export async function deleteCommunityPost(id, user) {
  const existing = await getMutablePost(id);
  ensureCanManagePost(user, existing);

  const now = new Date();
  const post = await prisma.post.update({
    where: { id },
    data: {
      deleted_at: now,
      visibility: "archived",
    },
    include: COMMUNITY_POST_DETAIL_INCLUDE,
  });

  const publicData = await getPublicPostSupplements([post.id], {
    includeComments: true,
    revealHiddenRelations: true,
    viewer: user,
  });
  return toCommunityPostDto(post, publicData, {
    revealHiddenRelations: true,
    viewer: user,
  });
}

export async function moderateCommunityPost(id, input, user) {
  ensurePrivilegedUser(user);
  assertPlainObject(input);
  assertNoUnknownFields(input, POST_MODERATION_FIELDS);

  const existing = await prisma.post.findFirst({
    where: { id },
    include: COMMUNITY_POST_DETAIL_INCLUDE,
  });
  if (!existing) throw notFound("Community post not found");

  const data = {};
  const expectedUpdatedAt = input.expectedUpdatedAt;
  if (Object.hasOwn(input, "visibility")) {
    data.visibility = normalizeVisibility(input.visibility);
  }
  if (Object.hasOwn(input, "pinned")) {
    data.pinned = Boolean(input.pinned);
  }
  if (Object.hasOwn(input, "deleted")) {
    const shouldDelete = Boolean(input.deleted);
    data.deleted_at = shouldDelete ? new Date() : null;
    if (shouldDelete) data.visibility = "archived";
  }
  if (Object.keys(data).length === 0)
    throw badRequest("At least one moderation field must be provided");
  if (data.visibility === "visible" && !isPrivilegedPost(existing) &&
      (typeof expectedUpdatedAt !== "string" || expectedUpdatedAt !== toIsoString(existing.updated_at) ||
       typeof input.expectedRevision !== "string")) {
    throw conflict("动态在审核期间发生变化，请刷新后重新审核");
  }
  const post = await prisma.$transaction(async (transaction) => {
    // Acquire the post write lock before reading attachments. Author edits, uploads,
    // and callbacks all touch updated_at, so approval cannot use a stale snapshot.
    const changed = await transaction.post.updateMany({
      where: { id, updated_at: existing.updated_at },
      data,
    });
    if (changed.count !== 1) throw conflict("动态在审核期间发生变化，请刷新后重新审核");
    if (data.visibility === "visible" && !isPrivilegedPost(existing)) {
      const current = await transaction.post.findUnique({
        where: { id }, include: { post_cats: true, post_litters: true },
      });
      const attachments = await transaction.mediaAsset.findMany({
        where: {
          deleted_at: null,
          bindings: { some: { owner_type: "post", owner_id: id, deleted_at: null } },
        },
        select: { id: true, status: true, metadata_json: true },
      });
      const mediaForRevision = attachments.map((item) => ({
        id: item.id,
        status: item.status,
        safetyStatus: item.metadata_json?.contentSafety?.suggest ?? null,
      }));
      if (moderationRevision(current, mediaForRevision) !== input.expectedRevision) {
        throw conflict("动态在审核期间发生变化，请刷新后重新审核");
      }
      if (attachments.some((item) => item.status !== "active" ||
          !["pass", "review"].includes(item.metadata_json?.contentSafety?.suggest))) {
        throw conflict("图片仍在安全检测中或未通过，暂不能公开动态");
      }
      await transaction.mediaBinding.updateMany({
        where: { owner_type: "post", owner_id: id, deleted_at: null },
        data: { visibility: "visible" },
      });
    }
    return transaction.post.findUnique({
      where: { id },
      include: COMMUNITY_POST_ADMIN_DETAIL_INCLUDE,
    });
  });
  const publicData = await getPublicPostSupplements([post.id], {
    includeComments: false,
    relationAccess: { revealAll: true },
    viewer: user,
  });
  return toAdminCommunityPostDto(post, {
    ...publicData,
    commentsByPostId: new Map([
      [post.id, post.comments.map((comment) => toCommunityCommentDto(comment, { viewer: user }))],
    ]),
    commentCountByPostId: new Map([
      [post.id, post.comments.filter((comment) => !comment.deleted_at).length],
    ]),
  });
}

export async function toggleCommunityPostLike(id, user) {
  await ensureVisiblePostExists(id);
  const existing = await prisma.postLike.findUnique({
    where: {
      post_id_user_id: {
        post_id: id,
        user_id: user.id,
      },
    },
    select: { id: true },
  });

  let liked = false;
  if (existing) {
    await prisma.postLike.delete({ where: { id: existing.id } });
  } else {
    await prisma.postLike.create({
      data: {
        post_id: id,
        user_id: user.id,
      },
    });
    liked = true;
  }

  const likeCount = await prisma.postLike.count({ where: { post_id: id } });
  return { liked, likeCount };
}

export async function createCommunityComment(postId, input, user) {
  assertPlainObject(input);
  assertNoUnknownFields(input, COMMENT_CREATE_FIELDS);
  await ensureVisiblePostExists(postId);
  const content = normalizeContent(input.content, "content", 500);
  if (!isPrivilegedUser(user)) await checkCommunityText(content, user, 2);

  const comment = await prisma.comment.create({
    data: {
      post_id: postId,
      author_user_id: user.id,
      content,
      visibility: isPrivilegedUser(user) ? "visible" : "hidden",
    },
    include: COMMENT_INCLUDE,
  });

  return toCommunityCommentDto(comment, { viewer: user });
}

export async function deleteCommunityComment(postId, commentId, user) {
  await ensureVisiblePostExists(postId);
  const comment = await prisma.comment.findFirst({
    where: {
      id: commentId,
      post_id: postId,
      deleted_at: null,
    },
    include: COMMENT_INCLUDE,
  });
  if (!comment) throw notFound("Community comment not found");
  if (!isPrivilegedUser(user) && comment.author_user_id !== user.id) {
    throw forbidden("Only the comment author or a keeper can delete this comment");
  }

  const updated = await prisma.comment.update({
    where: { id: comment.id },
    data: {
      deleted_at: new Date(),
      visibility: "archived",
    },
    include: COMMENT_INCLUDE,
  });
  return toCommunityCommentDto(updated, { viewer: user });
}

export async function moderateCommunityComment(postId, commentId, input, user) {
  ensurePrivilegedUser(user);
  assertPlainObject(input);
  assertNoUnknownFields(input, COMMENT_MODERATION_FIELDS);
  const comment = await prisma.comment.findFirst({
    where: {
      id: commentId,
      post_id: postId,
    },
    include: COMMENT_INCLUDE,
  });
  if (!comment) throw notFound("Community comment not found");

  const data = {};
  if (Object.hasOwn(input, "visibility")) {
    data.visibility = normalizeVisibility(input.visibility);
  }
  if (Object.hasOwn(input, "deleted")) {
    const shouldDelete = Boolean(input.deleted);
    data.deleted_at = shouldDelete ? new Date() : null;
    if (shouldDelete) data.visibility = "archived";
  }
  if (Object.keys(data).length === 0)
    throw badRequest("At least one moderation field must be provided");

  const updated = await prisma.comment.update({
    where: { id: comment.id },
    data,
    include: COMMENT_INCLUDE,
  });
  return toCommunityCommentDto(updated, { viewer: user });
}

export async function requestCommunityPostImageUpload(postId, input, user) {
  await ensureCanUploadToPost(postId, user);
  if (!isPrivilegedUser(user) && !["image/jpeg", "image/png", "image/gif"].includes(input?.mimeType)) {
    throw badRequest("猫友圈图片仅支持 JPG、PNG 或 GIF");
  }
  const upload = await requestImageUpload({
    ...input,
    ownerType: "post",
    ownerId: postId,
    bindingVisibility: isPrivilegedUser(user) ? "visible" : "hidden",
  });
  if (!isPrivilegedUser(user)) {
    await prisma.post.update({ where: { id: postId }, data: { visibility: "hidden" } });
  }
  return upload;
}

export async function completeCommunityPostImageUpload(postId, mediaId, input, user) {
  await ensureCanUploadToPost(postId, user);
  const media = await prisma.mediaAsset.findFirst({
    where: {
      id: mediaId,
      deleted_at: null,
      bindings: {
        some: {
          owner_type: "post",
          owner_id: postId,
          deleted_at: null,
        },
      },
    },
    select: { id: true },
  });
  if (!media) throw notFound("Community post media not found");
  const completed = await completeMediaUpload(mediaId, input);
  if (isPrivilegedUser(user)) return completed;
  const record = await prisma.mediaAsset.findUnique({ where: { id: mediaId } });
  const previousSafety = record.metadata_json?.contentSafety;
  const ageMs = Date.now() - Date.parse(previousSafety?.requestedAt || record.created_at);
  if (previousSafety?.traceId && previousSafety.suggest !== "failed" &&
      !(previousSafety.suggest === "pending" && ageMs > 30 * 60 * 1000)) return completed;
  const traceId = await requestCommunityImageCheck(resolveMediaSourceUrl(record), user);
  const metadata = record.metadata_json || {};
  const changed = await prisma.mediaAsset.updateMany({
    where: { id: mediaId, updated_at: record.updated_at },
    data: { metadata_json: { ...metadata, contentSafety: {
      traceId,
      suggest: traceId === "development-mock" ? "pass" : "pending",
      requestedAt: new Date().toISOString(),
    } } },
  });
  if (changed.count !== 1) throw conflict("图片检测状态已变化，请刷新后重试");
  await prisma.post.update({ where: { id: postId }, data: { visibility: "hidden" } });
  return completed;
}

export async function applyCommunityImageCheckResult(event) {
  if (event?.Event !== "wxa_media_check" ||
      event.appid !== config.wechat.appId ||
      typeof event.trace_id !== "string") return true;
  return prisma.$transaction(async (transaction) => {
    const matches = await transaction.$queryRaw`
      SELECT id FROM media_assets
      WHERE json_extract(metadata_json, '$.contentSafety.traceId') = ${event.trace_id}
      LIMIT 1
    `;
    if (!matches.length) return false;
    const media = await transaction.mediaAsset.findUnique({
      where: { id: matches[0].id }, include: { bindings: true },
    });
    if (!media) return false;
    const safety = media.metadata_json?.contentSafety;
    if (safety?.traceId !== event.trace_id || media.deleted_at) return true;
    // WeChat retries are idempotent. A later, conflicting result never changes a verdict.
    if (safety.suggest !== "pending") return true;
    const suggest = event.errcode === 0 && ["pass", "review", "risky"].includes(event.result?.suggest)
      ? event.result.suggest : "failed";
    const changed = await transaction.mediaAsset.updateMany({
      where: { id: media.id, updated_at: media.updated_at },
      data: { metadata_json: { ...media.metadata_json,
        contentSafety: { ...safety, suggest } } },
    });
    if (changed.count !== 1) return true;
    if (safety.purpose === "avatar") {
      if (suggest === "pass" && typeof safety.userId === "string") {
        const latest = await transaction.$queryRaw`
          SELECT id FROM media_assets
          WHERE json_extract(metadata_json, '$.contentSafety.purpose') = 'avatar'
            AND json_extract(metadata_json, '$.contentSafety.userId') = ${safety.userId}
          ORDER BY rowid DESC LIMIT 1
        `;
        if (latest[0]?.id === media.id) {
          await transaction.user.updateMany({
            where: { id: safety.userId, status: "active" },
            data: { avatar_url: media.source_url },
          });
        }
      }
      return true;
    }
    const postIds = media.bindings
      .filter((binding) => binding.owner_type === "post" && !binding.deleted_at)
      .map((binding) => binding.owner_id);
    if (postIds.length) {
      if (suggest !== "pass") {
        await transaction.mediaBinding.updateMany({
          where: { media_id: media.id, owner_type: "post", deleted_at: null },
          data: { visibility: "hidden" },
        });
      }
      await transaction.post.updateMany({
        where: { id: { in: postIds }, deleted_at: null },
        data: { ...(suggest !== "pass" ? { visibility: "hidden" } : {}), updated_at: new Date() },
      });
    }
    return true;
  });
}

export async function deleteCommunityPostMedia(postId, mediaId, user) {
  await ensureCanUploadToPost(postId, user);
  const binding = await prisma.mediaBinding.findFirst({
    where: {
      media_id: mediaId,
      owner_type: "post",
      owner_id: postId,
      deleted_at: null,
    },
  });
  if (!binding) throw notFound("Community post media not found");

  const updated = await prisma.mediaBinding.update({
    where: { id: binding.id },
    data: {
      deleted_at: new Date(),
      visibility: "archived",
    },
  });
  await prisma.post.update({ where: { id: postId }, data: { visibility: "hidden" } });

  return {
    id: updated.media_id,
    bindingId: updated.id,
    ownerType: updated.owner_type,
    ownerId: updated.owner_id,
    deletedAt: toIsoString(updated.deleted_at),
  };
}

function buildPostWhere(searchParams) {
  const category = searchParams.get("category");
  const catId = searchParams.get("catId");
  const litterId = searchParams.get("litterId");
  const query = searchParams.get("q");
  const where = {
    deleted_at: null,
    visibility: "visible",
  };

  if (category) {
    if (!CATEGORY_VALUES.has(category)) throw badRequest("category contains an unsupported value");
    where.category = category;
  }
  if (catId) {
    where.post_cats = {
      some: {
        cat_id: catId,
        cat: {
          deleted_at: null,
          visibility: "visible",
        },
      },
    };
  }
  if (litterId) {
    where.post_litters = {
      some: {
        litter_id: litterId,
        litter: {
          deleted_at: null,
          visibility: "visible",
        },
      },
    };
  }
  if (query) {
    where.content = { contains: query };
  }

  return where;
}

function buildAdminPostWhere(searchParams) {
  const category = searchParams.get("category");
  const visibility = searchParams.get("visibility");
  const authorUserId = searchParams.get("authorUserId");
  const query = searchParams.get("q");
  const includeDeleted = searchParams.get("includeDeleted") === "true";
  const where = {};

  if (!includeDeleted) where.deleted_at = null;
  if (category) {
    if (!CATEGORY_VALUES.has(category)) throw badRequest("category contains an unsupported value");
    where.category = category;
  }
  if (visibility) {
    if (!VISIBILITY_VALUES.has(visibility))
      throw badRequest("visibility contains an unsupported value");
    where.visibility = visibility;
  }
  if (authorUserId) where.author_user_id = authorUserId;
  if (query) {
    where.OR = [
      { content: { contains: query } },
      { author_name_snapshot: { contains: query } },
      { author: { nickname: { contains: query } } },
    ];
  }

  return where;
}

function buildAdminCommentWhere(searchParams) {
  const visibility = searchParams.get("visibility");
  const postId = searchParams.get("postId");
  const authorUserId = searchParams.get("authorUserId");
  const query = searchParams.get("q");
  const includeDeleted = searchParams.get("includeDeleted") === "true";
  const where = {};

  if (!includeDeleted) where.deleted_at = null;
  if (visibility) {
    if (!VISIBILITY_VALUES.has(visibility))
      throw badRequest("visibility contains an unsupported value");
    where.visibility = visibility;
  }
  if (postId) where.post_id = postId;
  if (authorUserId) where.author_user_id = authorUserId;
  if (query) {
    where.OR = [
      { content: { contains: query } },
      { author: { nickname: { contains: query } } },
      { author: { parent_profile: { display_name: { contains: query } } } },
      { post: { content: { contains: query } } },
      { post: { author_name_snapshot: { contains: query } } },
    ];
  }

  return where;
}

async function getPublicPostSupplements(
  postIds,
  {
    includeComments = false,
    includeHiddenMedia = false,
    relationAccess = null,
    revealHiddenRelations = false,
    viewer = null,
    mediaView = "legacy",
  } = {},
) {
  const mediaByPostId = await listVisiblePostMedia(postIds, { includeHiddenMedia, mediaView });
  const [commentGroups, likeGroups, viewerLikes, comments] =
    postIds.length === 0
      ? [[], [], [], []]
      : await Promise.all([
          prisma.comment.groupBy({
            by: ["post_id"],
            where: {
              post_id: { in: postIds },
              deleted_at: null,
              visibility: "visible",
            },
            _count: { _all: true },
          }),
          prisma.postLike.groupBy({
            by: ["post_id"],
            where: {
              post_id: { in: postIds },
            },
            _count: { _all: true },
          }),
          viewer
            ? prisma.postLike.findMany({
                where: {
                  post_id: { in: postIds },
                  user_id: viewer.id,
                },
                select: { post_id: true },
              })
            : [],
          includeComments
            ? prisma.comment.findMany({
                where: {
                  post_id: { in: postIds },
                  deleted_at: null,
                  visibility: "visible",
                },
                include: COMMENT_INCLUDE,
                orderBy: [{ created_at: "asc" }, { id: "asc" }],
              })
            : [],
        ]);

  const commentsByPostId = new Map(postIds.map((postId) => [postId, []]));
  for (const comment of comments) {
    commentsByPostId.get(comment.post_id)?.push(toCommunityCommentDto(comment, { viewer }));
  }

  return {
    commentCountByPostId: new Map(commentGroups.map((group) => [group.post_id, group._count._all])),
    likeCountByPostId: new Map(likeGroups.map((group) => [group.post_id, group._count._all])),
    mediaByPostId,
    commentsByPostId,
    likedPostIds: new Set(viewerLikes.map((like) => like.post_id)),
    relationAccess: relationAccess ?? (revealHiddenRelations ? { revealAll: true } : null),
    viewer,
  };
}

async function listVisiblePostMedia(postIds, { includeHiddenMedia = false, mediaView = "legacy" } = {}) {
  if (postIds.length === 0) return new Map();

  const media = await prisma.mediaAsset.findMany({
    where: {
      deleted_at: null,
      status: "active",
      bindings: {
        some: {
          owner_type: "post",
          owner_id: { in: postIds },
          ...(!includeHiddenMedia ? { visibility: "visible" } : {}),
          deleted_at: null,
        },
      },
    },
    include: {
      ...(mediaView !== "legacy" ? { variants: { where: { name: { in: ["card-v1", "display-v1"] } } } } : {}),
      bindings: {
        where: {
          owner_type: "post",
          owner_id: { in: postIds },
          ...(!includeHiddenMedia ? { visibility: "visible" } : {}),
          deleted_at: null,
        },
        orderBy: [{ sort_order: "asc" }, { created_at: "desc" }, { id: "asc" }],
      },
    },
    orderBy: [{ created_at: "desc" }, { id: "asc" }],
  });

  const byPostId = new Map(postIds.map((postId) => [postId, []]));
  for (const item of media) {
    for (const binding of item.bindings) {
      byPostId.get(binding.owner_id)?.push({ media: item, binding });
    }
  }
  for (const [postId, items] of byPostId) {
    items.sort((left, right) => left.binding.sort_order - right.binding.sort_order || left.media.id.localeCompare(right.media.id));
    byPostId.set(postId, (mediaView === "card" ? items.slice(0, 9) : items)
      .map(({ media, binding }) => toPostMediaDto(media, binding, mediaView)));
  }
  return byPostId;
}

function toCommunityPostDto(post, publicData) {
  return {
    id: post.id,
    authorName: post.author_name_snapshot,
    authorRole: post.author_role_snapshot,
    category: post.category,
    content: post.content,
    pinned: post.pinned,
    visibility: post.visibility,
    cats: post.post_cats
      .map((item) => toAccessibleCatDto(item.cat, publicData.relationAccess))
      .filter(Boolean),
    litters: post.post_litters
      .map((item) => toAccessibleLitterDto(item.litter, publicData.relationAccess))
      .filter(Boolean),
    mediaAssets: publicData.mediaByPostId.get(post.id) ?? [],
    comments: publicData.commentsByPostId.get(post.id) ?? [],
    commentCount: publicData.commentCountByPostId.get(post.id) ?? 0,
    likeCount: publicData.likeCountByPostId.get(post.id) ?? 0,
    likedByMe: publicData.likedPostIds.has(post.id),
    canEdit: canManagePost(publicData.viewer, post),
    canDelete: canManagePost(publicData.viewer, post),
    createdAt: toIsoString(post.created_at),
    updatedAt: toIsoString(post.updated_at),
  };
}

function toAdminCommunityPostDto(post, publicData) {
  const media = publicData.mediaByPostId.get(post.id) ?? [];
  return {
    ...toCommunityPostDto(post, publicData),
    authorUserId: post.author_user_id,
    deletedAt: toIsoString(post.deleted_at),
    moderationRevision: moderationRevision(post, media.map((item) => ({
      id: item.id, status: "active", safetyStatus: item.safetyStatus,
    }))),
  };
}

function moderationRevision(post, media) {
  const input = {
    content: post.content,
    category: post.category,
    catIds: post.post_cats.map((item) => item.cat_id).sort(),
    litterIds: post.post_litters.map((item) => item.litter_id).sort(),
    media: media.map((item) => [item.id, item.status, item.safetyStatus]).sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
  };
  return createHash("sha256").update(JSON.stringify(input)).digest("hex");
}

function toAdminCommunityCommentDto(comment, { viewer = null } = {}) {
  return {
    ...toCommunityCommentDto(comment, { viewer }),
    post: {
      id: comment.post.id,
      authorName: comment.post.author_name_snapshot,
      category: comment.post.category,
      content: comment.post.content,
      visibility: comment.post.visibility,
      pinned: comment.post.pinned,
      deletedAt: toIsoString(comment.post.deleted_at),
      createdAt: toIsoString(comment.post.created_at),
    },
  };
}

function toAccessibleCatDto(cat, relationAccess) {
  if (!cat || cat.deleted_at) return null;
  if (
    cat.visibility === "visible" ||
    relationAccess?.revealAll ||
    relationAccess?.catIds?.has(cat.id)
  ) {
    return toRelatedCatDto(cat);
  }
  return null;
}

function toAccessibleLitterDto(litter, relationAccess) {
  if (!litter || litter.deleted_at) return null;
  if (
    litter.visibility === "visible" ||
    relationAccess?.revealAll ||
    relationAccess?.litterIds?.has(litter.id)
  ) {
    return toRelatedLitterDto(litter);
  }
  return null;
}

function toRelatedCatDto(cat) {
  if (!cat || cat.deleted_at) return null;
  return {
    id: cat.id,
    name: cat.name,
    gender: cat.gender,
    color: cat.color,
    lifecycleStatus: cat.lifecycle_status,
    visibility: cat.visibility,
  };
}

function toPublicCatDto(cat) {
  if (!cat || cat.deleted_at || cat.visibility !== "visible") return null;
  return toRelatedCatDto(cat);
}

function toRelatedLitterDto(litter) {
  if (!litter || litter.deleted_at) return null;
  return {
    id: litter.id,
    name: litter.name,
    status: litter.status,
    birthDate: toIsoString(litter.birth_date),
    expectedBirthDate: toIsoString(litter.expected_birth_date),
    visibility: litter.visibility,
  };
}

function toPublicLitterDto(litter) {
  if (!litter || litter.deleted_at || litter.visibility !== "visible") return null;
  return toRelatedLitterDto(litter);
}

function toPostMediaDto(media, binding, mediaView = "legacy") {
  return {
    id: media.id,
    kind: media.kind,
    ...resolveMediaDeliveryFields(media, mediaView),
    title: media.title,
    altText: media.alt_text,
    mimeType: media.mime_type,
    width: media.width,
    height: media.height,
    usage: binding.usage,
    sortOrder: binding.sort_order,
    safetyStatus: media.metadata_json?.contentSafety?.suggest === "pending" &&
      Date.now() - Date.parse(media.metadata_json.contentSafety.requestedAt || media.created_at) > 30 * 60 * 1000
      ? "timeout" : media.metadata_json?.contentSafety?.suggest ?? null,
  };
}

function toCommunityCommentDto(comment, { viewer = null } = {}) {
  const author = comment.author;
  const parentProfile = author?.parent_profile;
  const roles = Array.isArray(author?.roles)
    ? author.roles.filter((role) => !role.revoked_at).map((role) => role.role)
    : [];
  const authorRole = parentProfile?.status === "active" ? "parent" : roles[0] || "user";
  return {
    id: comment.id,
    postId: comment.post_id,
    authorName: parentProfile?.display_name || author?.nickname || "星月猫友",
    authorRole,
    content: comment.content,
    visibility: comment.visibility,
    canDelete: Boolean(
      viewer && (isPrivilegedUser(viewer) || viewer.id === comment.author_user_id),
    ),
    createdAt: toIsoString(comment.created_at),
    updatedAt: toIsoString(comment.updated_at),
    deletedAt: toIsoString(comment.deleted_at),
  };
}

async function normalizePostMutationInput(input, user, { mode, existing = null }) {
  if (mode === "create" && !canCreateAnyCategory(user)) {
    throw forbidden("Current user cannot publish community posts");
  }

  const data = {};
  if (mode === "create" || Object.hasOwn(input, "category")) {
    data.category = normalizeCategory(input.category);
    ensureCanUseCategory(user, data.category);
  }
  if (mode === "create" || Object.hasOwn(input, "content")) {
    data.content = normalizeContent(input.content, "content", 2000);
  }
  if (Object.hasOwn(input, "visibility")) {
    data.visibility = normalizeVisibility(input.visibility);
  } else if (mode === "create") {
    data.visibility = "visible";
  }
  if (Object.hasOwn(input, "pinned")) {
    if (!isPrivilegedUser(user)) throw forbidden("Only keepers can pin community posts");
    data.pinned = Boolean(input.pinned);
  } else if (mode === "create") {
    data.pinned = false;
  }
  if (Object.hasOwn(input, "catIds") || mode === "create") {
    data.catIds = await normalizeAllowedCatIds(input.catIds, user);
  }
  if (Object.hasOwn(input, "litterIds") || mode === "create") {
    data.litterIds = await normalizeAllowedLitterIds(input.litterIds, user, data.catIds);
  }

  if (mode === "update" && Object.keys(data).length === 0) {
    throw badRequest("At least one post field must be provided");
  }
  if (existing && data.category) ensureCanUseCategory(user, data.category);

  return data;
}

function normalizeCategory(value) {
  const category = requiredString(value, "category");
  if (!CATEGORY_VALUES.has(category)) throw badRequest("category contains an unsupported value");
  return category;
}

function normalizeVisibility(value) {
  const visibility = requiredString(value, "visibility");
  if (!VISIBILITY_VALUES.has(visibility))
    throw badRequest("visibility contains an unsupported value");
  return visibility;
}

function normalizeContent(value, fieldName, maxLength) {
  const content = requiredString(value, fieldName);
  if (content.length > maxLength) {
    throw badRequest(`${fieldName} must be ${maxLength} characters or fewer`);
  }
  return content;
}

async function normalizeAllowedCatIds(value, user) {
  const catIds = normalizeIdArray(value, "catIds");
  if (catIds.length === 0) return [];

  if (isPrivilegedUser(user)) {
    const cats = await prisma.cat.findMany({
      where: { id: { in: catIds }, deleted_at: null },
      select: { id: true },
    });
    return assertAllRequestedIdsExist(catIds, cats, "catIds");
  }

  const parentProfileId = getActiveParentProfileId(user);
  const links = await prisma.parentCatLink.findMany({
    where: {
      parent_profile_id: parentProfileId,
      cat_id: { in: catIds },
      status: "active",
      deleted_at: null,
      cat: { deleted_at: null },
    },
    select: { cat_id: true },
  });
  const allowedIds = links.map((link) => link.cat_id);
  if (allowedIds.length !== catIds.length) {
    throw forbidden("Parent can only link their own active cats");
  }
  return catIds;
}

async function normalizeAllowedLitterIds(value, user, alreadyAllowedCatIds = null) {
  const litterIds = normalizeIdArray(value, "litterIds");
  if (litterIds.length === 0) return [];

  if (isPrivilegedUser(user)) {
    const litters = await prisma.litter.findMany({
      where: { id: { in: litterIds }, deleted_at: null },
      select: { id: true },
    });
    return assertAllRequestedIdsExist(litterIds, litters, "litterIds");
  }

  const parentProfileId = getActiveParentProfileId(user);
  const parentCatIds =
    alreadyAllowedCatIds && alreadyAllowedCatIds.length > 0
      ? alreadyAllowedCatIds
      : await listActiveParentCatIds(parentProfileId);
  if (parentCatIds.length === 0) throw forbidden("Parent has no active cats to link litters");

  const litters = await prisma.litter.findMany({
    where: {
      id: { in: litterIds },
      deleted_at: null,
      OR: [
        { father_cat_id: { in: parentCatIds } },
        { mother_cat_id: { in: parentCatIds } },
        { kitten_profiles: { some: { cat_id: { in: parentCatIds } } } },
      ],
    },
    select: { id: true },
  });
  return assertAllRequestedIdsExist(litterIds, litters, "litterIds");
}

async function listActiveParentCatIds(parentProfileId) {
  const links = await prisma.parentCatLink.findMany({
    where: {
      parent_profile_id: parentProfileId,
      status: "active",
      deleted_at: null,
      cat: { deleted_at: null },
    },
    select: { cat_id: true },
  });
  return links.map((link) => link.cat_id);
}

function normalizeIdArray(value, fieldName) {
  if (value == null) return [];
  if (!Array.isArray(value)) throw badRequest(`${fieldName} must be an array`);
  return Array.from(
    new Set(value.map((item, index) => requiredString(item, `${fieldName}[${index}]`))),
  );
}

function assertAllRequestedIdsExist(requestedIds, records, fieldName) {
  const found = new Set(records.map((record) => record.id));
  const missing = requestedIds.filter((id) => !found.has(id));
  if (missing.length > 0) {
    throw forbidden(`One or more ${fieldName} are not allowed`, { ids: missing });
  }
  return requestedIds;
}

async function replacePostRelations(transaction, postId, catIds, litterIds) {
  await replacePostCats(transaction, postId, catIds);
  await replacePostLitters(transaction, postId, litterIds);
}

async function replacePostCats(transaction, postId, catIds) {
  await transaction.postCat.deleteMany({ where: { post_id: postId } });
  for (const catId of catIds) {
    await transaction.postCat.create({ data: { post_id: postId, cat_id: catId } });
  }
}

async function replacePostLitters(transaction, postId, litterIds) {
  await transaction.postLitter.deleteMany({ where: { post_id: postId } });
  for (const litterId of litterIds) {
    await transaction.postLitter.create({ data: { post_id: postId, litter_id: litterId } });
  }
}

async function getMutablePost(id) {
  const post = await prisma.post.findFirst({
    where: { id, deleted_at: null },
    include: COMMUNITY_POST_DETAIL_INCLUDE,
  });
  if (!post) throw notFound("Community post not found");
  return post;
}

async function ensureVisiblePostExists(id) {
  const post = await prisma.post.findFirst({
    where: { id, deleted_at: null, visibility: "visible" },
    select: { id: true },
  });
  if (!post) throw notFound("Community post not found");
}

async function ensureCanUploadToPost(postId, user) {
  const post = await getMutablePost(postId);
  ensureCanManagePost(user, post);
  if (!isPrivilegedUser(user) && !isActiveParentUser(user)) {
    throw forbidden("Only parents and keepers can upload post images");
  }
}

function ensureCanManagePost(user, post) {
  if (!canManagePost(user, post)) throw forbidden("Current user cannot manage this post");
}

function ensurePrivilegedUser(user) {
  if (!isPrivilegedUser(user)) throw forbidden("Only keepers can moderate community content");
}

function canManagePost(user, post) {
  if (!user || !post) return false;
  if (isPrivilegedUser(user)) return isPrivilegedPost(post);
  return isActiveParentUser(user) && !isPrivilegedPost(post) && post.author_user_id === user.id;
}

function isPrivilegedPost(post) {
  return post.author_role_snapshot === "keeper" || post.author_role_snapshot === "admin";
}

function canReadPostDetail(user, post) {
  if (!post || post.deleted_at) return false;
  if (post.visibility === "visible") return true;
  if (!user) return false;
  return isPrivilegedUser(user) || post.author_user_id === user.id;
}

async function getRelationAccessForPostDetail(user, post) {
  if (!user) return null;
  if (isPrivilegedUser(user)) return { revealAll: true };
  if (
    post.author_user_id !== user.id ||
    !hasRole(user, "parent") ||
    user.parentProfile?.status !== "active"
  ) {
    return null;
  }

  const linkedCatIds = post.post_cats.map((item) => item.cat_id);
  const linkedLitterIds = post.post_litters.map((item) => item.litter_id);
  const [catLinks, allowedLitters] = await Promise.all([
    linkedCatIds.length === 0
      ? []
      : prisma.parentCatLink.findMany({
          where: {
            parent_profile_id: user.parentProfile.id,
            cat_id: { in: linkedCatIds },
            status: "active",
            deleted_at: null,
            cat: { deleted_at: null },
          },
          select: { cat_id: true },
        }),
    linkedLitterIds.length === 0
      ? []
      : prisma.litter.findMany({
          where: {
            id: { in: linkedLitterIds },
            deleted_at: null,
            OR: [
              {
                father_cat: {
                  parent_cat_links: {
                    some: {
                      parent_profile_id: user.parentProfile.id,
                      status: "active",
                      deleted_at: null,
                    },
                  },
                },
              },
              {
                mother_cat: {
                  parent_cat_links: {
                    some: {
                      parent_profile_id: user.parentProfile.id,
                      status: "active",
                      deleted_at: null,
                    },
                  },
                },
              },
              {
                kitten_profiles: {
                  some: {
                    cat: {
                      parent_cat_links: {
                        some: {
                          parent_profile_id: user.parentProfile.id,
                          status: "active",
                          deleted_at: null,
                        },
                      },
                    },
                  },
                },
              },
            ],
          },
          select: { id: true },
        }),
  ]);

  return {
    catIds: new Set(catLinks.map((link) => link.cat_id)),
    litterIds: new Set(allowedLitters.map((litter) => litter.id)),
  };
}

function ensureCanUseCategory(user, category) {
  if (isPrivilegedUser(user)) return;
  if (isActiveParentUser(user) && PARENT_CATEGORY_VALUES.has(category)) return;
  throw forbidden("Current user cannot publish this category");
}

function canCreateAnyCategory(user) {
  return getAllowedCreateCategories(user).length > 0;
}

function getAllowedCreateCategories(user) {
  if (!user) return [];
  if (isPrivilegedUser(user)) return Array.from(CATEGORY_VALUES);
  if (isActiveParentUser(user) && getActiveParentProfileId(user)) {
    return Array.from(PARENT_CATEGORY_VALUES);
  }
  return [];
}

function getActiveParentProfileId(user) {
  if (!hasRole(user, "parent")) throw forbidden("Active parent profile is required");
  const profile = user.parentProfile;
  if (!profile || profile.status !== "active") {
    throw forbidden("Active parent profile is required");
  }
  return profile.id;
}

function isPrivilegedUser(user) {
  return hasRole(user, "admin") || hasRole(user, "keeper");
}

function isActiveParentUser(user) {
  return hasRole(user, "parent") && user.parentProfile?.status === "active";
}

function hasRole(user, role) {
  return Boolean(user?.roles?.includes(role));
}

function getAuthorSnapshot(user) {
  if (hasRole(user, "keeper")) return { name: user.nickname || "星月猫舍", role: "keeper" };
  if (hasRole(user, "admin")) return { name: user.nickname || "星月猫舍", role: "admin" };
  if (isActiveParentUser(user) && user.parentProfile?.displayName) {
    return { name: user.parentProfile.displayName, role: "parent" };
  }
  return { name: user.nickname || "星月猫友", role: "user" };
}

function toPostOptionCatDto(cat) {
  return {
    id: cat.id,
    name: cat.name,
    gender: cat.gender,
    color: cat.color,
    lifecycleStatus: cat.lifecycle_status,
    visibility: cat.visibility,
  };
}

function toPostOptionLitterDto(litter) {
  return {
    id: litter.id,
    name: litter.name,
    status: litter.status,
    birthDate: toIsoString(litter.birth_date),
    expectedBirthDate: toIsoString(litter.expected_birth_date),
    visibility: litter.visibility,
  };
}

function assertPlainObject(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw badRequest("Request body must be a JSON object");
  }
}

function assertNoUnknownFields(input, allowedFields) {
  const allowed = new Set(allowedFields);
  const unknownFields = Object.keys(input).filter((field) => !allowed.has(field));
  if (unknownFields.length > 0) {
    throw badRequest("Request body contains unsupported fields", {
      fields: unknownFields,
    });
  }
}

function requiredString(value, fieldName) {
  if (typeof value !== "string" || value.trim() === "") {
    throw badRequest(`${fieldName} is required`);
  }
  return value.trim();
}

function toIsoString(value) {
  return value ? value.toISOString() : null;
}

const COMMENT_INCLUDE = {
  author: {
    include: {
      roles: true,
      parent_profile: true,
    },
  },
};

const COMMUNITY_POST_INCLUDE = {
  post_cats: {
    include: {
      cat: true,
    },
  },
  post_litters: {
    include: {
      litter: true,
    },
  },
};

const COMMUNITY_POST_DETAIL_INCLUDE = {
  ...COMMUNITY_POST_INCLUDE,
  author: true,
};

const COMMUNITY_POST_ADMIN_DETAIL_INCLUDE = {
  ...COMMUNITY_POST_DETAIL_INCLUDE,
  comments: {
    include: COMMENT_INCLUDE,
    orderBy: [{ created_at: "asc" }, { id: "asc" }],
  },
};
