import type { FixedPageData, FixedPageMediaAssetData } from "@starlitsky/shared";
import { getFixedPage, getHomePreviewCats } from "../../utils/public-content/index";
import {
  toPortraitPublicCatCard,
  type PublicCatCard,
} from "../../utils/public-cat-card";
import { setNativeShareMenu } from "../../utils/native-share";
import { displayImageUrl, hydrateDisplayImages } from "../../utils/miniapp-image";
import { openMediaPreview } from "../../utils/miniapp-preview";

interface HomeEntry {
  desc: string;
  no: string;
  statusLabel: string;
  title: string;
  url: string;
}

interface HomeGroup {
  artKey: "catProfile" | "windingPath";
  cn: string;
  en: string;
  entries: HomeEntry[];
  lead: string;
  partLabel: string;
  reverse: boolean;
}

interface HomeHeroSlide {
  id: string;
  mediaId: string;
  imageUrl: string;
  label: string;
}

interface HomeData {
  catsPreview: {
    buttonText: string;
    description: string;
    eyebrow: string;
    title: string;
  };
  error: string;
  groups: HomeGroup[];
  hasHeroImages: boolean;
  currentHeroIndex: number;
  heroHeightStyle: string;
  heroSlides: HomeHeroSlide[];
  introBody: string;
  introMeta: string;
  isLoading: boolean;
  kittenPreview: PublicCatCard[];
  previewLoading: boolean;
  previewUrls: string[];
  subtitle: string;
  title: string;
}

interface HomePage {
  data: HomeData;
  homePage?: FixedPageData;
  loadHome(): Promise<void>;
  loadHeroWindow(index: number): Promise<void>;
  loadKittenPreview(): Promise<void>;
  onHeroChange(event: SwiperChangeEvent): void;
  updateHeroLayout(metrics?: WindowMetrics): Promise<void>;
  previewHeroImage(event: TapEvent): void;
  retryLoad(): Promise<void>;
  setHeroSlide(event: TapEvent): void;
  setData(data: Partial<HomeData>): void;
}

interface TapEvent {
  currentTarget: {
    dataset: Record<string, string>;
  };
}

interface SwiperChangeEvent {
  detail: {
    current?: number;
  };
}

interface ResizeEvent {
  size?: Partial<WindowMetrics>;
}

interface WindowMetrics {
  windowHeight: number;
  windowWidth: number;
}

const DEFAULT_HOME = {
  title: "星月缅因猫舍",
  subtitle: "StarlitSky Maine Coon Cattery",
  introMeta: "Est. 2019 · Xi'an · WCF / CFA 注册",
  introBody:
    "做一家有温度的缅因猫舍\n低频率繁育，别墅散养，专注小猫社会化\n记录小猫从出生到去新家的日常\n绝育找家，长期售后",
  groups: [
    {
      en: "About StarlitSky",
      cn: "关于星月",
      lead: "了解星月缅因猫舍的\n成立时间、主理人\n与繁育理念、生活照顾方式。",
      entries: [
        entry("01", "猫舍介绍", "2019 年成立于西安，注册于 WCF、CFA，由星下与月七全职经营。", "about"),
        entry("02", "猫舍环境", "600 余平别墅散养，科学分区、拒绝笼养，另有三个院子供奔跑。", "environment"),
        entry("03", "繁育理念", "繁育体质好、亲人自信的小猫，从出生记录到去新家的每一步。", "philosophy"),
        entry("04", "繁育计划", "查看 2026 下半年繁育组合、预计时间与可能花色。", "breeding-plan"),
        entry("05", "喂养体系", "白天湿粮与熟自制，夜间猫粮自助并补充冻干、营养品。", "feeding"),
      ],
      artKey: "catProfile" as const,
      partLabel: "One",
      reverse: false,
    },
    {
      en: "Before You Adopt",
      cn: "接猫前了解",
      lead: "在正式咨询和接猫前\n可以先了解流程、保障\n问卷和联系方式。",
      entries: [
        entry("01", "价格与接猫流程", "阅读介绍、填写问卷、排队、选猫，到疫苗体检绝育后接猫。", "process"),
        entry("02", "售后保障", "种猫遗传病 all n/n，窝次透明，去新家前完成疫苗、体检与绝育。", "aftercare"),
        {
          no: "03",
          title: "选猫问卷",
          desc: "填写一份问卷，让我们更好地了解你的期待与生活方式。",
          statusLabel: "",
          url: "/pages/questionnaire/index",
        },
        entry("04", "联系方式", "微信、小红书、微博、抖音与小猫日常号，都可一键复制。", "contact"),
      ],
      artKey: "windingPath" as const,
      partLabel: "Two",
      reverse: true,
    },
  ],
  catsPreview: {
    eyebrow: "Kittens",
    title: "找家的小猫",
    description: "看看正在找家的小猫",
    buttonText: "查看更多",
  },
  hasHeroImages: false,
  currentHeroIndex: 0,
  heroHeightStyle: "height: 75vw;",
  heroSlides: [
    { id: "hero-1", mediaId: "", imageUrl: "", label: "示例图片（首页轮播照片 1，待替换）" },
    { id: "hero-2", mediaId: "", imageUrl: "", label: "示例图片（首页轮播照片 2，待替换）" },
    { id: "hero-3", mediaId: "", imageUrl: "", label: "示例图片（首页轮播照片 3，待替换）" },
  ],
  previewUrls: [],
};

Page({
  data: {
    ...DEFAULT_HOME,
    error: "",
    isLoading: true,
    kittenPreview: [],
    previewLoading: true,
  } as HomeData,

  async onLoad(this: HomePage) {
    void this.updateHeroLayout();
    await Promise.all([this.loadHome(), this.loadKittenPreview()]);
  },

  onReady(this: HomePage) {
    void this.updateHeroLayout();
  },

  onShow(this: HomePage) {
    setNativeShareMenu(true);
    void this.updateHeroLayout();
  },

  onHide() {
    setNativeShareMenu(false);
  },

  onUnload() {
    setNativeShareMenu(false);
  },

  onShareAppMessage() {
    return { title: "星月缅因猫舍", path: "/pages/home/index" };
  },

  onShareTimeline() {
    return { title: "星月缅因猫舍", query: "" };
  },

  onResize(this: HomePage, event: ResizeEvent) {
    void this.updateHeroLayout(readResizeMetrics(event));
  },

  async onPullDownRefresh(this: HomePage) {
    await Promise.all([this.loadHome(), this.loadKittenPreview()]);
    wx.stopPullDownRefresh();
  },

  async loadHome(this: HomePage) {
    this.setData({ error: "", isLoading: true });
    try {
      const manifest = await getFixedPage("home", "manifest");
      const slides = normalizeHomeSlides(manifest.contentJson, manifest.mediaAssets);
      const mediaAssets = await hydrateDisplayImages(manifest.mediaAssets, slides.slice(0, 2).map((slide) => slide.mediaId));
      const page = { ...manifest, mediaAssets };
      this.homePage = page;
      this.setData({
        ...normalizeHomeContent(page.contentJson, page.mediaAssets),
        error: "",
        isLoading: false,
      });
    } catch (error) {
      this.setData({
        ...DEFAULT_HOME,
        error: getErrorMessage(error),
        isLoading: false,
      });
    }
  },

  async loadKittenPreview(this: HomePage) {
    this.setData({ previewLoading: true });
    try {
      const data = await getHomePreviewCats();
      const kittenPreview = data.items
        .map(toPortraitPublicCatCard)
        .filter((item): item is PublicCatCard => Boolean(item))
        .slice(0, 6);
      this.setData({ kittenPreview, previewLoading: false });
    } catch {
      this.setData({ kittenPreview: [], previewLoading: false });
    }
  },

  async retryLoad(this: HomePage) {
    await Promise.all([this.loadHome(), this.loadKittenPreview()]);
  },

  previewHeroImage(this: HomePage, event: TapEvent) {
    const index = Number(event.currentTarget.dataset.index);
    const selected = this.data.heroSlides[index];
    const items = this.data.heroSlides.filter((slide) => slide.mediaId);
    if (!selected?.mediaId) return;
    openMediaPreview(items.map((slide) => ({ id: slide.mediaId, displayUrl: slide.imageUrl, label: slide.label })), items.findIndex((slide) => slide.mediaId === selected.mediaId));
  },

  onHeroChange(this: HomePage, event: SwiperChangeEvent) {
    const index = event.detail.current ?? 0;
    this.setData({ currentHeroIndex: index });
    void this.loadHeroWindow(index);
  },

  async loadHeroWindow(this: HomePage, index: number) {
    const page = this.homePage;
    if (!page) return;
    const slides = normalizeHomeSlides(page.contentJson, page.mediaAssets);
    const ids = slides.slice(Math.max(0, index - 1), index + 2).map((slide) => slide.mediaId);
    try {
      const mediaAssets = await hydrateDisplayImages(page.mediaAssets, ids);
      if (this.homePage?.id !== page.id) return;
      this.homePage = { ...page, mediaAssets };
      this.setData(normalizeHomeImages(normalizeHomeSlides(page.contentJson, mediaAssets)));
    } catch {
      // The placeholder stays visible; the next swipe or pull-to-refresh retries.
    }
  },

  setHeroSlide(this: HomePage, event: TapEvent) {
    const index = Number(event.currentTarget.dataset.index ?? 0);
    if (!Number.isNaN(index)) this.setData({ currentHeroIndex: index });
  },

  openEntry(event: TapEvent) {
    const url = event.currentTarget.dataset.url;
    if (url) wx.navigateTo({ url });
  },

  openCats() {
    wx.switchTab({ url: "/pages/cats/index" });
  },

  openKitten(event: TapEvent) {
    const id = event.currentTarget.dataset.id;
    if (id) {
      wx.navigateTo({ url: `/pages/cat-detail/index?id=${encodeURIComponent(id)}&kind=kittens` });
    }
  },

  onKittenImageError(this: HomePage, event: TapEvent) {
    const id = event.currentTarget.dataset.id;
    if (id) this.setData({ kittenPreview: this.data.kittenPreview.map((item) => item.id === id ? { ...item, imageUrl: "" } : item) });
  },

  openPrivacyGuide() {
    wx.navigateTo({ url: "/pages/privacy-consent/index" });
  },

  async updateHeroLayout(this: HomePage, metrics?: WindowMetrics) {
    this.setData({ heroHeightStyle: `height: ${calculateHeroHeightPx(metrics ?? (await getWindowMetrics()))}px;` });
  },
});

function entry(no: string, title: string, desc: string, slug: string): HomeEntry {
  return {
    no,
    title,
    desc,
    statusLabel: "",
    url: `/pages/fixed-page/index?slug=${encodeURIComponent(slug)}`,
  };
}

function normalizeHomeContent(value: unknown, mediaAssets: FixedPageMediaAssetData[] = []) {
  const heroSlides = normalizeHomeSlides(value, mediaAssets);
  const images = normalizeHomeImages(heroSlides);
  if (!value || typeof value !== "object") return { ...DEFAULT_HOME, ...images };
  const input = value as Record<string, any>;
  const hero = isObject(input.hero) ? input.hero : {};
  const intro = isObject(input.intro) ? input.intro : {};
  const entriesInput = isObject(input.entries) ? input.entries : {};
  const groupsInput = Array.isArray(input.groups) ? input.groups : [];
  return {
    ...DEFAULT_HOME,
    title: stringOr(hero.title, DEFAULT_HOME.title),
    subtitle: stringOr(hero.subtitle, DEFAULT_HOME.subtitle),
    introMeta: [stringOr(intro.eyebrowPrefix, "Est."), stringOr(intro.fixedMeta, "2019 · Xi'an · WCF / CFA 注册")]
      .filter(Boolean)
      .join(" "),
    introBody: stringOr(intro.body, DEFAULT_HOME.introBody),
    catsPreview: DEFAULT_HOME.catsPreview,
    groups: normalizeGroups(groupsInput, entriesInput),
    ...images,
  };
}

function normalizeHomeSlides(value: unknown, mediaAssets: FixedPageMediaAssetData[]) {
  const input = isObject(value) ? (value as Record<string, any>) : {};
  const hero = isObject(input.hero) ? input.hero : {};
  const contentSlides = Array.isArray(hero.slides) ? hero.slides : DEFAULT_HOME.heroSlides;
  const mediaById = new Map(mediaAssets.map((item) => [item.id, item]));

  return contentSlides.map((slide: any, index: number) => {
    const id = stringOr(slide?.id, `hero-${index + 1}`);
    const label = stringOr(slide?.label, `首页轮播照片 ${index + 1}`);
    const imageId = typeof slide?.imageId === "string" ? slide.imageId : "";
    const matched = imageId ? mediaById.get(imageId) : null;
    return {
      id,
      mediaId: matched?.kind === "image" ? matched.id : "",
      imageUrl: displayImageUrl(matched),
      label,
    };
  });
}

function normalizeHomeImages(heroSlides: HomeHeroSlide[]) {
  const urls = heroSlides.map((item) => item.imageUrl).filter(Boolean);
  return {
    hasHeroImages: urls.length > 0,
    heroSlides,
    previewUrls: urls,
  };
}

function calculateHeroHeightPx(info: WindowMetrics) {
  return Math.round(info.windowWidth * 0.75);
}

async function getWindowMetrics(): Promise<WindowMetrics> {
  const wxApi = wx as any;
  if (typeof wxApi.getWindowInfo === "function") {
    try {
      return normalizeWindowMetrics(wxApi.getWindowInfo());
    } catch {
      // Fall through for older or partially mocked runtimes.
    }
  }
  if (typeof wxApi.getSystemInfoSync === "function") {
    try {
      return normalizeWindowMetrics(wxApi.getSystemInfoSync());
    } catch {
      // Fall through to async system info.
    }
  }
  if (typeof wxApi.getSystemInfo === "function") {
    return new Promise((resolve) => {
      wxApi.getSystemInfo({
        success: (info: unknown) => resolve(normalizeWindowMetrics(info)),
        fail: () => resolve(defaultWindowMetrics()),
      });
    });
  }
  return defaultWindowMetrics();
}

function readResizeMetrics(event: ResizeEvent): WindowMetrics | undefined {
  return isWindowMetrics(event?.size) ? normalizeWindowMetrics(event.size) : undefined;
}

function normalizeWindowMetrics(value: unknown): WindowMetrics {
  const input = isObject(value) ? value : {};
  return {
    windowWidth: Number(input.windowWidth) || defaultWindowMetrics().windowWidth,
    windowHeight: Number(input.windowHeight) || defaultWindowMetrics().windowHeight,
  };
}

function defaultWindowMetrics(): WindowMetrics {
  return {
    windowWidth: 375,
    windowHeight: 667,
  };
}

function isWindowMetrics(value: unknown): value is WindowMetrics {
  if (!isObject(value)) return false;
  return Number(value.windowWidth) > 0 && Number(value.windowHeight) > 0;
}

function normalizeGroups(groupsInput: any[], entriesInput: Record<string, unknown>): HomeGroup[] {
  const entryIndex = new Map<string, any>(
    Object.entries(entriesInput).filter(([, value]) => isObject(value)),
  );
  const groups = groupsInput.length ? groupsInput : DEFAULT_HOME.groups;
  return groups.map((group, groupIndex) => {
    const fallback = DEFAULT_HOME.groups[groupIndex] ?? DEFAULT_HOME.groups[0];
    const order = Array.isArray(group?.entryOrder)
      ? group.entryOrder
      : fallback.entries.map((item) => item.title);
    const entries = order
      .map((entryId: unknown, index: number) => {
        const item = typeof entryId === "string" ? entryIndex.get(entryId) : null;
        if (!item) return fallback.entries[index];
        return {
          no: String(index + 1).padStart(2, "0"),
          title: stringOr(item.title, fallback.entries[index]?.title ?? ""),
          desc: stringOr(item.desc, fallback.entries[index]?.desc ?? ""),
          statusLabel: stringOr(item.statusLabel, ""),
          url: toMiniappUrl(item.to, fallback.entries[index]?.url ?? ""),
        };
      })
      .filter(Boolean);
    return {
      artKey: group?.artKey === "windingPath" ? "windingPath" : "catProfile",
      cn: stringOr(group?.cn, fallback.cn),
      en: stringOr(group?.en, fallback.en),
      entries,
      lead: stringOr(group?.lead, fallback.lead),
      partLabel: groupIndex === 0 ? "One" : groupIndex === 1 ? "Two" : String(groupIndex + 1),
      reverse: groupIndex % 2 === 1,
    };
  });
}

function toMiniappUrl(value: unknown, fallback: string) {
  if (typeof value !== "string" || !value) return fallback;
  if (value === "/cats") return "/pages/cats/index";
  if (value === "/questionnaire") return "/pages/questionnaire/index";
  const slug = value.replace(/^\//, "");
  return `/pages/fixed-page/index?slug=${encodeURIComponent(slug)}`;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

function stringOr(value: unknown, fallback: string) {
  return typeof value === "string" && value.trim() ? value : fallback;
}

function getErrorMessage(error: unknown) {
  return error instanceof Error ? error.message : "内容加载失败";
}
