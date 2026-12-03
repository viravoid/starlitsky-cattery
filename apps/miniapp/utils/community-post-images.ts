import type { CommunityPostMediaAssetData } from "@starlitsky/shared";
import {
  completeCommunityPostImageUpload,
  requestCommunityPostImageUpload,
} from "./public-content/index";
import { getPostImageUploadAdapter } from "./community-post-images-adapter";
import { displayImageUrl } from "./miniapp-image";

export interface SelectedPostImage {
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  tempFilePath: string;
}

export interface ExistingPostImage {
  id: string;
  removed: boolean;
  url: string;
}

export function toExistingPostImage(media: CommunityPostMediaAssetData): ExistingPostImage | null {
  return { id: media.id, removed: false, url: displayImageUrl(media) };
}

export function inferPostImageMimeType(path: string) {
  const lower = path.toLowerCase();
  if (lower.endsWith(".png")) return "image/png";
  if (lower.endsWith(".webp")) return "image/webp";
  if (lower.endsWith(".gif")) return "image/gif";
  if (lower.endsWith(".heic")) return "image/heic";
  if (lower.endsWith(".heif")) return "image/heif";
  return "image/jpeg";
}

export function isUnsupportedPostImage(image: SelectedPostImage): boolean {
  return /\.(heic|heif)$/i.test(image.fileName) || ["image/heic", "image/heif"].includes(image.mimeType.toLowerCase());
}

export async function uploadPostImage(
  postId: string,
  image: SelectedPostImage,
  sortOrder: number,
) {
  if (isUnsupportedPostImage(image)) throw new Error("暂不支持 HEIC/HEIF，请使用 JPEG 或 PNG 图片");
  const adapter = getPostImageUploadAdapter();
  if (adapter?.uploadPostImage) return adapter.uploadPostImage(postId, image, sortOrder);

  const upload = await requestCommunityPostImageUpload(postId, {
    fileName: image.fileName,
    mimeType: image.mimeType,
    sizeBytes: image.sizeBytes,
    usage: "gallery",
    sortOrder,
  });
  const data = await readFile(image.tempFilePath);
  await putUpload(upload.upload.url, upload.upload.headers, data);
  await completeCommunityPostImageUpload(postId, upload.media.id, { sizeBytes: image.sizeBytes });
}

function readFile(filePath: string) {
  return new Promise<ArrayBuffer>((resolve, reject) => {
    wx.getFileSystemManager().readFile({
      filePath,
      success(response) {
        resolve(response.data);
      },
      fail(error) {
        reject(new Error(error.errMsg || "读取图片失败"));
      },
    });
  });
}

function putUpload(url: string, headers: Record<string, string>, data: ArrayBuffer) {
  return new Promise<void>((resolve, reject) => {
    wx.request({
      url,
      method: "PUT",
      data,
      header: headers,
      success(response) {
        if (response.statusCode >= 200 && response.statusCode < 300) {
          resolve();
          return;
        }
        reject(new Error("图片上传失败"));
      },
      fail(error) {
        reject(new Error(error.errMsg || "图片上传失败"));
      },
    });
  });
}
