interface ImageUrls {
  sourceUrl?: string | null;
  thumbnailUrl?: string | null;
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

export function previewOriginalImage(url: string): void {
  if (url) wx.previewImage({ current: url, urls: [url] });
}

function sameImageObject(left: string, right: string): boolean {
  if (!right) return false;
  return left.split(/[?#]/, 1)[0] === right.split(/[?#]/, 1)[0];
}
