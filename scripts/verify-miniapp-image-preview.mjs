#!/usr/bin/env node

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import ts from "typescript";

const root = fileURLToPath(new URL("..", import.meta.url));
const path = join(root, "apps/miniapp/pages/image-preview/index.ts");
const source = readFileSync(path, "utf8");
const compiled = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const originals = [];
const displays = [];
const nativePreviews = [];
let definition;
vm.runInNewContext(compiled, {
  exports: {},
  require(name) {
    assert.equal(name, "../../utils/miniapp-preview");
    return {
      takePreviewSession: () => ({
        initialIndex: 1,
        items: [{ id: "a" }, { id: "b" }, { id: "c" }],
      }),
      loadPreviewDisplay: async (ids) => {
        displays.push(...ids);
        return ids.map((id) => ({ mediaId: id, status: "ready", url: `display:${id}` }));
      },
      loadPreviewOriginal: async (id) => {
        originals.push(id);
        return { url: `original:${id}` };
      },
    };
  },
  Page(value) { definition = value; },
  wx: { previewImage: (options) => nativePreviews.push(options) },
}, { filename: path });

const page = {
  ...definition,
  data: { ...definition.data },
  setData(update) { Object.assign(this.data, update); },
};
page.onLoad({ token: "test" });
await settle();
assert.deepEqual(originals, ["b"], "opening a tapped image requests only its original");
assert.equal(page.data.items[1].url, "original:b");
page.onChange({ detail: { current: 2 } });
await settle();
assert.deepEqual(originals, ["b"], "swiping must not request another original");
assert.equal(page.data.items[2].url, "display:c");
page.viewOriginal();
await settle();
assert.deepEqual(originals, ["b", "c"], "explicit view-original action requests the current original");
assert.equal(page.data.items[2].url, "original:c");
page.zoomOriginal();
assert.deepEqual(nativePreviews.map((item) => Array.from(item.urls)), [["original:c"]], "native zoom receives only the selected original");
assert.ok(displays.includes("a") && displays.includes("c"), "neighbor display images remain available for swiping");
console.log("Miniapp image preview request timing passed");

async function settle() {
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
}
