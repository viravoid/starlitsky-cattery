import type {
  AdminDashboardOverviewData,
  CatData,
  CatListData,
  AttachCatToLitterRequest,
  AdminCommunityCommentListData,
  AdminCommunityPostData,
  AdminCommunityPostListData,
  AdminUserListData,
  AdminUserData,
  ParentAdminEventData,
  ParentManagementOverviewData,
  AdminPasswordLoginData,
  AdminPasswordLoginRequest,
  BreedingCatProfileData,
  CertifyExistingUserAsParentRequest,
  CreateBreedingCatProfileRequest,
  CreateCatRequest,
  CreateCatWithBreedingProfileRequest,
  CreateCatWithKittenProfileRequest,
  CurrentUserResponseData,
  CreateKittenProfileRequest,
  CreateImageUploadRequest,
  CreateLitterRequest,
  CreateMediaAssetRequest,
  CreateMediaBindingRequest,
  CompleteMediaUploadRequest,
  FixedPageData,
  FixedPageListData,
  ImageUploadData,
  CreateParentCatLinkRequest,
  KittenProfileData,
  LitterData,
  LitterListData,
  MediaAssetData,
  MediaAssetListData,
  MediaBindingData,
  ModerateCommunityCommentRequest,
  ModerateCommunityPostRequest,
  ParentApplicationData,
  ParentApplicationListData,
  ParentCatLinkData,
  ParentProfileData,
  ParentProfileListData,
  ReviewParentApplicationRequest,
  SelectionApplicationData,
  SelectionApplicationListData,
  SelectionApplicationStatus,
  UpdateBreedingCatProfileRequest,
  UpdateCatRequest,
  UpdateKittenProfileRequest,
  UpdateLitterRequest,
  UpdateFixedPageRequest,
  UpdateMediaAssetRequest,
  UpdateMediaBindingRequest,
  UpdateParentCatLinkRequest,
} from "@starlitsky/shared";
import { getMediaUploadTimeoutMs } from "../config/env";
import { adminDelete, adminGet, adminPatch, adminPost } from "./request";

export interface ListCatsParams {
  includeDeleted?: boolean;
  lifecycleStatus?: string;
  page?: number;
  pageSize?: number;
  q?: string;
  visibility?: string;
}

export interface ListLittersParams {
  includeDeleted?: boolean;
  page?: number;
  pageSize?: number;
  q?: string;
  status?: string;
  visibility?: string;
}

export interface ListMediaParams {
  includeDeleted?: boolean;
  kind?: string;
  ownerId?: string;
  ownerType?: string;
  page?: number;
  pageSize?: number;
  q?: string;
  status?: string;
}

export interface ListCommunityModerationParams {
  authorUserId?: string;
  category?: string;
  includeDeleted?: boolean;
  page?: number;
  pageSize?: number;
  q?: string;
  visibility?: string;
}

export interface ListCommunityCommentModerationParams {
  authorUserId?: string;
  includeDeleted?: boolean;
  page?: number;
  pageSize?: number;
  postId?: string;
  q?: string;
  visibility?: string;
}

export interface ListAdminUsersParams {
  page?: number;
  pageSize?: number;
  parentStatus?: string;
  q?: string;
  role?: string;
  wechatBound?: boolean;
}

export function listCats(params: ListCatsParams = {}) {
  return unwrap<CatListData>(adminGet(`/cats${toSearch(params)}`));
}

export function getCurrentAdminUser() {
  return unwrap<CurrentUserResponseData>(adminGet("/auth/me"));
}

export function getAdminDashboardOverview() {
  return unwrap<AdminDashboardOverviewData>(adminGet("/admin/dashboard"));
}

export function listAdminUsers(params: ListAdminUsersParams = {}) {
  return unwrap<AdminUserListData>(adminGet(`/admin/users${toSearch(params)}`));
}

export function getParentManagementOverview() {
  return unwrap<ParentManagementOverviewData>(adminGet("/admin/parent-overview"));
}

export function listParentAdminEvents(userId: string) {
  return unwrap<ParentAdminEventData[]>(
    adminGet(`/admin/users/${encodeURIComponent(userId)}/parent-events`),
  );
}

export function setParentStatus(userId: string, status: "active" | "disabled") {
  return unwrap<AdminUserData, { status: string }>(
    adminPatch(`/admin/users/${encodeURIComponent(userId)}/parent-status`, { status }),
  );
}

export function certifyExistingUserAsParent(
  userId: string,
  data: Omit<CertifyExistingUserAsParentRequest, "userId">,
) {
  return unwrap<
    AdminUserListData["items"][number],
    Omit<CertifyExistingUserAsParentRequest, "userId">
  >(adminPost(`/admin/users/${encodeURIComponent(userId)}/certify-parent`, data));
}

export function loginAdminWithPassword(data: AdminPasswordLoginRequest) {
  return unwrap<AdminPasswordLoginData, AdminPasswordLoginRequest>(
    adminPost("/admin-auth/login", data),
  );
}

export function logoutCurrentAdminSession() {
  return unwrap<null>(adminPost("/auth/logout"));
}

export function getCat(id: string) {
  return unwrap<CatData>(adminGet(`/cats/${encodeURIComponent(id)}`));
}

export function createCat(data: CreateCatRequest) {
  return unwrap<CatData, CreateCatRequest>(adminPost("/cats", data));
}

export function createCatWithKittenProfile(data: CreateCatWithKittenProfileRequest) {
  return unwrap<CatData, CreateCatWithKittenProfileRequest>(
    adminPost("/cats/with-kitten-profile", data),
  );
}

export function createCatWithBreedingProfile(data: CreateCatWithBreedingProfileRequest) {
  return unwrap<CatData, CreateCatWithBreedingProfileRequest>(
    adminPost("/cats/with-breeding-profile", data),
  );
}

export function updateCat(id: string, data: UpdateCatRequest) {
  return unwrap<CatData, UpdateCatRequest>(adminPatch(`/cats/${encodeURIComponent(id)}`, data));
}

export function archiveCat(id: string) {
  return unwrap<CatData>(adminDelete(`/cats/${encodeURIComponent(id)}`));
}

export function getBreedingProfile(catId: string) {
  return unwrap<BreedingCatProfileData>(
    adminGet(`/cats/${encodeURIComponent(catId)}/breeding-profile`),
  );
}

export function createBreedingProfile(catId: string, data: CreateBreedingCatProfileRequest) {
  return unwrap<BreedingCatProfileData, CreateBreedingCatProfileRequest>(
    adminPost(`/cats/${encodeURIComponent(catId)}/breeding-profile`, data),
  );
}

export function updateBreedingProfile(catId: string, data: UpdateBreedingCatProfileRequest) {
  return unwrap<BreedingCatProfileData, UpdateBreedingCatProfileRequest>(
    adminPatch(`/cats/${encodeURIComponent(catId)}/breeding-profile`, data),
  );
}

export function getKittenProfile(catId: string) {
  return unwrap<KittenProfileData>(adminGet(`/cats/${encodeURIComponent(catId)}/kitten-profile`));
}

export function createKittenProfile(catId: string, data: CreateKittenProfileRequest) {
  return unwrap<KittenProfileData, CreateKittenProfileRequest>(
    adminPost(`/cats/${encodeURIComponent(catId)}/kitten-profile`, data),
  );
}

export function updateKittenProfile(catId: string, data: UpdateKittenProfileRequest) {
  return unwrap<KittenProfileData, UpdateKittenProfileRequest>(
    adminPatch(`/cats/${encodeURIComponent(catId)}/kitten-profile`, data),
  );
}

export function listCatParentLinks(catId: string) {
  return unwrap<ParentCatLinkData[]>(adminGet(`/cats/${encodeURIComponent(catId)}/parent-links`));
}

export function createCatParentLink(catId: string, data: CreateParentCatLinkRequest) {
  return unwrap<ParentCatLinkData, CreateParentCatLinkRequest>(
    adminPost(`/cats/${encodeURIComponent(catId)}/parent-links`, data),
  );
}

export function listLitters(params: ListLittersParams = {}) {
  return unwrap<LitterListData>(adminGet(`/litters${toSearch(params)}`));
}

export function getLitter(id: string) {
  return unwrap<LitterData>(adminGet(`/litters/${encodeURIComponent(id)}`));
}

export function createLitter(data: CreateLitterRequest, idempotencyKey: string) {
  return unwrap<LitterData, CreateLitterRequest>(
    adminPost("/litters", data, { "idempotency-key": idempotencyKey }),
  );
}

export function updateLitter(id: string, data: UpdateLitterRequest) {
  return unwrap<LitterData, UpdateLitterRequest>(
    adminPatch(`/litters/${encodeURIComponent(id)}`, data),
  );
}

export function listLitterKittens(litterId: string) {
  return unwrap<KittenProfileData[]>(adminGet(`/litters/${encodeURIComponent(litterId)}/kittens`));
}

export function attachCatToLitter(litterId: string, data: AttachCatToLitterRequest) {
  return unwrap<KittenProfileData, AttachCatToLitterRequest>(
    adminPost(`/litters/${encodeURIComponent(litterId)}/kittens`, data),
  );
}

export function listParentProfiles(params: ListParentProfilesParams = {}) {
  return unwrap<ParentProfileListData>(adminGet(`/parent-profiles${toSearch(params)}`));
}

export function updateParentCatLink(id: string, data: UpdateParentCatLinkRequest) {
  return unwrap<ParentCatLinkData, UpdateParentCatLinkRequest>(
    adminPatch(`/parent-cat-links/${encodeURIComponent(id)}`, data),
  );
}

export function listParentApplications(params: ListParentApplicationsParams = {}) {
  return unwrap<ParentApplicationListData>(adminGet(`/parent-applications${toSearch(params)}`));
}

export function approveParentApplication(id: string, data: ReviewParentApplicationRequest = {}) {
  return unwrap<ParentApplicationData, ReviewParentApplicationRequest>(
    adminPost(`/parent-applications/${encodeURIComponent(id)}/approve`, data),
  );
}

export interface AdminParentCatCandidate {
  id: string;
  name: string;
  gender: string | null;
  color: string | null;
  visibility: string;
}

export function searchAdminParentCatCandidates(query: string) {
  return unwrap<AdminParentCatCandidate[]>(
    adminGet(`/parent-applications/admin-cat-candidates?q=${encodeURIComponent(query.trim())}`),
  );
}

export function rejectParentApplication(id: string, data: ReviewParentApplicationRequest = {}) {
  return unwrap<ParentApplicationData, ReviewParentApplicationRequest>(
    adminPost(`/parent-applications/${encodeURIComponent(id)}/reject`, data),
  );
}

export function listSelectionApplications(params: ListSelectionApplicationsParams = {}) {
  return unwrap<SelectionApplicationListData>(
    adminGet(`/selection-applications${toSearch(params)}`),
  );
}

export function getSelectionApplication(id: string) {
  return unwrap<SelectionApplicationData>(
    adminGet(`/selection-applications/${encodeURIComponent(id)}`),
  );
}

export function updateSelectionApplicationReview(
  id: string,
  data: UpdateSelectionApplicationReviewRequest,
) {
  return unwrap<SelectionApplicationData, UpdateSelectionApplicationReviewRequest>(
    adminPatch(`/selection-applications/${encodeURIComponent(id)}`, data),
  );
}

export function listMedia(params: ListMediaParams = {}) {
  return unwrap<MediaAssetListData>(adminGet(`/media${toSearch(params)}`));
}

export function listCommunityModerationPosts(params: ListCommunityModerationParams = {}) {
  return unwrap<AdminCommunityPostListData>(adminGet(`/community/admin/posts${toSearch(params)}`));
}

export function listCommunityModerationComments(params: ListCommunityCommentModerationParams = {}) {
  return unwrap<AdminCommunityCommentListData>(
    adminGet(`/community/admin/comments${toSearch(params)}`),
  );
}

export function getCommunityModerationPost(id: string) {
  return unwrap<AdminCommunityPostData>(
    adminGet(`/community/admin/posts/${encodeURIComponent(id)}`),
  );
}

export function moderateCommunityPost(id: string, data: ModerateCommunityPostRequest) {
  return unwrap<AdminCommunityPostData, ModerateCommunityPostRequest>(
    adminPatch(`/community/admin/posts/${encodeURIComponent(id)}`, data),
  );
}

export function moderateCommunityComment(
  postId: string,
  commentId: string,
  data: ModerateCommunityCommentRequest,
) {
  return unwrap<AdminCommunityPostData["comments"][number], ModerateCommunityCommentRequest>(
    adminPatch(
      `/community/admin/posts/${encodeURIComponent(postId)}/comments/${encodeURIComponent(commentId)}`,
      data,
    ),
  );
}

export function listFixedPages() {
  return unwrap<FixedPageListData>(adminGet("/fixed-pages"));
}

export function getFixedPage(slug: string) {
  return unwrap<FixedPageData>(adminGet(`/fixed-pages/${encodeURIComponent(slug)}`));
}

export function updateFixedPage(slug: string, data: UpdateFixedPageRequest) {
  return unwrap<FixedPageData, UpdateFixedPageRequest>(
    adminPatch(`/fixed-pages/${encodeURIComponent(slug)}`, data),
  );
}

export function getMedia(id: string) {
  return unwrap<MediaAssetData>(adminGet(`/media/${encodeURIComponent(id)}`));
}

export function createMedia(data: CreateMediaAssetRequest) {
  return unwrap<MediaAssetData, CreateMediaAssetRequest>(adminPost("/media", data));
}

export function updateMedia(id: string, data: UpdateMediaAssetRequest) {
  return unwrap<MediaAssetData, UpdateMediaAssetRequest>(
    adminPatch(`/media/${encodeURIComponent(id)}`, data),
  );
}

export function archiveMedia(id: string) {
  return unwrap<MediaAssetData>(adminDelete(`/media/${encodeURIComponent(id)}`));
}

export function requestImageUpload(data: CreateImageUploadRequest) {
  return unwrap<ImageUploadData, CreateImageUploadRequest>(adminPost("/media/uploads", data));
}

export function completeMediaUpload(id: string, data: CompleteMediaUploadRequest = {}) {
  return unwrap<MediaAssetData, CompleteMediaUploadRequest>(
    adminPost(`/media/${encodeURIComponent(id)}/upload/complete`, data),
  );
}

async function uploadImageForOwner({
  altText,
  bindingVisibility = "visible",
  fallbackFileName,
  file,
  height,
  ownerId,
  ownerType,
  sortOrder,
  title,
  usage,
  width,
}: {
  altText?: string | null;
  bindingVisibility?: string;
  fallbackFileName: string;
  file: File;
  height?: number | null;
  ownerId: string;
  ownerType: string;
  sortOrder?: number;
  title?: string | null;
  usage: string;
  width?: number | null;
}) {
  if (!file.type) {
    throw new Error("Image file MIME type is required");
  }
  if (/\.(heic|heif)$/i.test(file.name) || ["image/heic", "image/heif"].includes(file.type.toLowerCase())) {
    throw new Error("暂不支持 HEIC/HEIF，请使用 JPEG 或 PNG 图片");
  }

  const dimensions =
    file.type.startsWith("image/") && (!width || !height)
      ? await readUploadImageDimensions(file).catch(() => null)
      : null;
  const resolvedWidth = width ?? dimensions?.width;
  const resolvedHeight = height ?? dimensions?.height;

  const imageUpload = await requestImageUpload({
    altText: altText ?? file.name,
    bindingVisibility,
    fileName: file.name || fallbackFileName,
    height: resolvedHeight,
    mimeType: file.type,
    ownerId,
    ownerType,
    sizeBytes: file.size,
    sortOrder,
    title: title ?? file.name,
    usage,
    width: resolvedWidth,
  });

  const uploadResponse = await putMediaFile(imageUpload.upload, file);

  if (!uploadResponse.ok) {
    throw new Error(`Object storage upload failed with HTTP ${uploadResponse.status}`);
  }

  return completeMediaUpload(imageUpload.media.id, {
    height: resolvedHeight,
    sizeBytes: file.size,
    width: resolvedWidth,
  });
}

function readUploadImageDimensions(file: File): Promise<{ width: number; height: number }> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const image = new window.Image();
    image.onload = () => {
      URL.revokeObjectURL(url);
      resolve({ width: image.naturalWidth, height: image.naturalHeight });
    };
    image.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("Image dimensions could not be read"));
    };
    image.src = url;
  });
}

async function putMediaFile(upload: ImageUploadData["upload"], file: File) {
  const timeoutMs = getMediaUploadTimeoutMs();
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), timeoutMs);

  try {
    return await fetch(upload.url, {
      body: file,
      headers: upload.headers,
      method: upload.method,
      signal: controller.signal,
    });
  } catch (error) {
    if (controller.signal.aborted) {
      throw new Error(`Object storage upload timed out after ${timeoutMs} ms`);
    }
    throw error;
  } finally {
    window.clearTimeout(timeout);
  }
}

export function uploadMediaImage({
  altText,
  bindingVisibility,
  file,
  height,
  ownerId,
  ownerType,
  sortOrder,
  title,
  usage,
  width,
}: {
  altText?: string | null;
  bindingVisibility?: string;
  file: File;
  height?: number | null;
  ownerId: string;
  ownerType: string;
  sortOrder?: number;
  title?: string | null;
  usage: string;
  width?: number | null;
}) {
  return uploadImageForOwner({
    altText,
    bindingVisibility,
    fallbackFileName: "media-image",
    file,
    height,
    ownerId,
    ownerType,
    sortOrder,
    title,
    usage,
    width,
  });
}

export function uploadCatImage(
  catId: string,
  file: File,
  options: { usage?: string; sortOrder?: number; bindingVisibility?: string } = {},
) {
  return uploadImageForOwner({
    fallbackFileName: "cat-image",
    file,
    ownerId: catId,
    ownerType: "cat",
    usage: options.usage ?? "cover",
    sortOrder: options.sortOrder,
    bindingVisibility: options.bindingVisibility,
  });
}

export function uploadLitterImage(
  litterId: string,
  file: File,
  options: { usage?: string; sortOrder?: number; bindingVisibility?: string } = {},
) {
  return uploadImageForOwner({
    fallbackFileName: "litter-image",
    file,
    ownerId: litterId,
    ownerType: "litter",
    usage: options.usage ?? "gallery",
    sortOrder: options.sortOrder,
    bindingVisibility: options.bindingVisibility,
  });
}

export function uploadFixedPageImage(
  pageId: string,
  file: File,
  options: {
    altText?: string | null;
    height?: number;
    sortOrder?: number;
    title?: string | null;
    usage?: string;
    width?: number;
  } = {},
) {
  return uploadImageForOwner({
    altText: options.altText,
    fallbackFileName: "fixed-page-image",
    file,
    height: options.height,
    ownerId: pageId,
    ownerType: "fixed_page",
    sortOrder: options.sortOrder,
    title: options.title,
    usage: options.usage ?? "gallery",
    width: options.width,
  });
}

export function uploadFixedPageContractFile(pageId: string, file: File) {
  return uploadImageForOwner({
    altText: "购猫合同",
    fallbackFileName: "contract.pdf",
    file,
    ownerId: pageId,
    ownerType: "fixed_page",
    title: file.name,
    usage: "contract",
  });
}

export function createMediaBinding(mediaId: string, data: CreateMediaBindingRequest) {
  return unwrap<MediaBindingData, CreateMediaBindingRequest>(
    adminPost(`/media/${encodeURIComponent(mediaId)}/bindings`, data),
  );
}

export function updateMediaBinding(
  mediaId: string,
  bindingId: string,
  data: UpdateMediaBindingRequest,
) {
  return unwrap<MediaBindingData, UpdateMediaBindingRequest>(
    adminPatch(
      `/media/${encodeURIComponent(mediaId)}/bindings/${encodeURIComponent(bindingId)}`,
      data,
    ),
  );
}

export function archiveMediaBinding(mediaId: string, bindingId: string) {
  return unwrap<MediaBindingData>(
    adminDelete(`/media/${encodeURIComponent(mediaId)}/bindings/${encodeURIComponent(bindingId)}`),
  );
}

export interface ListParentProfilesParams {
  page?: number;
  pageSize?: number;
  q?: string;
  status?: string;
}

export interface ListParentApplicationsParams {
  page?: number;
  pageSize?: number;
  q?: string;
  status?: string;
  submittedFrom?: string;
  submittedTo?: string;
}

export interface ListSelectionApplicationsParams {
  page?: number;
  pageSize?: number;
  q?: string;
  status?: string;
}

export interface UpdateSelectionApplicationReviewRequest {
  status?: SelectionApplicationStatus;
  adminNote?: string | null;
}

async function unwrap<TData, TBody = unknown>(
  request: ReturnType<typeof adminGet<TData>> | ReturnType<typeof adminPost<TData, TBody>>,
) {
  const response = await request;
  if (response.success) return response.data;
  throw new Error(response.message);
}

function toSearch(params: object) {
  const searchParams = new URLSearchParams();

  for (const [key, value] of Object.entries(params)) {
    if (typeof value !== "boolean" && typeof value !== "number" && typeof value !== "string") {
      continue;
    }
    if (value === "") continue;
    searchParams.set(key, String(value));
  }

  const query = searchParams.toString();
  return query ? `?${query}` : "";
}
