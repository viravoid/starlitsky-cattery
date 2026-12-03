import type { CommunityPostData } from "@starlitsky/shared";
import {
  deleteCommunityPost,
  deleteCommunityPostImage,
  completeCommunityPostImageUpload,
  getCommunityPostOptions,
  listMyCommunityPosts,
  updateCommunityPost,
} from "../../utils/public-content/index";
import { loginWithWechat, refreshCurrentUser } from "../../utils/session/auth";
import { getSessionState } from "../../store/session/index";
import {
  inferPostImageMimeType,
  isUnsupportedPostImage,
  uploadPostImage,
  type ExistingPostImage,
  type SelectedPostImage,
} from "../../utils/community-post-images";
import { clearFailedListImage, displayImageUrl } from "../../utils/miniapp-image";
import { openMediaPreview } from "../../utils/miniapp-preview";

interface PostCard {
  author: string;
  canDelete: boolean;
  canEdit: boolean;
  category: string;
  content: string;
  date: string;
  id: string;
  imageGridClass: string;
  images: Array<{ id: string; url: string }>;
  linkedCatIds: string[];
  linkedLitterIds: string[];
  meta: string;
  reviewLabel: string;
  retryableMediaIds: string[];
  previewUrls: string[];
}

interface OptionItem {
  id: string;
  name: string;
  selected: boolean;
}

interface MyPostsData {
  canPublish: boolean;
  editCatOptions: OptionItem[];
  editContent: string;
  editExistingImages: ExistingPostImage[];
  editLitterOptions: OptionItem[];
  editSelectedImages: SelectedPostImage[];
  editingId: string;
  error: string;
  isLoading: boolean;
  parentInactive: boolean;
  posts: PostCard[];
}

interface MyPostsPage {
  data: MyPostsData;
  cancelEdit(): void;
  loadPosts(): Promise<void>;
  setData(data: Partial<MyPostsData>): void;
}

interface TapEvent {
  currentTarget: {
    dataset: Record<string, string>;
  };
}

Page({
  data: {
    canPublish: false,
    editCatOptions: [],
    editContent: "",
    editExistingImages: [],
    editLitterOptions: [],
    editSelectedImages: [],
    editingId: "",
    error: "",
    isLoading: true,
    parentInactive: false,
    posts: [],
  } as MyPostsData,

  async onLoad(this: MyPostsPage) {
    await this.loadPosts();
  },

  async onShow(this: MyPostsPage) {
    await this.loadPosts();
  },

  async onPullDownRefresh(this: MyPostsPage) {
    await this.loadPosts();
    wx.stopPullDownRefresh();
  },

  async retryImageCheck(this: MyPostsPage, event: TapEvent) {
    const post = this.data.posts.find((item) => item.id === event.currentTarget.dataset.id);
    if (!post || !post.canEdit) return;
    try {
      for (const mediaId of post.retryableMediaIds) {
        await completeCommunityPostImageUpload(post.id, mediaId, {});
      }
      wx.showToast({ icon: "none", title: "图片已重新提交检测" });
      await this.loadPosts();
    } catch (error) {
      wx.showToast({ icon: "none", title: error instanceof Error ? error.message : "重新检测失败" });
    }
  },

  async loadPosts(this: MyPostsPage) {
    this.setData({ error: "", isLoading: true });
    try {
      await ensureLoggedIn();
      const data = await listMyCommunityPosts({ pageSize: 100 });
      this.setData({
        canPublish: canPublish(),
        error: "",
        isLoading: false,
        parentInactive: isParentInactive(),
        posts: data.items.map(toPostCard),
      });
    } catch (error) {
      this.setData({ error: getErrorMessage(error), isLoading: false, posts: [] });
    }
  },

  async retryLoad(this: MyPostsPage) {
    await this.loadPosts();
  },

  openPost(event: TapEvent) {
    const id = event.currentTarget.dataset.id;
    if (!id) return;
    wx.navigateTo({ url: `/pages/community-detail/index?id=${encodeURIComponent(id)}` });
  },

  openPublish() {
    wx.navigateTo({ url: "/pages/community-publish/index" });
  },

  async openEdit(this: MyPostsPage, event: TapEvent) {
    const id = event.currentTarget.dataset.id;
    if (!id) return;
    const post = this.data.posts.find((item) => item.id === id);
    if (!post?.canEdit) return;
    try {
      const options = await getCommunityPostOptions();
      this.setData({
        editCatOptions: options.cats.map((cat) => ({
          id: cat.id,
          name: cat.name,
          selected: post.linkedCatIds.includes(cat.id),
        })),
        editContent: post.content,
        editExistingImages: post.images.map((image) => ({
          id: image.id,
          removed: false,
          url: image.url,
        })),
        editLitterOptions: options.litters.map((litter) => ({
          id: litter.id,
          name: litter.name,
          selected: post.linkedLitterIds.includes(litter.id),
        })),
        editSelectedImages: [],
        editingId: id,
      });
    } catch (error) {
      showToast(getErrorMessage(error));
    }
  },

  cancelEdit(this: MyPostsPage) {
    this.setData({
      editCatOptions: [],
      editContent: "",
      editExistingImages: [],
      editLitterOptions: [],
      editSelectedImages: [],
      editingId: "",
    });
  },

  onEditContentInput(this: MyPostsPage, event: { detail: { value: string } }) {
    this.setData({ editContent: event.detail.value });
  },

  toggleEditCat(this: MyPostsPage, event: TapEvent) {
    const id = event.currentTarget.dataset.id;
    this.setData({ editCatOptions: toggleOption(this.data.editCatOptions, id) });
  },

  toggleEditLitter(this: MyPostsPage, event: TapEvent) {
    const id = event.currentTarget.dataset.id;
    this.setData({ editLitterOptions: toggleOption(this.data.editLitterOptions, id) });
  },

  chooseEditImages(this: MyPostsPage) {
    const keptExistingCount = this.data.editExistingImages.filter((image) => !image.removed).length;
    const remaining = Math.max(0, 9 - keptExistingCount - this.data.editSelectedImages.length);
    if (remaining === 0) {
      showToast("最多 9 张图片");
      return;
    }
    wx.chooseMedia({
      count: remaining,
      mediaType: ["image"],
      sourceType: ["album", "camera"],
      success: (response) => {
        const images = response.tempFiles.map((file) => ({
          fileName: file.tempFilePath.split(/[\\/]/).pop() || "post-image.jpg",
          mimeType: inferPostImageMimeType(file.tempFilePath),
          sizeBytes: file.size,
          tempFilePath: file.tempFilePath,
        }));
        if (images.some(isUnsupportedPostImage)) showToast("暂不支持 HEIC/HEIF，请使用 JPEG 或 PNG 图片");
        this.setData({ editSelectedImages: [...this.data.editSelectedImages, ...images.filter((image) => !isUnsupportedPostImage(image))] });
      },
      fail: (error) => {
        if (!error.errMsg?.includes("cancel")) showToast(error.errMsg || "选择图片失败");
      },
    });
  },

  removeEditSelectedImage(this: MyPostsPage, event: TapEvent) {
    const index = Number(event.currentTarget.dataset.index);
    if (!Number.isInteger(index)) return;
    this.setData({
      editSelectedImages: this.data.editSelectedImages.filter((_, itemIndex) => itemIndex !== index),
    });
  },

  removeEditExistingImage(this: MyPostsPage, event: TapEvent) {
    const id = event.currentTarget.dataset.id;
    if (!id) return;
    this.setData({
      editExistingImages: this.data.editExistingImages.map((image) =>
        image.id === id ? { ...image, removed: true } : image,
      ),
    });
  },

  restoreEditExistingImage(this: MyPostsPage, event: TapEvent) {
    const id = event.currentTarget.dataset.id;
    if (!id) return;
    const keptExistingCount = this.data.editExistingImages.filter((image) => !image.removed).length;
    if (keptExistingCount + this.data.editSelectedImages.length >= 9) {
      showToast("最多 9 张图片");
      return;
    }
    this.setData({
      editExistingImages: this.data.editExistingImages.map((image) =>
        image.id === id ? { ...image, removed: false } : image,
      ),
    });
  },

  async saveEdit(this: MyPostsPage) {
    const id = this.data.editingId;
    const content = this.data.editContent.trim();
    if (!id || !content) {
      showToast("内容不能为空");
      return;
    }
    try {
      const post = await updateCommunityPost(id, {
        content,
        catIds: this.data.editCatOptions.filter((item) => item.selected).map((item) => item.id),
        litterIds: this.data.editLitterOptions
          .filter((item) => item.selected)
          .map((item) => item.id),
      });
      try {
        const removedImages = this.data.editExistingImages.filter((image) => image.removed);
        for (const image of removedImages) {
          await deleteCommunityPostImage(post.id, image.id);
        }
        const keptExistingCount = this.data.editExistingImages.filter((image) => !image.removed).length;
        for (let index = 0; index < this.data.editSelectedImages.length; index += 1) {
          await uploadPostImage(post.id, this.data.editSelectedImages[index], keptExistingCount + index);
        }
      } catch (imageError) {
        showToast(`动态已保存，图片更新失败：${getErrorMessage(imageError)}`);
        await this.loadPosts();
        return;
      }
      showToast("已保存");
      this.cancelEdit();
      await this.loadPosts();
    } catch (error) {
      showToast(getErrorMessage(error));
    }
  },

  async deletePost(this: MyPostsPage, event: TapEvent) {
    const id = event.currentTarget.dataset.id;
    if (!id) return;
    const confirmed = await confirm("确定删除这条动态吗？");
    if (!confirmed) return;
    try {
      await deleteCommunityPost(id);
      showToast("已删除");
      await this.loadPosts();
    } catch (error) {
      showToast(getErrorMessage(error));
    }
  },

  previewImage(this: MyPostsPage, event: TapEvent) {
    const postIndex = Number(event.currentTarget.dataset.postIndex || 0);
    const imageIndex = Number(event.currentTarget.dataset.imageIndex || 0);
    const post = this.data.posts[postIndex];
    if (!post || post.images.length === 0) return;
    openMediaPreview(post.images.map((image) => ({ id: image.id })), imageIndex);
  },

  onListImageError(this: MyPostsPage, event: TapEvent) {
    const postIndex = Number(event.currentTarget.dataset.postIndex);
    const imageIndex = Number(event.currentTarget.dataset.imageIndex);
    this.setData({ posts: clearFailedListImage(this.data.posts, postIndex, imageIndex) });
  },
});

async function ensureLoggedIn() {
  const user = await refreshCurrentUser();
  if (user) return user;
  const session = await loginWithWechat();
  return session.user;
}

function canPublish() {
  const session = getSessionState();
  const roles = session.roles;
  return (
    roles.includes("admin") ||
    roles.includes("keeper") ||
    (roles.includes("parent") && session.user?.parentProfile?.status === "active")
  );
}

function isParentInactive() {
  const session = getSessionState();
  return (
    session.roles.includes("parent") &&
    Boolean(session.user?.parentProfile?.status) &&
    session.user?.parentProfile?.status !== "active"
  );
}

function toPostCard(post: CommunityPostData): PostCard {
  const statuses = post.mediaAssets.map((item) => item.safetyStatus);
  const retryableMediaIds = post.mediaAssets
    .filter((item) => item.safetyStatus === "failed" || item.safetyStatus === "timeout")
    .map((item) => item.id);
  const images = post.mediaAssets
    .filter((item) => item.kind === "image")
    .slice(0, 9)
    .map((item) => ({ id: item.id, url: displayImageUrl(item) }));
  return {
    author: post.authorName || "星月猫友",
    canDelete: post.canDelete,
    canEdit: post.canEdit,
    category: categoryLabel(post.category),
    content: post.content,
    date: formatDate(post.createdAt),
    id: post.id,
    imageGridClass: imageGridClass(images.length),
    images,
    linkedCatIds: post.cats.map((cat) => cat.id),
    linkedLitterIds: post.litters.map((litter) => litter.id),
    meta: `${post.commentCount} 条评论 · ${post.likeCount} 个喜欢`,
    reviewLabel: post.visibility === "visible" ? "已公开" :
      post.visibility === "archived" ? "已隐藏" :
      statuses.includes("risky") ? "图片未通过检测，请更换" :
      retryableMediaIds.length ? "图片检测失败或超时，可重新检测" :
      statuses.includes("pending") ? "图片检测中" : "待管理员审核",
    retryableMediaIds,
    previewUrls: images.map((image) => image.url),
  };
}

function imageGridClass(count: number) {
  if (count <= 1) return "post-images single-image-grid";
  if (count === 2 || count === 4) return "post-images two-image-grid";
  return "post-images three-image-grid";
}

function toggleOption(items: OptionItem[], id = "") {
  if (!id) return items;
  return items.map((item) => (item.id === id ? { ...item, selected: !item.selected } : item));
}

function categoryLabel(value: string) {
  if (value === "cattery_daily") return "猫舍日常";
  if (value === "personal_thoughts") return "碎碎念";
  if (value === "parent_share") return "家长分享";
  return value || "动态";
}

function formatDate(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return `${date.getFullYear()}.${pad(date.getMonth() + 1)}.${pad(date.getDate())}`;
}

function pad(value: number) {
  return String(value).padStart(2, "0");
}

function showToast(title: string) {
  wx.showToast({ icon: "none", title });
}

function getErrorMessage(error: unknown) {
  return error instanceof Error ? error.message : "我的发布加载失败";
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
