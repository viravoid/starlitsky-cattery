import assert from "node:assert/strict";
import {
  coverCropRect,
  moveCropRect,
  resizeCropRect,
  visibleCropRect,
  zoomCropRect,
} from "./cat-crop-editor.ts";

const cover = coverCropRect(1200, 800, 4 / 5);
assert.deepEqual(cover, { x: 0.23333333333333334, y: 0, width: 0.5333333333333333, height: 1 });
const moved = moveCropRect(cover, 60, 0, 240, 300, 1200, 800);
assert.ok(moved.x < cover.x);
assert.equal(moved.y, cover.y);
const zoomed = zoomCropRect(cover, 2);
assert.ok(zoomed.width < cover.width && zoomed.height < cover.height);
assert.ok(Math.abs(zoomed.width / zoomed.height - cover.width / cover.height) < 1e-12);
assert.deepEqual(visibleCropRect({ x: 0, y: 0, width: 1, height: 1 }, 1200, 800, 4 / 5), {
  x: 0,
  y: 0,
  width: cover.width,
  height: cover.height,
});
const reopened = JSON.parse(JSON.stringify(zoomed));
assert.deepEqual(
  visibleCropRect(reopened, 1200, 800, 4 / 5),
  visibleCropRect(zoomed, 1200, 800, 4 / 5),
);
assert.ok(moveCropRect(cover, 30, 0, 120, 150, 1200, 800).x < cover.x);
const resized = resizeCropRect(cover, "left", 0.1, 0);
assert.ok(resized.width < cover.width);
assert.ok(Math.abs(resized.x + resized.width - cover.x - cover.width) < 1e-12);
assert.ok(Math.abs(resized.width / resized.height - cover.width / cover.height) < 1e-12);
assert.ok(
  resizeCropRect(cover, "right", 10, 0).x + resizeCropRect(cover, "right", 10, 0).width <= 1,
);
console.info("cat crop interaction verification passed");
