export interface ImageUrls {
  sourceUrl?: string | null;
  thumbnailUrl?: string | null;
}

// A thumbnail field pointing at the same remote original saves no download.
export function displayImageUrl(media: ImageUrls | null | undefined): string {
  const thumbnail = media?.thumbnailUrl?.trim() || "";
  const source = media?.sourceUrl?.trim() || "";
  if (!thumbnail || sameImageObject(thumbnail, source)) return "";
  return thumbnail;
}

export function originalImageUrl(media: ImageUrls | null | undefined): string {
  return media?.sourceUrl?.trim() || "";
}

function sameImageObject(left: string, right: string): boolean {
  if (!right) return false;
  if (!/^https?:\/\//i.test(left)) return false;
  return left.split(/[?#]/, 1)[0] === right.split(/[?#]/, 1)[0];
}
