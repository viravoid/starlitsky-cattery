import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const miniapp = fileURLToPath(new URL("../apps/miniapp/", import.meta.url));
const calls = [];
const image = load("utils/miniapp-image.ts", {});
const preview = load("utils/miniapp-preview.ts", {}, { wx: { previewImage: (input) => calls.push(input) } });
const sourceUrl = "https://cos.example/original.jpg?signature=source";
const thumbnailUrl = "https://cos.example/thumb.jpg?signature=thumbnail";
const media = { id: "photo-1", kind: "image", usage: "cover", sortOrder: 0, sourceUrl, thumbnailUrl, width: 4000, height: 3000 };

assert.equal(image.displayImageUrl(media), thumbnailUrl);
assert.equal(image.displayImageUrl({ ...media, thumbnailUrl: null }), "");
assert.equal(image.displayImageUrl({ ...media, thumbnailUrl: `${sourceUrl}&different=1` }), "");
preview.previewOriginalImage(sourceUrl);
assert.deepEqual(JSON.parse(JSON.stringify(calls)), [{ current: sourceUrl, urls: [sourceUrl] }]);

const cat = load("utils/cat-presentation.ts", { "./miniapp-image": image });
const catData = { id: "cat-1", mediaAssets: [media], entryCoverSelections: {}, coverPresentations: {} };
assert.equal(cat.resolveCatFrame(catData, "listCard").url, thumbnailUrl);
assert.equal(cat.resolveCatDetailFrames(catData)[0].url, thumbnailUrl);
assert.equal(cat.resolveCatDetailFrames({ ...catData, mediaAssets: [{ ...media, thumbnailUrl: null }] })[0].url, "");

const fixed = load("utils/fixed-page-media.ts", { "./miniapp-image": image });
assert.equal(fixed.getFixedPageMediaUrl(media), thumbnailUrl);
assert.equal(fixed.getFixedPageMediaUrl({ ...media, thumbnailUrl: null }), "");
assert.equal(fixed.getFixedPageMediaUrl({ ...media, kind: "document" }), sourceUrl);

const previewPages = ["home", "cat-detail", "fixed-page", "environment-detail", "community", "community-linked", "community-detail", "my-posts", "my-cat-detail"];
for (const page of previewPages) {
  const source = readFileSync(join(miniapp, "pages", page, "index.ts"), "utf8");
  // The contract image is a document action and already opens only after a tap.
  assert.doesNotMatch(source.replace(/wx\.previewImage\(\{ urls: \[this\.data\.aftercareContractUrl\][^\n]+/g, ""), /wx\.previewImage\(/, `${page} must use single-image preview helper`);
  assert.match(source, /previewOriginalImage\(/, `${page} must preview the clicked original`);
}
console.log("Miniapp thumbnail loading verification passed.");

function load(relativePath, dependencies, globals = {}) {
  const source = readFileSync(join(miniapp, relativePath), "utf8");
  const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const module = { exports: {} };
  const sandbox = { module, exports: module.exports, require: (name) => {
    assert.ok(name in dependencies, `unexpected import: ${name}`);
    return dependencies[name];
  }, ...globals };
  vm.runInNewContext(compiled, sandbox, { filename: relativePath });
  return module.exports;
}
