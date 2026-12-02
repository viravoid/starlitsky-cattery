import type { CommunityCommentData, CommunityPostData } from "@starlitsky/shared";
import {
  createCommunityComment,
  deleteCommunityComment,
  deleteCommunityPost,
  getCommunityPost,
  toggleCommunityPostLike,
} from "../../utils/public-content/index";
import { loginWithWechat, refreshCurrentUser } from "../../utils/session/auth";
import { configureVisualQaAdapter } from "../../utils/visual-qa/adapter";
import { decodeRouteParam, isTimelineSinglePage, setNativeShareMenu, sharePath, shareQuery, unavailableFriendShare } from "../../utils/native-share";
import { displayImageUrl, hydrateDisplayImages } from "../../utils/miniapp-image";
import { openMediaPreview } from "../../utils/miniapp-preview";

interface DetailOptions {
  id?: string;
  visualQa?: string;
}

interface DetailImage {
  altText: string;
  id: string;
  title: string;
  url: string;
  error: string;
}

interface CommunityDetailData {
  author: string;
  authorRole: string;
  authorRoleClass: string;
  canDelete: boolean;
  canEdit: boolean;
  canInteract: boolean;
  category: string;
  commentActionLabel: string;
  commentText: string;
  comments: CommentView[];
  content: string;
  date: string;
  error: string;
  id: string;
  imageGridClass: string;
  images: DetailImage[];
  isLoading: boolean;
  shareReady: boolean;
  linkedCats: LinkedCatView[];
  linkedLitters: LinkedLitterView[];
  likedByMe: boolean;
  likeActionLabel: string;
  meta: string;
  pinned: boolean;
  previewUrls: string[];
  reviewNotice: string;
}

interface CommunityDetailPage {
  data: CommunityDetailData;
  shareVisible?: boolean;
  post?: CommunityPostData;
  imageObserver?: ReturnType<typeof wx.createIntersectionObserver>;
  attemptedImages?: Set<string>;
  loadPost(id: string): Promise<void>;
  observeImages(): void;
  hydrateImage(index: number, force?: boolean): Promise<void>;
  retryLoad(): Promise<void>;
  setData(data: Partial<CommunityDetailData>, callback?: () => void): void;
}

interface TapEvent {
  currentTarget: {
    dataset: Record<string, string>;
  };
}

interface InputEvent {
  detail: {
    value: string;
  };
}

interface CommentView {
  author: string;
  authorRole: string;
  authorRoleClass: string;
  canDelete: boolean;
  content: string;
  date: string;
  id: string;
}

interface LinkedCatView {
  id: string;
  name: string;
}

interface LinkedLitterView {
  id: string;
  name: string;
}

Page({
  data: {
    author: "",
    authorRole: "",
    authorRoleClass: "",
    canDelete: false,
    canEdit: false,
    canInteract: false,
    category: "",
    commentActionLabel: "",
    commentText: "",
    comments: [],
    content: "",
    date: "",
    error: "",
    id: "",
    imageGridClass: "",
    images: [],
    isLoading: true,
    shareReady: false,
    linkedCats: [],
    linkedLitters: [],
    likedByMe: false,
    likeActionLabel: "",
    meta: "",
    pinned: false,
    previewUrls: [],
    reviewNotice: "",
  } as CommunityDetailData,

  async onLoad(this: CommunityDetailPage, options: DetailOptions) {
    setNativeShareMenu(false);
    if (typeof options.visualQa === "string") {
      configureVisualQaAdapter({ visualQa: options.visualQa });
    }
    const id = decodeRouteParam(options.id);
    this.setData({ id, shareReady: false });
    await this.loadPost(id);
  },

  onShow(this: CommunityDetailPage) {
    this.shareVisible = true;
    setNativeShareMenu(this.data.shareReady);
  },

  onHide(this: CommunityDetailPage) {
    this.shareVisible = false;
    setNativeShareMenu(false);
  },

  onUnload(this: CommunityDetailPage) {
    this.shareVisible = false;
    this.imageObserver?.disconnect();
    setNativeShareMenu(false);
  },

  onShareAppMessage(this: CommunityDetailPage) {
    if (!this.data.shareReady) return unavailableFriendShare();
    return {
      title: communityShareTitle(this.data.content),
      path: sharePath("/pages/community-detail/index", { id: this.data.id }),
    };
  },

  onShareTimeline(this: CommunityDetailPage) {
    if (!this.data.shareReady) return { title: "星月缅因猫舍", query: "" };
    return {
      title: communityShareTitle(this.data.content),
      query: shareQuery({ id: this.data.id }),
    };
  },

  async onPullDownRefresh(this: CommunityDetailPage) {
    await this.loadPost(this.data.id);
    wx.stopPullDownRefresh();
  },

  async loadPost(this: CommunityDetailPage, id: string) {
    this.setData({ shareReady: false });
    if (this.shareVisible) setNativeShareMenu(false);
    if (!id) {
      this.setData({ error: "缺少动态 ID", isLoading: false });
      return;
    }

    this.setData({ error: "", isLoading: true });
    try {
      const manifest = await getCommunityPost(id, "manifest");
      const post = { ...manifest, mediaAssets: await hydrateDisplayImages(manifest.mediaAssets, manifest.mediaAssets.filter((item) => item.kind === "image").slice(0, 3).map((item) => item.id)) };
      this.post = post;
      this.attemptedImages = new Set(post.mediaAssets.filter((item) => displayImageUrl(item)).map((item) => item.id));
      const shareReady = post.id === id && post.visibility === "visible";
      this.setData({ ...toDetailView(post), error: "", id, isLoading: false, shareReady }, () => this.observeImages());
      if (this.shareVisible) setNativeShareMenu(shareReady);
      if (!isTimelineSinglePage()) wx.setNavigationBarTitle({ title: "动态详情" });
    } catch (error) {
      this.setData({ error: getErrorMessage(error), isLoading: false, shareReady: false });
    }
  },

  async retryLoad(this: CommunityDetailPage) {
    await this.loadPost(this.data.id);
  },

  previewImage(this: CommunityDetailPage, event: TapEvent) {
    const index = Number(event.currentTarget.dataset.index);
    openMediaPreview(this.data.images.map((item) => ({ id: item.id, displayUrl: item.url, label: item.altText })), index);
  },

  observeImages(this: CommunityDetailPage) {
    this.imageObserver?.disconnect();
    const observer = wx.createIntersectionObserver(this, { observeAll: true });
    this.imageObserver = observer;
    observer.relativeToViewport({ bottom: 300 }).observe(".gallery-slot", (result) => {
      if (result.intersectionRatio > 0) void this.hydrateImage(Number(result.dataset?.index));
    });
  },

  async hydrateImage(this: CommunityDetailPage, index: number, force = false) {
    const image = this.data.images[index];
    if (!image || !this.post || (!force && (image.url || this.attemptedImages?.has(image.id)))) return;
    this.attemptedImages?.add(image.id);
    try {
      const mediaAssets = await hydrateDisplayImages(this.post.mediaAssets, [image.id], force);
      if (this.post.id !== this.data.id) return;
      this.post = { ...this.post, mediaAssets };
      const images = toDetailView(this.post).images;
      this.setData({ images });
    } catch {
      const images = [...this.data.images];
      if (images[index]) images[index] = { ...images[index], error: "展示图加载失败" };
      this.setData({ images });
    }
  },

  retryImage(this: CommunityDetailPage, event: TapEvent) {
    const index = Number(event.currentTarget.dataset.index);
    const id = this.data.images[index]?.id;
    if (id) this.attemptedImages?.delete(id);
    void this.hydrateImage(index, true);
  },

  onImageError(this: CommunityDetailPage, event: TapEvent) {
    const index = Number(event.currentTarget.dataset.index);
    const images = [...this.data.images];
    if (!images[index]) return;
    images[index] = { ...images[index], url: "", error: "展示图加载失败" };
    this.setData({ images });
  },

  scrollToComments() {
    const scrollApi = wx as unknown as {
      pageScrollTo(options: { duration?: number; selector: string }): void;
    };
    scrollApi.pageScrollTo({ selector: "#comments-section", duration: 240 });
  },

  onCommentInput(this: CommunityDetailPage, event: InputEvent) {
    this.setData({ commentText: event.detail.value });
  },

  async toggleLike(this: CommunityDetailPage) {
    if (!this.data.id || !this.data.canInteract) return;
    try {
      await ensureLoggedIn();
      await toggleCommunityPostLike(this.data.id);
      await this.loadPost(this.data.id);
    } catch (error) {
      showToast(getErrorMessage(error));
    }
  },

  async submitComment(this: CommunityDetailPage) {
    if (!this.data.canInteract) return;
    const content = this.data.commentText.trim();
    if (!content) {
      showToast("请先写下评论");
      return;
    }

    try {
      await ensureLoggedIn();
      const comment = await createCommunityComment(this.data.id, content);
      this.setData({ commentText: "" });
      await this.loadPost(this.data.id);
      showToast(comment.visibility === "hidden" ? "评论已提交，审核后展示" : "评论已发布");
    } catch (error) {
      showToast(getErrorMessage(error));
    }
  },

  openEdit(this: CommunityDetailPage) {
    if (!this.data.canEdit || !this.data.id) return;
    wx.navigateTo({ url: `/pages/community-publish/index?id=${encodeURIComponent(this.data.id)}` });
  },

  openCatTimeline(event: TapEvent) {
    const id = event.currentTarget.dataset.id;
    const name = event.currentTarget.dataset.name || "TA";
    if (!id) return;
    wx.navigateTo({
      url: `/pages/community-linked/index?catId=${encodeURIComponent(id)}&title=${encodeURIComponent(`${name}的动态`)}`,
    });
  },

  async deletePost(this: CommunityDetailPage) {
    if (!this.data.canDelete || !this.data.id) return;
    const confirmed = await confirm("确定删除这条动态吗？");
    if (!confirmed) return;

    try {
      await deleteCommunityPost(this.data.id);
      showToast("已删除");
      wx.switchTab({ url: "/pages/community/index" });
    } catch (error) {
      showToast(getErrorMessage(error));
    }
  },

  async deleteComment(this: CommunityDetailPage, event: TapEvent) {
    const commentId = event.currentTarget.dataset.id;
    if (!commentId || !this.data.id) return;
    const confirmed = await confirm("确定删除这条评论吗？");
    if (!confirmed) return;

    try {
      await deleteCommunityComment(this.data.id, commentId);
      await this.loadPost(this.data.id);
    } catch (error) {
      showToast(getErrorMessage(error));
    }
  },
});

function communityShareTitle(content: string) {
  const excerpt = Array.from(content.replace(/\s+/g, " ").trim()).slice(0, 32).join("");
  return excerpt ? `${excerpt} · 星月猫友圈` : "星月缅因猫舍 · 猫友圈动态";
}

function toDetailView(post: CommunityPostData) {
  const images = post.mediaAssets
    .filter((item) => item.kind === "image")
    .map((item) => ({
        altText: item.altText || item.title || "",
        id: item.id,
        title: item.title || "",
        url: displayImageUrl(item),
        error: item.variantStatus === "failed" || item.variantStatus === "missing" ? "展示图暂不可用" : "",
      }));

  return {
    author: post.authorName || "星月猫友",
    authorRole: roleLabel(post.authorRole),
    authorRoleClass: roleClass(post.authorRole),
    canDelete: post.canDelete,
    canEdit: post.canEdit,
    canInteract: post.visibility === "visible",
    category: categoryLabel(post.category),
    commentActionLabel: `${post.commentCount} 条评论`,
    comments: post.comments.map(toCommentView),
    content: post.content,
    date: formatDate(post.createdAt),
    imageGridClass: imageGridClass(images.length),
    images,
    linkedCats: post.cats.map((cat) => ({ id: cat.id, name: cat.name })),
    linkedLitters: post.litters.map((litter) => ({ id: litter.id, name: litter.name })),
    likedByMe: post.likedByMe,
    likeActionLabel: `${post.likeCount} 个爪印`,
    meta: `${post.commentCount} 条评论 · ${post.likeCount} 个喜欢`,
    pinned: post.pinned,
    previewUrls: images.map((item) => item.url),
    reviewNotice: post.visibility === "hidden"
      ? "动态正在审核。审核通过后会出现在猫友圈；已关联猫咪的动态也会出现在猫咪页面，届时可点赞、评论。"
      : post.visibility === "archived"
        ? "动态已归档，不能点赞或评论。"
        : "",
  };
}

function toCommentView(comment: CommunityCommentData): CommentView {
  return {
    author: comment.authorName || "星月猫友",
    authorRole: roleLabel(comment.authorRole),
    authorRoleClass: roleClass(comment.authorRole),
    canDelete: comment.canDelete,
    content: comment.content,
    date: formatDate(comment.createdAt),
    id: comment.id,
  };
}

function imageGridClass(count: number) {
  if (count <= 1) return "gallery single-image-grid";
  if (count === 2 || count === 4) return "gallery two-image-grid";
  return "gallery three-image-grid";
}

function roleLabel(value: string) {
  if (value === "keeper" || value === "猫舍主理人") return "猫舍主理人";
  if (value === "parent" || value === "星月家长") return "星月家长";
  if (value === "user" || value === "普通用户") return "";
  return value || "";
}

function roleClass(value: string) {
  if (value === "keeper" || value === "猫舍主理人") return "role-pill keeper";
  if (value === "parent" || value === "星月家长") return "role-pill parent";
  return "role-pill";
}

function categoryLabel(value: string) {
  if (value === "cattery_daily") return "猫舍日常";
  if (value === "personal_thoughts") return "碎碎念";
  if (value === "parent_share") return "家长分享";
  return value || "动态详情";
}

function formatDate(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return `${date.getFullYear()}.${pad(date.getMonth() + 1)}.${pad(date.getDate())}`;
}

function pad(value: number) {
  return String(value).padStart(2, "0");
}

function getErrorMessage(error: unknown) {
  if (error instanceof Error) return error.message;
  if (error && typeof error === "object" && "message" in error &&
      typeof error.message === "string") return error.message;
  return "动态详情加载失败";
}

async function ensureLoggedIn() {
  const user = await refreshCurrentUser();
  if (user) return user;
  const session = await loginWithWechat();
  return session.user;
}

function showToast(title: string) {
  wx.showToast({ icon: "none", title });
}

function confirm(content: string) {
  return new Promise<boolean>((resolve) => {
    wx.showModal({
      title: "确认操作",
      content,
      confirmText: "确定",
      cancelText: "取消",
      success(response) {
        resolve(response.confirm);
      },
      fail() {
        resolve(false);
      },
    });
  });
}
