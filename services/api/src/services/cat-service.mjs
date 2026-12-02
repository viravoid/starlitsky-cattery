import { prisma } from "../db/prisma.mjs";
import { badRequest, notFound } from "../utils/errors.mjs";
import { buildPaginationMeta, parseBooleanParam, parsePagination } from "../utils/request.mjs";
import { resolveMediaSourceUrl, resolveMediaThumbnailUrl } from "./media-delivery-service.mjs";
import { createPresignedGetUrl } from "./object-storage-service.mjs";
import {
  createBreedingProfileWithClient,
  createKittenProfileWithClient,
} from "./profile-service.mjs";

const VISIBILITY_VALUES = new Set(["visible", "hidden", "archived"]);
const CAT_GRADE_VALUES = new Set(["pet", "show"]);
const CREATE_FIELDS = [
  "name",
  "gender",
  "grade",
  "color",
  "birthday",
  "lifecycleStatus",
  "personality",
  "storyJson",
  "visibility",
];
const UPDATE_FIELDS = CREATE_FIELDS;

export async function listCats(searchParams, options = {}) {
  const { page, pageSize, skip, take } = parsePagination(searchParams);
  const where = buildCatWhere(searchParams, options);

  const [items, total] = await prisma.$transaction([
    prisma.cat.findMany({
      where,
      include: buildCatInclude(options),
      orderBy: [{ created_at: "desc" }, { id: "asc" }],
      skip,
      take,
    }),
    prisma.cat.count({ where }),
  ]);
  const mediaByCatId = await listVisibleCatMedia(items.map((cat) => cat.id));

  return {
    items: items.map((cat) => toCatDto(cat, mediaByCatId, options)),
    pagination: buildPaginationMeta({ page, pageSize, total }),
  };
}

export async function listHomePreviewCats() {
  const where = {
    deleted_at: null,
    visibility: "visible",
    kitten_profile: { sale_status: { in: ["available", "reserved", "evaluating"] } },
  };
  const items = await prisma.cat.findMany({
    where,
    include: buildCatInclude({}),
    orderBy: [{ created_at: "desc" }, { id: "asc" }],
    take: 6,
  });
  const mediaByCatId = await listVisibleCatMedia(items.map((cat) => cat.id));
  return { items: items.map((cat) => toCatDto(cat, mediaByCatId, { view: "card" })) };
}

export async function getCat(id, options = {}) {
  const cat = await prisma.cat.findFirst({
    where: {
      id,
      ...(options.includeDeleted ? {} : { deleted_at: null }),
      ...(options.includeHidden ? {} : { visibility: "visible" }),
    },
    include: buildCatInclude(options),
  });

  if (!cat) throw notFound("Cat not found");
  const mediaByCatId = await listVisibleCatMedia([cat.id]);
  return toCatDto(cat, mediaByCatId, options);
}

export async function createCat(input) {
  assertPlainObject(input);
  const data = normalizeCatInput(input, {
    mode: "create",
    allowedFields: CREATE_FIELDS,
  });

  const cat = await prisma.cat.create({ data });
  return toCatDto(cat);
}

export async function createCatWithKittenProfile(input) {
  const { cat: catInput, kittenProfile } = normalizeCreateCatWithProfileInput(input);

  const cat = await prisma.$transaction(async (transaction) => {
    const createdCat = await transaction.cat.create({
      data: normalizeCatInput(catInput, {
        mode: "create",
        allowedFields: CREATE_FIELDS,
      }),
    });
    await createKittenProfileWithClient(transaction, createdCat.id, kittenProfile, {
      ensureCat: false,
    });
    return transaction.cat.findUnique({
      where: { id: createdCat.id },
      include: buildCatInclude({ includeHidden: true }),
    });
  });

  return toCatDto(cat);
}

export async function createCatWithBreedingProfile(input) {
  const { cat: catInput, breedingProfile } = normalizeCreateCatWithProfileInput(input);

  const cat = await prisma.$transaction(async (transaction) => {
    const createdCat = await transaction.cat.create({
      data: normalizeCatInput(catInput, {
        mode: "create",
        allowedFields: CREATE_FIELDS,
      }),
    });
    await createBreedingProfileWithClient(transaction, createdCat.id, breedingProfile, {
      ensureCat: false,
    });
    return transaction.cat.findUnique({
      where: { id: createdCat.id },
      include: buildCatInclude({ includeHidden: true }),
    });
  });

  return toCatDto(cat);
}

export async function updateCat(id, input) {
  assertPlainObject(input);
  const existing = await prisma.cat.findFirst({
    where: {
      id,
      deleted_at: null,
    },
  });

  if (!existing) throw notFound("Cat not found");

  const data = normalizeCatInput(input, {
    mode: "update",
    allowedFields: UPDATE_FIELDS,
  });

  if (Object.keys(data).length === 0) {
    throw badRequest("At least one cat field must be provided");
  }

  const cat = await prisma.cat.update({
    where: { id },
    data,
  });

  return toCatDto(cat);
}

export async function deleteCat(id) {
  const existing = await prisma.cat.findFirst({
    where: {
      id,
      deleted_at: null,
    },
  });

  if (!existing) throw notFound("Cat not found");

  const cat = await prisma.cat.update({
    where: { id },
    data: {
      deleted_at: new Date(),
      visibility: "archived",
    },
  });

  return toCatDto(cat);
}

async function ensureActiveCatExists(id, label = "Cat") {
  const cat = await prisma.cat.findFirst({
    where: {
      id,
      deleted_at: null,
    },
    select: { id: true },
  });

  if (!cat) throw badRequest(`${label} does not exist`);
}

export async function ensureActiveParentCatsExist(fatherCatId, motherCatId) {
  if (fatherCatId === motherCatId) {
    throw badRequest("Father cat and mother cat must be different");
  }

  await Promise.all([
    ensureActiveCatExists(fatherCatId, "Father cat"),
    ensureActiveCatExists(motherCatId, "Mother cat"),
  ]);
}

function buildCatWhere(searchParams, options = {}) {
  const includeDeleted = parseBooleanParam(searchParams.get("includeDeleted"));
  const query = searchParams.get("q");
  const lifecycleStatus = searchParams.get("lifecycleStatus");
  const visibility = searchParams.get("visibility");

  const where = {};
  if (!includeDeleted) where.deleted_at = null;
  if (lifecycleStatus) where.lifecycle_status = lifecycleStatus;
  if (options.includeHidden) {
    if (visibility) where.visibility = visibility;
  } else {
    where.visibility = "visible";
  }
  if (query) {
    where.OR = [
      { name: { contains: query } },
      { color: { contains: query } },
      { personality: { contains: query } },
    ];
  }

  return where;
}

function normalizeCatInput(input, { mode, allowedFields }) {
  assertNoUnknownFields(input, allowedFields);

  const data = {};

  if (mode === "create" || Object.hasOwn(input, "name")) {
    data.name = requiredString(input.name, "name");
  }

  assignNullableString(data, "gender", input, "gender");
  if (Object.hasOwn(input, "grade")) {
    if (input.grade !== null && !CAT_GRADE_VALUES.has(input.grade)) {
      throw badRequest("grade must be pet, show, or null");
    }
    data.grade = input.grade;
  }
  assignNullableString(data, "color", input, "color");
  assignNullableString(data, "personality", input, "personality");
  assignOptionalString(data, "lifecycle_status", input, "lifecycleStatus");
  assignVisibility(data, input);

  if (Object.hasOwn(input, "birthday")) {
    data.birthday = parseNullableDate(input.birthday, "birthday");
  }

  if (Object.hasOwn(input, "storyJson")) {
    data.story_json = input.storyJson ?? null;
  }

  return data;
}

function normalizeCreateCatWithProfileInput(input) {
  assertPlainObject(input);
  assertNoUnknownFields(input, ["cat", "kittenProfile", "breedingProfile"]);
  if (!isPlainObject(input.cat)) throw badRequest("cat must be a JSON object");

  if (Object.hasOwn(input, "kittenProfile")) {
    if (Object.hasOwn(input, "breedingProfile")) {
      throw badRequest("Only one profile type can be created at a time");
    }
    if (!isPlainObject(input.kittenProfile)) {
      throw badRequest("kittenProfile must be a JSON object");
    }
    return { cat: input.cat, kittenProfile: input.kittenProfile };
  }

  if (Object.hasOwn(input, "breedingProfile")) {
    if (!isPlainObject(input.breedingProfile)) {
      throw badRequest("breedingProfile must be a JSON object");
    }
    return { cat: input.cat, breedingProfile: input.breedingProfile };
  }

  throw badRequest("A kittenProfile or breedingProfile is required");
}

async function listVisibleCatMedia(catIds) {
  if (catIds.length === 0) return new Map();

  const media = await prisma.mediaAsset.findMany({
    where: {
      deleted_at: null,
      status: "active",
      bindings: {
        some: {
          owner_type: "cat",
          owner_id: { in: catIds },
          visibility: "visible",
          deleted_at: null,
        },
      },
    },
    include: {
      variants: { where: { name: { in: ["card-v1", "display-v1"] } } },
      bindings: {
        where: {
          owner_type: "cat",
          owner_id: { in: catIds },
          visibility: "visible",
          deleted_at: null,
        },
        orderBy: [{ sort_order: "asc" }, { created_at: "desc" }, { id: "asc" }],
      },
    },
    orderBy: [{ created_at: "desc" }, { id: "asc" }],
  });
  const byCatId = new Map(catIds.map((catId) => [catId, []]));
  for (const item of media) {
    for (const binding of item.bindings) {
      byCatId.get(binding.owner_id)?.push({ media: item, binding });
    }
  }
  return byCatId;
}

function toCatDto(cat, mediaByCatId = new Map(), options = {}) {
  const boundMedia = mediaByCatId.get(cat.id) ?? [];
  const mediaAssets = options.view === "card"
    ? selectCardMedia(cat, boundMedia).map(({ media, binding }) => toVariantCatMediaDto(media, binding, "card-v1"))
    : options.view === "manifest"
      ? sortBoundMedia(boundMedia).map(({ media, binding }) => toManifestCatMediaDto(media, binding))
      : boundMedia.map(({ media, binding }) => toCatMediaDto(media, binding));
  return {
    id: cat.id,
    ...readCatPublicContentFields(cat.story_json),
    name: cat.name,
    gender: cat.gender,
    grade: cat.grade,
    color: cat.color,
    birthday: toIsoString(cat.birthday),
    lifecycleStatus: cat.lifecycle_status,
    personality: cat.personality,
    storyJson: cat.story_json,
    ...readCatPresentationFields(cat.story_json),
    visibility: cat.visibility,
    breedingProfile: cat.breeding_profile ? toBreedingProfileDto(cat.breeding_profile) : null,
    kittenProfile: cat.kitten_profile ? toKittenProfileDto(cat.kitten_profile, options) : null,
    ...(options.includeParentLinks
      ? {
          parentCatLinks: (cat.parent_cat_links ?? []).map(toParentCatLinkSummaryDto),
        }
      : {}),
    mediaAssets,
    createdAt: toIsoString(cat.created_at),
    updatedAt: toIsoString(cat.updated_at),
    deletedAt: toIsoString(cat.deleted_at),
  };
}

function sortBoundMedia(items) {
  return [...items].sort((left, right) =>
    left.binding.sort_order - right.binding.sort_order || left.media.id.localeCompare(right.media.id));
}

function selectCardMedia(cat, items) {
  const sorted = sortBoundMedia(items).filter(({ media }) => media.kind === "image");
  if (!sorted.length) return [];
  const presentation = readCatPresentationFields(cat.story_json);
  const selectedId = presentation.entryCoverSelections?.listCard?.imageId;
  const selected = sorted.find(({ media }) => media.id === selectedId);
  return [selected ?? sorted.find(({ binding }) => binding.usage === "cover") ?? sorted[0]];
}

function toVariantCatMediaDto(media, binding, name) {
  const row = media.variants?.find((item) => item.name === name && item.source_checksum === media.checksum);
  const signed = row?.status === "ready" && row.object_key && row.bucket && row.checksum
    ? createPresignedGetUrl({ bucket: row.bucket, objectKey: row.object_key })
    : null;
  return {
    id: media.id,
    kind: media.kind,
    sourceUrl: "",
    thumbnailUrl: signed?.url ?? null,
    variantStatus: row?.status ?? "missing",
    sourceChecksum: media.checksum,
    title: media.title,
    altText: media.alt_text,
    mimeType: media.mime_type,
    width: media.width,
    height: media.height,
    usage: binding.usage,
    sortOrder: binding.sort_order,
  };
}

function toManifestCatMediaDto(media, binding) {
  return {
    id: media.id,
    kind: media.kind,
    sourceUrl: "",
    thumbnailUrl: null,
    sourceChecksum: media.checksum,
    variantStatus: media.variants?.find((item) => item.name === "display-v1" && item.source_checksum === media.checksum)?.status ?? "missing",
    title: media.title,
    altText: media.alt_text,
    mimeType: media.mime_type,
    width: media.width,
    height: media.height,
    usage: binding.usage,
    sortOrder: binding.sort_order,
  };
}

function toParentCatLinkSummaryDto(link) {
  return {
    id: link.id,
    parentProfileId: link.parent_profile_id,
    catId: link.cat_id,
    relationship: link.relationship,
    status: link.status,
    parentProfile: link.parent_profile
      ? {
          id: link.parent_profile.id,
          displayName: link.parent_profile.display_name,
        }
      : undefined,
  };
}

function toBreedingProfileDto(profile) {
  return {
    catId: profile.cat_id,
    category: profile.breeding_role,
    reproductiveState: profile.reproductive_state,
    statusLabel: profile.status_label,
    trait: profile.trait,
    source: profile.source,
    sortOrder: profile.sort_order,
  };
}

function toKittenProfileDto(profile, options = {}) {
  return {
    catId: profile.cat_id,
    litterId: profile.litter_id,
    saleStatus: profile.sale_status,
    priceText: profile.price_text,
    structureRatingJson: profile.structure_rating_json,
    adoptedAt: toIsoString(profile.adopted_at),
    litter: profile.litter
      ? {
          id: profile.litter.id,
          name: profile.litter.name,
          status: profile.litter.status,
          fatherCatId: profile.litter.father_cat_id,
          motherCatId: profile.litter.mother_cat_id,
          fatherCat: toPublicRelatedCatOrNull(profile.litter.father_cat, options),
          motherCat: toPublicRelatedCatOrNull(profile.litter.mother_cat, options),
        }
      : null,
  };
}

function toPublicRelatedCatOrNull(cat, options = {}) {
  if (!cat) return null;
  if (!options.includeHidden && (cat.visibility !== "visible" || cat.deleted_at)) return null;
  return toRelatedCatDto(cat);
}

function toRelatedCatDto(cat) {
  return {
    id: cat.id,
    name: cat.name,
    gender: cat.gender,
    color: cat.color,
    lifecycleStatus: cat.lifecycle_status,
    visibility: cat.visibility,
  };
}

function toCatMediaDto(media, binding) {
  return {
    id: media.id,
    kind: media.kind,
    sourceUrl: resolveMediaSourceUrl(media),
    thumbnailUrl: resolveMediaThumbnailUrl(media),
    title: media.title,
    altText: media.alt_text,
    mimeType: media.mime_type,
    width: media.width,
    height: media.height,
    usage: binding.usage,
    sortOrder: binding.sort_order,
  };
}

function readCatPublicContentFields(storyJson) {
  if (!isPlainObject(storyJson)) return {};
  const source = isPlainObject(storyJson.source) ? storyJson.source : {};
  const publicContentId =
    typeof source.publicContentId === "string" && source.publicContentId.trim()
      ? source.publicContentId.trim()
      : "";
  return publicContentId ? { publicContentId } : {};
}

function readCatPresentationFields(storyJson) {
  if (!storyJson || typeof storyJson !== "object" || Array.isArray(storyJson)) return {};
  const source =
    storyJson.imagePresentation &&
    typeof storyJson.imagePresentation === "object" &&
    !Array.isArray(storyJson.imagePresentation)
      ? storyJson.imagePresentation
      : storyJson;

  return {
    ...(isPlainObject(source.entryCoverSelections)
      ? { entryCoverSelections: source.entryCoverSelections }
      : {}),
    ...(isPlainObject(source.coverPresentations)
      ? { coverPresentations: source.coverPresentations }
      : {}),
    ...(isPlainObject(source.detailImagePresentations)
      ? { detailImagePresentations: source.detailImagePresentations }
      : {}),
    ...(isPlainObject(source.detailCarouselPresentations)
      ? { detailCarouselPresentations: source.detailCarouselPresentations }
      : {}),
  };
}

function isPlainObject(value) {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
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

function nullableString(value, fieldName) {
  if (value == null) return null;
  if (typeof value !== "string") throw badRequest(`${fieldName} must be a string`);
  return value.trim() || null;
}

function assignNullableString(data, dataField, input, inputField) {
  if (Object.hasOwn(input, inputField)) {
    data[dataField] = nullableString(input[inputField], inputField);
  }
}

function assignOptionalString(data, dataField, input, inputField) {
  if (!Object.hasOwn(input, inputField)) return;

  if (typeof input[inputField] !== "string" || input[inputField].trim() === "") {
    throw badRequest(`${inputField} must be a non-empty string`);
  }

  data[dataField] = input[inputField].trim();
}

function assignVisibility(data, input) {
  if (!Object.hasOwn(input, "visibility")) return;

  if (!VISIBILITY_VALUES.has(input.visibility)) {
    throw badRequest("visibility must be visible, hidden, or archived");
  }

  data.visibility = input.visibility;
}

function parseNullableDate(value, fieldName) {
  if (value == null) return null;
  if (typeof value !== "string") throw badRequest(`${fieldName} must be an ISO date string`);

  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    throw badRequest(`${fieldName} must be a valid ISO date string`);
  }

  return parsed;
}

function toIsoString(value) {
  return value ? value.toISOString() : null;
}

function buildCatInclude(options = {}) {
  return {
    breeding_profile: true,
    kitten_profile: {
      include: {
        litter: {
          include: {
            father_cat: true,
            mother_cat: true,
          },
        },
      },
    },
    ...(options.includeParentLinks
      ? {
          parent_cat_links: {
            where: { deleted_at: null },
            include: {
              parent_profile: {
                select: {
                  id: true,
                  display_name: true,
                },
              },
            },
            orderBy: [{ status: "asc" }, { created_at: "desc" }, { id: "asc" }],
          },
        }
      : {}),
  };
}
