import type { FixedPageData, FixedPageMediaAssetData } from "@starlitsky/shared";
import { getFixedPage } from "../../utils/public-content/index";
import { decodeRouteParam, isTimelineSinglePage, setNativeShareMenu, sharePath, shareQuery, unavailableFriendShare } from "../../utils/native-share";
import {
  emptyFixedPageView,
  findEnvironmentSection,
  normalizeFixedPageView,
  type EnvironmentSectionView,
} from "../../utils/fixed-page-content";
import { openMediaPreview } from "../../utils/miniapp-preview";
import { displayImageUrl, hydrateDisplayImages } from "../../utils/miniapp-image";

interface EnvironmentDetailOptions {
  sectionId?: string;
}

interface EnvironmentDetailData {
  error: string;
  imageErrors: Record<string, string>;
  isLoading: boolean;
  shareReady: boolean;
  previewUrls: string[];
  section: EnvironmentSectionView | null;
  sectionId: string;
  showRoomDescriptions: boolean;
}

interface EnvironmentDetailPage {
  data: EnvironmentDetailData;
  shareVisible?: boolean;
  page?: FixedPageData;
  imageObserver?: ReturnType<typeof wx.createIntersectionObserver>;
  attemptedImages?: Set<string>;
  loadSection(sectionId: string): Promise<void>;
  observeImages(): void;
  hydrateImage(mediaId: string, force?: boolean): Promise<void>;
  retryLoad(): Promise<void>;
  setData(data: Partial<EnvironmentDetailData>, callback?: () => void): void;
}

interface TapEvent {
  currentTarget: {
    dataset: Record<string, string>;
  };
}

Page({
  data: {
    error: "",
    imageErrors: {},
    isLoading: true,
    shareReady: false,
    previewUrls: [],
    section: null,
    sectionId: "",
    showRoomDescriptions: true,
  } as EnvironmentDetailData,

  async onLoad(this: EnvironmentDetailPage, options: EnvironmentDetailOptions) {
    setNativeShareMenu(false);
    const sectionId = decodeRouteParam(options.sectionId);
    this.setData({ sectionId, shareReady: false });
    await this.loadSection(sectionId);
  },

  onShow(this: EnvironmentDetailPage) {
    this.shareVisible = true;
    setNativeShareMenu(this.data.shareReady);
  },

  onHide(this: EnvironmentDetailPage) {
    this.shareVisible = false;
    setNativeShareMenu(false);
  },

  onUnload(this: EnvironmentDetailPage) {
    this.shareVisible = false;
    this.imageObserver?.disconnect();
    setNativeShareMenu(false);
  },

  onShareAppMessage(this: EnvironmentDetailPage) {
    const section = this.data.shareReady ? this.data.section : null;
    if (!section) return unavailableFriendShare();
    return {
      title: `${section.title} · 星月猫舍环境`,
      path: sharePath("/pages/environment-detail/index", { sectionId: section.id }),
    };
  },

  onShareTimeline(this: EnvironmentDetailPage) {
    const section = this.data.shareReady ? this.data.section : null;
    if (!section) return { title: "星月缅因猫舍", query: "" };
    return {
      title: `${section.title} · 星月猫舍环境`,
      query: shareQuery({ sectionId: section.id }),
    };
  },

  async onPullDownRefresh(this: EnvironmentDetailPage) {
    await this.loadSection(this.data.sectionId);
    wx.stopPullDownRefresh();
  },

  async loadSection(this: EnvironmentDetailPage, sectionId: string) {
    this.attemptedImages = new Set();
    this.setData({ shareReady: false });
    if (this.shareVisible) setNativeShareMenu(false);
    if (!sectionId) {
      this.setData({ error: "缺少环境分区 ID", isLoading: false, section: null });
      return;
    }

    this.setData({ error: "", isLoading: true, imageErrors: {} });
    try {
      const manifest = await getFixedPage("environment", "manifest");
      const initialView = normalizeFixedPageView("environment", manifest.title, manifest.contentJson, manifest.mediaAssets);
      const initialSection = findEnvironmentSection(initialView, sectionId);
      const initialIds = initialSection?.rooms.flatMap((room) => room.images.map((image) => image.mediaId)).slice(0, 3) ?? [];
      const page = { ...manifest, mediaAssets: await hydrateDisplayImages(manifest.mediaAssets, initialIds) };
      this.page = page;
      const view = normalizeFixedPageView(
        "environment",
        page.title,
        page.contentJson,
        page.mediaAssets as FixedPageMediaAssetData[],
      );
      const section = findEnvironmentSection(view, sectionId);
      if (!section || page.status !== "published" || section.id !== sectionId) {
        throw new Error("未找到公开的环境分区");
      }

      const previewUrls = section.rooms.flatMap((room) => room.images.map((image) => image.mediaId));
      this.setData({
        error: "",
        isLoading: false,
        shareReady: true,
        previewUrls,
        section,
        sectionId,
        showRoomDescriptions:
          section.id !== "environment-zone-queen" && section.id !== "environment-zone-king",
      }, () => this.observeImages());
      if (this.shareVisible) setNativeShareMenu(true);
      if (!isTimelineSinglePage()) wx.setNavigationBarTitle({ title: section.title });
    } catch (error) {
      this.setData({
        error: getErrorMessage(error),
        isLoading: false,
        shareReady: false,
        previewUrls: [],
        section: null,
        sectionId,
        showRoomDescriptions: true,
      });
      if (!isTimelineSinglePage()) wx.setNavigationBarTitle({ title: emptyFixedPageView("environment").title });
    }
  },

  async retryLoad(this: EnvironmentDetailPage) {
    await this.loadSection(this.data.sectionId);
  },

  previewImage(this: EnvironmentDetailPage, event: TapEvent) {
    const mediaId = event.currentTarget.dataset.id;
    const page = this.page;
    if (!mediaId || !page) return;
    const byId = new Map(page.mediaAssets.map((item) => [item.id, item]));
    const ids = this.data.previewUrls.filter((id) => byId.has(id));
    openMediaPreview(ids.map((id) => ({ id, displayUrl: displayImageUrl(byId.get(id)), label: byId.get(id)?.altText || "" })), ids.indexOf(mediaId));
  },

  observeImages(this: EnvironmentDetailPage) {
    this.imageObserver?.disconnect();
    const observer = wx.createIntersectionObserver(this, { observeAll: true });
    this.imageObserver = observer;
    observer.relativeToViewport({ bottom: 300 }).observe(".room-image-button", (result) => {
      if (result.intersectionRatio > 0 && result.dataset?.id) void this.hydrateImage(String(result.dataset.id));
    });
  },

  async hydrateImage(this: EnvironmentDetailPage, mediaId: string, force = false) {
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
      const imageErrors = { ...this.data.imageErrors };
      if (displayImageUrl(replacement)) delete imageErrors[mediaId];
      else imageErrors[mediaId] = "展示图暂不可用";
      const view = normalizeFixedPageView("environment", latest.title, latest.contentJson, updated);
      this.setData({ section: findEnvironmentSection(view, this.data.sectionId), imageErrors });
    } catch {
      this.setData({ imageErrors: { ...this.data.imageErrors, [mediaId]: "图片加载失败" } });
    }
  },

  retryImage(this: EnvironmentDetailPage, event: TapEvent) {
    const id = event.currentTarget.dataset.id;
    if (!id) return;
    this.attemptedImages?.delete(id);
    void this.hydrateImage(id, true);
  },

  onImageError(this: EnvironmentDetailPage, event: TapEvent) {
    const id = event.currentTarget.dataset.id;
    if (id) this.setData({ imageErrors: { ...this.data.imageErrors, [id]: "图片加载失败" } });
  },
});

function getErrorMessage(error: unknown) {
  return error instanceof Error ? error.message : "内容加载失败";
}
