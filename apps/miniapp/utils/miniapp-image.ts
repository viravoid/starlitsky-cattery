import { getVariantMediaAccess } from "./public-content/index";
import { displayImageUrl, type ImageUrls } from "./image-url";

export { displayImageUrl, originalImageUrl } from "./image-url";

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

export function clearFailedListImage<T extends { images: Array<{ url: string }> }>(posts: T[], postIndex: number, imageIndex: number): T[] {
  if (!posts[postIndex]?.images[imageIndex]) return posts;
  return posts.map((post, index) => index === postIndex
    ? { ...post, images: post.images.map((image, offset) => offset === imageIndex ? { ...image, url: "" } : image) }
    : post);
}
