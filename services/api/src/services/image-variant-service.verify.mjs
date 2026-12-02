import assert from "node:assert/strict";
import sharp from "sharp";
import {
  inspectImage,
  renderImageVariant,
  sha256,
  withImageInspectionSlot,
} from "./image-variant-service.mjs";

const opaque = await sharp({
  create: { width: 1200, height: 800, channels: 3, background: "#875533" },
})
  .jpeg()
  .toBuffer();
const opaqueInfo = await inspectImage(opaque, "image/jpeg", sha256(opaque));
const card = await renderImageVariant(opaque, opaqueInfo, "card-v1");
const display = await renderImageVariant(opaque, opaqueInfo, "display-v1");
assert.equal(Math.max(card.width, card.height), 560);
assert.equal(Math.max(display.width, display.height), 1200, "small originals must not be enlarged");
assert.equal(card.mime, "image/jpeg");
assert.equal(card.checksum, sha256(card.body));
assert.equal((await inspectImage(card.body, card.mime)).width, card.width);

const transparent = await sharp({
  create: { width: 100, height: 50, channels: 4, background: { r: 10, g: 20, b: 30, alpha: 0.5 } },
})
  .png()
  .toBuffer();
const transparentInfo = await inspectImage(transparent, "image/png");
const transparentCard = await renderImageVariant(transparent, transparentInfo, "card-v1");
assert.equal(transparentCard.mime, "image/png", "transparent input must preserve alpha");
assert.equal((await sharp(transparentCard.body).metadata()).hasAlpha, true);

const animated = Buffer.from(
  "R0lGODlhAgACAIEAAP8AAAAAAAAAAAAAACH/C05FVFNDQVBFMi4wAwEAAAAh+QQACgAAACwAAAAAAgACAAAIBgABCAQQEAAh+QQBDwABACwAAAAAAgACAIEA/wAAAAAAAAAAAAAIBgABCAQQEAA7",
  "base64",
);
const animatedInfo = await inspectImage(animated, "image/gif");
assert.equal(animatedInfo.frames, 2);
const animatedCard = await renderImageVariant(animated, animatedInfo, "card-v1");
assert.equal(animatedCard.mime, "image/gif");
assert.equal(
  (await sharp(animatedCard.body, { animated: true }).metadata()).pages,
  2,
  "GIF frames must survive resize",
);

const oriented = await sharp({
  create: { width: 10, height: 20, channels: 3, background: "#ff0000" },
})
  .jpeg()
  .withMetadata({ orientation: 6 })
  .toBuffer();
const orientedInfo = await inspectImage(oriented, "image/jpeg");
assert.deepEqual([orientedInfo.width, orientedInfo.height], [20, 10]);
const orientedCard = await renderImageVariant(oriented, orientedInfo, "card-v1");
assert.deepEqual(
  [orientedCard.width, orientedCard.height],
  [20, 10],
  "EXIF orientation must be applied to output pixels",
);
assert.equal(
  (await sharp(orientedCard.body).metadata()).orientation,
  undefined,
  "output must drop source EXIF",
);

await assert.rejects(
  () => inspectImage(opaque, "image/png"),
  (error) => error?.statusCode === 400,
);
await assert.rejects(
  () => inspectImage(opaque, "image/jpeg", "0".repeat(64)),
  (error) => error?.statusCode === 400,
);
await assert.rejects(
  () => inspectImage(Buffer.from("not an image"), "image/heic"),
  (error) => error?.statusCode === 400,
);
await assert.rejects(
  () =>
    inspectImage(
      Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9l8WQAAAAASUVORK5CYII=",
        "base64",
      ),
      "image/png",
    ),
  (error) => error?.statusCode === 400,
  "corrupt pixel data must fail before activation",
);

let active = 0;
let maximum = 0;
let release;
const gate = new Promise((resolve) => {
  release = resolve;
});
const jobs = Array.from({ length: 10 }, () =>
  withImageInspectionSlot(async () => {
    active += 1;
    maximum = Math.max(maximum, active);
    await gate;
    active -= 1;
  }),
);
await assert.rejects(
  () => withImageInspectionSlot(async () => {}),
  (error) => error?.statusCode === 429,
);
release();
await Promise.all(jobs);
assert.equal(maximum, 2, "source inspection concurrency must be bounded");

console.info("Image variant format and queue verification passed");
