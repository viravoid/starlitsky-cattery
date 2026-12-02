import { getVariantMediaAccess } from "./public-content/index";

interface ImageUrls {
  sourceUrl?: string | null;
  thumbnailUrl?: string | null;
}

export async function hydrateDisplayImages<T extends ImageUrls & { id: string }>(items: T[], ids: string[], force = false): Promise<T[]> {
  const selected = [...new Set(ids)].filter((id) => id && (force || !displayImageUrl(items.find((item) => item.id === id)))).slice(0, 3);
  if (!selected.length) return items;
  const access = await getVariantMediaAccess(selected, "display-v1");
  const byId = new Map(access.map((row) => [row.mediaId, row]));
  return items.map((item) => {
    const row = byId.get(item.id);
    return row ? { ...item, thumbnailUrl: row.status === "ready" ? row.url : null } : item;
  });
}

// A thumbnail field pointing at the original object does not save a download.
export function displayImageUrl(media: ImageUrls | null | undefined): string {
  const thumbnail = media?.thumbnailUrl?.trim() || "";
  const source = media?.sourceUrl?.trim() || "";
  if (!thumbnail || sameImageObject(thumbnail, source)) return "";
  return thumbnail;
}

export function originalImageUrl(media: ImageUrls | null | undefined): string {
  return media?.sourceUrl?.trim() || "";
}

export function clearFailedListImage<T extends { images: Array<{ url: string }> }>(posts: T[], postIndex: number, imageIndex: number): T[] {
  if (!posts[postIndex]?.images[imageIndex]) return posts;
  return posts.map((post, index) => index === postIndex
    ? { ...post, images: post.images.map((image, offset) => offset === imageIndex ? { ...image, url: "" } : image) }
    : post);
}

function sameImageObject(left: string, right: string): boolean {
  if (!right) return false;
  if (!/^https?:\/\//i.test(left)) return false;
  return left.split(/[?#]/, 1)[0] === right.split(/[?#]/, 1)[0];
}
