import type { CatData, FixedPageData, FixedPageMediaAssetData } from "@starlitsky/shared";
import { getFixedPage, getOriginalMediaAccess, listPublicCats } from "../../utils/public-content/index";
import { decodeRouteParam, isTimelineSinglePage, setNativeShareMenu, sharePath, shareQuery, unavailableFriendShare } from "../../utils/native-share";
import {
  emptyFixedPageView,
  normalizeFixedPageView,
  type FixedPageViewData,
} from "../../utils/fixed-page-content";
import { openMediaPreview } from "../../utils/miniapp-preview";
import { displayImageUrl, hydrateDisplayImages } from "../../utils/miniapp-image";
import { mapFixedPageMedia } from "../../utils/fixed-page-media";

interface FixedPageOptions {
  slug?: string;
}

interface FixedPageInstance {
  data: FixedPageViewData & { shareReady: boolean; imageErrors: Record<string, string> };
  page?: FixedPageData;
  cats?: CatData[];
  imageObserver?: ReturnType<typeof wx.createIntersectionObserver>;
  attemptedImages?: Set<string>;
  shareAllowed?: boolean;
  shareVisible?: boolean;
  loadPage(slug: string): Promise<void>;
  observeImages(): void;
  hydrateImage(mediaId: string, force?: boolean): Promise<void>;
  retryLoad(): Promise<void>;
  setData(data: Partial<FixedPageViewData & { shareReady: boolean; imageErrors: Record<string, string> }>, callback?: () => void): void;
}

interface TapEvent {
  currentTarget: {
    dataset: Record<string, string>;
  };
}

Page({
  data: {
    ...emptyFixedPageView("about"),
    isLoading: true,
    shareReady: false,
    imageErrors: {},
  } as FixedPageViewData & { shareReady: boolean; imageErrors: Record<string, string> },

  async onLoad(this: FixedPageInstance, options: FixedPageOptions) {
    setNativeShareMenu(false);
    const slug = normalizeSlug(options.slug);
    this.shareAllowed = decodeRouteParam(options.slug) === slug;
    this.setData({ ...emptyFixedPageView(slug), isLoading: true, shareReady: false, slug });
    await this.loadPage(slug);
  },

  onShow(this: FixedPageInstance) {
    this.shareVisible = true;
    setNativeShareMenu(this.data.shareReady);
  },

  onHide(this: FixedPageInstance) {
    this.shareVisible = false;
    setNativeShareMenu(false);
  },

  onUnload(this: FixedPageInstance) {
    this.shareVisible = false;
    this.imageObserver?.disconnect();
    setNativeShareMenu(false);
  },

  onShareAppMessage(this: FixedPageInstance) {
    if (!this.data.shareReady) return unavailableFriendShare();
    return {
      title: `${this.data.title} · 星月缅因猫舍`,
      path: sharePath("/pages/fixed-page/index", { slug: this.data.slug }),
    };
  },

  onShareTimeline(this: FixedPageInstance) {
    if (!this.data.shareReady) return { title: "星月缅因猫舍", query: "" };
    return {
      title: `${this.data.title} · 星月缅因猫舍`,
      query: shareQuery({ slug: this.data.slug }),
    };
  },

  async onPullDownRefresh(this: FixedPageInstance) {
    await this.loadPage(this.data.slug);
    wx.stopPullDownRefresh();
  },

  async loadPage(this: FixedPageInstance, slug: string) {
    const fallback = emptyFixedPageView(slug);
    this.attemptedImages = new Set();
    this.setData({ ...fallback, error: "", isLoading: true, shareReady: false, slug, imageErrors: {} });
    if (this.shareVisible) setNativeShareMenu(false);
    try {
      const manifest = await getFixedPage(slug, "manifest");
      const cover = mapFixedPageMedia(slug, manifest.mediaAssets).coverMedia;
      const initialIds = slug === "environment" || !cover ? [] : [cover.id];
      const page = { ...manifest, mediaAssets: await hydrateDisplayImages(manifest.mediaAssets, initialIds) };
      this.page = page;
      const cats = slug === "breeding-plan" ? (await listPublicCats({ pageSize: 100 })).items : [];
      this.cats = cats;
      const viewData = normalizeFixedPageView(
        slug,
        page.title,
        page.contentJson,
        page.mediaAssets as FixedPageMediaAssetData[],
        cats,
      );
      const shareReady = this.shareAllowed === true && page.slug === slug && page.status === "published";
      this.setData({ ...viewData, error: "", isLoading: false, shareReady, slug }, () => this.observeImages());
      if (this.shareVisible) setNativeShareMenu(shareReady);
      if (!isTimelineSinglePage()) wx.setNavigationBarTitle({ title: viewData.title });
    } catch (error) {
      this.setData({
        ...fallback,
        error: getErrorMessage(error),
        isLoading: false,
        shareReady: false,
        slug,
      });
      if (!isTimelineSinglePage()) wx.setNavigationBarTitle({ title: fallback.title });
    }
  },

  async retryLoad(this: FixedPageInstance) {
    await this.loadPage(this.data.slug);
  },

  previewPageImage(this: FixedPageInstance, event: TapEvent) {
    const mediaId = event.currentTarget.dataset.id;
    const page = this.page;
    if (!mediaId || !page) return;
    const byId = new Map(page.mediaAssets.map((item) => [item.id, item]));
    const ids = this.data.previewUrls.filter((id) => byId.has(id));
    openMediaPreview(ids.map((id) => ({ id, displayUrl: displayImageUrl(byId.get(id)), label: byId.get(id)?.altText || "" })), ids.indexOf(mediaId));
  },

  observeImages(this: FixedPageInstance) {
    this.imageObserver?.disconnect();
    const observer = wx.createIntersectionObserver(this, { observeAll: true });
    this.imageObserver = observer;
    observer.relativeToViewport({ bottom: 300 }).observe(".deferred-image", (result) => {
      if (result.intersectionRatio > 0 && result.dataset?.id) void this.hydrateImage(String(result.dataset.id));
    });
  },

  async hydrateImage(this: FixedPageInstance, mediaId: string, force = false) {
    const page = this.page;
    if (!page || (!force && (displayImageUrl(page.mediaAssets.find((item) => item.id === mediaId)) || this.attemptedImages?.has(mediaId)))) return;
    this.attemptedImages?.add(mediaId);
    try {
      const mediaAssets = await hydrateDisplayImages(page.mediaAssets, [mediaId], force);
      if (this.page?.id !== page.id) return;
      const latest = this.page;
      const replacement = mediaAssets.find((item) => item.id === mediaId);
      const updated = latest.mediaAssets.map((item) => item.id === mediaId && replacement ? replacement : item);
      this.page = { ...latest, mediaAssets: updated };
      const hasImage = displayImageUrl(replacement);
      const imageErrors = { ...this.data.imageErrors };
      if (hasImage) delete imageErrors[mediaId];
      else imageErrors[mediaId] = "展示图暂不可用";
      this.setData({ ...normalizeFixedPageView(latest.slug, latest.title, latest.contentJson, updated, this.cats ?? []), imageErrors });
    } catch {
      this.setData({ imageErrors: { ...this.data.imageErrors, [mediaId]: "图片加载失败" } });
    }
  },

  retryImage(this: FixedPageInstance, event: TapEvent) {
    const id = event.currentTarget.dataset.id;
    if (!id) return;
    this.attemptedImages?.delete(id);
    void this.hydrateImage(id, true);
  },

  onImageError(this: FixedPageInstance, event: TapEvent) {
    const id = event.currentTarget.dataset.id;
    if (id) this.setData({ imageErrors: { ...this.data.imageErrors, [id]: "图片加载失败" } });
  },

  copyAccount(event: TapEvent) {
    const value = event.currentTarget.dataset.value;
    if (!value) return;
    wx.setClipboardData({ data: value });
  },

  openEnvironmentSection(event: TapEvent) {
    const id = event.currentTarget.dataset.id;
    if (!id) return;
    wx.navigateTo({
      url: `/pages/environment-detail/index?sectionId=${encodeURIComponent(id)}`,
    });
  },

  openStud(event: TapEvent) {
    const id = event.currentTarget.dataset.id;
    if (!id) return;
    wx.navigateTo({
      url: `/pages/cat-detail/index?id=${encodeURIComponent(id)}&kind=studs`,
    });
  },

  async openAftercareContract(this: FixedPageInstance) {
    const url = await resolveContractUrl(this.data);
    if (!url) return;
    if (["jpg", "jpeg", "png", "gif", "webp"].includes(this.data.aftercareContractExtension)) {
      wx.previewImage({ urls: [url], current: url });
      return;
    }
    try {
      const tempFilePath = await downloadTempFile(
        url,
        this.data.aftercareContractExtension,
      );
      wx.openDocument({
        filePath: tempFilePath,
        fileType: this.data.aftercareContractExtension || undefined,
        showMenu: true,
        fail(error) {
          wx.showToast({ icon: "none", title: error.errMsg || "合同打开失败" });
        },
      });
    } catch (error) {
      wx.showToast({ icon: "none", title: getErrorMessage(error) });
    }
  },

  async downloadAftercareContract(this: FixedPageInstance) {
    const url = await resolveContractUrl(this.data);
    if (!url) return;
    try {
      await downloadTempFile(
        url,
        this.data.aftercareContractExtension,
      );
      wx.showToast({ icon: "success", title: "合同已下载" });
    } catch (error) {
      wx.showToast({ icon: "none", title: getErrorMessage(error) });
    }
  },
});

async function resolveContractUrl(data: FixedPageViewData): Promise<string> {
  if (data.aftercareContractUrl) return data.aftercareContractUrl;
  if (!data.aftercareContractMediaId) return "";
  try {
    return (await getOriginalMediaAccess(data.aftercareContractMediaId)).url;
  } catch (error) {
    wx.showToast({ icon: "none", title: getErrorMessage(error) });
    return "";
  }
}

function downloadTempFile(url: string, extension: string) {
  return new Promise<string>((resolve, reject) => {
    wx.request({
      url,
      method: "GET",
      responseType: "arraybuffer",
      success(response) {
        if (response.statusCode < 200 || response.statusCode >= 300) {
          reject(new Error("合同下载失败"));
          return;
        }
        if (!(response.data instanceof ArrayBuffer)) {
          reject(new Error("合同文件格式异常"));
          return;
        }
        const suffix = extension || "pdf";
        const filePath = `${wx.env.USER_DATA_PATH}/aftercare-contract-${Date.now()}.${suffix}`;
        wx.getFileSystemManager().writeFile({
          filePath,
          data: response.data,
          success() {
            resolve(filePath);
          },
          fail(error) {
            reject(new Error(error.errMsg || "合同写入失败"));
          },
        });
      },
      fail(error) {
        reject(new Error(error.errMsg || "合同下载失败"));
      },
    });
  });
}

function normalizeSlug(value: unknown) {
  const slug = decodeRouteParam(value);
  return [
    "about",
    "aftercare",
    "breeding-plan",
    "contact",
    "environment",
    "feeding",
    "philosophy",
    "process",
  ].includes(slug)
    ? slug
    : "about";
}

function getErrorMessage(error: unknown) {
  return error instanceof Error ? error.message : "内容加载失败";
}
