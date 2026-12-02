#!/usr/bin/env node

import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, extname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import ts from "typescript";
import { WEB_DEMO_PUBLIC_CONTENT_MANIFEST } from "../services/api/src/content/web-demo-content-transformer.mjs";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const miniappRoot = join(repoRoot, "apps/miniapp");
const projectConfigPath = join(miniappRoot, "project.config.json");
const appJsonPath = join(miniappRoot, "app.json");
const envPath = join(miniappRoot, "config/env.ts");

const failures = [];
const runtimeImports = [];
const typeOnlyImports = [];

verifyProjectConfig();
verifyProductionEnvGuards();
verifyPageRegistrations();
verifyMobileParityTabBar();
verifyVisualQaFixtures();
verifyVisualQaMutationGuards();
verifyFixedPageNormalization();
verifyCatPhotoRenderingInvariants();
verifyCatStructureRatingInvariants();
verifyPublicCatUiInvariants();
verifyRuntimeImports();
verifyWxssCompatibility();

if (failures.length > 0) {
  for (const failure of failures) {
    console.error(`- ${failure}`);
  }
  process.exit(1);
}

console.log(
  [
    "Miniapp native runtime verification passed.",
    `Runtime imports checked: ${runtimeImports.length}.`,
    `Type-only imports ignored: ${typeOnlyImports.length}.`,
  ].join(" "),
);

function verifyProjectConfig() {
  const projectConfig = readJson(projectConfigPath);
  if (projectConfig.appid !== "wx6d3a94b9d6eadeaa") {
    failures.push("apps/miniapp/project.config.json must preserve the real WeChat AppID.");
  }
  if (projectConfig.appid === "touristappid") {
    failures.push("apps/miniapp/project.config.json must not use touristappid.");
  }
  if (Object.hasOwn(projectConfig, "useCompilerPlugins")) {
    failures.push(
      'apps/miniapp/project.config.json must not set top-level "useCompilerPlugins"; put it under "setting".',
    );
  }
  const compilerPlugins = projectConfig.setting?.useCompilerPlugins;
  if (!Array.isArray(compilerPlugins)) {
    failures.push(
      'apps/miniapp/project.config.json must set "setting.useCompilerPlugins" to an array.',
    );
  } else if (
    compilerPlugins.length !== 1 ||
    compilerPlugins[0] !== "typescript"
  ) {
    failures.push(
      'apps/miniapp/project.config.json must set "setting.useCompilerPlugins": ["typescript"].',
    );
  }
  if (Object.hasOwn(projectConfig, "compilerPlugins")) {
    failures.push("apps/miniapp/project.config.json must not use unsupported compilerPlugins.");
  }
}

function verifyProductionEnvGuards() {
  const envText = readFileSync(envPath, "utf8");
  const miniappFiles = listTextFiles(miniappRoot);
  const miniappText = miniappFiles.map((path) => readFileSync(path, "utf8")).join("\n");
  const otherMiniappText = miniappFiles
    .filter((path) => path !== envPath)
    .map((path) => readFileSync(path, "utf8"))
    .join("\n");

  if (/\btouristappid\b/.test(miniappText)) {
    failures.push("apps/miniapp must not contain touristappid.");
  }
  const productionBaseUrlMatch = envText.match(
    /MINIAPP_PRODUCTION_API_BASE_URL\s*=\s*"([^"]+)"/,
  );
  if (!productionBaseUrlMatch || productionBaseUrlMatch[1].trim() === "") {
    failures.push("MINIAPP_PRODUCTION_API_BASE_URL must be a non-blank literal.");
  }
  for (const envVersion of ["release"]) {
    const match = envText.match(new RegExp(`${envVersion}:\\s*([^,\\n]+)`));
    if (!match || match[1].trim() === '""') {
      failures.push(`Miniapp ${envVersion} API base URL must not be blank.`);
    }
  }
  const developMatch = envText.match(/develop:\s*([^,\n]+)/);
  if (!developMatch || developMatch[1].trim() !== "MINIAPP_DEVELOP_API_BASE_URL") {
    failures.push("Miniapp develop API base URL must use the isolated local API.");
  }
  if (/http:\/\/(?:127\.0\.0\.1|localhost)/.test(otherMiniappText)) {
    failures.push("Only the develop API configuration may contain a loopback URL.");
  }
  if (/MINIAPP_LOCAL_API_BASE_URL_STORAGE_KEY|getExplicitLocalApiBaseUrl|localApiBaseUrl/i.test(envText)) {
    failures.push("Miniapp API base URL must not be overridable from local storage.");
  }
}

function verifyPageRegistrations() {
  const appJson = readJson(appJsonPath);
  if (!Array.isArray(appJson.pages) || appJson.pages.length === 0) {
    failures.push("apps/miniapp/app.json must list at least one page.");
    return;
  }

  for (const page of appJson.pages) {
    const pageTsPath = join(miniappRoot, `${page}.ts`);
    const pageJsonPath = join(miniappRoot, `${page}.json`);
    if (!existsSync(pageTsPath)) {
      failures.push(`app.json page "${page}" is missing ${page}.ts.`);
      continue;
    }
    if (!existsSync(pageJsonPath)) {
      failures.push(`app.json page "${page}" is missing ${page}.json.`);
    }
    const text = readFileSync(pageTsPath, "utf8");
    if (!/\bPage\s*\(/.test(text)) {
      failures.push(`app.json page "${page}" must register with Page(...).`);
    }
  }
}

function verifyMobileParityTabBar() {
  const appJson = readJson(appJsonPath);
  const expectedTabs = [
    ["pages/home/index", "首页", "assets/tabbar/home.png", "assets/tabbar/home-active.png"],
    ["pages/cats/index", "我们的猫", "assets/tabbar/cats.png", "assets/tabbar/cats-active.png"],
    [
      "pages/community/index",
      "猫友圈",
      "assets/tabbar/community.png",
      "assets/tabbar/community-active.png",
    ],
  ];
  const tabs = appJson.tabBar?.list;
  if (!Array.isArray(tabs) || tabs.length !== expectedTabs.length) {
    failures.push("apps/miniapp/app.json tabBar must match the 3-item React PhoneFrame navigation.");
    return;
  }

  for (const [index, [pagePath, text, iconPath, selectedIconPath]] of expectedTabs.entries()) {
    const tab = tabs[index];
    if (
      tab?.pagePath !== pagePath ||
      tab?.text !== text ||
      tab?.iconPath !== iconPath ||
      tab?.selectedIconPath !== selectedIconPath
    ) {
      failures.push(
        `apps/miniapp/app.json tabBar item ${index + 1} must be ${pagePath} / ${text} with local icon assets.`,
      );
    }
    for (const asset of [iconPath, selectedIconPath]) {
      if (!existsSync(join(miniappRoot, asset))) {
        failures.push(`Missing miniapp tabBar icon asset: apps/miniapp/${asset}.`);
      }
    }
  }

  const homeWxmlPath = join(miniappRoot, "pages/home/index.wxml");
  const homeWxml = readFileSync(homeWxmlPath, "utf8");
  for (const forbidden of ["⌁", "●", "✦", "☾"]) {
    if (homeWxml.includes(forbidden)) {
      failures.push(
        `apps/miniapp/pages/home/index.wxml must use migrated visual assets instead of decorative character "${forbidden}".`,
      );
    }
  }

  const characterIconSubstitutes = ["⌁", "●", "○", "✦", "☾", "＋", "×"];
  for (const wxmlPath of listTextFiles(miniappRoot).filter((path) => path.endsWith(".wxml"))) {
    const source = readFileSync(wxmlPath, "utf8");
    for (const forbidden of characterIconSubstitutes) {
      if (source.includes(forbidden)) {
        failures.push(
          `${relative(repoRoot, wxmlPath)} must use local visual assets instead of character icon substitute "${forbidden}".`,
        );
      }
    }
  }
}

function verifyVisualQaFixtures() {
  const adapterPath = join(miniappRoot, "utils/visual-qa/adapter.ts");
  const modePath = join(miniappRoot, "utils/visual-qa/mode.ts");
  const fixturePath = join(miniappRoot, "utils/visual-qa/fixtures.ts");
  const publicContentPath = join(miniappRoot, "utils/public-content/index.ts");
  const appPath = join(miniappRoot, "app.ts");
  for (const requiredPath of [adapterPath, modePath, fixturePath]) {
    if (!existsSync(requiredPath)) {
      failures.push(`${relative(repoRoot, requiredPath)} is required for explicit Visual QA fixture mode.`);
    }
  }
  if (!existsSync(adapterPath) || !existsSync(modePath) || !existsSync(publicContentPath)) return;

  const adapterText = readFileSync(adapterPath, "utf8");
  const modeText = readFileSync(modePath, "utf8");
  const publicContentText = readFileSync(publicContentPath, "utf8");
  const appText = readFileSync(appPath, "utf8");
  if (!modeText.includes('VISUAL_QA_QUERY_KEY = "visualQa"')) {
    failures.push("Visual QA fixture mode must use the explicit visualQa query key.");
  }
  if (!/query\[VISUAL_QA_QUERY_KEY\]\s*===\s*"1"/.test(modeText)) {
    failures.push("Visual QA fixture mode must require visualQa=1.");
  }
  if (!/isLocalMiniProgramDevelopment\(\)/.test(modeText)) {
    failures.push("Visual QA fixture mode must be disabled outside local Developer Tools.");
  }
  if (!appText.includes("configureVisualQaAdapter(options?.query)")) {
    failures.push("App launch must configure the Visual QA adapter from the explicit launch query.");
  }
  if (!adapterText.includes("setPublicContentAdapter")) {
    failures.push("Visual QA fixtures must enter through the independent public content adapter.");
  }
  if (/VisualQa|visualQa|visual-qa|isVisualQaModeEnabled/.test(publicContentText)) {
    failures.push("Production public content helpers must not contain Visual QA fixture branches.");
  }
  if (/catch\s*\([^)]*\)\s*\{[^}]*VisualQa/s.test(publicContentText)) {
    failures.push("Visual QA fixtures must not be used as an API failure fallback.");
  }
}

function verifyVisualQaMutationGuards() {
  const requestPath = join(miniappRoot, "utils/request/index.ts");
  const publicContentPath = join(miniappRoot, "utils/public-content/index.ts");
  const adapterPath = join(miniappRoot, "utils/visual-qa/adapter.ts");
  const fixturePath = join(miniappRoot, "utils/visual-qa/fixtures.ts");
  const communityPostImagesPath = join(miniappRoot, "utils/community-post-images.ts");
  if (![requestPath, publicContentPath, adapterPath, fixturePath, communityPostImagesPath].every(existsSync)) return;

  const requestText = readFileSync(requestPath, "utf8");
  const publicContentText = readFileSync(publicContentPath, "utf8");
  const adapterText = readFileSync(adapterPath, "utf8");
  const fixtureText = readFileSync(fixturePath, "utf8");
  const communityPostImagesText = readFileSync(communityPostImagesPath, "utf8");

  if (/VisualQa|visualQa|visual-qa|isVisualQaModeEnabled|VISUAL_QA_MUTATION_BLOCKED/.test(requestText)) {
    failures.push("Production request wrapper must not contain Visual QA mutation branches.");
  }
  if (/VisualQa|visualQa|visual-qa|isVisualQaModeEnabled/.test(publicContentText)) {
    failures.push("Production public content helper must not contain Visual QA mutation branches.");
  }

  const guardedMutations = [
    ["createCommunityPost", "createVisualQaCommunityPost"],
    ["updateCommunityPost", "updateVisualQaCommunityPost"],
    ["deleteCommunityPost", "deleteVisualQaCommunityPost"],
    ["toggleCommunityPostLike", "toggleVisualQaCommunityPostLike"],
    ["createCommunityComment", "createVisualQaCommunityComment"],
    ["deleteCommunityComment", "deleteVisualQaCommunityComment"],
    ["requestCommunityPostImageUpload", "requestVisualQaCommunityPostImageUpload"],
    ["completeCommunityPostImageUpload", "completeVisualQaCommunityPostImageUpload"],
    ["deleteCommunityPostImage", "deleteVisualQaCommunityPostImage"],
    ["submitSelectionApplication", "submitVisualQaSelectionApplication"],
  ];
  for (const [publicFunction, fixtureFunction] of guardedMutations) {
    if (!new RegExp(`${publicFunction}:\\s*${fixtureFunction}`).test(adapterText)) {
      failures.push(
        `apps/miniapp/utils/visual-qa/adapter.ts must route ${publicFunction} to ${fixtureFunction}.`,
      );
    }
    if (!new RegExp(`function\\s+${fixtureFunction}\\b`).test(fixtureText)) {
      failures.push(`Missing Visual QA fixture mutation helper: ${fixtureFunction}.`);
    }
  }

  if (!adapterText.includes("setPostImageUploadAdapter")) {
    failures.push("Community post image upload QA behavior must be installed through the Visual QA adapter.");
  }
  if (/VisualQa|visualQa|visual-qa|isVisualQaModeEnabled/.test(communityPostImagesText)) {
    failures.push("Production community post image upload helper must not contain Visual QA branches.");
  }
}

function verifyFixedPageNormalization() {
  const fixedPageContentPath = join(miniappRoot, "utils/fixed-page-content.ts");
  if (!existsSync(fixedPageContentPath)) {
    failures.push("apps/miniapp/utils/fixed-page-content.ts is required.");
    return;
  }

  const fixedPageContentText = readFileSync(fixedPageContentPath, "utf8");
  const environmentPage = WEB_DEMO_PUBLIC_CONTENT_MANIFEST.fixedPages.find(
    (page) => page.slug === "environment",
  );
  if (!environmentPage) {
    failures.push("Web Demo public content manifest must include the environment fixed page.");
    return;
  }

  const normalized = evaluateFixedPageContentModule(fixedPageContentText);
  const view = normalized.normalizeFixedPageView(
    "environment",
    environmentPage.title,
    environmentPage.contentJson,
    [],
  );
  const expectedSections = environmentPage.contentJson.sections;
  if (!Array.isArray(expectedSections)) {
    failures.push("Web Demo environment contentJson.sections must be an array.");
    return;
  }

  if (view.environmentSections.length !== expectedSections.length) {
    failures.push(
      `Environment normalization must preserve all canonical Web Demo sections; expected ${expectedSections.length}, got ${view.environmentSections.length}.`,
    );
  }

  const commonSection = view.environmentSections.find(
    (section) => section.id === "environment-zone-common",
  );
  if (!commonSection) {
    failures.push(
      "Environment normalization must keep environment-zone-common even when it has zero media.",
    );
    return;
  }
  if (commonSection.photoCount !== 0) {
    failures.push("environment-zone-common fixture should verify the zero-media section path.");
  }
  if (!commonSection.summary.includes("公区主要作为人类生活区")) {
    failures.push("environment-zone-common summary text must survive normalization.");
  }
  if (!commonSection.rooms.some((room) => room.title === "客厅活动区")) {
    failures.push("environment-zone-common room titles must survive normalization.");
  }

  const environmentDetailWxml = readFileSync(
    join(miniappRoot, "pages/environment-detail/index.wxml"),
    "utf8",
  );
  if (!environmentDetailWxml.includes('mode="{{imageSlot.imageMode || \'aspectFill\'}}"') ||
      !environmentDetailWxml.includes('style="{{imageSlot.imageStyle}}"')) {
    failures.push("Environment room photos must bind their resolved focal frame.");
  }
  const photoPresentation = evaluateFixedPagePhotoPresentationModule(readFileSync(
    join(miniappRoot, "utils/fixed-page-photo-presentation.ts"),
    "utf8",
  ));
  const focalLeft = photoPresentation.resolveFixedPageFocalFrame(
    { width: 1000, height: 500 }, { width: 4, height: 3 }, { x: 0, y: 50 },
  );
  const focalRight = photoPresentation.resolveFixedPageFocalFrame(
    { width: 1000, height: 500 }, { width: 4, height: 3 }, { x: 100, y: 50 },
  );
  if (focalLeft.mode !== "aspectFit" || !focalLeft.style.includes("left:0%") ||
      !focalRight.style.includes("left:-50%")) {
    failures.push("Environment room focal points must move the actual native image frame.");
  }

  const feedingWxml = readFileSync(join(miniappRoot, "pages/fixed-page/index.wxml"), "utf8");
  if (!feedingWxml.includes('class="feeding-image {{imageSlot.imageStyle ? \'positioned-image\' : \'\'}}"') ||
      !feedingWxml.includes('mode="{{imageSlot.imageMode || \'aspectFill\'}}"')) {
    failures.push("Feeding photos must bind the resolved ratio and focal frame.");
  }

  const breedingPage = WEB_DEMO_PUBLIC_CONTENT_MANIFEST.fixedPages.find(
    (page) => page.slug === "breeding-plan",
  );
  if (!breedingPage) {
    failures.push("Web Demo public content manifest must include the breeding-plan fixed page.");
    return;
  }
  verifyBreedingPlanIdentityResolution(normalized, breedingPage);

  const breedingCats = WEB_DEMO_PUBLIC_CONTENT_MANIFEST.breedingCats.map((entry) =>
    createBreedingCatApiFixture(entry),
  );
  const breedingView = normalized.normalizeFixedPageView(
    "breeding-plan",
    breedingPage.title,
    breedingPage.contentJson,
    [],
    breedingCats,
  );
  const pairings = breedingView.breedingGroups.flatMap((group) => group.pairings);
  if (pairings.length !== 9) {
    failures.push(`Breeding-plan public normalization must keep 9 visible canonical pairings; got ${pairings.length}.`);
  }
  if (pairings.some((pairing) => pairing.id === "tianhe-zhaoyue-2026-h2")) {
    failures.push("Breeding-plan public normalization must hide the tianhe-zhaoyue pairing.");
  }
  for (const pairing of pairings) {
    if (!pairing.male || !pairing.female) {
      failures.push(`Breeding-plan pairing ${pairing.id} must resolve both cats by publicContentId.`);
    }
  }
  const yunyuePairing = pairings.find((pairing) => pairing.id === "tianhe-yunyue-2026-h2");
  if (!yunyuePairing?.female || yunyuePairing.female.id !== "public-content-cat-yunyue") {
    failures.push("Breeding-plan normalization must resolve yunyue even without media.");
  } else if (yunyuePairing.female.imageUrl !== "") {
    failures.push("Yunyue must keep the no-image placeholder path when no media is available.");
  }

  const productionShapeBreedingCats = WEB_DEMO_PUBLIC_CONTENT_MANIFEST.breedingCats.map((entry) =>
    createBreedingCatApiFixture(entry, { currentProductionIdentityShape: true }),
  );
  const productionShapeView = normalized.normalizeFixedPageView(
    "breeding-plan",
    breedingPage.title,
    breedingPage.contentJson,
    [],
    productionShapeBreedingCats,
  );
  const productionShapePairings = productionShapeView.breedingGroups.flatMap((group) => group.pairings);
  if (productionShapePairings.length !== 9) {
    failures.push(
      `Breeding-plan current-production-shape public normalization must keep 9 visible canonical pairings; got ${productionShapePairings.length}.`,
    );
  }
  if (productionShapePairings.some((pairing) => pairing.id === "tianhe-zhaoyue-2026-h2")) {
    failures.push("Breeding-plan current-production-shape public normalization must hide the tianhe-zhaoyue pairing.");
  }
  for (const pairing of productionShapePairings) {
    if (!pairing.male || !pairing.female) {
      failures.push(
        `Breeding-plan pairing ${pairing.id} must resolve both cats when publicContentId only exists in storyJson.source.`,
      );
    }
  }
}

function verifyBreedingPlanIdentityResolution(normalized, breedingPage) {
  const identityCases = [
    createMinimalBreedingCatFixture({
      id: "legacy-row-for-top-level-case",
      publicContentId: "top-level-case",
      storyJson: { source: { publicContentId: "wrong-story-case" } },
    }),
    createMinimalBreedingCatFixture({
      id: "legacy-row-for-story-source-case",
      storyJson: { source: { publicContentId: "story-source-case" } },
    }),
    createMinimalBreedingCatFixture({
      id: "public-content-cat-db-fallback-case",
      storyJson: { source: {} },
    }),
  ];
  const identityView = normalized.normalizeFixedPageView(
    "breeding-plan",
    breedingPage.title,
    {
      groups: [
        {
          id: "identity-resolution-cases",
          pairings: [
            {
              id: "identity-top-level-and-story-source",
              maleStudId: "top-level-case",
              femaleStudId: "story-source-case",
            },
            {
              id: "identity-db-fallback",
              maleStudId: "db-fallback-case",
              femaleStudId: "top-level-case",
            },
          ],
        },
      ],
    },
    [],
    identityCases,
  );
  const pairings = identityView.breedingGroups.flatMap((group) => group.pairings);
  const topLevelAndStory = pairings.find((pairing) => pairing.id === "identity-top-level-and-story-source");
  if (
    topLevelAndStory?.male?.id !== "legacy-row-for-top-level-case" ||
    topLevelAndStory?.female?.id !== "legacy-row-for-story-source-case"
  ) {
    failures.push(
      "Breeding-plan identity resolution must support top-level publicContentId and storyJson.source.publicContentId.",
    );
  }
  const fallback = pairings.find((pairing) => pairing.id === "identity-db-fallback");
  if (
    fallback?.male?.id !== "public-content-cat-db-fallback-case" ||
    fallback?.female?.id !== "legacy-row-for-top-level-case"
  ) {
    failures.push("Breeding-plan identity resolution must keep normalized DB id fallback.");
  }
}

function verifyCatPhotoRenderingInvariants() {
  const catPresentationPath = join(miniappRoot, "utils/cat-presentation.ts");
  const catsPagePath = join(miniappRoot, "pages/cats/index.ts");
  const catsWxmlPath = join(miniappRoot, "pages/cats/index.wxml");
  const detailPagePath = join(miniappRoot, "pages/cat-detail/index.ts");
  const detailWxmlPath = join(miniappRoot, "pages/cat-detail/index.wxml");
  const fixedPageContentPath = join(miniappRoot, "utils/fixed-page-content.ts");
  const fixedPageWxmlPath = join(miniappRoot, "pages/fixed-page/index.wxml");

  for (const requiredPath of [
    catPresentationPath,
    catsPagePath,
    catsWxmlPath,
    detailPagePath,
    detailWxmlPath,
    fixedPageContentPath,
    fixedPageWxmlPath,
  ]) {
    if (!existsSync(requiredPath)) {
      failures.push(`${toRepoPath(requiredPath)} is required for cat photo rendering verification.`);
      return;
    }
  }

  const catPresentationText = readFileSync(catPresentationPath, "utf8");
  if (/\bscaleToFill\b/.test(catPresentationText)) {
    failures.push("Cat photo presentation must not resolve core cat thumbnails to scaleToFill.");
  }

  const catsPageText = readFileSync(catsPagePath, "utf8");
  const detailPageText = readFileSync(detailPagePath, "utf8");
  const fixedPageContentText = readFileSync(fixedPageContentPath, "utf8");
  for (const [path, text] of [
    [catsPagePath, catsPageText],
    [detailPagePath, detailPageText],
    [fixedPageContentPath, fixedPageContentText],
  ]) {
    if (/mode\s*={3}\s*"scaleToFill"|mode\s*===\s*"scaleToFill"|manual-crop-image/.test(text)) {
      failures.push(`${toRepoPath(path)} must not branch cat content photos through scaleToFill.`);
    }
  }

  const catsWxml = readFileSync(catsWxmlPath, "utf8");
  const detailWxml = readFileSync(detailWxmlPath, "utf8");
  const fixedPageWxml = readFileSync(fixedPageWxmlPath, "utf8");
  if (!catsWxml.includes('mode="{{item.imageMode}}"')) {
    failures.push("Our Cats list images must bind the resolved imageMode instead of omitting mode.");
  }
  if (!detailWxml.includes('mode="{{item.mode}}"')) {
    failures.push("Cat detail gallery images must bind the resolved image mode instead of omitting mode.");
  }
  for (const requiredBinding of ['mode="{{pairing.male.imageMode}}"', 'mode="{{pairing.female.imageMode}}"']) {
    if (!fixedPageWxml.includes(requiredBinding)) {
      failures.push(`Breeding-plan stud cards must bind ${requiredBinding}.`);
    }
  }

  const presentation = evaluateCatPresentationModule(catPresentationText);
  const listManualAspectRatio = 16 / 10;
  const listFallbackAspectRatio = listManualAspectRatio;
  const breedingPlanAspectRatio = 1;
  const communityProfileAspectRatio = 4 / 3;
  const mediaCases = [
    createCatMedia("portrait", 800, 1600),
    createCatMedia("landscape", 1600, 800),
    createCatMedia("square", 1200, 1200),
  ];

  for (const media of mediaCases) {
    const frame = presentation.resolveCatFrame(createCatFixture({ mediaAssets: [media] }), "listCard");
    assertPhotoFrame(frame, {
      aspectRatio: listFallbackAspectRatio,
      description: `listCard ${media.id} fallback cover`,
      expectedId: media.id,
      naturalHeight: media.height,
      naturalWidth: media.width,
      requirePositionedCover: true,
    });
  }

  const cropFrame = presentation.resolveCatFrame(
    createCatFixture({
      entryCoverSelections: {
        listCard: {
          imageId: "portrait",
          cropRect: { x: 0.1, y: 0.2, width: 0.5, height: 0.25 },
        },
      },
      mediaAssets: mediaCases,
    }),
    "listCard",
  );
  assertPhotoFrame(cropFrame, {
    aspectRatio: listManualAspectRatio,
    description: "listCard manual crop",
    expectedId: "portrait",
    naturalHeight: 1600,
    naturalWidth: 800,
    requirePositionedCover: true,
  });

  const clampedCropFrame = presentation.resolveCatFrame(
    createCatFixture({
      entryCoverSelections: {
        listCard: {
          imageId: "portrait",
          cropRect: { x: -0.3, y: 1.4, width: 0.5, height: 0.25 },
        },
      },
      mediaAssets: mediaCases,
    }),
    "listCard",
  );
  assertPhotoFrame(clampedCropFrame, {
    aspectRatio: listManualAspectRatio,
    description: "listCard out-of-bounds manual crop",
    expectedId: "portrait",
    naturalHeight: 1600,
    naturalWidth: 800,
    requirePositionedCover: true,
  });

  const invalidCropFrame = presentation.resolveCatFrame(
    createCatFixture({
      entryCoverSelections: {
        listCard: {
          imageId: "landscape",
          cropRect: { x: 0.2, y: 0.2, width: 0, height: 0.4 },
        },
      },
      mediaAssets: mediaCases,
    }),
    "listCard",
  );
  assertPhotoFrame(invalidCropFrame, {
    aspectRatio: listFallbackAspectRatio,
    description: "listCard invalid crop fallback",
    expectedId: "landscape",
    naturalHeight: 800,
    naturalWidth: 1600,
    requirePositionedCover: true,
  });

  const outOfBoundsLegacyFrame = presentation.resolveCatFrame(
    createCatFixture({
      coverPresentations: {
        listCard: {
          objectPositionX: -80,
          objectPositionY: 240,
          zoom: 0.2,
        },
      },
      mediaAssets: [createCatMedia("landscape", 1600, 800)],
    }),
    "listCard",
  );
  assertPhotoFrame(outOfBoundsLegacyFrame, {
    aspectRatio: listManualAspectRatio,
    description: "listCard out-of-bounds focal/zoom positioning",
    expectedId: "landscape",
    naturalHeight: 800,
    naturalWidth: 1600,
    requirePositionedCover: true,
  });

  const missingDimensionsCropFrame = presentation.resolveCatFrame(
    createCatFixture({
      entryCoverSelections: {
        listCard: {
          imageId: "no-dimensions",
          cropRect: { x: 0.1, y: 0.1, width: 0.5, height: 0.5 },
        },
      },
      mediaAssets: [createCatMedia("no-dimensions", null, null)],
    }),
    "listCard",
  );
  assertPhotoFrame(missingDimensionsCropFrame, {
    aspectRatio: listManualAspectRatio,
    description: "listCard crop without dimensions fallback",
    expectedId: "no-dimensions",
    requireAspectFillFallback: true,
  });

  const namedFallbackFrame = presentation.resolveCatFrame(
    createCatFixture({
      id: "public-content-cat-shuilongyin",
      mediaAssets: [createCatMedia("portrait", 800, 1600)],
    }),
    "listCard",
  );
  assertPhotoFrame(namedFallbackFrame, {
    aspectRatio: listFallbackAspectRatio,
    description: "listCard named fallback cover",
    expectedId: "portrait",
    naturalHeight: 1600,
    naturalWidth: 800,
    requirePositionedCover: true,
  });

  const namedManualCropFrame = presentation.resolveCatFrame(
    createCatFixture({
      id: "public-content-cat-shuilongyin",
      entryCoverSelections: {
        listCard: {
          imageId: "portrait",
          cropRect: { x: 0.1, y: 0.2, width: 0.5, height: 0.25 },
        },
      },
      mediaAssets: mediaCases,
    }),
    "listCard",
  );
  assertPhotoFrame(namedManualCropFrame, {
    aspectRatio: listManualAspectRatio,
    description: "listCard named cat manual crop",
    expectedId: "portrait",
    naturalHeight: 1600,
    naturalWidth: 800,
    requirePositionedCover: true,
  });

  const namedSavedPresentationFrame = presentation.resolveCatFrame(
    createCatFixture({
      id: "public-content-cat-shuilongyin",
      coverPresentations: {
        listCard: {
          objectPositionX: 80,
          objectPositionY: 90,
          zoom: 1.2,
        },
      },
      mediaAssets: [createCatMedia("landscape", 1600, 800)],
    }),
    "listCard",
  );
  assertPhotoFrame(namedSavedPresentationFrame, {
    aspectRatio: listManualAspectRatio,
    description: "listCard named cat saved presentation",
    expectedId: "landscape",
    naturalHeight: 800,
    naturalWidth: 1600,
    requirePositionedCover: true,
  });

  const breedingPlanFrame = presentation.resolveCatFrame(
    createCatFixture({ mediaAssets: [createCatMedia("landscape", 1600, 800)] }),
    "breedingPlanCard",
  );
  assertPhotoFrame(breedingPlanFrame, {
    aspectRatio: breedingPlanAspectRatio,
    description: "breedingPlanCard fallback cover",
    expectedId: "landscape",
    naturalHeight: 800,
    naturalWidth: 1600,
    requirePositionedCover: true,
  });

  const communityProfileFrame = presentation.resolveCatFrame(
    createCatFixture({ mediaAssets: [createCatMedia("landscape", 1600, 800)] }),
    "communityProfile",
  );
  assertPhotoFrame(communityProfileFrame, {
    aspectRatio: communityProfileAspectRatio,
    description: "communityProfile fallback cover",
    expectedId: "landscape",
    naturalHeight: 800,
    naturalWidth: 1600,
    requirePositionedCover: true,
  });

  const detailFrames = presentation.resolveCatDetailFrames(
    createCatFixture({
      detailImagePresentations: {
        portrait: {
          mode: "crop",
          cropRect: { x: 0.08, y: 0.18, width: 0.7, height: 0.56 },
        },
        landscape: {
          mode: "original",
        },
      },
      mediaAssets: mediaCases,
    }),
  );
  const detailCrop = detailFrames.find((frame) => frame.id === "portrait");
  assertPhotoFrame(detailCrop, {
    aspectRatio: 4 / 5,
    description: "detail gallery manual crop",
    expectedId: "portrait",
    naturalHeight: 1600,
    naturalWidth: 800,
    requirePositionedCover: true,
  });
  const detailOriginal = detailFrames.find((frame) => frame.id === "landscape");
  if (!detailOriginal || detailOriginal.mode !== "aspectFit" || detailOriginal.style !== "") {
    failures.push("detail gallery original mode must render as unstretched aspectFit without positioned crop style.");
  }
}

function verifyCatStructureRatingInvariants() {
  const detailPagePath = join(miniappRoot, "pages/cat-detail/index.ts");
  const detailWxmlPath = join(miniappRoot, "pages/cat-detail/index.wxml");
  const detailWxssPath = join(miniappRoot, "pages/cat-detail/index.wxss");

  for (const requiredPath of [detailPagePath, detailWxmlPath, detailWxssPath]) {
    if (!existsSync(requiredPath)) {
      failures.push(`${toRepoPath(requiredPath)} is required for cat structure rating verification.`);
      return;
    }
  }

  const detailPageText = readFileSync(detailPagePath, "utf8");
  if (/Array\.from\(\{\s*length:\s*6\s*\}\)/.test(detailPageText)) {
    failures.push("Cat detail structure ratings must not always render six star slots.");
  }
  if (/value\s*={3}\s*6\s*&&\s*index\s*={3}\s*0/.test(detailPageText)) {
    failures.push("Cat detail bonus structure rating highlight must not target the first star.");
  }

  const detailWxml = readFileSync(detailWxmlPath, "utf8");
  if (!detailWxml.includes('class="rating-label"')) {
    failures.push("Cat detail structure rating labels must have a class so star rows can reserve stable layout space.");
  }

  const detailWxss = readFileSync(detailWxssPath, "utf8");
  if (!/\.stars\s*\{[\s\S]*flex-wrap:\s*nowrap;[\s\S]*\}/.test(detailWxss)) {
    failures.push("Cat detail structure rating stars must stay on one row, including the sixth bonus star.");
  }
  if (!/\.star\s*\{[\s\S]*flex:\s*0\s+0\s+23rpx;[\s\S]*\}/.test(detailWxss)) {
    failures.push("Cat detail structure rating stars must keep a fixed non-shrinking width.");
  }
  const bonusStarBlock = detailWxss.match(/\.bonus-star\s*\{([\s\S]*?)\}/)?.[1] || "";
  const bonusStarIconBlock = detailWxss.match(/\.bonus-star\s+\.star-icon\s*\{([\s\S]*?)\}/)?.[1] || "";
  if (!/margin-left:\s*[67]rpx/.test(bonusStarBlock)) {
    failures.push("Cat detail sixth bonus star must keep a small extra gap after the fifth star.");
  }
  if (!/width:\s*25rpx/.test(bonusStarBlock) || !/height:\s*25rpx/.test(bonusStarBlock)) {
    failures.push("Cat detail sixth bonus star must stay close to the normal star size.");
  }
  if (/border\s*:|border-radius\s*:|background\s*:|box-shadow\s*:/.test(bonusStarBlock)) {
    failures.push("Cat detail sixth bonus star must not use badge-like border/background/container styling.");
  }
  if (/\.bonus-star::before/.test(detailWxss)) {
    failures.push("Cat detail sixth bonus star must not render a vertical separator.");
  }
  if (!/filter:\s*drop-shadow\(0\s+0\s+5rpx\s+rgba\(231,\s*193,\s*93,\s*0\.36\)\)/.test(bonusStarIconBlock)) {
    failures.push("Cat detail sixth bonus star must use only a soft star-shaped halo.");
  }

  const detail = evaluateCatDetailModule(detailPageText);
  const groups = detail.normalizeRatingGroups({
    face: {
      eyes: 3,
      ears: 5,
      muzzle: 6,
    },
  });
  const rows = Object.fromEntries(
    groups.flatMap((group) => group.rows).map((row) => [row.label, row]),
  );

  assertRatingRow(rows["眼睛"], {
    activeCount: 3,
    description: "3-point structure rating",
    expectedStarCount: 5,
    highlightIndexes: [],
  });
  assertRatingRow(rows["耳朵"], {
    activeCount: 5,
    description: "5-point structure rating",
    expectedStarCount: 5,
    highlightIndexes: [],
  });
  assertRatingRow(rows["嘴套"], {
    activeCount: 6,
    description: "6-point structure rating",
    expectedStarCount: 6,
    highlightIndexes: [5],
  });
}

function verifyPublicCatUiInvariants() {
  const catsPagePath = join(miniappRoot, "pages/cats/index.ts");
  const catsWxmlPath = join(miniappRoot, "pages/cats/index.wxml");
  const detailPagePath = join(miniappRoot, "pages/cat-detail/index.ts");
  const fixedPageWxmlPath = join(miniappRoot, "pages/fixed-page/index.wxml");

  for (const requiredPath of [catsPagePath, catsWxmlPath, detailPagePath, fixedPageWxmlPath]) {
    if (!existsSync(requiredPath)) {
      failures.push(`${toRepoPath(requiredPath)} is required for public cat UI verification.`);
      return;
    }
  }

  const catsPageText = readFileSync(catsPagePath, "utf8");
  if (
    !catsPageText.includes("activeGenderId") ||
    !catsPageText.includes("GENDER_FILTERS") ||
    !catsPageText.includes("setGender") ||
    !catsPageText.includes("item.genderKey === normalizedGenderId")
  ) {
    failures.push("Our Cats list must keep a dedicated gender filter combined with existing filters.");
  }

  const catsWxml = readFileSync(catsWxmlPath, "utf8");
  const catsWxss = readFileSync(join(miniappRoot, "pages/cats/index.wxss"), "utf8");
  const cardModel = readFileSync(join(miniappRoot, "utils/public-cat-card.ts"), "utf8");
  if (catsWxml.includes("{{item.pill}}")) {
    failures.push("Our Cats list cards must not render public status pills such as active/semi-retired.");
  }
  if (
    !catsWxml.includes('class="filter-section-title">性别</text>') ||
    !catsWxml.includes("bindtap=\"setGender\"")
  ) {
    failures.push("Our Cats list must render gender options inside the kitten filter panel.");
  }
  if (!catsWxml.includes('class="cat-row"') || !catsWxml.includes('bindtap="openCat"')) {
    failures.push("Our Cats list must keep a full-card tap target.");
  }
  if (
    !catsWxml.includes('class="filter-section-title">窝次</text>') ||
    !catsWxml.includes('bindtap="setLitter"') ||
    !catsPageText.includes("item.litterId === normalizedLitterId")
  ) {
    failures.push("Our Cats list must retain litter filtering.");
  }
  if (
    catsWxml.includes("cardPrice") ||
    catsWxml.includes("card-price") ||
    catsWxss.includes(".card-price") ||
    cardModel.includes("cardPrice") ||
    !catsWxml.includes('class="cat-row"') ||
    !catsWxml.includes('class="info"') ||
    !/\.cat-row\s*\{[^}]*border:\s*1rpx solid var\(--xy-color-border\);[^}]*border-radius:\s*28rpx;[^}]*background:\s*var\(--xy-color-surface\);[^}]*box-shadow:\s*var\(--xy-shadow-card\);/.test(catsWxss) ||
    !/\.thumb\s*\{[^}]*aspect-ratio:\s*4\s*\/\s*5;/.test(catsWxss) ||
    !/\.info\s*\{[^}]*min-height:\s*0;[^}]*padding:\s*18rpx 18rpx 20rpx;/.test(catsWxss) ||
    /\.cat-row\.kitten-card|\.info\.kitten-info|\.card-footer|\.card-note|\.detail-label|\.detail-arrow/.test(catsWxss) ||
    !catsWxml.includes('wx:if="{{item.cardGender || item.cardGrade || item.cardAge}}" class="card-meta"') ||
    !catsWxml.includes('wx:if="{{item.cardGrade}}" class="card-meta-cell">{{item.cardGrade}}</text>') ||
    !/kind:\s*"kittens"[\s\S]*?cardGrade:\s*cat\.grade === "pet" \? "宠物级" : cat\.grade === "show" \? "赛级" : ""/.test(cardModel) ||
    !/kind:\s*"studs"[\s\S]*?cardGrade:\s*""/.test(cardModel) ||
    !/kind:\s*"studs"[\s\S]*?cardGender:\s*cat\.gender[\s\S]*?cardAge:\s*ageLabel\(cat\.birthday\)/.test(cardModel) ||
    !catsWxml.includes('class="card-meta-divider"') ||
    /了解详情|card-footer|detail-arrow|card-note|kitten-card|kitten-info/.test(catsWxml) ||
    catsWxml.includes('class="litter-label"') ||
    catsWxml.includes("{{item.cardColor}}") ||
    catsWxml.includes("{{item.cardIdentity}}") ||
    catsWxml.includes("{{item.cardNote}}") ||
    catsWxml.includes("{{item.lineOne}}") ||
    catsWxml.includes("{{item.lineTwo}}")
  ) {
    failures.push("Our Cats kitten and breeding cards must share one bordered card layout with only badge, image, name, gender, optional grade, and age.");
  }

  const detailPageText = readFileSync(detailPagePath, "utf8");
  if (detailPageText.includes("示例文字（待更新）")) {
    failures.push("Kitten detail neuter status must not render placeholder sample text.");
  }
  if (!detailPageText.includes('value: "未绝育"')) {
    failures.push("Kitten detail must default neuter status to 未绝育 when no field is configured.");
  }

  const fixedPageWxml = readFileSync(fixedPageWxmlPath, "utf8");
  if (fixedPageWxml.includes("about-hero-section") || fixedPageWxml.includes('class="about-hero"')) {
    failures.push("About fixed page must not reserve a top hero image block.");
  }

  verifyQuestionnaireUiInvariants();
}

function verifyQuestionnaireUiInvariants() {
  const questionnairePagePath = join(miniappRoot, "pages/questionnaire/index.ts");
  const questionnaireWxmlPath = join(miniappRoot, "pages/questionnaire/index.wxml");
  const questionnaireWxssPath = join(miniappRoot, "pages/questionnaire/index.wxss");

  for (const requiredPath of [questionnairePagePath, questionnaireWxmlPath, questionnaireWxssPath]) {
    if (!existsSync(requiredPath)) {
      failures.push(`${toRepoPath(requiredPath)} is required for questionnaire UI verification.`);
      return;
    }
  }

  const questionnairePageText = readFileSync(questionnairePagePath, "utf8");
  if (!questionnairePageText.includes("未全部填写完，无法提交")) {
    failures.push("Questionnaire validation must show a clear incomplete-form submit message.");
  }

  const questionnaireWxml = readFileSync(questionnaireWxmlPath, "utf8");
  if (questionnaireWxml.includes('class="required"') || questionnaireWxml.includes("question.required")) {
    failures.push("Questionnaire fields must not render per-question red required stars.");
  }

  const questionnaireWxss = readFileSync(questionnaireWxssPath, "utf8");
  if (/\.required\b/.test(questionnaireWxss)) {
    failures.push("Questionnaire stylesheet must not keep a red required-star class.");
  }
}

function createBreedingCatApiFixture(entry, { currentProductionIdentityShape = false } = {}) {
  return {
    id: entry.cat.id,
    ...(currentProductionIdentityShape ? {} : { publicContentId: entry.cat.publicContentId }),
    name: entry.cat.name,
    color: entry.cat.color,
    storyJson: {
      source: {
        publicContentId: entry.cat.publicContentId,
      },
    },
    breedingProfile: {
      catId: entry.cat.id,
      category: entry.breedingProfile.breedingRole,
      reproductiveState: entry.breedingProfile.reproductiveState,
      statusLabel: entry.breedingProfile.statusLabel,
      trait: entry.breedingProfile.trait,
      source: entry.breedingProfile.source,
      sortOrder: entry.breedingProfile.sortOrder,
    },
    mediaAssets: WEB_DEMO_PUBLIC_CONTENT_MANIFEST.catMedia
      .filter((item) => item.ownerId === entry.cat.id)
      .map((item) => ({
        id: item.id,
        sourceUrl: `https://media.verify.example/${item.id}`,
        thumbnailUrl: "",
        usage: item.usage,
        sortOrder: item.sortOrder,
      })),
  };
}

function createMinimalBreedingCatFixture({ id, publicContentId, storyJson }) {
  return {
    id,
    ...(publicContentId ? { publicContentId } : {}),
    name: id,
    color: "verify",
    storyJson,
    breedingProfile: {
      catId: id,
      category: "king",
      reproductiveState: "active",
      statusLabel: "verify",
      trait: "",
      source: "",
      sortOrder: 1,
    },
    mediaAssets: [],
  };
}

function createCatFixture({
  coverPresentations,
  detailImagePresentations,
  entryCoverSelections,
  id = "verify-cat",
  mediaAssets,
} = {}) {
  return {
    id,
    name: "verify cat",
    mediaAssets: mediaAssets ?? [],
    coverPresentations,
    detailImagePresentations,
    entryCoverSelections,
  };
}

function createCatMedia(id, width, height) {
  return {
    id,
    kind: "image",
    sourceUrl: `https://media.verify.example/${id}.jpg`,
    thumbnailUrl: null,
    usage: id === "landscape" ? "gallery" : "cover",
    sortOrder: id === "portrait" ? 1 : id === "landscape" ? 2 : 3,
    width,
    height,
  };
}

function assertPhotoFrame(
  frame,
  {
    aspectRatio,
    description,
    expectedId,
    naturalHeight,
    naturalWidth,
    requireAspectFillFallback = false,
    requirePositionedCover = false,
  },
) {
  if (!frame) {
    failures.push(`${description} must resolve a frame.`);
    return;
  }
  if (frame.id !== expectedId) {
    failures.push(`${description} must resolve media "${expectedId}", got "${frame.id}".`);
  }
  if (Math.abs(Number(frame.aspectRatio) - aspectRatio) > 0.0001) {
    failures.push(
      `${description} must report aspectRatio ${aspectRatio.toFixed(4)}, got ${Number(frame.aspectRatio).toFixed(4)}.`,
    );
  }
  if (frame.mode === "scaleToFill") {
    failures.push(`${description} must not use scaleToFill.`);
  }
  if (!frame.mode) {
    failures.push(`${description} must set an explicit image mode.`);
  }
  if (requireAspectFillFallback) {
    if (frame.mode !== "aspectFill" || frame.style !== "") {
      failures.push(`${description} must safely fall back to centered aspectFill when dimensions are missing.`);
    }
    return;
  }
  if (!requirePositionedCover) return;

  const style = parseInlineStyle(frame.style);
  const width = styleNumber(style.width);
  const height = styleNumber(style.height);
  const left = styleNumber(style.left);
  const top = styleNumber(style.top);
  if ([width, height, left, top].some((value) => value == null)) {
    failures.push(`${description} must provide positioned width, height, left, and top percentages.`);
    return;
  }
  if (frame.mode !== "aspectFit") {
    failures.push(`${description} must use aspectFit for internally positioned images to avoid stretch.`);
  }
  if (width < 99.9 || height < 99.9) {
    failures.push(`${description} must cover the fixed frame; got ${width}% x ${height}%.`);
  }
  if (left > 0.001 || top > 0.001 || left + width < 99.999 || top + height < 99.999) {
    failures.push(
      `${description} must clamp positioned image edges over the frame; got left=${left} top=${top} right=${left + width} bottom=${top + height}.`,
    );
  }
  if (naturalWidth && naturalHeight) {
    const renderedRatio = width / (height / aspectRatio);
    const naturalRatio = naturalWidth / naturalHeight;
    if (Math.abs(renderedRatio - naturalRatio) > 0.005) {
      failures.push(
        `${description} must preserve natural image ratio; got ${renderedRatio.toFixed(4)}, expected ${naturalRatio.toFixed(4)}.`,
      );
    }
  }
}

function assertRatingRow(
  row,
  { activeCount, description, expectedStarCount, highlightIndexes },
) {
  if (!row) {
    failures.push(`${description} must be present in normalized cat detail rating groups.`);
    return;
  }

  if (row.stars.length !== expectedStarCount) {
    failures.push(`${description} must render ${expectedStarCount} star slots, got ${row.stars.length}.`);
  }

  const actualActiveCount = row.stars.filter((star) => star.active).length;
  if (actualActiveCount !== activeCount) {
    failures.push(`${description} must render ${activeCount} active stars, got ${actualActiveCount}.`);
  }

  const actualHighlightIndexes = row.stars
    .map((star, index) => (star.highlight ? index : null))
    .filter((index) => index !== null);
  if (JSON.stringify(actualHighlightIndexes) !== JSON.stringify(highlightIndexes)) {
    failures.push(
      `${description} highlight indexes must be ${JSON.stringify(highlightIndexes)}, got ${JSON.stringify(actualHighlightIndexes)}.`,
    );
  }

  row.stars.forEach((star, index) => {
    const shouldBeActive = index < activeCount;
    if (star.active !== shouldBeActive) {
      failures.push(
        `${description} star ${index + 1} active state must be ${shouldBeActive}, got ${star.active}.`,
      );
    }
  });
}

function parseInlineStyle(styleText) {
  return Object.fromEntries(
    String(styleText || "")
      .split(";")
      .map((part) => part.trim())
      .filter(Boolean)
      .map((part) => {
        const colon = part.indexOf(":");
        return colon >= 0
          ? [part.slice(0, colon).trim(), part.slice(colon + 1).trim()]
          : [part, ""];
      }),
  );
}

function styleNumber(value) {
  if (typeof value !== "string") return null;
  const parsed = Number(value.replace(/%$/, ""));
  return Number.isFinite(parsed) ? parsed : null;
}

function evaluateFixedPageContentModule(sourceText) {
  const photoPresentationSource = readFileSync(
    join(miniappRoot, "utils/fixed-page-photo-presentation.ts"),
    "utf8",
  );
  const photoPresentation = evaluateFixedPagePhotoPresentationModule(photoPresentationSource);
  const runtimeSource = sourceText
    .replace(/^import[^\n]*\n/gm, "")
    .replace(/^export\s+/gm, "");
  const compiled = ts.transpileModule(
    `${runtimeSource}
module.exports = { normalizeFixedPageView };`,
    {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
      },
      fileName: "fixed-page-content.ts",
    },
  ).outputText;

  const sandbox = {
    module: { exports: {} },
    exports: {},
    resolveCatFrame: () => null,
    resolveFixedPageFocalFrame: photoPresentation.resolveFixedPageFocalFrame,
    getFixedPageMediaUrl: () => "",
    displayImageUrl: (media) => media?.thumbnailUrl || "",
    originalImageUrl: (media) => media?.sourceUrl || "",
    mapFixedPageMedia: () => ({ coverMedia: null, galleryMedia: [], previewMedia: [] }),
  };
  sandbox.exports = sandbox.module.exports;
  vm.runInNewContext(compiled, sandbox, { filename: "fixed-page-content.ts" });
  return sandbox.module.exports;
}

function evaluateFixedPagePhotoPresentationModule(sourceText) {
  const runtimeSource = sourceText.replace(/^import[^\n]*\n/gm, "");
  const compiled = ts.transpileModule(runtimeSource, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
    fileName: "fixed-page-photo-presentation.ts",
  }).outputText;
  const sandbox = { module: { exports: {} }, exports: {} };
  sandbox.exports = sandbox.module.exports;
  vm.runInNewContext(compiled, sandbox, { filename: "fixed-page-photo-presentation.ts" });
  return sandbox.module.exports;
}

function evaluateCatDetailModule(sourceText) {
  const runtimeSource = sourceText
    .replace(/^import[^\n]*\n/gm, "")
    .replace(/^export\s+/gm, "");
  const compiled = ts.transpileModule(
    `${runtimeSource}
module.exports = { normalizeRatingGroups };`,
    {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
      },
      fileName: "cat-detail/index.ts",
    },
  ).outputText;

  const sandbox = {
    module: { exports: {} },
    exports: {},
    Page: () => {},
  };
  sandbox.exports = sandbox.module.exports;
  vm.runInNewContext(compiled, sandbox, { filename: "cat-detail/index.ts" });
  return sandbox.module.exports;
}

function evaluateCatPresentationModule(sourceText) {
  const compiled = ts.transpileModule(sourceText, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
    fileName: "cat-presentation.ts",
  }).outputText;

  const sandbox = {
    module: { exports: {} },
    exports: {},
    require: (name) => {
      if (name === "./miniapp-image") return { displayImageUrl: (media) => media?.thumbnailUrl || "" };
      throw new Error(`Unexpected cat-presentation import: ${name}`);
    },
  };
  sandbox.exports = sandbox.module.exports;
  vm.runInNewContext(compiled, sandbox, { filename: "cat-presentation.ts" });
  return sandbox.module.exports;
}

function verifyRuntimeImports() {
  const tsFiles = listTextFiles(miniappRoot).filter(
    (path) => path.endsWith(".ts") && !path.endsWith(".d.ts"),
  );

  for (const filePath of tsFiles) {
    const sourceFile = ts.createSourceFile(
      filePath,
      readFileSync(filePath, "utf8"),
      ts.ScriptTarget.Latest,
      true,
      ts.ScriptKind.TS,
    );

    visitImports(sourceFile, (record) => {
      const relativeSource = toRepoPath(record.sourceFile);
      if (record.typeOnly) {
        typeOnlyImports.push(record);
        return;
      }
      runtimeImports.push(record);

      if (!record.specifier.startsWith(".")) {
        failures.push(
          `${relativeSource}: runtime import "${record.specifier}" must be relative for native WeChat packaging.`,
        );
        return;
      }

      const resolvedBase = resolve(dirname(record.sourceFile), record.specifier);
      if (existsSync(resolvedBase) && statSync(resolvedBase).isDirectory()) {
        const indexPath = join(resolvedBase, "index.ts");
        const target = toRepoPath(indexPath);
        failures.push(
          `${relativeSource}: runtime directory import "${record.specifier}" targets ${target}; import "${record.specifier}/index" instead.`,
        );
      }

      if (extname(record.specifier) === ".ts") {
        failures.push(
          `${relativeSource}: runtime import "${record.specifier}" must not include a .ts extension for WeChat runtime output.`,
        );
      }
    });
  }
}

function verifyWxssCompatibility() {
  const wxssFiles = listTextFiles(miniappRoot).filter((path) => path.endsWith(".wxss"));
  const unsupportedPatterns = [
    [/:root\b/, 'Use "page" instead of ":root" for miniapp WXSS custom properties.'],
    [/\bwidth\s*:\s*fit-content\b/, 'Avoid "width: fit-content"; use intrinsic inline/flex sizing.'],
    [/\bmix-blend-mode\s*:/, 'Avoid "mix-blend-mode"; it is not reliable in native miniapp WXSS.'],
    [/@supports\b/, 'Avoid "@supports"; it is not part of the safe native WXSS subset.'],
    [/@layer\b/, 'Avoid "@layer"; it is not part of the safe native WXSS subset.'],
    [/:has\s*\(/, 'Avoid ":has(...)"; it is not part of the safe native WXSS subset.'],
  ];
  const pageComponentTagSelector =
    /(^|[\s>+~,])(?:view|text|image|button|input|textarea|swiper|swiper-item|scroll-view)(?=$|[\s.#:[>+~,])/;

  for (const filePath of wxssFiles) {
    const text = readFileSync(filePath, "utf8");
    const relativePath = toRepoPath(filePath);

    for (const [pattern, message] of unsupportedPatterns) {
      const match = pattern.exec(text);
      if (match) {
        failures.push(`${relativePath}:${lineForIndex(text, match.index)}: ${message}`);
      }
    }

    if (!relativePath.startsWith("apps/miniapp/pages/")) {
      continue;
    }

    for (const block of text.matchAll(/([^{}]+)\{/g)) {
      const selector = block[1].trim();
      const match = pageComponentTagSelector.exec(selector);
      if (match) {
        failures.push(
          `${relativePath}:${lineForIndex(text, block.index)}: Page WXSS must use class selectors instead of native tag selector "${match[0].trim()}".`,
        );
      }
      if (selector.includes("~")) {
        failures.push(
          `${relativePath}:${lineForIndex(text, block.index)}: Page WXSS must avoid the "~" sibling combinator; wcsc rejects it in native miniapp styles.`,
        );
      }
    }
  }
}

function visitImports(sourceFile, onImport) {
  const visit = (node) => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      onImport({
        sourceFile: sourceFile.fileName,
        specifier: node.moduleSpecifier.text,
        typeOnly: isImportDeclarationTypeOnly(node),
      });
    } else if (
      ts.isExportDeclaration(node) &&
      node.moduleSpecifier &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      onImport({
        sourceFile: sourceFile.fileName,
        specifier: node.moduleSpecifier.text,
        typeOnly: node.isTypeOnly,
      });
    } else if (ts.isCallExpression(node)) {
      const firstArg = node.arguments[0];
      const isRequire =
        ts.isIdentifier(node.expression) &&
        node.expression.text === "require" &&
        firstArg &&
        ts.isStringLiteral(firstArg);
      const isDynamicImport =
        node.expression.kind === ts.SyntaxKind.ImportKeyword &&
        firstArg &&
        ts.isStringLiteral(firstArg);
      if (isRequire || isDynamicImport) {
        onImport({
          sourceFile: sourceFile.fileName,
          specifier: firstArg.text,
          typeOnly: false,
        });
      }
    }
    ts.forEachChild(node, visit);
  };

  visit(sourceFile);
}

function isImportDeclarationTypeOnly(node) {
  const clause = node.importClause;
  if (!clause) return false;
  if (clause.isTypeOnly) return true;
  if (clause.name) return false;
  if (!clause.namedBindings) return false;
  if (ts.isNamespaceImport(clause.namedBindings)) return false;
  return clause.namedBindings.elements.length > 0
    ? clause.namedBindings.elements.every((element) => element.isTypeOnly)
    : false;
}

function listTextFiles(root) {
  const result = [];
  for (const entry of readdirSync(root)) {
    const path = join(root, entry);
    const stat = statSync(path);
    if (stat.isDirectory()) {
      result.push(...listTextFiles(path));
    } else if (/\.(json|ts|wxml|wxss)$/.test(path)) {
      result.push(path);
    }
  }
  return result;
}

function readJson(path) {
  return JSON.parse(readFileSync(path, "utf8"));
}

function toRepoPath(path) {
  return relative(repoRoot, path).split(sep).join("/");
}

function lineForIndex(text, index) {
  return text.slice(0, index).split("\n").length;
}
