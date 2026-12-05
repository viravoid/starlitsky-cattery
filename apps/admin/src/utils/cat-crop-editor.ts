export interface CropRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export function cropZoom(rect: CropRect): number {
  return 1 / Math.sqrt(rect.width * rect.height);
}

/** The saved rectangle may be wider than the frame. Resolve the actually visible area before interaction. */
export function visibleCropRect(
  rect: CropRect,
  naturalWidth: number,
  naturalHeight: number,
  aspectRatio: number,
): CropRect {
  const scale = Math.max(
    1 / (rect.width * naturalWidth),
    1 / aspectRatio / (rect.height * naturalHeight),
  );
  const width = 1 / (scale * naturalWidth);
  const height = 1 / (scale * naturalHeight * aspectRatio);
  return { x: clamp(rect.x, 0, 1 - width), y: clamp(rect.y, 0, 1 - height), width, height };
}

export function coverCropRect(
  naturalWidth: number,
  naturalHeight: number,
  aspectRatio: number,
): CropRect {
  const rect = visibleCropRect(
    { x: 0, y: 0, width: 1, height: 1 },
    naturalWidth,
    naturalHeight,
    aspectRatio,
  );
  return { ...rect, x: (1 - rect.width) / 2, y: (1 - rect.height) / 2 };
}

export function zoomCropRect(rect: CropRect, zoom: number): CropRect {
  if (!Number.isFinite(zoom) || zoom < 1) return rect;
  const factor = cropZoom(rect) / zoom;
  const width = Math.min(1, rect.width * factor);
  const height = Math.min(1, rect.height * factor);
  return {
    width,
    height,
    x: clamp(rect.x + (rect.width - width) / 2, 0, 1 - width),
    y: clamp(rect.y + (rect.height - height) / 2, 0, 1 - height),
  };
}

/** Pointer distance is measured in CSS pixels of the final frame. */
export function moveCropRect(
  rect: CropRect,
  deltaX: number,
  deltaY: number,
  frameWidth: number,
  frameHeight: number,
  naturalWidth: number,
  naturalHeight: number,
): CropRect {
  if (!(frameWidth > 0 && frameHeight > 0 && naturalWidth > 0 && naturalHeight > 0)) return rect;
  const aspectRatio = frameWidth / frameHeight;
  const scale = Math.max(
    1 / (rect.width * naturalWidth),
    1 / aspectRatio / (rect.height * naturalHeight),
  );
  const imageWidth = naturalWidth * scale * frameWidth;
  const imageHeight = naturalHeight * scale * frameWidth;
  return {
    ...rect,
    x: clamp(rect.x - deltaX / imageWidth, 0, 1 - rect.width),
    y: clamp(rect.y - deltaY / imageHeight, 0, 1 - rect.height),
  };
}

export type CropEdge = "left" | "right" | "top" | "bottom";

/** Resize the visible crop while keeping its frame ratio and the opposite edge fixed. */
export function resizeCropRect(
  rect: CropRect,
  edge: CropEdge,
  deltaX: number,
  deltaY: number,
): CropRect {
  const horizontal = edge === "left" || edge === "right";
  const desired = horizontal
    ? (rect.width + (edge === "left" ? -deltaX : deltaX)) / rect.width
    : (rect.height + (edge === "top" ? -deltaY : deltaY)) / rect.height;
  const centerX = rect.x + rect.width / 2;
  const centerY = rect.y + rect.height / 2;
  const maxWidth = horizontal
    ? edge === "left"
      ? rect.x + rect.width
      : 1 - rect.x
    : 2 * Math.min(centerX, 1 - centerX);
  const maxHeight = horizontal
    ? 2 * Math.min(centerY, 1 - centerY)
    : edge === "top"
      ? rect.y + rect.height
      : 1 - rect.y;
  const factor = clamp(
    desired,
    Math.min(1, 0.02 / Math.min(rect.width, rect.height)),
    Math.min(maxWidth / rect.width, maxHeight / rect.height),
  );
  const width = rect.width * factor;
  const height = rect.height * factor;
  return {
    x:
      edge === "left"
        ? rect.x + rect.width - width
        : edge === "right"
          ? rect.x
          : centerX - width / 2,
    y:
      edge === "top"
        ? rect.y + rect.height - height
        : edge === "bottom"
          ? rect.y
          : centerY - height / 2,
    width,
    height,
  };
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}
