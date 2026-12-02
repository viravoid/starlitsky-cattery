import { getOriginalMediaAccess, getVariantMediaAccess } from "./public-content/index";

export interface PreviewMedia {
  id: string;
  displayUrl?: string;
  label?: string;
}

interface PreviewSession {
  items: PreviewMedia[];
  initialIndex: number;
}

const sessions = new Map<string, PreviewSession>();
let nextSession = 0;

export function openMediaPreview(items: PreviewMedia[], initialIndex: number): void {
  const valid = items.filter((item) => item.id);
  if (!valid.length) return;
  const token = `${Date.now()}-${++nextSession}`;
  sessions.clear();
  sessions.set(token, { items: valid, initialIndex: Math.min(Math.max(initialIndex, 0), valid.length - 1) });
  wx.navigateTo({ url: `/pages/image-preview/index?token=${encodeURIComponent(token)}` });
}

export function takePreviewSession(token: string): PreviewSession | null {
  const session = sessions.get(token) ?? null;
  sessions.delete(token);
  return session;
}

export async function loadPreviewDisplay(mediaIds: string[]) {
  return getVariantMediaAccess(mediaIds, "display-v1");
}

export async function loadPreviewOriginal(mediaId: string) {
  return getOriginalMediaAccess(mediaId);
}
