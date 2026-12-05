import assert from "node:assert/strict";
import { readCatStorySections } from "../packages/shared/src/cat-story-sections.ts";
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
console.info("cat story sections compatibility verification passed");
