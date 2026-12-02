import { loadPreviewDisplay, loadPreviewOriginal, takePreviewSession } from "../../utils/miniapp-preview";

interface PreviewItem {
  id: string;
  label: string;
  url: string;
  displayUrl: string;
  displayExpiresAt: string;
  originalUrl: string;
  originalExpiresAt: string;
  originalRequested: boolean;
  error: string;
}

interface PreviewPage {
  data: { currentIndex: number; items: PreviewItem[] };
  attemptedDisplays?: Set<string>;
  pendingDisplays?: Set<string>;
  pendingOriginals?: Set<string>;
  setData(data: Record<string, unknown>): void;
  hydrate(index: number, force?: boolean, requestOriginal?: boolean): Promise<void>;
}

Page({
  data: { currentIndex: 0, items: [] as PreviewItem[] },

  onLoad(this: PreviewPage, options: { token?: string }) {
    this.attemptedDisplays = new Set();
    this.pendingDisplays = new Set();
    this.pendingOriginals = new Set();
    const session = takePreviewSession(options.token || "");
    if (!session) {
      this.setData({ items: [{ id: "unavailable", label: "", url: "", displayUrl: "", displayExpiresAt: "", originalUrl: "", originalExpiresAt: "", originalRequested: false, error: "预览已失效，请返回重试" }] });
      return;
    }
    this.setData({
      currentIndex: session.initialIndex,
      items: session.items.map((item) => ({ id: item.id, label: item.label || "", url: item.displayUrl || "", displayUrl: item.displayUrl || "", displayExpiresAt: "", originalUrl: "", originalExpiresAt: "", originalRequested: false, error: "" })),
    });
    void this.hydrate(session.initialIndex, false, true);
  },

  onChange(this: PreviewPage, event: { detail: { current: number } }) {
    const index = event.detail.current;
    this.setData({ currentIndex: index });
    void this.hydrate(index);
  },

  async hydrate(this: PreviewPage, index: number, force = false, requestOriginal = false) {
    const snapshot = this.data.items;
    const current = snapshot[index];
    if (!current || current.id === "unavailable") return;
    const neighbors = [index - 1, index, index + 1]
      .filter((position) => position >= 0 && position < snapshot.length)
      .filter((position) => !this.pendingDisplays?.has(snapshot[position].id))
      .filter((position) => force || isExpiring(snapshot[position].displayExpiresAt) || (!snapshot[position].displayUrl && !this.attemptedDisplays?.has(snapshot[position].id)));
    if (neighbors.length) {
      for (const position of neighbors) {
        this.attemptedDisplays?.add(snapshot[position].id);
        this.pendingDisplays?.add(snapshot[position].id);
      }
      try {
        const access = await loadPreviewDisplay(neighbors.map((position) => snapshot[position].id));
        const updated = [...this.data.items];
        for (let offset = 0; offset < neighbors.length; offset += 1) {
          const position = neighbors[offset];
          const row = access[offset];
          if (!row) continue;
          updated[position] = {
            ...updated[position],
            displayUrl: row.url || "",
            displayExpiresAt: row.expiresAt || "",
            url: updated[position].originalUrl || row.url || "",
            error: row.status === "ready" ? "" : "展示图暂不可用，请重试",
          };
        }
        this.setData({ items: updated });
      } catch {
        const updated = [...this.data.items];
        updated[index] = { ...updated[index], error: "图片加载失败，请重试" };
        this.setData({ items: updated });
      } finally {
        for (const position of neighbors) this.pendingDisplays?.delete(snapshot[position].id);
      }
    }
    if (!requestOriginal || (!force && this.data.items[index]?.originalUrl && !isExpiring(this.data.items[index].originalExpiresAt))) return;
    if (this.pendingOriginals?.has(current.id)) return;
    this.pendingOriginals?.add(current.id);
    this.setData({ items: this.data.items.map((item, position) => position === index ? { ...item, originalRequested: true } : item) });
    try {
      const access = await loadPreviewOriginal(current.id);
      const updated = [...this.data.items];
      if (updated[index]?.id !== current.id) return;
      updated[index] = { ...updated[index], originalUrl: access.url, originalExpiresAt: access.expiresAt || "", url: access.url, error: "" };
      this.setData({ items: updated });
    } catch {
      const updated = [...this.data.items];
      if (updated[index]?.id !== current.id) return;
      updated[index] = { ...updated[index], originalUrl: "", originalExpiresAt: "", url: updated[index].displayUrl, error: "原图加载失败，请重试" };
      this.setData({ items: updated });
    } finally {
      this.pendingOriginals?.delete(current.id);
    }
  },

  retryCurrent(this: PreviewPage) {
    const index = this.data.currentIndex;
    void this.hydrate(index, true, Boolean(this.data.items[index]?.originalRequested));
  },

  viewOriginal(this: PreviewPage) {
    void this.hydrate(this.data.currentIndex, false, true);
  },

  async zoomOriginal(this: PreviewPage) {
    const index = this.data.currentIndex;
    if (isExpiring(this.data.items[index]?.originalExpiresAt)) await this.hydrate(index, false, true);
    const url = this.data.items[index]?.originalUrl;
    if (url && !isExpiring(this.data.items[index]?.originalExpiresAt)) wx.previewImage({ current: url, urls: [url] });
  },

  onImageError(this: PreviewPage, event: { currentTarget: { dataset: { index: number } } }) {
    const index = Number(event.currentTarget.dataset.index);
    const updated = [...this.data.items];
    if (!updated[index]) return;
    updated[index] = { ...updated[index], url: updated[index].displayUrl === updated[index].url ? "" : updated[index].displayUrl, error: "图片加载失败，请重试" };
    this.setData({ items: updated });
  },
});

function isExpiring(value: string | undefined): boolean {
  if (!value) return false;
  const expires = Date.parse(value);
  return Number.isFinite(expires) && expires <= Date.now() + 30_000;
}
