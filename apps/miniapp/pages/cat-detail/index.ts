import type { CatData } from "@starlitsky/shared";
import { getPublicCat } from "../../utils/public-content/index";
import { resolveCatDetailFrames, type ImageFrameMode } from "../../utils/cat-presentation";
import { hydrateDisplayImages } from "../../utils/miniapp-image";
import { openMediaPreview } from "../../utils/miniapp-preview";
import { decodeRouteParam, isTimelineSinglePage, setNativeShareMenu, sharePath, shareQuery, unavailableFriendShare } from "../../utils/native-share";

interface DetailOptions {
  id?: string;
  kind?: string;
}

interface InfoItem {
  label: string;
  value: string;
}

interface GalleryItem {
  id: string;
  imageClass: string;
  mode: ImageFrameMode;
  style: string;
  label: string;
  url: string;
  error: string;
}

interface RatingRow {
  label: string;
  value: number;
  stars: Array<{ active: boolean; highlight: boolean }>;
}

interface RatingGroup {
  title: string;
  rows: RatingRow[];
}

const BASE_RATING_STARS = 5;
const BONUS_RATING_VALUE = 6;

interface NoteParagraph {
  id: string;
  prefix: string;
  suffix: string;
  text: string;
}

interface CatDetailData {
  cat: CatData | null;
  detailText: string;
  dietText: string;
  error: string;
  personalityText: string;
  showKittenNarrative: boolean;
  gallery: string[];
  galleryItems: GalleryItem[];
  currentIndex: number;
  id: string;
  kind: string;
  info: InfoItem[];
  isLoading: boolean;
  shareReady: boolean;
  litterId: string;
  litterName: string;
  noteParagraphs: NoteParagraph[];
  ratingGroups: RatingGroup[];
  showStructureRating: boolean;
  statusLabel: string;
}

interface CatDetailPage {
  data: CatDetailData;
  shareVisible?: boolean;
  loadCat(id: string): Promise<void>;
  loadGalleryWindow(index: number, force?: boolean): Promise<void>;
  retryLoad(): Promise<void>;
  setData(data: Partial<CatDetailData>): void;
}

interface TapEvent {
  currentTarget: {
    dataset: Record<string, string>;
  };
}

Page({
  data: {
    cat: null,
    detailText: "",
    dietText: "",
    error: "",
    personalityText: "",
    showKittenNarrative: false,
    gallery: [],
    galleryItems: [],
    currentIndex: 0,
    id: "",
    kind: "",
    info: [],
    isLoading: true,
    shareReady: false,
    litterId: "",
    litterName: "",
    noteParagraphs: [],
    ratingGroups: [],
    showStructureRating: false,
    statusLabel: "",
  } as CatDetailData,

  async onLoad(this: CatDetailPage, options: DetailOptions) {
    setNativeShareMenu(false);
    const id = decodeRouteParam(options.id);
    const kind = options.kind === "kittens" || options.kind === "studs" ? options.kind : "";
    this.setData({ id, kind, shareReady: false });
    await this.loadCat(id);
  },

  onShow(this: CatDetailPage) {
    this.shareVisible = true;
    setNativeShareMenu(this.data.shareReady);
  },

  onHide(this: CatDetailPage) {
    this.shareVisible = false;
    setNativeShareMenu(false);
  },

  onUnload(this: CatDetailPage) {
    this.shareVisible = false;
    setNativeShareMenu(false);
  },

  onShareAppMessage(this: CatDetailPage) {
    const cat = this.data.shareReady ? this.data.cat : null;
    if (!cat) return unavailableFriendShare();
    return {
      title: `来认识${cat.name} · 星月缅因猫舍`,
      path: sharePath("/pages/cat-detail/index", catShareParams(cat, this.data.kind)),
    };
  },

  onShareTimeline(this: CatDetailPage) {
    const cat = this.data.shareReady ? this.data.cat : null;
    if (!cat) return { title: "星月缅因猫舍", query: "" };
    return {
      title: `来认识${cat.name} · 星月缅因猫舍`,
      query: shareQuery(catShareParams(cat, this.data.kind)),
    };
  },

  async onPullDownRefresh(this: CatDetailPage) {
    await this.loadCat(this.data.id);
    wx.stopPullDownRefresh();
  },

  async loadCat(this: CatDetailPage, id: string) {
    this.setData({ shareReady: false });
    if (this.shareVisible) setNativeShareMenu(false);
    if (!id) {
      this.setData({ cat: null, error: "缺少猫咪 ID", isLoading: false });
      return;
    }

    this.setData({ error: "", isLoading: true });
    try {
      const manifest = await getPublicCat(id);
      const cat = { ...manifest, mediaAssets: await hydrateDisplayImages(manifest.mediaAssets, manifest.mediaAssets.slice(0, 2).map((item) => item.id)) };
      const view = toDetailView(cat);
      const shareReady = cat.id === id && cat.visibility === "visible";
      this.setData({ cat, error: "", isLoading: false, shareReady, currentIndex: 0, ...view });
      if (this.shareVisible) setNativeShareMenu(shareReady);
      if (!isTimelineSinglePage()) wx.setNavigationBarTitle({ title: cat.name });
    } catch (error) {
      this.setData({ cat: null, error: getErrorMessage(error), isLoading: false, shareReady: false });
    }
  },

  async retryLoad(this: CatDetailPage) {
    await this.loadCat(this.data.id);
  },

  onGalleryChange(this: CatDetailPage, event: { detail: { current: number } }) {
    this.setData({ currentIndex: event.detail.current });
    void this.loadGalleryWindow(event.detail.current);
  },

  async loadGalleryWindow(this: CatDetailPage, index: number, force = false) {
    const cat = this.data.cat;
    if (!cat) return;
    const ids = cat.mediaAssets.slice(Math.max(0, index - 1), index + 2).map((item) => item.id);
    try {
      const mediaAssets = await hydrateDisplayImages(cat.mediaAssets, ids, force);
      if (this.data.cat?.id !== cat.id) return;
      const updated = { ...this.data.cat, mediaAssets };
      this.setData({ cat: updated, ...toDetailView(updated) });
    } catch {
      const galleryItems = [...this.data.galleryItems];
      if (galleryItems[index]) galleryItems[index] = { ...galleryItems[index], error: "展示图加载失败" };
      this.setData({ galleryItems });
    }
  },

  retryGalleryImage(this: CatDetailPage, event: TapEvent) {
    const index = Number(event.currentTarget.dataset.index);
    void this.loadGalleryWindow(index, true);
  },

  onGalleryImageError(this: CatDetailPage, event: TapEvent) {
    const index = Number(event.currentTarget.dataset.index);
    const galleryItems = [...this.data.galleryItems];
    if (galleryItems[index]) galleryItems[index] = { ...galleryItems[index], url: "", error: "展示图加载失败" };
    this.setData({ galleryItems });
  },

  previewImage(this: CatDetailPage, event: TapEvent) {
    const index = Number(event.currentTarget.dataset.index);
    openMediaPreview(this.data.galleryItems.map((item) => ({ id: item.id, displayUrl: item.url, label: item.label })), index);
  },

  openQuestionnaire() {
    wx.navigateTo({ url: "/pages/questionnaire/index" });
  },

  openCatTimeline(this: CatDetailPage) {
    if (!this.data.id) return;
    const name = this.data.cat?.name || "TA";
    wx.navigateTo({
      url: `/pages/community-linked/index?catId=${encodeURIComponent(this.data.id)}&title=${encodeURIComponent(`${name}的动态`)}`,
    });
  },
});

function catShareParams(cat: CatData, routeKind: string) {
  const kind = cat.kittenProfile ? "kittens" : cat.breedingProfile ? "studs" : routeKind;
  const params: Record<string, string> = { id: cat.id };
  if (kind) params.kind = kind;
  return params;
}

function toDetailView(cat: CatData) {
  const mediaById = new Map(cat.mediaAssets.map((item) => [item.id, item]));
  const galleryItems = resolveCatDetailFrames(cat).map((frame, index) => {
    const media = mediaById.get(frame.id);
    return {
      id: frame.id,
      imageClass: frame.style ? "hero-image positioned-image" : "hero-image",
      label: media?.altText || media?.title || `猫咪图片 ${index + 1}`,
      mode: frame.mode,
      style: frame.style,
      url: frame.url,
      error: frame.url ? "" : "展示图暂不可用",
    };
  });
  const gallery = galleryItems.map((item) => item.url).filter(Boolean);
  const commonInfo: InfoItem[] = [
    { label: "性别", value: genderLabel(cat.gender) },
    { label: "颜色", value: cat.color || "待补充" },
    { label: "生日", value: cat.birthday ? cat.birthday.slice(0, 10) : "待补充" },
  ];

  if (cat.kittenProfile) {
    const ratingGroups = normalizeRatingGroups(cat.kittenProfile.structureRatingJson);
    return {
      gallery,
      galleryItems,
      detailText: readStoryText(cat.storyJson, "detail") || readStoryArrayText(cat.storyJson),
      dietText: readStoryText(cat.storyJson, "diet"),
      personalityText:
        readStoryText(cat.storyJson, "personality") || cat.personality || "",
      showKittenNarrative: true,
      info: [
        ...commonInfo,
        ...(cat.kittenProfile.saleStatus !== "adopted"
          ? [{ label: "是否已绝育", value: "未绝育" }]
          : []),
        { label: "父亲", value: cat.kittenProfile.litter?.fatherCat?.name || "待补充" },
        { label: "母亲", value: cat.kittenProfile.litter?.motherCat?.name || "待补充" },
        { label: "窝次", value: cat.kittenProfile.litter?.name || "暂未分配" },
        { label: "价格", value: cat.kittenProfile.priceText || "沟通确认" },
      ],
      litterId: cat.kittenProfile.litter?.id || "",
      litterName: cat.kittenProfile.litter?.name || "",
      noteParagraphs: [],
      ratingGroups,
      showStructureRating: ratingGroups.some((group) => group.rows.length > 0),
      statusLabel: saleStatusLabel(cat.kittenProfile.saleStatus),
    };
  }

  if (cat.breedingProfile) {
    return {
      gallery,
      galleryItems,
      detailText: "",
      dietText: "",
      personalityText: "",
      showKittenNarrative: false,
      info: [
        ...commonInfo,
        { label: "身份", value: breedingCategoryLabel(cat.breedingProfile.category) },
        { label: "繁育状态", value: reproductiveStateLabel(cat.breedingProfile.reproductiveState) },
        { label: "来源 / 血线", value: cat.breedingProfile.source || "待补充" },
      ],
      litterId: "",
      litterName: "",
      noteParagraphs: toNoteParagraphs(
        paragraphsFromStory(
          cat.storyJson,
          cat.breedingProfile.trait || cat.personality || "主理人介绍待补充。",
        ),
      ),
      ratingGroups: [],
      showStructureRating: false,
      statusLabel:
        cat.breedingProfile.statusLabel ||
        reproductiveStateLabel(cat.breedingProfile.reproductiveState),
    };
  }

  return {
    gallery,
    galleryItems,
    detailText: "",
    dietText: "",
    personalityText: "",
    showKittenNarrative: false,
    info: commonInfo,
    litterId: "",
    litterName: "",
    noteParagraphs: toNoteParagraphs(
      paragraphsFromStory(cat.storyJson, cat.personality || "资料待补充。"),
    ),
    ratingGroups: [],
    showStructureRating: false,
    statusLabel: lifecycleLabel(cat.lifecycleStatus),
  };
}

function readStoryText(
  value: unknown,
  key: "detail" | "personality" | "diet",
) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return "";
  const input = value as Record<string, unknown>;
  const field = input[key];
  return typeof field === "string" ? field.trim() : "";
}

function readStoryArrayText(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return "";
  const input = value as Record<string, unknown>;
  if (!Array.isArray(input.story)) return "";

  return input.story
    .filter((item): item is string => typeof item === "string" && Boolean(item.trim()))
    .map((item) => item.trim())
    .join("\n\n");
}

function toNoteParagraphs(paragraphs: string[]): NoteParagraph[] {
  return paragraphs.map((text, index) => ({
    id: `note-${index}`,
    prefix: index === 0 ? "「" : "",
    suffix: index === paragraphs.length - 1 ? "」" : "",
    text,
  }));
}

function paragraphsFromStory(value: unknown, fallback: string) {
  if (!value || typeof value !== "object") return [fallback];
  const input = value as Record<string, unknown>;
  if (typeof input.note === "string" && input.note.trim()) return splitParagraphs(input.note);
  if (Array.isArray(input.story)) {
    const paragraphs = input.story.filter((item) => typeof item === "string" && item.trim());
    if (paragraphs.length > 0) return paragraphs;
  }
  return [fallback];
}

function splitParagraphs(value: string) {
  return value
    .split(/\n{2,}/)
    .map((item) => item.trim())
    .filter(Boolean);
}

function normalizeRatingGroups(value: unknown): RatingGroup[] {
  const input = value && typeof value === "object" ? (value as Record<string, unknown>) : {};
  const face =
    input.face && typeof input.face === "object" ? (input.face as Record<string, unknown>) : {};
  const body =
    input.body && typeof input.body === "object" ? (input.body as Record<string, unknown>) : {};
  return [
    {
      title: "面部结构",
      rows: [
        ratingRow("眼睛", face.eyes),
        ratingRow("耳朵", face.ears),
        ratingRow("嘴套", face.muzzle),
        ratingRow("侧脸", face.profile),
      ].filter((item): item is RatingRow => Boolean(item)),
    },
    {
      title: "身体结构",
      rows: [
        ratingRow("身长", body.length),
        ratingRow("体格", body.build),
        ratingRow("整体", body.overall),
      ].filter((item): item is RatingRow => Boolean(item)),
    },
  ];
}

function ratingRow(label: string, raw: unknown): RatingRow | null {
  if (typeof raw !== "number" || !Number.isFinite(raw)) return null;
  const value = Math.max(0, Math.min(BONUS_RATING_VALUE, Math.round(raw)));
  const starCount = value === BONUS_RATING_VALUE ? BONUS_RATING_VALUE : BASE_RATING_STARS;
  return {
    label,
    value,
    stars: Array.from({ length: starCount }).map((_, index) => ({
      active: index < value,
      highlight: value === BONUS_RATING_VALUE && index === BASE_RATING_STARS,
    })),
  };
}

function saleStatusLabel(value: string) {
  if (value === "available") return "待找家";
  if (value === "reserved") return "找家中";
  if (value === "adopted") return "已有家";
  return value || "待评估";
}

function genderLabel(value: string | null) {
  if (value === "male") return "弟弟";
  if (value === "female") return "妹妹";
  return value || "未设置";
}

function breedingCategoryLabel(value: string) {
  if (value === "king") return "现役公猫";
  if (value === "queen") return "现役母猫";
  if (value === "candidate") return "预备役种猫";
  return value || "种猫";
}

function reproductiveStateLabel(value: string) {
  if (value === "observing") return "观察中";
  if (value === "active") return "在役";
  if (value === "paused") return "暂停";
  if (value === "retired") return "已退休";
  if (value === "semiRetired") return "半退役";
  return value || "在役";
}

function lifecycleLabel(value: string) {
  if (value === "growing") return "成长中";
  if (value === "breeding") return "繁育中";
  if (value === "retired") return "已退休";
  if (value === "adopted") return "已去新家";
  return value || "资料待补充";
}

function getErrorMessage(error: unknown) {
  return error instanceof Error ? error.message : "猫咪详情加载失败";
}
