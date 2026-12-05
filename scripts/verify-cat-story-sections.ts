import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import ts from "typescript";
import {
  BREEDING_TRAIT_SECTION_ID,
  readCatStorySections,
} from "../packages/shared/src/cat-story-sections.ts";
import { readCatStorySections as readMiniappSections } from "../apps/miniapp/utils/cat-story-sections.ts";

const legacy = { detail: "详情", personality: "温柔", diet: "吃粮", story: ["故事一", "故事二"] };
const converted = readCatStorySections(legacy, "温柔");
assert.equal(converted.length, 5);
assert.deepEqual(
  converted.map((item) => item.content),
  ["详情", "温柔", "吃粮", "故事一", "故事二"],
);
assert.equal(readCatStorySections(legacy, "另一份性格").length, 6);
assert.equal(readCatStorySections({}, "性格", "另一份特质").length, 2);
assert.deepEqual(
  readMiniappSections(legacy, "另一份性格"),
  readCatStorySections(legacy, "另一份性格"),
);
for (const count of [1, 3, 6]) {
  const sections = Array.from({ length: count }, (_, index) => ({
    id: `s${index}`,
    title: `标题${index}`,
    content: `内容${index}`,
    sortOrder: count - index,
  }));
  const reopened = readCatStorySections(
    JSON.parse(JSON.stringify({ ...legacy, sections })),
    "旧性格",
  );
  assert.equal(reopened.length, count);
  assert.equal(reopened[0].id, `s${count - 1}`);
  assert.equal(reopened[0].title, `标题${count - 1}`);
}
assert.deepEqual(readCatStorySections({ ...legacy, sections: [] }, "旧性格"), []);
assert.equal(
  readCatStorySections(
    { ...legacy, sections: [{ id: "empty", title: "空", content: "", sortOrder: 0 }] },
    null,
  ).length,
  1,
);
const traitSection = {
  id: BREEDING_TRAIT_SECTION_ID,
  title: "可编辑标题",
  content: "温柔亲人",
  sortOrder: 1,
};
const customSection = { id: "custom", title: "血线", content: "独立内容", sortOrder: 0 };
const savedStud = { unknownKey: { keep: true }, sections: [traitSection, customSection] };
assert.deepEqual(
  readMiniappSections(savedStud, null, traitSection.content).map((section) => section.id),
  ["custom", BREEDING_TRAIT_SECTION_ID],
  "saved trait and custom sections should render once in saved order",
);
assert.equal(readCatStorySections(savedStud, null, "过期特质")[1].content, traitSection.content);
assert.equal(readCatStorySections(savedStud, null, "过期特质")[1].title, "可编辑标题");
assert.deepEqual(savedStud.unknownKey, { keep: true });

const oldStud = {
  sections: [{ id: "other", title: "其他介绍", content: "独立内容", sortOrder: 0 }],
};
const imported = readCatStorySections(oldStud, null, "老特质");
assert.deepEqual(
  imported.map((section) => section.id),
  ["other", BREEDING_TRAIT_SECTION_ID],
);
assert.deepEqual(readMiniappSections(oldStud, null, "老特质"), imported);
assert.deepEqual(readCatStorySections({ sections: [] }, null, "老特质"), [
  { id: BREEDING_TRAIT_SECTION_ID, title: "特质介绍", content: "老特质", sortOrder: 0 },
]);
assert.equal(
  readCatStorySections({ sections: [{ ...customSection, content: "老特质" }] }, null, "老特质")
    .length,
  1,
);
assert.equal(
  readCatStorySections({ sections: [{ ...customSection, content: "老特质" }] }, null, "老特质")[0]
    .id,
  BREEDING_TRAIT_SECTION_ID,
  "matching content should be attached to the stable ID without duplicating it",
);
const edited = [
  { ...traitSection, title: "新标题", content: "最新特质", sortOrder: 0 },
  customSection,
];
assert.equal(readMiniappSections({ sections: edited }, null, "温柔亲人")[0].content, "最新特质");
assert.equal(readCatStorySections({ sections: [customSection] }, null, null).length, 1);
assert.deepEqual(readCatStorySections({ sections: [] }, null, null), []);
assert.deepEqual(readMiniappSections({ sections: [] }, null, null), []);
assert.deepEqual(readCatStorySections({ sections: [customSection] }, null), [customSection]);

const detailSource = readFileSync(
  new URL("../apps/miniapp/pages/cat-detail/index.ts", import.meta.url),
  "utf8",
).replace(/^import[^\n]*\n/gm, "");
const detailCode = ts.transpileModule(detailSource + "\nmodule.exports = { toDetailView };", {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const sandbox = {
  module: { exports: {} as { toDetailView?: (cat: unknown) => any } },
  Page: () => {},
  readCatStorySections: readMiniappSections,
  resolveCatDetailFrames: () => [],
};
vm.runInNewContext(detailCode, sandbox);
const toDetailView = sandbox.module.exports.toDetailView!;
const commonCat = {
  id: "test-cat",
  name: "测试猫",
  mediaAssets: [],
  birthday: null,
  color: null,
  gender: null,
  personality: null,
  lifecycleStatus: "growing",
  storyJson: { sections: [{ ...traitSection }] },
  breedingProfile: {
    category: "king",
    reproductiveState: "active",
    source: null,
    statusLabel: null,
    trait: "温柔亲人",
  },
  kittenProfile: null,
};
const createdView = toDetailView(commonCat);
assert.equal(createdView.noteSections[0].content, "温柔亲人");
assert.equal(
  createdView.noteParagraphs.length,
  0,
  "saved sections must not repeat in paragraph fallback",
);
const editedView = toDetailView({
  ...commonCat,
  storyJson: { sections: [{ ...traitSection, content: "最新特质" }] },
  breedingProfile: { ...commonCat.breedingProfile, trait: "最新特质" },
});
assert.equal(editedView.noteSections[0].content, "最新特质");
assert.equal(
  toDetailView({
    ...commonCat,
    storyJson: { sections: [] },
    breedingProfile: { ...commonCat.breedingProfile, trait: null },
  }).noteParagraphs[0].text,
  "主理人介绍待补充。",
);
assert.equal(
  toDetailView({ ...commonCat, breedingProfile: null, storyJson: { sections: [customSection] } })
    .noteSections[0].content,
  "独立内容",
);
assert.equal(
  toDetailView({
    ...commonCat,
    breedingProfile: null,
    kittenProfile: {
      saleStatus: "available",
      structureRatingJson: null,
      litter: null,
      priceText: null,
    },
    storyJson: { sections: [customSection] },
  }).noteSections[0].content,
  "独立内容",
);
console.info("cat story sections compatibility verification passed");
