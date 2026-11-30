export function previewOriginalImage(url: string): void {
  if (url) wx.previewImage({ current: url, urls: [url] });
}
