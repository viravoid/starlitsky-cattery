import type {
  BreedingCatProfileData,
  CatData,
  CatGrade,
  CatMediaAssetData,
  CreateCatRequest,
  CreateLitterRequest,
  FixedPageData,
  KittenProfileData,
  LitterData,
  MediaAssetData,
  ParentCatLinkData,
  UpdateCatRequest,
  UpdateLitterRequest,
  CatStorySection,
} from "@starlitsky/shared";
import { readCatStorySections } from "@starlitsky/shared";
import { FormEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  archiveCat,
  archiveMediaBinding,
  createBreedingProfile,
  createCat,
  createCatWithBreedingProfile,
  createCatWithKittenProfile,
  createKittenProfile,
  createLitter,
  createMediaBinding,
  getCat,
  getLitter,
  listCatParentLinks,
  listCats,
  listFixedPages,
  listLitterKittens,
  listLitters,
  listMedia,
  updateBreedingProfile,
  updateCat,
  updateKittenProfile,
  updateLitter,
  updateMediaBinding,
  uploadCatImage,
  uploadLitterImage,
} from "../api/cattery";
import { listAllPages } from "../api/pagination";
import { PageContainer } from "../components/PageContainer";
import { mergeCatStorySections, readCatStoryText } from "../utils/cat-story-json";
import {
  moveCropRect,
  cropZoom,
  zoomCropRect,
  visibleCropRect,
  coverCropRect,
  resizeCropRect,
  type CropEdge,
} from "../utils/cat-crop-editor";
import { getErrorMessage } from "../utils/errors";
import { CommunityModerationPanel } from "./CommunityModerationPanel";
import { DashboardPage } from "./DashboardPage";
import { FixedPagesPanel } from "./FixedPagesPanel";
import { MediaManagementPanel } from "./MediaManagementPanel";
import { ParentApplicationsPanel } from "./ParentInvitationReviewPanel";
import { ParentUsersPanel } from "./ParentUsersPanel";
import { SelectionApplicationsPanel } from "./SelectionApplicationsPanel";

type SectionKey =
  | "dashboard"
  | "kittens"
  | "litters"
  | "studs"
  | "cats"
  | "media"
  | "fixedPages"
  | "communityModeration"
  | "communityComments"
  | "parentUsers"
  | "parentApplications"
  | "selectionApplications";
type EditorMode = "create" | "edit" | null;
type ImageUploadState = "idle" | "pending" | "uploading" | "uploaded";
type Visibility = "visible" | "hidden" | "archived";
type CoverEntry = "listCard" | "breedingPlanCard" | "communityProfile";

interface CropRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface EntryCoverSelection {
  imageId: string;
  cropRect?: CropRect;
}

type EntryCoverSelections = Partial<Record<CoverEntry, EntryCoverSelection>>;
type DetailImagePresentations = Record<
  string,
  { mode: "original" } | { mode: "crop"; aspectRatio: number; cropRect: CropRect }
>;
type CoverPresentations = Partial<
  Record<
    CoverEntry | "detailHero",
    { objectPositionX: number; objectPositionY: number; zoom: number }
  >
>;
type DetailCarouselPresentations = Record<
  string,
  { objectPositionX: number; objectPositionY: number; zoom: number }
>;

interface ImagePresentation {
  entryCoverSelections?: EntryCoverSelections;
  coverPresentations?: CoverPresentations;
  detailImagePresentations?: DetailImagePresentations;
  detailCarouselPresentations?: DetailCarouselPresentations;
}

interface CatDraft {
  name: string;
  gender: string;
  grade: CatGrade | "";
  color: string;
  birthday: string;
  lifecycleStatus: string;
  visibility: Visibility;
  personality: string;
  storySections: CatStorySection[];
  kittenLitterId: string;
  kittenSaleStatus: string;
  kittenPriceText: string;
  structureRatingRaw: string;
  breedingCategory: string;
  breedingReproductiveState: string;
  breedingStatusLabel: string;
  breedingTrait: string;
  breedingSource: string;
  breedingSortOrder: string;
  imagePresentation: ImagePresentation;
}

interface LitterDraft {
  birthDate: string;
  colorNote: string;
  expectedBirthDate: string;
  fatherCatId: string;
  motherCatId: string;
  name: string;
  note: string;
  possibleColorsRaw: string;
  status: string;
  visibility: Visibility;
}

const CAT_STATUS_OPTIONS = [
  { label: "成长中", value: "growing" },
  { label: "繁育中", value: "breeding" },
  { label: "已退休", value: "retired" },
  { label: "已去新家", value: "adopted" },
  { label: "归档", value: "archived" },
];

const KITTEN_STATUS_OPTIONS = [
  { label: "观察中", value: "evaluating" },
  { label: "找家中", value: "available" },
  { label: "已预定", value: "reserved" },
  { label: "已有家", value: "adopted" },
  { label: "保留观察", value: "hold" },
];

const LITTER_STATUS_OPTIONS = [
  { label: "计划中", value: "planned" },
  { label: "已出生", value: "born" },
  { label: "观察中", value: "evaluating" },
  { label: "已完成", value: "completed" },
  { label: "归档", value: "archived" },
];

const VISIBILITY_OPTIONS: Array<{ label: string; value: Visibility }> = [
  { label: "显示", value: "visible" },
  { label: "隐藏", value: "hidden" },
  { label: "归档", value: "archived" },
];

const GENDER_OPTIONS = [
  { label: "未设置", value: "" },
  { label: "公", value: "male" },
  { label: "母", value: "female" },
  { label: "未知", value: "unknown" },
];

const CAT_GRADE_OPTIONS = [
  { label: "未设置", value: "" },
  { label: "宠物级", value: "pet" },
  { label: "赛级", value: "show" },
];

const STUD_CATEGORY_OPTIONS = [
  { label: "现役公猫", value: "king" },
  { label: "现役母猫", value: "queen" },
  { label: "预备役种猫", value: "candidate" },
  { label: "退休种猫", value: "retired" },
];

const REPRODUCTIVE_STATE_OPTIONS = [
  { label: "现役", value: "active" },
  { label: "准备中", value: "preparing" },
  { label: "半退休", value: "semiRetired" },
  { label: "退休", value: "retired" },
  { label: "已归档", value: "archived" },
];

const COVER_ENTRY_META: Array<{ key: CoverEntry; label: string; ratio: string }> = [
  { key: "listCard", label: "列表封面", ratio: "16:10" },
  { key: "breedingPlanCard", label: "繁育计划", ratio: "1:1" },
  { key: "communityProfile", label: "家长档案", ratio: "4:3" },
];

const DEFAULT_CAT_DRAFT: CatDraft = {
  birthday: "",
  breedingCategory: "king",
  breedingReproductiveState: "active",
  breedingSortOrder: "0",
  breedingSource: "",
  breedingStatusLabel: "",
  breedingTrait: "",
  color: "",
  gender: "",
  grade: "",
  imagePresentation: {},
  kittenLitterId: "",
  kittenPriceText: "",
  kittenSaleStatus: "evaluating",
  lifecycleStatus: "growing",
  name: "",
  personality: "",
  storySections: [],
  structureRatingRaw: "",
  visibility: "visible",
};

const DEFAULT_LITTER_DRAFT: LitterDraft = {
  birthDate: "",
  colorNote: "",
  expectedBirthDate: "",
  fatherCatId: "",
  motherCatId: "",
  name: "",
  note: "",
  possibleColorsRaw: "",
  status: "planned",
  visibility: "visible",
};

export function CatteryManagementPage() {
  const [activeSection, setActiveSection] = useState<SectionKey>(getSectionFromHash());
  const [activeHash, setActiveHash] = useState(() => window.location.hash);
  const [cats, setCats] = useState<CatData[]>([]);
  const [fixedPages, setFixedPages] = useState<FixedPageData[]>([]);
  const [litters, setLitters] = useState<LitterData[]>([]);
  const [selectedCat, setSelectedCat] = useState<CatData | null>(null);
  const selectedCatIdRef = useRef<string | null>(null);
  const litterCreateRequestRef = useRef<{ payload: string; key: string } | null>(null);
  const [selectedLitter, setSelectedLitter] = useState<LitterData | null>(null);
  const [catEditorMode, setCatEditorMode] = useState<EditorMode>(null);
  const [litterEditorMode, setLitterEditorMode] = useState<EditorMode>(null);
  const [catDraft, setCatDraft] = useState<CatDraft>(DEFAULT_CAT_DRAFT);
  const [catBaseline, setCatBaseline] = useState(serializeDraft(DEFAULT_CAT_DRAFT));
  const [litterDraft, setLitterDraft] = useState<LitterDraft>(DEFAULT_LITTER_DRAFT);
  const [litterBaseline, setLitterBaseline] = useState(serializeDraft(DEFAULT_LITTER_DRAFT));
  const [catImagesByCatId, setCatImagesByCatId] = useState<Record<string, MediaAssetData[]>>({});
  const [litterImagesByLitterId, setLitterImagesByLitterId] = useState<
    Record<string, MediaAssetData[]>
  >({});
  const [parentLinksByCatId, setParentLinksByCatId] = useState<Record<string, ParentCatLinkData[]>>(
    {},
  );
  const [litterKittensByLitterId, setLitterKittensByLitterId] = useState<
    Record<string, KittenProfileData[]>
  >({});
  const [catImagePreviewUrl, setCatImagePreviewUrl] = useState("");
  const [pendingCatImageFile, setPendingCatImageFile] = useState<File | null>(null);
  const [catImageUploadState, setCatImageUploadState] = useState<ImageUploadState>("idle");
  const [litterImagePreviewUrl, setLitterImagePreviewUrl] = useState("");
  const [pendingLitterImageFile, setPendingLitterImageFile] = useState<File | null>(null);
  const [litterImageUploadState, setLitterImageUploadState] = useState<ImageUploadState>("idle");
  const [includeArchivedCats, setIncludeArchivedCats] = useState(false);
  const [includeArchivedLitters, setIncludeArchivedLitters] = useState(false);
  const [confirmingArchiveCatId, setConfirmingArchiveCatId] = useState("");
  const [isLoading, setIsLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");

  const activeCats = useMemo(() => cats.filter((cat) => !cat.deletedAt), [cats]);
  const kittens = useMemo(() => cats.filter((cat) => cat.kittenProfile), [cats]);
  const studs = useMemo(() => cats.filter((cat) => cat.breedingProfile), [cats]);
  const generalCats = useMemo(
    () => cats.filter((cat) => !cat.kittenProfile && !cat.breedingProfile),
    [cats],
  );
  const selectedCatImages = selectedCat ? (catImagesByCatId[selectedCat.id] ?? []) : [];
  const selectedLitterImages = selectedLitter
    ? (litterImagesByLitterId[selectedLitter.id] ?? [])
    : [];
  const catDirty = catEditorMode
    ? serializeDraft(catDraft) !== catBaseline || Boolean(pendingCatImageFile)
    : false;
  const litterDirty = litterEditorMode
    ? serializeDraft(litterDraft) !== litterBaseline || Boolean(pendingLitterImageFile)
    : false;

  useEffect(() => {
    selectedCatIdRef.current = selectedCat?.id ?? null;
  }, [selectedCat]);

  const loadData = useCallback(async () => {
    setIsLoading(true);
    setError("");

    try {
      const [catList, litterList, fixedPageList] = await Promise.all([
        listAllPages((page) =>
          listCats({ includeDeleted: includeArchivedCats, page, pageSize: 100 }),
        ),
        listAllPages((page) =>
          listLitters({ includeDeleted: includeArchivedLitters, page, pageSize: 100 }),
        ),
        listFixedPages(),
      ]);

      setCats(catList);
      setFixedPages(fixedPageList);
      setLitters(litterList);
      setSelectedCat((current) =>
        current ? (catList.find((cat) => cat.id === current.id) ?? null) : null,
      );
      setSelectedLitter((current) =>
        current ? (litterList.find((litter) => litter.id === current.id) ?? null) : null,
      );
    } catch (loadError) {
      setError(getErrorMessage(loadError));
    } finally {
      setIsLoading(false);
    }
  }, [includeArchivedCats, includeArchivedLitters]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  useEffect(() => {
    return () => {
      if (catImagePreviewUrl.startsWith("blob:")) URL.revokeObjectURL(catImagePreviewUrl);
    };
  }, [catImagePreviewUrl]);

  useEffect(() => {
    return () => {
      if (litterImagePreviewUrl.startsWith("blob:")) URL.revokeObjectURL(litterImagePreviewUrl);
    };
  }, [litterImagePreviewUrl]);

  useEffect(() => {
    function handleHashChange() {
      const nextSection = getSectionFromHash();
      if (nextSection !== activeSection) {
        if (
          (catDirty || litterDirty) &&
          !window.confirm("当前表单有未保存修改，确定切换模块吗？")
        ) {
          window.history.replaceState(null, "", SECTION_HASHES[activeSection]);
          window.dispatchEvent(new HashChangeEvent("hashchange"));
          return;
        }
        setSelectedCat(null);
        setSelectedLitter(null);
        setCatEditorMode(null);
        setLitterEditorMode(null);
        setNotice("");
        setError("");
      }
      setActiveHash(window.location.hash);
      setActiveSection(nextSection);
    }

    window.addEventListener("hashchange", handleHashChange);
    return () => window.removeEventListener("hashchange", handleHashChange);
  }, [activeSection, catDirty, litterDirty]);

  function openCreateCat(section: SectionKey) {
    if (catDirty && !confirm("当前猫咪表单有未保存修改，确定新建吗？")) return;
    setActiveSection(section);
    setSelectedCat(null);
    const next = createEmptyCatDraft(section);
    setCatDraft(next);
    setCatBaseline(serializeDraft(next));
    clearPendingCatImage();
    setCatEditorMode("create");
    setConfirmingArchiveCatId("");
    setNotice("");
    setError("");
  }

  async function openEditCat(cat: CatData, section: SectionKey) {
    if (
      catDirty &&
      selectedCat?.id !== cat.id &&
      !confirm("当前猫咪表单有未保存修改，确定切换吗？")
    )
      return;
    setActiveSection(section);
    setConfirmingArchiveCatId("");
    setNotice("");
    setError("");

    try {
      const [freshCat] = await Promise.all([getCat(cat.id), loadCatImages(cat.id)]);
      const links = await listCatParentLinksSafe(cat.id);
      setParentLinksByCatId((current) => ({ ...current, [cat.id]: links }));
      setSelectedCat(freshCat);
      const next = toCatDraft(freshCat);
      setCatDraft(next);
      setCatBaseline(serializeDraft(next));
      clearPendingCatImage();
      setCatEditorMode("edit");
    } catch (selectError) {
      setError(getErrorMessage(selectError));
    }
  }

  async function selectCat(cat: CatData, section: SectionKey) {
    if (
      catDirty &&
      selectedCat?.id !== cat.id &&
      !confirm("当前猫咪表单有未保存修改，确定切换吗？")
    )
      return;
    setActiveSection(section);
    setCatEditorMode(null);
    setConfirmingArchiveCatId("");
    setNotice("");
    setError("");

    try {
      const [freshCat] = await Promise.all([getCat(cat.id), loadCatImages(cat.id)]);
      const links = await listCatParentLinksSafe(cat.id);
      setParentLinksByCatId((current) => ({ ...current, [cat.id]: links }));
      setSelectedCat(freshCat);
    } catch (selectError) {
      setError(getErrorMessage(selectError));
    }
  }

  async function loadCatImages(catId: string) {
    const mediaList = await listAllPages((page) =>
      listMedia({
        kind: "image",
        ownerId: catId,
        ownerType: "cat",
        page,
        pageSize: 100,
        status: "active",
      }),
    );
    const sorted = sortMediaByBinding(mediaList, "cat", catId);
    setCatImagesByCatId((current) => ({ ...current, [catId]: sorted }));
    return sorted;
  }

  async function listCatParentLinksSafe(catId: string) {
    try {
      return await listCatParentLinks(catId);
    } catch {
      return [];
    }
  }

  function handleCatImageSelected(file: File | null) {
    clearPendingCatImage();
    if (!file) return;
    setPendingCatImageFile(file);
    setCatImagePreviewUrl(URL.createObjectURL(file));
    setCatImageUploadState("pending");
  }

  function clearPendingCatImage() {
    setPendingCatImageFile(null);
    setCatImagePreviewUrl((current) => {
      if (current.startsWith("blob:")) URL.revokeObjectURL(current);
      return "";
    });
    setCatImageUploadState("idle");
  }

  async function uploadPendingCatImage(catId: string) {
    if (!pendingCatImageFile) return null;
    setCatImageUploadState("uploading");
    const media = await uploadCatImage(catId, pendingCatImageFile);
    setPendingCatImageFile(null);
    setCatImagePreviewUrl(media.thumbnailUrl || media.sourceUrl);
    setCatImageUploadState("uploaded");
    await loadCatImages(catId);
    return media;
  }

  async function loadLitterImages(litterId: string) {
    const mediaList = await listAllPages((page) =>
      listMedia({
        kind: "image",
        ownerId: litterId,
        ownerType: "litter",
        page,
        pageSize: 100,
        status: "active",
      }),
    );
    const sorted = sortMediaByBinding(mediaList, "litter", litterId);
    setLitterImagesByLitterId((current) => ({ ...current, [litterId]: sorted }));
    return sorted;
  }

  async function loadLitterKittens(litterId: string) {
    try {
      const profiles = await listLitterKittens(litterId);
      setLitterKittensByLitterId((current) => ({ ...current, [litterId]: profiles }));
      return profiles;
    } catch {
      return [];
    }
  }

  function handleLitterImageSelected(file: File | null) {
    clearPendingLitterImage();
    if (!file) return;
    setPendingLitterImageFile(file);
    setLitterImagePreviewUrl(URL.createObjectURL(file));
    setLitterImageUploadState("pending");
  }

  function clearPendingLitterImage() {
    setPendingLitterImageFile(null);
    setLitterImagePreviewUrl((current) => {
      if (current.startsWith("blob:")) URL.revokeObjectURL(current);
      return "";
    });
    setLitterImageUploadState("idle");
  }

  async function uploadPendingLitterImage(litterId: string) {
    if (!pendingLitterImageFile) return null;
    setLitterImageUploadState("uploading");
    const media = await uploadLitterImage(litterId, pendingLitterImageFile);
    setPendingLitterImageFile(null);
    setLitterImagePreviewUrl(media.thumbnailUrl || media.sourceUrl);
    setLitterImageUploadState("uploaded");
    await loadLitterImages(litterId);
    return media;
  }

  async function handleCatSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setIsSaving(true);
    setError("");
    setNotice("");

    try {
      const payload = toCatPayload(catDraft, selectedCat, activeSection);
      let savedCat: CatData;

      if (catEditorMode === "edit" && selectedCat) {
        savedCat = await updateCat(selectedCat.id, payload);
      } else if (activeSection === "kittens") {
        savedCat = await createCatWithKittenProfile({
          cat: payload as CreateCatRequest,
          kittenProfile: toKittenProfilePayload(catDraft),
        });
      } else if (activeSection === "studs") {
        savedCat = await createCatWithBreedingProfile({
          breedingProfile: toBreedingProfilePayload(catDraft),
          cat: payload as CreateCatRequest,
        });
      } else {
        savedCat = await createCat(payload as CreateCatRequest);
      }

      if (catEditorMode === "edit" && activeSection === "kittens") {
        await saveKittenProfile(savedCat.id, catDraft, selectedCat?.kittenProfile ?? null);
      }
      if (catEditorMode === "edit" && activeSection === "studs") {
        await saveBreedingProfile(savedCat.id, catDraft, selectedCat?.breedingProfile ?? null);
      }
      if (pendingCatImageFile) {
        await uploadPendingCatImage(savedCat.id);
      } else {
        await loadCatImages(savedCat.id);
      }

      const fresh = await getCat(savedCat.id);
      setSelectedCat(fresh);
      const next = toCatDraft(fresh);
      setCatDraft(next);
      setCatBaseline(serializeDraft(next));
      setCatEditorMode("edit");
      setNotice(catEditorMode === "edit" ? "猫咪资料已更新" : "猫咪已新增");
      await loadData();
    } catch (saveError) {
      setError(getErrorMessage(saveError));
    } finally {
      setIsSaving(false);
    }
  }

  async function saveKittenProfile(
    catId: string,
    draft: CatDraft,
    existing: CatData["kittenProfile"],
  ) {
    const payload = toKittenProfilePayload(draft);
    if (existing) await updateKittenProfile(catId, payload);
    else await createKittenProfile(catId, payload);
  }

  async function saveBreedingProfile(
    catId: string,
    draft: CatDraft,
    existing: BreedingCatProfileData | null,
  ) {
    const payload = toBreedingProfilePayload(draft);
    if (existing) await updateBreedingProfile(catId, payload);
    else await createBreedingProfile(catId, payload);
  }

  async function handleArchiveCat(cat: CatData) {
    if (confirmingArchiveCatId !== cat.id) {
      setConfirmingArchiveCatId(cat.id);
      setNotice(`再次点击“确认归档”以归档 ${cat.name}`);
      return;
    }

    setIsSaving(true);
    setError("");
    setNotice("");
    try {
      const archivedCat = await archiveCat(cat.id);
      setSelectedCat(archivedCat);
      setCatEditorMode(null);
      setConfirmingArchiveCatId("");
      setNotice("猫咪已归档");
      await loadData();
    } catch (archiveError) {
      setError(getErrorMessage(archiveError));
    } finally {
      setIsSaving(false);
    }
  }

  function openCreateLitter() {
    if (litterDirty && !confirm("当前窝次表单有未保存修改，确定新建吗？")) return;
    litterCreateRequestRef.current = null;
    setActiveSection("litters");
    setSelectedLitter(null);
    const next = {
      ...DEFAULT_LITTER_DRAFT,
      fatherCatId: activeCats.find((cat) => cat.gender === "male")?.id ?? activeCats[0]?.id ?? "",
      motherCatId:
        activeCats.find((cat) => cat.gender === "female")?.id ??
        activeCats.find((cat) => cat.id !== activeCats[0]?.id)?.id ??
        "",
    };
    setLitterDraft(next);
    setLitterBaseline(serializeDraft(next));
    clearPendingLitterImage();
    setLitterEditorMode("create");
    setNotice("");
    setError("");
  }

  async function openEditLitter(litter: LitterData) {
    if (
      litterDirty &&
      selectedLitter?.id !== litter.id &&
      !confirm("当前窝次表单有未保存修改，确定切换吗？")
    )
      return;
    litterCreateRequestRef.current = null;
    setActiveSection("litters");
    setNotice("");
    setError("");
    try {
      const freshLitter = await getLitter(litter.id);
      setSelectedLitter(freshLitter);
      const next = toLitterDraft(freshLitter);
      setLitterDraft(next);
      setLitterBaseline(serializeDraft(next));
      clearPendingLitterImage();
      setLitterEditorMode("edit");
      await Promise.all([loadLitterImages(freshLitter.id), loadLitterKittens(freshLitter.id)]);
    } catch (selectError) {
      setError(getErrorMessage(selectError));
    }
  }

  async function selectLitter(litter: LitterData) {
    if (
      litterDirty &&
      selectedLitter?.id !== litter.id &&
      !confirm("当前窝次表单有未保存修改，确定切换吗？")
    )
      return;
    setActiveSection("litters");
    setLitterEditorMode(null);
    setNotice("");
    setError("");
    try {
      const freshLitter = await getLitter(litter.id);
      setSelectedLitter(freshLitter);
      await Promise.all([loadLitterImages(freshLitter.id), loadLitterKittens(freshLitter.id)]);
    } catch (selectError) {
      setError(getErrorMessage(selectError));
    }
  }

  async function handleLitterSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setIsSaving(true);
    setError("");
    setNotice("");
    try {
      const payload = toLitterPayload(litterDraft);
      const isCreate = litterEditorMode !== "edit";
      const payloadSignature = JSON.stringify(payload);
      if (
        isCreate &&
        litterCreateRequestRef.current?.payload !== payloadSignature
      ) {
        litterCreateRequestRef.current = { payload: payloadSignature, key: crypto.randomUUID() };
      }
      const savedLitter =
        !isCreate && selectedLitter
          ? await updateLitter(selectedLitter.id, payload)
          : await createLitter(payload as CreateLitterRequest, litterCreateRequestRef.current!.key);

      setSelectedLitter(savedLitter);
      if (isCreate) {
        setLitterEditorMode("edit");
        litterCreateRequestRef.current = null;
      }
      if (pendingLitterImageFile) await uploadPendingLitterImage(savedLitter.id);
      else await loadLitterImages(savedLitter.id);
      await loadLitterKittens(savedLitter.id);
      const next = toLitterDraft(savedLitter);
      setLitterDraft(next);
      setLitterBaseline(serializeDraft(next));
      setLitterEditorMode("edit");
      litterCreateRequestRef.current = null;
      setNotice(isCreate ? "窝次已新增" : "窝次资料已更新");
      await loadData();
    } catch (saveError) {
      setError(getErrorMessage(saveError));
    } finally {
      setIsSaving(false);
    }
  }

  async function updateCatMediaBinding(
    media: MediaAssetData,
    patch: { usage?: string; sortOrder?: number; visibility?: string },
  ) {
    if (!selectedCat) return;
    const binding = media.bindings.find(
      (item) => item.ownerType === "cat" && item.ownerId === selectedCat.id && !item.deletedAt,
    );
    setIsSaving(true);
    setError("");
    try {
      if (binding) {
        await updateMediaBinding(media.id, binding.id, patch);
      } else {
        await createMediaBinding(media.id, {
          ownerId: selectedCat.id,
          ownerType: "cat",
          sortOrder: patch.sortOrder ?? 0,
          usage: patch.usage ?? "gallery",
          visibility: patch.visibility ?? "visible",
        });
      }
      await loadCatImages(selectedCat.id);
      setNotice("图片绑定已更新");
    } catch (mediaError) {
      setError(getErrorMessage(mediaError));
    } finally {
      setIsSaving(false);
    }
  }

  async function removeCatMediaBinding(media: MediaAssetData) {
    if (!selectedCat) return;
    const binding = media.bindings.find(
      (item) => item.ownerType === "cat" && item.ownerId === selectedCat.id && !item.deletedAt,
    );
    if (!binding) return;
    setIsSaving(true);
    setError("");
    try {
      await archiveMediaBinding(media.id, binding.id);
      await loadCatImages(selectedCat.id);
      setNotice("图片已从当前猫咪移除");
    } catch (mediaError) {
      setError(getErrorMessage(mediaError));
    } finally {
      setIsSaving(false);
    }
  }

  async function replaceCatMediaBinding(media: MediaAssetData, file: File) {
    if (!selectedCat || isSaving) return;
    if (catDirty) {
      setError("请先保存猫咪资料，再替换图片");
      return;
    }
    const catId = selectedCat.id;
    const binding = media.bindings.find(
      (item) => item.ownerType === "cat" && item.ownerId === catId && !item.deletedAt,
    );
    if (!binding) return;
    setIsSaving(true);
    setError("");
    setNotice("");
    let uploaded = false;
    let referencesUpdated = false;
    let errorMessage = "";
    try {
      const replacement = await uploadCatImage(catId, file, {
        usage: binding.usage,
        sortOrder: binding.sortOrder,
        bindingVisibility: binding.visibility,
      });
      uploaded = true;
      const freshCat = await getCat(catId);
      const storyJson = isRecord(freshCat.storyJson) ? freshCat.storyJson : {};
      const imagePresentation = replaceImagePresentationReferences(
        readImagePresentation(freshCat),
        media.id,
        replacement.id,
      );
      const updatedCat = await updateCat(catId, {
        storyJson: removeUndefinedObject({
          ...storyJson,
          imagePresentation: compactImagePresentation(imagePresentation),
        }),
      });
      referencesUpdated = true;
      if (selectedCatIdRef.current === catId) {
        const completeCat = {
          ...freshCat,
          ...updatedCat,
          breedingProfile: freshCat.breedingProfile,
          kittenProfile: freshCat.kittenProfile,
        };
        setSelectedCat(completeCat);
        setCatDraft((current) => ({
          ...current,
          imagePresentation: replaceImagePresentationReferences(
            current.imagePresentation,
            media.id,
            replacement.id,
          ),
        }));
        setCatBaseline(serializeDraft(toCatDraft(completeCat)));
      }
      await archiveMediaBinding(media.id, binding.id);
    } catch (mediaError) {
      errorMessage = !uploaded
        ? getErrorMessage(mediaError)
        : !referencesUpdated
          ? `新图片已上传，但档案引用未更新：${getErrorMessage(mediaError)}。旧图片仍保留，请手动移除新图片绑定。`
          : `新图片已启用，但旧图片未能移除：${getErrorMessage(mediaError)}。请手动移除旧图片绑定。`;
    } finally {
      try {
        const [freshCat] = await Promise.all([getCat(catId), loadCatImages(catId)]);
        setCats((current) => current.map((cat) => (cat.id === catId ? freshCat : cat)));
        if (selectedCatIdRef.current === catId) {
          setSelectedCat(freshCat);
          setCatBaseline(serializeDraft(toCatDraft(freshCat)));
        }
      } catch (refreshError) {
        errorMessage += ` 图片列表刷新失败：${getErrorMessage(refreshError)}`;
      }
      if (errorMessage) setError(errorMessage.trim());
      else setNotice("猫咪图片已替换");
      setIsSaving(false);
    }
  }

  async function addCatGalleryImages(files: File[]) {
    if (!selectedCat || isSaving || files.length === 0) return;
    if (catDirty) {
      setError("请先保存猫咪资料，再添加相册图片");
      return;
    }
    const catId = selectedCat.id;
    let nextSortOrder = 0;
    for (const media of selectedCatImages) {
      for (const binding of media.bindings) {
        if (binding.ownerType === "cat" && binding.ownerId === catId) {
          nextSortOrder = Math.max(nextSortOrder, binding.sortOrder + 1);
        }
      }
    }
    setIsSaving(true);
    setError("");
    setNotice("");
    let uploaded = 0;
    let errorMessage = "";
    try {
      for (const file of files) {
        await uploadCatImage(catId, file, {
          usage: "gallery",
          sortOrder: nextSortOrder + uploaded,
        });
        uploaded += 1;
      }
    } catch (uploadError) {
      errorMessage = `已加入 ${uploaded} 张；第 ${uploaded + 1} 张上传失败：${getErrorMessage(uploadError)}。其余图片未上传。`;
    } finally {
      try {
        const [freshCat] = await Promise.all([getCat(catId), loadCatImages(catId)]);
        setCats((current) => current.map((cat) => (cat.id === catId ? freshCat : cat)));
        setSelectedCat((current) => (current?.id === catId ? freshCat : current));
      } catch (refreshError) {
        errorMessage += ` 图片列表刷新失败：${getErrorMessage(refreshError)}`;
      }
      if (errorMessage) setError(errorMessage.trim());
      else setNotice(`已加入 ${uploaded} 张相册图片`);
      setIsSaving(false);
    }
  }

  async function updateLitterMediaBinding(
    media: MediaAssetData,
    patch: { usage?: string; sortOrder?: number; visibility?: string },
  ) {
    if (!selectedLitter) return;
    const binding = media.bindings.find(
      (item) =>
        item.ownerType === "litter" && item.ownerId === selectedLitter.id && !item.deletedAt,
    );
    if (!binding) return;
    setIsSaving(true);
    setError("");
    try {
      await updateMediaBinding(media.id, binding.id, patch);
      await loadLitterImages(selectedLitter.id);
      setNotice("窝次图片设置已更新");
    } catch (mediaError) {
      setError(getErrorMessage(mediaError));
    } finally {
      setIsSaving(false);
    }
  }

  async function removeLitterMediaBinding(media: MediaAssetData) {
    if (!selectedLitter) return;
    const binding = media.bindings.find(
      (item) =>
        item.ownerType === "litter" && item.ownerId === selectedLitter.id && !item.deletedAt,
    );
    if (!binding) return;
    setIsSaving(true);
    setError("");
    try {
      await archiveMediaBinding(media.id, binding.id);
      await loadLitterImages(selectedLitter.id);
      setNotice("图片已从当前窝次移除");
    } catch (mediaError) {
      setError(getErrorMessage(mediaError));
    } finally {
      setIsSaving(false);
    }
  }

  async function replaceLitterMediaBinding(media: MediaAssetData, file: File) {
    if (!selectedLitter || isSaving) return;
    const litterId = selectedLitter.id;
    const binding = media.bindings.find(
      (item) => item.ownerType === "litter" && item.ownerId === litterId && !item.deletedAt,
    );
    if (!binding) return;
    setIsSaving(true);
    setError("");
    setNotice("");
    let uploaded = false;
    let errorMessage = "";
    try {
      await uploadLitterImage(litterId, file, {
        usage: binding.usage,
        sortOrder: binding.sortOrder,
        bindingVisibility: binding.visibility,
      });
      uploaded = true;
      await archiveMediaBinding(media.id, binding.id);
    } catch (mediaError) {
      errorMessage = uploaded
        ? `新图片已上传，但旧图片未能移除：${getErrorMessage(mediaError)}。请手动移除旧图片绑定。`
        : getErrorMessage(mediaError);
    } finally {
      try {
        await loadLitterImages(litterId);
      } catch (refreshError) {
        errorMessage += ` 图片列表刷新失败：${getErrorMessage(refreshError)}`;
      }
      if (errorMessage) setError(errorMessage.trim());
      else setNotice("窝次图片已替换");
      setIsSaving(false);
    }
  }

  return (
    <PageContainer>
      {(["kittens", "litters", "studs", "cats"] as SectionKey[]).includes(activeSection) ? (
        <div className="toolbar">
          <div>
            <p className="eyebrow">CATTERY</p>
            <h2>{SECTION_TITLES[activeSection]}</h2>
            <p className="muted compact">管理猫咪档案、窝次和图片。</p>
          </div>
          <div className="toolbar-actions">
            <button className="secondary-button" type="button" onClick={loadData}>
              刷新
            </button>
          </div>
        </div>
      ) : null}

      {activeSection !== "media" && notice ? <div className="notice">{notice}</div> : null}
      {activeSection !== "media" && error ? <div className="error-banner">{error}</div> : null}
      {activeSection !== "media" && isLoading ? <p className="muted">正在加载真实数据...</p> : null}

      {activeSection === "dashboard" && <DashboardPage />}
      {activeSection === "kittens" && (
        <CatManagementWorkspace
          cats={kittens}
          catDraft={catDraft}
          catDirty={catDirty}
          catEditorMode={catEditorMode}
          confirmingArchiveCatId={confirmingArchiveCatId}
          imagePreviewUrl={catImagePreviewUrl}
          imageUploadState={catImageUploadState}
          includeArchived={includeArchivedCats}
          isSaving={isSaving}
          litters={litters}
          mode="kittens"
          parentLinks={selectedCat ? (parentLinksByCatId[selectedCat.id] ?? []) : []}
          selectedCat={selectedCat}
          selectedCatImages={selectedCatImages}
          onArchive={handleArchiveCat}
          onCancel={() => setCatEditorMode(null)}
          onChange={setCatDraft}
          onEdit={(cat) => openEditCat(cat, "kittens")}
          onImageChange={handleCatImageSelected}
          onGalleryAdd={addCatGalleryImages}
          onMediaBindingChange={updateCatMediaBinding}
          onMediaBindingRemove={removeCatMediaBinding}
          onMediaBindingReplace={replaceCatMediaBinding}
          onNew={() => openCreateCat("kittens")}
          onSelect={(cat) => selectCat(cat, "kittens")}
          onSubmit={handleCatSubmit}
          onToggleArchived={setIncludeArchivedCats}
        />
      )}
      {activeSection === "litters" && (
        <LitterWorkspace
          activeCats={activeCats}
          draft={litterDraft}
          editorMode={litterEditorMode}
          imagePreviewUrl={litterImagePreviewUrl}
          imageUploadState={litterImageUploadState}
          includeArchived={includeArchivedLitters}
          isSaving={isSaving}
          kittens={selectedLitter ? (litterKittensByLitterId[selectedLitter.id] ?? []) : []}
          litters={litters}
          selectedImages={selectedLitterImages}
          selectedLitter={selectedLitter}
          onCancel={() => setLitterEditorMode(null)}
          onChange={setLitterDraft}
          onEdit={openEditLitter}
          onImageChange={handleLitterImageSelected}
          onMediaBindingChange={updateLitterMediaBinding}
          onMediaBindingRemove={removeLitterMediaBinding}
          onMediaBindingReplace={replaceLitterMediaBinding}
          onNew={openCreateLitter}
          onSelect={selectLitter}
          onSubmit={handleLitterSubmit}
          onToggleArchived={setIncludeArchivedLitters}
        />
      )}
      {activeSection === "studs" && (
        <CatManagementWorkspace
          cats={studs}
          catDraft={catDraft}
          catDirty={catDirty}
          catEditorMode={catEditorMode}
          confirmingArchiveCatId={confirmingArchiveCatId}
          imagePreviewUrl={catImagePreviewUrl}
          imageUploadState={catImageUploadState}
          includeArchived={includeArchivedCats}
          isSaving={isSaving}
          litters={litters}
          mode="studs"
          parentLinks={selectedCat ? (parentLinksByCatId[selectedCat.id] ?? []) : []}
          selectedCat={selectedCat}
          selectedCatImages={selectedCatImages}
          onArchive={handleArchiveCat}
          onCancel={() => setCatEditorMode(null)}
          onChange={setCatDraft}
          onEdit={(cat) => openEditCat(cat, "studs")}
          onImageChange={handleCatImageSelected}
          onGalleryAdd={addCatGalleryImages}
          onMediaBindingChange={updateCatMediaBinding}
          onMediaBindingRemove={removeCatMediaBinding}
          onMediaBindingReplace={replaceCatMediaBinding}
          onNew={() => openCreateCat("studs")}
          onSelect={(cat) => selectCat(cat, "studs")}
          onSubmit={handleCatSubmit}
          onToggleArchived={setIncludeArchivedCats}
        />
      )}
      {activeSection === "cats" && (
        <CatManagementWorkspace
          cats={generalCats}
          catDraft={catDraft}
          catDirty={catDirty}
          catEditorMode={catEditorMode}
          confirmingArchiveCatId={confirmingArchiveCatId}
          imagePreviewUrl={catImagePreviewUrl}
          imageUploadState={catImageUploadState}
          includeArchived={includeArchivedCats}
          isSaving={isSaving}
          litters={litters}
          mode="cats"
          parentLinks={selectedCat ? (parentLinksByCatId[selectedCat.id] ?? []) : []}
          selectedCat={selectedCat}
          selectedCatImages={selectedCatImages}
          onArchive={handleArchiveCat}
          onCancel={() => setCatEditorMode(null)}
          onChange={setCatDraft}
          onEdit={(cat) => openEditCat(cat, "cats")}
          onImageChange={handleCatImageSelected}
          onGalleryAdd={addCatGalleryImages}
          onMediaBindingChange={updateCatMediaBinding}
          onMediaBindingRemove={removeCatMediaBinding}
          onMediaBindingReplace={replaceCatMediaBinding}
          onNew={() => openCreateCat("cats")}
          onSelect={(cat) => selectCat(cat, "cats")}
          onSubmit={handleCatSubmit}
          onToggleArchived={setIncludeArchivedCats}
        />
      )}
      {activeSection === "media" && (
        <MediaManagementPanel cats={cats} fixedPages={fixedPages} litters={litters} />
      )}
      {activeSection === "fixedPages" && (
        <FixedPagesPanel
          isLoading={isLoading}
          pages={fixedPages}
          requestedSlug={getFixedPageSlugFromHash(activeHash)}
          onReload={loadData}
        />
      )}
      {activeSection === "communityModeration" && <CommunityModerationPanel initialView="posts" />}
      {activeSection === "communityComments" && <CommunityModerationPanel initialView="comments" />}
      {activeSection === "parentUsers" && <ParentUsersPanel />}
      {activeSection === "parentApplications" && <ParentApplicationsPanel />}
      {activeSection === "selectionApplications" && <SelectionApplicationsPanel />}
    </PageContainer>
  );
}

function CatManagementWorkspace({
  cats,
  catDraft,
  catDirty,
  catEditorMode,
  confirmingArchiveCatId,
  imagePreviewUrl,
  imageUploadState,
  includeArchived,
  isSaving,
  litters,
  mode,
  parentLinks,
  selectedCat,
  selectedCatImages,
  onArchive,
  onCancel,
  onChange,
  onEdit,
  onImageChange,
  onGalleryAdd,
  onMediaBindingChange,
  onMediaBindingRemove,
  onMediaBindingReplace,
  onNew,
  onSelect,
  onSubmit,
  onToggleArchived,
}: {
  cats: CatData[];
  catDraft: CatDraft;
  catDirty: boolean;
  catEditorMode: EditorMode;
  confirmingArchiveCatId: string;
  imagePreviewUrl: string;
  imageUploadState: ImageUploadState;
  includeArchived: boolean;
  isSaving: boolean;
  litters: LitterData[];
  mode: "kittens" | "studs" | "cats";
  parentLinks: ParentCatLinkData[];
  selectedCat: CatData | null;
  selectedCatImages: MediaAssetData[];
  onArchive: (cat: CatData) => void;
  onCancel: () => void;
  onChange: (draft: CatDraft) => void;
  onEdit: (cat: CatData) => void;
  onImageChange: (file: File | null) => void;
  onGalleryAdd: (files: File[]) => void;
  onMediaBindingChange: (
    media: MediaAssetData,
    patch: { usage?: string; sortOrder?: number; visibility?: string },
  ) => void;
  onMediaBindingRemove: (media: MediaAssetData) => void;
  onMediaBindingReplace: (media: MediaAssetData, file: File) => void;
  onNew: () => void;
  onSelect: (cat: CatData) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  onToggleArchived: (value: boolean) => void;
}) {
  const title = mode === "kittens" ? "小猫管理" : mode === "studs" ? "种猫管理" : "其它猫咪";
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState("");
  const [visibility, setVisibility] = useState("");
  const [page, setPage] = useState(1);
  const statusOptions =
    mode === "kittens"
      ? KITTEN_STATUS_OPTIONS
      : mode === "studs"
        ? REPRODUCTIVE_STATE_OPTIONS
        : CAT_STATUS_OPTIONS;
  const filteredCats = cats.filter((cat) => {
    const searchable =
      `${cat.name} ${cat.color ?? ""} ${cat.personality ?? ""}`.toLocaleLowerCase();
    const actualStatus =
      mode === "kittens"
        ? cat.kittenProfile?.saleStatus
        : mode === "studs"
          ? cat.breedingProfile?.reproductiveState
          : cat.lifecycleStatus;
    return (
      searchable.includes(query.trim().toLocaleLowerCase()) &&
      (!status || actualStatus === status) &&
      (!visibility || cat.visibility === visibility)
    );
  });
  const pageSize = 20;
  const totalPages = Math.max(1, Math.ceil(filteredCats.length / pageSize));
  const currentPage = Math.min(page, totalPages);
  const visibleCats = filteredCats.slice((currentPage - 1) * pageSize, currentPage * pageSize);
  return (
    <section className="management-grid wide-detail">
      <div className="table-panel">
        <div className="section-heading">
          <div>
            <p className="eyebrow">
              {mode === "studs" ? "Studs" : mode === "kittens" ? "Kittens" : "Cats"}
            </p>
            <h3>{title}</h3>
          </div>
          <div className="table-actions">
            <label className="toggle-row">
              <input
                checked={includeArchived}
                type="checkbox"
                onChange={(event) => onToggleArchived(event.target.checked)}
              />
              显示归档
            </label>
            <button type="button" onClick={onNew}>
              新增
            </button>
          </div>
        </div>
        <div className="filter-bar">
          <label>
            搜索猫咪
            <input
              value={query}
              onChange={(event) => {
                setQuery(event.target.value);
                setPage(1);
              }}
              placeholder="名字、颜色或性格"
            />
          </label>
          <SelectField
            label="状态筛选"
            options={[{ label: "全部状态", value: "" }, ...statusOptions]}
            value={status}
            onChange={(value) => {
              setStatus(value);
              setPage(1);
            }}
          />
          <SelectField
            label="可见性筛选"
            options={[{ label: "全部可见性", value: "" }, ...VISIBILITY_OPTIONS]}
            value={visibility}
            onChange={(value) => {
              setVisibility(value);
              setPage(1);
            }}
          />
        </div>
        <p className="muted compact">
          共 {filteredCats.length} 只 · 第 {currentPage} / {totalPages} 页
        </p>
        <div className="table-scroll">
          <table>
            <thead>
              <tr>
                <th>封面</th>
                <th>名字</th>
                <th>状态</th>
                {mode === "kittens" ? <th>级别</th> : null}
                {mode === "kittens" ? <th>窝次 / 父母</th> : null}
                {mode === "studs" ? <th>繁育角色</th> : null}
                <th>家长/归属</th>
                <th>可见性</th>
                <th>图片</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {visibleCats.map((cat) => (
                <tr key={cat.id} className={cat.deletedAt ? "archived-row" : ""}>
                  <td>
                    <CatThumb cat={cat} />
                  </td>
                  <td>
                    <strong>{cat.name}</strong>
                    <br />
                    <span className="muted">{cat.color || "未填颜色"}</span>
                  </td>
                  <td>{formatCatStatus(cat, mode)}</td>
                  {mode === "kittens" ? (
                    <td>{formatOption(cat.grade ?? "", CAT_GRADE_OPTIONS)}</td>
                  ) : null}
                  {mode === "kittens" ? (
                    <td>
                      {cat.kittenProfile?.litter?.name ?? "-"}
                      <br />
                      <span className="muted">
                        {cat.kittenProfile?.litter?.fatherCat?.name ?? "父未填"} /{" "}
                        {cat.kittenProfile?.litter?.motherCat?.name ?? "母未填"}
                      </span>
                    </td>
                  ) : null}
                  {mode === "studs" ? (
                    <td>
                      {cat.breedingProfile?.category ?? "-"}
                      <br />
                      <span className="muted">{cat.breedingProfile?.reproductiveState ?? "-"}</span>
                    </td>
                  ) : null}
                  <td>{formatParentOwnership(cat)}</td>
                  <td>{formatOption(cat.visibility, VISIBILITY_OPTIONS)}</td>
                  <td>{cat.mediaAssets.length}</td>
                  <td>
                    <div className="table-actions">
                      <button
                        className="secondary-button small-button"
                        type="button"
                        onClick={() => onSelect(cat)}
                      >
                        查看
                      </button>
                      {!cat.deletedAt ? (
                        <button className="small-button" type="button" onClick={() => onEdit(cat)}>
                          编辑
                        </button>
                      ) : null}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="form-actions">
          <button
            className="secondary-button"
            disabled={currentPage <= 1}
            type="button"
            onClick={() => setPage(currentPage - 1)}
          >
            上一页
          </button>
          <button
            className="secondary-button"
            disabled={currentPage >= totalPages}
            type="button"
            onClick={() => setPage(currentPage + 1)}
          >
            下一页
          </button>
        </div>
      </div>
      <aside className="detail-panel" aria-label={`${title}详情`}>
        {catEditorMode ? (
          <CatEditor
            draft={catDraft}
            imagePreviewUrl={imagePreviewUrl}
            imageUploadState={imageUploadState}
            isDirty={catDirty}
            isSaving={isSaving}
            litters={litters}
            mode={mode}
            selectedCat={selectedCat}
            selectedCatImages={selectedCatImages}
            onCancel={onCancel}
            onChange={onChange}
            onImageChange={onImageChange}
            onGalleryAdd={onGalleryAdd}
            onMediaBindingChange={onMediaBindingChange}
            onMediaBindingRemove={onMediaBindingRemove}
            onMediaBindingReplace={onMediaBindingReplace}
            onSubmit={onSubmit}
          />
        ) : selectedCat ? (
          <CatDetail
            cat={selectedCat}
            confirmingArchiveCatId={confirmingArchiveCatId}
            images={selectedCatImages}
            parentLinks={parentLinks}
            onArchive={onArchive}
            onEdit={onEdit}
          />
        ) : (
          <div className="empty-state">
            <strong>选择一只猫查看详情</strong>
            <button type="button" onClick={onNew}>
              新增
            </button>
          </div>
        )}
      </aside>
    </section>
  );
}

function CatEditor({
  draft,
  imagePreviewUrl,
  imageUploadState,
  isDirty,
  isSaving,
  litters,
  mode,
  selectedCat,
  selectedCatImages,
  onCancel,
  onChange,
  onImageChange,
  onGalleryAdd,
  onMediaBindingChange,
  onMediaBindingRemove,
  onMediaBindingReplace,
  onSubmit,
}: {
  draft: CatDraft;
  imagePreviewUrl: string;
  imageUploadState: ImageUploadState;
  isDirty: boolean;
  isSaving: boolean;
  litters: LitterData[];
  mode: "kittens" | "studs" | "cats";
  selectedCat: CatData | null;
  selectedCatImages: MediaAssetData[];
  onCancel: () => void;
  onChange: (draft: CatDraft) => void;
  onImageChange: (file: File | null) => void;
  onGalleryAdd: (files: File[]) => void;
  onMediaBindingChange: (
    media: MediaAssetData,
    patch: { usage?: string; sortOrder?: number; visibility?: string },
  ) => void;
  onMediaBindingRemove: (media: MediaAssetData) => void;
  onMediaBindingReplace: (media: MediaAssetData, file: File) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
}) {
  return (
    <form className="form-stack" onSubmit={onSubmit}>
      <div className="section-heading">
        <div>
          <p className="eyebrow">{selectedCat ? "Edit Cat" : "New Cat"}</p>
          <h3>{mode === "kittens" ? "小猫档案" : mode === "studs" ? "种猫档案" : "猫咪档案"}</h3>
        </div>
        {isDirty ? <span className="status-badge status-pinned">未保存</span> : null}
      </div>
      <div className="editor-section-body">
        <h4>基础信息</h4>
        <label>
          名字
          <input
            required
            value={draft.name}
            onChange={(event) => onChange({ ...draft, name: event.target.value })}
          />
        </label>
        <div className="form-grid">
          <SelectField
            label="性别"
            options={GENDER_OPTIONS}
            value={draft.gender}
            onChange={(value) => onChange({ ...draft, gender: value })}
          />
          <label>
            生日
            <input
              inputMode="numeric"
              placeholder="YYYY-MM-DD"
              value={draft.birthday}
              onChange={(event) => onChange({ ...draft, birthday: event.target.value })}
            />
          </label>
        </div>
        {mode === "kittens" ? (
          <SelectField
            label="级别"
            options={CAT_GRADE_OPTIONS}
            value={draft.grade}
            onChange={(value) => onChange({ ...draft, grade: value as CatDraft["grade"] })}
          />
        ) : null}
        <div className="form-grid">
          <label>
            颜色
            <input
              value={draft.color}
              onChange={(event) => onChange({ ...draft, color: event.target.value })}
            />
          </label>
          <SelectField
            label="生命周期"
            options={CAT_STATUS_OPTIONS}
            value={draft.lifecycleStatus}
            onChange={(value) => onChange({ ...draft, lifecycleStatus: value })}
          />
        </div>
        <SelectField
          label="可见性"
          options={VISIBILITY_OPTIONS}
          value={draft.visibility}
          onChange={(value) => onChange({ ...draft, visibility: value as Visibility })}
        />
      </div>

      {mode === "kittens" ? (
        <div className="editor-section-body">
          <h4>小猫与窝次</h4>
          <div className="form-grid">
            <SelectField
              label="所属窝次"
              options={[
                { label: "请选择窝次", value: "" },
                ...litters.map((litter) => ({ label: litter.name, value: litter.id })),
              ]}
              value={draft.kittenLitterId}
              onChange={(value) => onChange({ ...draft, kittenLitterId: value })}
            />
            <SelectField
              label="找家状态"
              options={KITTEN_STATUS_OPTIONS}
              value={draft.kittenSaleStatus}
              onChange={(value) => onChange({ ...draft, kittenSaleStatus: value })}
            />
          </div>
          <label>
            价格 / 说明
            <input
              value={draft.kittenPriceText}
              onChange={(event) => onChange({ ...draft, kittenPriceText: event.target.value })}
            />
          </label>
          <label>
            结构评分 JSON 或文本
            <textarea
              className="code-textarea"
              rows={4}
              value={draft.structureRatingRaw}
              onChange={(event) => onChange({ ...draft, structureRatingRaw: event.target.value })}
            />
          </label>
        </div>
      ) : null}

      {mode === "studs" ? (
        <div className="editor-section-body">
          <h4>种猫信息</h4>
          <div className="form-grid">
            <SelectField
              label="分类 / 角色"
              options={STUD_CATEGORY_OPTIONS}
              value={draft.breedingCategory}
              onChange={(value) => onChange({ ...draft, breedingCategory: value })}
            />
            <SelectField
              label="繁育状态"
              options={REPRODUCTIVE_STATE_OPTIONS}
              value={draft.breedingReproductiveState}
              onChange={(value) => onChange({ ...draft, breedingReproductiveState: value })}
            />
          </div>
          <div className="form-grid">
            <label>
              状态文案
              <input
                value={draft.breedingStatusLabel}
                onChange={(event) =>
                  onChange({ ...draft, breedingStatusLabel: event.target.value })
                }
              />
            </label>
            <label>
              排序
              <input
                inputMode="numeric"
                value={draft.breedingSortOrder}
                onChange={(event) => onChange({ ...draft, breedingSortOrder: event.target.value })}
              />
            </label>
          </div>
          <label>
            特质
            <input
              value={draft.breedingTrait}
              onChange={(event) => onChange({ ...draft, breedingTrait: event.target.value })}
            />
          </label>
          <label>
            来源
            <input
              value={draft.breedingSource}
              onChange={(event) => onChange({ ...draft, breedingSource: event.target.value })}
            />
          </label>
        </div>
      ) : null}

      <div className="editor-section-body">
        <StorySectionsEditor
          value={draft.storySections}
          onChange={(storySections) => onChange({ ...draft, storySections })}
        />
      </div>

      <CatImageManager
        canAddGallery={Boolean(selectedCat)}
        draft={draft}
        imagePreviewUrl={imagePreviewUrl}
        imageUploadState={imageUploadState}
        images={selectedCatImages}
        isDirty={isDirty}
        isSaving={isSaving}
        mode={mode}
        onChange={onChange}
        onImageChange={onImageChange}
        onGalleryAdd={onGalleryAdd}
        onMediaBindingChange={onMediaBindingChange}
        onMediaBindingRemove={onMediaBindingRemove}
        onMediaBindingReplace={onMediaBindingReplace}
      />

      <FormActions isSaving={isSaving} onCancel={onCancel} />
    </form>
  );
}

function CatImageManager({
  canAddGallery,
  draft,
  imagePreviewUrl,
  imageUploadState,
  images,
  isDirty,
  isSaving,
  mode,
  onChange,
  onImageChange,
  onGalleryAdd,
  onMediaBindingChange,
  onMediaBindingRemove,
  onMediaBindingReplace,
}: {
  canAddGallery: boolean;
  draft: CatDraft;
  imagePreviewUrl: string;
  imageUploadState: ImageUploadState;
  images: MediaAssetData[];
  isDirty: boolean;
  isSaving: boolean;
  mode: "kittens" | "studs" | "cats";
  onChange: (draft: CatDraft) => void;
  onImageChange: (file: File | null) => void;
  onGalleryAdd: (files: File[]) => void;
  onMediaBindingChange: (
    media: MediaAssetData,
    patch: { usage?: string; sortOrder?: number; visibility?: string },
  ) => void;
  onMediaBindingRemove: (media: MediaAssetData) => void;
  onMediaBindingReplace: (media: MediaAssetData, file: File) => void;
}) {
  const visibleImages = images.filter((media) =>
    media.bindings.some((binding) => binding.visibility === "visible"),
  );
  return (
    <div className="cat-image-uploader">
      <div className="subsection-heading">
        <h4>图片 / 封面 / 展示参数</h4>
        <span className={`upload-state upload-state-${imageUploadState}`}>
          {formatImageState(imageUploadState)}
        </span>
      </div>
      <label>
        上传新图片
        <input
          accept="image/*"
          disabled={isSaving}
          type="file"
          onChange={(event) => {
            onImageChange(event.target.files?.[0] ?? null);
            event.currentTarget.value = "";
          }}
        />
      </label>
      <label>
        批量加入相册
        <input
          accept="image/*"
          disabled={isSaving || isDirty || !canAddGallery}
          multiple
          type="file"
          onChange={(event) => {
            const files = Array.from(event.target.files ?? []);
            if (files.length) onGalleryAdd(files);
            event.currentTarget.value = "";
          }}
        />
      </label>
      {!canAddGallery ? <p className="muted compact">先保存猫咪档案，再批量加入相册。</p> : null}
      {imagePreviewUrl ? (
        <img alt="待上传图片预览" className="cat-image-preview" src={imagePreviewUrl} />
      ) : null}
      <MediaBindingEditor
        images={images}
        onChange={onMediaBindingChange}
        onRemove={onMediaBindingRemove}
        onReplace={onMediaBindingReplace}
        disabled={isSaving}
        replaceDisabled={isDirty}
      />
      {isDirty ? <p className="muted compact">保存当前档案后可替换或批量加入相册图片。</p> : null}
      <EntryCoverEditor
        entries={
          mode === "studs"
            ? ["listCard", "breedingPlanCard", "communityProfile"]
            : ["listCard", "communityProfile"]
        }
        images={visibleImages}
        value={draft.imagePresentation.entryCoverSelections}
        onChange={(entryCoverSelections) =>
          onChange({
            ...draft,
            imagePresentation: { ...draft.imagePresentation, entryCoverSelections },
          })
        }
      />
      <DetailPresentationEditor
        images={visibleImages}
        value={draft.imagePresentation.detailImagePresentations}
        onChange={(detailImagePresentations) =>
          onChange({
            ...draft,
            imagePresentation: { ...draft.imagePresentation, detailImagePresentations },
          })
        }
      />
    </div>
  );
}

function MediaBindingEditor({
  images,
  onChange,
  onRemove,
  onReplace,
  disabled = false,
  replaceDisabled = false,
}: {
  images: MediaAssetData[];
  onChange: (
    media: MediaAssetData,
    patch: { usage?: string; sortOrder?: number; visibility?: string },
  ) => void;
  onRemove: (media: MediaAssetData) => void;
  onReplace?: (media: MediaAssetData, file: File) => void;
  disabled?: boolean;
  replaceDisabled?: boolean;
}) {
  if (images.length === 0) return <div className="cat-image-placeholder">暂无已绑定图片</div>;
  return (
    <div className="image-gallery-editor">
      {images.map((media) => {
        const binding = media.bindings[0];
        return (
          <div className="image-gallery-row" key={media.id}>
            <img
              alt={media.altText || media.title || media.id}
              src={media.thumbnailUrl || media.sourceUrl}
            />
            <div className="form-grid">
              <label>
                用途
                <select
                  disabled={disabled}
                  value={binding?.usage ?? "gallery"}
                  onChange={(event) => onChange(media, { usage: event.target.value })}
                >
                  <option value="cover">封面</option>
                  <option value="gallery">相册</option>
                </select>
              </label>
              <label>
                排序
                <input
                  disabled={disabled}
                  inputMode="numeric"
                  value={binding?.sortOrder ?? 0}
                  onChange={(event) =>
                    onChange(media, { sortOrder: Number.parseInt(event.target.value, 10) || 0 })
                  }
                />
              </label>
              <label>
                可见性
                <select
                  disabled={disabled}
                  value={binding?.visibility ?? "visible"}
                  onChange={(event) => onChange(media, { visibility: event.target.value })}
                >
                  <option value="visible">显示</option>
                  <option value="hidden">隐藏</option>
                  <option value="archived">归档</option>
                </select>
              </label>
              <button
                className="secondary-button"
                disabled={disabled}
                type="button"
                onClick={() => onRemove(media)}
              >
                移除绑定
              </button>
              {onReplace ? (
                <label>
                  替换图片
                  <input
                    accept="image/*"
                    disabled={disabled || replaceDisabled}
                    type="file"
                    onChange={(event) => {
                      const file = event.target.files?.[0];
                      if (file) onReplace(media, file);
                      event.currentTarget.value = "";
                    }}
                  />
                </label>
              ) : null}
            </div>
          </div>
        );
      })}
    </div>
  );
}

function StorySectionsEditor({
  value,
  onChange,
}: {
  value: CatStorySection[];
  onChange: (value: CatStorySection[]) => void;
}) {
  function update(index: number, patch: Partial<CatStorySection>) {
    onChange(
      value.map((section, current) => (current === index ? { ...section, ...patch } : section)),
    );
  }
  function move(index: number, offset: number) {
    const next = [...value];
    [next[index], next[index + offset]] = [next[index + offset], next[index]];
    onChange(next.map((section, sortOrder) => ({ ...section, sortOrder })));
  }
  return (
    <div className="story-sections-editor">
      <h4>猫咪介绍</h4>
      {value.map((section, index) => (
        <div className="story-section-card" key={section.id}>
          <div className="story-section-heading">
            <strong>分段 {index + 1}</strong>
            <div className="table-actions">
              <button type="button" disabled={index === 0} onClick={() => move(index, -1)}>
                上移
              </button>
              <button
                type="button"
                disabled={index === value.length - 1}
                onClick={() => move(index, 1)}
              >
                下移
              </button>
              <button
                type="button"
                onClick={() => {
                  if (window.confirm(`确定删除「${section.title || `分段 ${index + 1}`}」吗？`))
                    onChange(value.filter((item) => item.id !== section.id));
                }}
              >
                删除
              </button>
            </div>
          </div>
          <label>
            标题
            <input
              value={section.title}
              onChange={(event) => update(index, { title: event.target.value })}
            />
          </label>
          <label>
            内容
            <textarea
              rows={5}
              value={section.content}
              onChange={(event) => update(index, { content: event.target.value })}
            />
          </label>
        </div>
      ))}
      <button
        className="secondary-button"
        type="button"
        onClick={() =>
          onChange([
            ...value,
            { id: crypto.randomUUID(), title: "", content: "", sortOrder: value.length },
          ])
        }
      >
        添加介绍分段
      </button>
    </div>
  );
}

function EntryCoverEditor({
  entries,
  images,
  value,
  onChange,
}: {
  entries: CoverEntry[];
  images: MediaAssetData[];
  value?: EntryCoverSelections;
  onChange: (value: EntryCoverSelections | undefined) => void;
}) {
  const [activeEntry, setActiveEntry] = useState<CoverEntry>(entries[0]);
  useEffect(() => {
    if (!entries.includes(activeEntry)) setActiveEntry(entries[0]);
  }, [activeEntry, entries]);
  const selection = value?.[activeEntry];
  const selectedImageId = selection?.imageId ?? images[0]?.id ?? "";
  const currentCrop = selection?.cropRect ?? defaultCropRect();

  function patchSelection(patch: Partial<EntryCoverSelection> | null) {
    const next = { ...(value ?? {}) };
    if (!patch) delete next[activeEntry];
    else if (patch.imageId || selectedImageId) {
      next[activeEntry] = {
        imageId: patch.imageId ?? selectedImageId,
        cropRect: patch.cropRect ?? currentCrop,
      };
    }
    onChange(Object.keys(next).length ? next : undefined);
  }

  return (
    <div className="presentation-editor">
      <div className="subsection-heading">
        <h4>入口封面构图</h4>
      </div>
      <div className="tabs">
        {entries.map((entry) => (
          <button
            key={entry}
            className={activeEntry === entry ? "active-tab" : ""}
            type="button"
            onClick={() => setActiveEntry(entry)}
          >
            {COVER_ENTRY_META.find((item) => item.key === entry)?.label ?? entry}
          </button>
        ))}
      </div>
      <div className="form-grid">
        <SelectField
          label="展示图片"
          options={
            images.length
              ? images.map((image, index) => ({
                  label: image.title || `图片 ${index + 1}`,
                  value: image.id,
                }))
              : [{ label: "暂无图片", value: "" }]
          }
          value={selectedImageId}
          onChange={(imageId) => patchSelection({ imageId })}
        />
        <VisualCropEditor
          aspectRatio={entryAspectRatio(activeEntry)}
          cropRect={currentCrop}
          image={images.find((item) => item.id === selectedImageId)}
          mode={selection ? "crop" : "cover"}
          onChange={(cropRect) => patchSelection({ cropRect })}
        />
      </div>
      <button
        className="secondary-button small-button"
        type="button"
        onClick={() => patchSelection(null)}
      >
        重置当前入口
      </button>
    </div>
  );
}

function DetailPresentationEditor({
  images,
  value,
  onChange,
}: {
  images: MediaAssetData[];
  value?: DetailImagePresentations;
  onChange: (value: DetailImagePresentations | undefined) => void;
}) {
  const [activeImageId, setActiveImageId] = useState("");
  useEffect(() => {
    if (activeImageId && images.some((image) => image.id === activeImageId)) return;
    setActiveImageId(images[0]?.id ?? "");
  }, [activeImageId, images]);

  const image = images.find((item) => item.id === activeImageId);
  const presentation = activeImageId ? value?.[activeImageId] : undefined;
  const cropRect = presentation?.mode === "crop" ? presentation.cropRect : defaultCropRect();

  function patchPresentation(nextPresentation: DetailImagePresentations[string] | null) {
    if (!activeImageId) return;
    const next = { ...(value ?? {}) };
    if (!nextPresentation) delete next[activeImageId];
    else next[activeImageId] = nextPresentation;
    onChange(Object.keys(next).length ? next : undefined);
  }

  return (
    <div className="presentation-editor">
      <div className="subsection-heading">
        <h4>详情轮播展示参数</h4>
      </div>
      <SelectField
        label="轮播图片"
        options={
          images.length
            ? images.map((item, index) => ({
                label: item.title || `轮播图 ${index + 1}`,
                value: item.id,
              }))
            : [{ label: "暂无图片", value: "" }]
        }
        value={activeImageId}
        onChange={setActiveImageId}
      />
      <VisualCropEditor
        aspectRatio={4 / 5}
        cropRect={cropRect}
        image={image}
        mode={presentation?.mode ?? "cover"}
        onChange={(next) => patchPresentation({ mode: "crop", aspectRatio: 4 / 5, cropRect: next })}
      />
      <div className="table-actions">
        <button type="button" onClick={() => patchPresentation({ mode: "original" })}>
          使用原图
        </button>
        <button
          className="secondary-button"
          type="button"
          onClick={() => patchPresentation({ mode: "crop", aspectRatio: 4 / 5, cropRect })}
        >
          使用 4:5 裁剪
        </button>
        <button className="secondary-button" type="button" onClick={() => patchPresentation(null)}>
          重置当前图片
        </button>
      </div>
    </div>
  );
}

function VisualCropEditor({
  aspectRatio,
  cropRect,
  image,
  mode,
  onChange,
}: {
  aspectRatio: number;
  cropRect: CropRect;
  image?: MediaAssetData;
  mode: "cover" | "crop" | "original";
  onChange: (value: CropRect) => void;
}) {
  const drag = useRef<{ x: number; y: number; rect: CropRect } | null>(null);
  const hasDimensions = Boolean(image && Number(image.width) > 0 && Number(image.height) > 0);
  const canAdjust = hasDimensions && mode !== "original";
  const interactiveRect =
    canAdjust && image
      ? mode === "cover"
        ? coverCropRect(Number(image.width), Number(image.height), aspectRatio)
        : visibleCropRect(cropRect, Number(image.width), Number(image.height), aspectRatio)
      : cropRect;
  const zoom = cropZoom(interactiveRect);
  const minimumZoom =
    canAdjust && image
      ? cropZoom(coverCropRect(Number(image.width), Number(image.height), aspectRatio))
      : 1;
  return (
    <div className="presentation-preview">
      <div
        className={`visual-crop-stage${canAdjust ? " adjustable" : ""}`}
        onPointerDown={(event) => {
          if (!canAdjust) return;
          drag.current = { x: event.clientX, y: event.clientY, rect: interactiveRect };
          event.currentTarget.setPointerCapture(event.pointerId);
        }}
        onPointerMove={(event) => {
          if (!drag.current || !image) return;
          const bounds = event.currentTarget.getBoundingClientRect();
          onChange(
            moveCropRect(
              drag.current.rect,
              event.clientX - drag.current.x,
              event.clientY - drag.current.y,
              bounds.width,
              bounds.height,
              Number(image.width),
              Number(image.height),
            ),
          );
        }}
        onPointerUp={() => {
          drag.current = null;
        }}
        onPointerCancel={() => {
          drag.current = null;
        }}
        onLostPointerCapture={() => {
          drag.current = null;
        }}
      >
        <CroppedPreview aspectRatio={aspectRatio} cropRect={cropRect} image={image} mode={mode} />
      </div>
      <small>在图片上拖动调整位置；下方滑块调整放大程度。预览会实时更新。</small>
      {canAdjust && image ? (
        <CropBoundsEditor image={image} rect={interactiveRect} onChange={onChange} />
      ) : null}
      {!hasDimensions && image ? <small>这张图片缺少原图尺寸，无法精确调整裁切。</small> : null}
      {mode === "original" ? <small>先选择「使用 4:5 裁剪」再调整图片。</small> : null}
      <label>
        缩放
        <input
          type="range"
          min={minimumZoom}
          max={Math.max(8, zoom)}
          step="any"
          value={zoom}
          disabled={!canAdjust}
          onChange={(event) => onChange(zoomCropRect(interactiveRect, Number(event.target.value)))}
        />
      </label>
      <div className="table-actions">
        <button
          type="button"
          className="secondary-button"
          disabled={!canAdjust}
          onClick={() => {
            if (image)
              onChange(coverCropRect(Number(image.width), Number(image.height), aspectRatio));
          }}
        >
          恢复默认
        </button>
        <button type="submit" className="primary-button">
          保存图片设置
        </button>
      </div>
    </div>
  );
}

function CropBoundsEditor({
  image,
  rect,
  onChange,
}: {
  image: MediaAssetData;
  rect: CropRect;
  onChange: (value: CropRect) => void;
}) {
  const drag = useRef<{ edge: CropEdge; x: number; y: number; rect: CropRect } | null>(null);
  return (
    <div className="crop-bounds-editor">
      <small>裁切范围：拖动图片上的边缘调整。</small>
      <div
        className="crop-bounds-source"
        style={{
          aspectRatio: `${image.width} / ${image.height}`,
          width: `min(100%, ${Math.min(420, (320 * Number(image.width)) / Number(image.height))}px)`,
        }}
      >
        <img alt="原图裁切范围" src={image.thumbnailUrl || image.sourceUrl} />
        <div
          className="crop-bounds-box"
          style={{
            left: `${rect.x * 100}%`,
            top: `${rect.y * 100}%`,
            width: `${rect.width * 100}%`,
            height: `${rect.height * 100}%`,
          }}
        >
          {(["left", "right", "top", "bottom"] as const).map((edge) => (
            <button
              key={edge}
              type="button"
              aria-label={`调整${edge === "left" ? "左" : edge === "right" ? "右" : edge === "top" ? "上" : "下"}边裁切范围`}
              className={`crop-bounds-handle crop-bounds-${edge}`}
              onKeyDown={(event) => {
                const deltaX =
                  event.key === "ArrowLeft" ? -0.01 : event.key === "ArrowRight" ? 0.01 : 0;
                const deltaY =
                  event.key === "ArrowUp" ? -0.01 : event.key === "ArrowDown" ? 0.01 : 0;
                if (edge === "left" || edge === "right" ? !deltaX : !deltaY) return;
                event.preventDefault();
                onChange(resizeCropRect(rect, edge, deltaX, deltaY));
              }}
              onPointerDown={(event) => {
                event.stopPropagation();
                drag.current = { edge, x: event.clientX, y: event.clientY, rect };
                event.currentTarget.setPointerCapture(event.pointerId);
              }}
              onPointerMove={(event) => {
                if (!drag.current) return;
                const bounds =
                  event.currentTarget.parentElement?.parentElement?.getBoundingClientRect();
                if (!bounds) return;
                onChange(
                  resizeCropRect(
                    drag.current.rect,
                    drag.current.edge,
                    (event.clientX - drag.current.x) / bounds.width,
                    (event.clientY - drag.current.y) / bounds.height,
                  ),
                );
              }}
              onPointerUp={() => {
                drag.current = null;
              }}
              onPointerCancel={() => {
                drag.current = null;
              }}
              onLostPointerCapture={() => {
                drag.current = null;
              }}
            />
          ))}
        </div>
      </div>
    </div>
  );
}

function CroppedPreview({
  aspectRatio,
  cropRect,
  image,
  mode,
}: {
  aspectRatio: number;
  cropRect: CropRect;
  image?: MediaAssetData;
  mode: "cover" | "crop" | "original";
}) {
  if (!image) return <div className="cat-image-placeholder">暂无图片</div>;
  const style = mode === "crop" ? cropPreviewStyle(image, aspectRatio, cropRect) : null;
  return (
    <div className="cropped-preview-frame" style={{ aspectRatio }}>
      <img
        alt={image.altText || image.title || image.id}
        src={image.thumbnailUrl || image.sourceUrl}
        style={
          style ?? {
            width: "100%",
            height: "100%",
            left: 0,
            top: 0,
            objectFit: mode === "original" ? "contain" : "cover",
          }
        }
      />
    </div>
  );
}

function entryAspectRatio(entry: CoverEntry): number {
  if (entry === "communityProfile") return 4 / 3;
  if (entry === "breedingPlanCard") return 1;
  return 16 / 10;
}

function cropPreviewStyle(image: MediaAssetData, aspectRatio: number, cropRect: CropRect) {
  const naturalWidth = Number(image.width);
  const naturalHeight = Number(image.height);
  if (!(naturalWidth > 0 && naturalHeight > 0)) return null;
  const width = Math.max(0.01, Math.min(1, cropRect.width));
  const height = Math.max(0.01, Math.min(1, cropRect.height));
  const x = Math.max(0, Math.min(1 - width, cropRect.x));
  const y = Math.max(0, Math.min(1 - height, cropRect.y));
  const scale = Math.max(
    100 / (width * naturalWidth),
    100 / aspectRatio / (height * naturalHeight),
  );
  const widthPercent = naturalWidth * scale;
  const heightPercent = naturalHeight * scale * aspectRatio;
  const left = Math.max(100 - widthPercent, Math.min(0, -x * naturalWidth * scale));
  const top = Math.max(100 - heightPercent, Math.min(0, -y * naturalHeight * scale * aspectRatio));
  return {
    width: `${widthPercent}%`,
    height: `${heightPercent}%`,
    left: `${left}%`,
    top: `${top}%`,
    objectFit: "contain" as const,
  };
}

function LitterWorkspace({
  activeCats,
  draft,
  editorMode,
  imagePreviewUrl,
  imageUploadState,
  includeArchived,
  isSaving,
  kittens,
  litters,
  selectedImages,
  selectedLitter,
  onCancel,
  onChange,
  onEdit,
  onImageChange,
  onMediaBindingChange,
  onMediaBindingRemove,
  onMediaBindingReplace,
  onNew,
  onSelect,
  onSubmit,
  onToggleArchived,
}: {
  activeCats: CatData[];
  draft: LitterDraft;
  editorMode: EditorMode;
  imagePreviewUrl: string;
  imageUploadState: ImageUploadState;
  includeArchived: boolean;
  isSaving: boolean;
  kittens: KittenProfileData[];
  litters: LitterData[];
  selectedImages: MediaAssetData[];
  selectedLitter: LitterData | null;
  onCancel: () => void;
  onChange: (draft: LitterDraft) => void;
  onEdit: (litter: LitterData) => void;
  onImageChange: (file: File | null) => void;
  onMediaBindingChange: (
    media: MediaAssetData,
    patch: { usage?: string; sortOrder?: number; visibility?: string },
  ) => void;
  onMediaBindingRemove: (media: MediaAssetData) => void;
  onMediaBindingReplace: (media: MediaAssetData, file: File) => void;
  onNew: () => void;
  onSelect: (litter: LitterData) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  onToggleArchived: (value: boolean) => void;
}) {
  return (
    <section className="management-grid wide-detail">
      <div className="table-panel">
        <div className="section-heading">
          <div>
            <p className="eyebrow">Litters</p>
            <h3>窝次管理</h3>
          </div>
          <div className="table-actions">
            <label className="toggle-row">
              <input
                checked={includeArchived}
                type="checkbox"
                onChange={(event) => onToggleArchived(event.target.checked)}
              />
              显示归档
            </label>
            <button type="button" onClick={onNew}>
              新增窝次
            </button>
          </div>
        </div>
        <div className="table-scroll">
          <table>
            <thead>
              <tr>
                <th>名称</th>
                <th>状态</th>
                <th>父母</th>
                <th>日期</th>
                <th>可见性</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {litters.map((litter) => (
                <tr key={litter.id} className={litter.deletedAt ? "archived-row" : ""}>
                  <td>
                    <strong>{litter.name}</strong>
                    <br />
                    <span className="muted">{litter.colorNote || "颜色待补充"}</span>
                  </td>
                  <td>{formatOption(litter.status, LITTER_STATUS_OPTIONS)}</td>
                  <td>
                    {litter.fatherCat?.name ?? litter.fatherCatId} /{" "}
                    {litter.motherCat?.name ?? litter.motherCatId}
                  </td>
                  <td>{formatDate(litter.birthDate || litter.expectedBirthDate)}</td>
                  <td>{formatOption(litter.visibility, VISIBILITY_OPTIONS)}</td>
                  <td>
                    <div className="table-actions">
                      <button
                        className="secondary-button small-button"
                        type="button"
                        onClick={() => onSelect(litter)}
                      >
                        查看
                      </button>
                      <button className="small-button" type="button" onClick={() => onEdit(litter)}>
                        编辑
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
      <aside className="detail-panel" aria-label="窝次详情">
        {editorMode ? (
          <LitterForm
            activeCats={activeCats}
            draft={draft}
            imagePreviewUrl={imagePreviewUrl}
            imageUploadState={imageUploadState}
            isSaving={isSaving}
            selectedImages={selectedImages}
            onCancel={onCancel}
            onChange={onChange}
            onImageChange={onImageChange}
            onMediaBindingChange={onMediaBindingChange}
            onMediaBindingRemove={onMediaBindingRemove}
            onMediaBindingReplace={onMediaBindingReplace}
            onSubmit={onSubmit}
          />
        ) : selectedLitter ? (
          <LitterDetail
            litter={selectedLitter}
            images={selectedImages}
            kittens={kittens}
            onEdit={onEdit}
          />
        ) : (
          <div className="empty-state">
            <strong>选择一个窝次查看详情</strong>
            <button type="button" onClick={onNew}>
              新增窝次
            </button>
          </div>
        )}
      </aside>
    </section>
  );
}

function LitterForm({
  activeCats,
  draft,
  imagePreviewUrl,
  imageUploadState,
  isSaving,
  selectedImages,
  onCancel,
  onChange,
  onImageChange,
  onMediaBindingChange,
  onMediaBindingRemove,
  onMediaBindingReplace,
  onSubmit,
}: {
  activeCats: CatData[];
  draft: LitterDraft;
  imagePreviewUrl: string;
  imageUploadState: ImageUploadState;
  isSaving: boolean;
  selectedImages: MediaAssetData[];
  onCancel: () => void;
  onChange: (draft: LitterDraft) => void;
  onImageChange: (file: File | null) => void;
  onMediaBindingChange: (
    media: MediaAssetData,
    patch: { usage?: string; sortOrder?: number; visibility?: string },
  ) => void;
  onMediaBindingRemove: (media: MediaAssetData) => void;
  onMediaBindingReplace: (media: MediaAssetData, file: File) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
}) {
  const catOptions = [
    { label: "请选择", value: "" },
    ...activeCats.map((cat) => ({ label: cat.name, value: cat.id })),
  ];
  return (
    <form className="form-stack" onSubmit={onSubmit}>
      <div>
        <p className="eyebrow">Litter Editor</p>
        <h3>窝次编辑</h3>
      </div>
      <label>
        窝次名称
        <input
          required
          value={draft.name}
          onChange={(event) => onChange({ ...draft, name: event.target.value })}
        />
      </label>
      <div className="form-grid">
        <SelectField
          label="父亲"
          options={catOptions}
          value={draft.fatherCatId}
          onChange={(value) => onChange({ ...draft, fatherCatId: value })}
        />
        <SelectField
          label="母亲"
          options={catOptions}
          value={draft.motherCatId}
          onChange={(value) => onChange({ ...draft, motherCatId: value })}
        />
      </div>
      <div className="form-grid">
        <label>
          预产期
          <input
            value={draft.expectedBirthDate}
            onChange={(event) => onChange({ ...draft, expectedBirthDate: event.target.value })}
          />
        </label>
        <label>
          出生日期
          <input
            value={draft.birthDate}
            onChange={(event) => onChange({ ...draft, birthDate: event.target.value })}
          />
        </label>
      </div>
      <div className="form-grid">
        <SelectField
          label="状态"
          options={LITTER_STATUS_OPTIONS}
          value={draft.status}
          onChange={(value) => onChange({ ...draft, status: value })}
        />
        <SelectField
          label="可见性"
          options={VISIBILITY_OPTIONS}
          value={draft.visibility}
          onChange={(value) => onChange({ ...draft, visibility: value as Visibility })}
        />
      </div>
      <label>
        可能颜色 JSON 或文本
        <textarea
          className="code-textarea"
          rows={3}
          value={draft.possibleColorsRaw}
          onChange={(event) => onChange({ ...draft, possibleColorsRaw: event.target.value })}
        />
      </label>
      <label>
        颜色备注
        <input
          value={draft.colorNote}
          onChange={(event) => onChange({ ...draft, colorNote: event.target.value })}
        />
      </label>
      <label>
        备注
        <textarea
          rows={4}
          value={draft.note}
          onChange={(event) => onChange({ ...draft, note: event.target.value })}
        />
      </label>
      <div className="cat-image-uploader">
        <div className="subsection-heading">
          <h4>窝次图片</h4>
          <span className={`upload-state upload-state-${imageUploadState}`}>
            {formatImageState(imageUploadState)}
          </span>
        </div>
        {imagePreviewUrl ? (
          <img alt="待上传窝次图片" className="cat-image-preview" src={imagePreviewUrl} />
        ) : null}
        <label>
          上传图片
          <input
            accept="image/*"
            disabled={isSaving}
            type="file"
            onChange={(event) => {
              onImageChange(event.target.files?.[0] ?? null);
              event.currentTarget.value = "";
            }}
          />
        </label>
        <MediaBindingEditor
          images={selectedImages}
          onChange={onMediaBindingChange}
          onRemove={onMediaBindingRemove}
          onReplace={onMediaBindingReplace}
          disabled={isSaving}
        />
      </div>
      <FormActions isSaving={isSaving} onCancel={onCancel} />
    </form>
  );
}

function CatDetail({
  cat,
  confirmingArchiveCatId,
  images,
  parentLinks,
  onArchive,
  onEdit,
}: {
  cat: CatData;
  confirmingArchiveCatId: string;
  images: MediaAssetData[];
  parentLinks: ParentCatLinkData[];
  onArchive: (cat: CatData) => void;
  onEdit: (cat: CatData) => void;
}) {
  const primaryImage = getPrimaryCatImageData(cat, images);
  return (
    <div className="detail-stack">
      <div className="section-heading">
        <div>
          <p className="eyebrow">Cat Detail</p>
          <h3>{cat.name}</h3>
        </div>
        <div className="table-actions">
          {!cat.deletedAt ? (
            <button
              className="secondary-button small-button"
              type="button"
              onClick={() => onEdit(cat)}
            >
              编辑
            </button>
          ) : null}
          {!cat.deletedAt ? (
            <button
              className="danger-button small-button"
              type="button"
              onClick={() => onArchive(cat)}
            >
              {confirmingArchiveCatId === cat.id ? "确认归档" : "归档"}
            </button>
          ) : null}
        </div>
      </div>
      {primaryImage ? (
        <img
          alt={primaryImage.altText || primaryImage.title || cat.name}
          className="cat-image-preview"
          src={primaryImage.thumbnailUrl || primaryImage.sourceUrl}
        />
      ) : null}
      <DescriptionList
        items={[
          ["性别", formatGender(cat.gender)],
          ["颜色", cat.color || "-"],
          ["生日", formatDate(cat.birthday)],
          ["生命周期", formatOption(cat.lifecycleStatus, CAT_STATUS_OPTIONS)],
          ["可见性", formatOption(cat.visibility, VISIBILITY_OPTIONS)],
          ["窝次", cat.kittenProfile?.litter?.name ?? "-"],
          [
            "父母",
            `${cat.kittenProfile?.litter?.fatherCat?.name ?? "-"} / ${cat.kittenProfile?.litter?.motherCat?.name ?? "-"}`,
          ],
          [
            "家长/归属",
            parentLinks
              .map((link) => link.parentProfile?.displayName ?? link.parentProfileId)
              .join("、") || "-",
          ],
          ["动态数量", "当前 API 未提供可靠计数"],
          ["性格", cat.personality || readCatStoryText(cat.storyJson, "personality") || "-"],
        ]}
      />
      <div className="community-media-strip">
        {images.map((image) => (
          <img
            key={image.id}
            alt={image.altText || image.title || image.id}
            className="community-media-preview"
            src={image.thumbnailUrl || image.sourceUrl}
          />
        ))}
      </div>
    </div>
  );
}

function LitterDetail({
  images,
  kittens,
  litter,
  onEdit,
}: {
  images: MediaAssetData[];
  kittens: KittenProfileData[];
  litter: LitterData;
  onEdit: (litter: LitterData) => void;
}) {
  const primaryImage = getPrimaryMedia(images);
  return (
    <div className="detail-stack">
      <div className="section-heading">
        <div>
          <p className="eyebrow">Litter Detail</p>
          <h3>{litter.name}</h3>
        </div>
        <button
          className="secondary-button small-button"
          type="button"
          onClick={() => onEdit(litter)}
        >
          编辑
        </button>
      </div>
      {primaryImage ? (
        <img
          alt={primaryImage.altText || primaryImage.title || litter.name}
          className="cat-image-preview"
          src={primaryImage.thumbnailUrl || primaryImage.sourceUrl}
        />
      ) : null}
      <DescriptionList
        items={[
          ["父亲", litter.fatherCat?.name ?? litter.fatherCatId],
          ["母亲", litter.motherCat?.name ?? litter.motherCatId],
          ["状态", formatOption(litter.status, LITTER_STATUS_OPTIONS)],
          ["预产期", formatDate(litter.expectedBirthDate)],
          ["出生日期", formatDate(litter.birthDate)],
          ["可见性", formatOption(litter.visibility, VISIBILITY_OPTIONS)],
          ["可能颜色", stringifyJson(litter.possibleColorsJson) || litter.colorNote || "-"],
          ["备注", litter.note || "-"],
        ]}
      />
      <div className="mini-list">
        {kittens.length ? (
          kittens.map((kitten) => (
            <div className="mini-list-row" key={kitten.catId}>
              <strong>{kitten.cat?.name ?? kitten.catId}</strong>
              <span>{kitten.saleStatus}</span>
              <span>{kitten.priceText ?? "-"}</span>
            </div>
          ))
        ) : (
          <div className="empty-state">当前窝次还没有关联小猫</div>
        )}
      </div>
      <div className="community-media-strip">
        {images.map((image) => (
          <img
            key={image.id}
            alt={image.altText || image.title || image.id}
            className="community-media-preview"
            src={image.thumbnailUrl || image.sourceUrl}
          />
        ))}
      </div>
    </div>
  );
}

function CatThumb({ cat }: { cat: CatData }) {
  const image = getPrimaryCatImageDto(cat);
  if (!image) return <div className="community-thumbnail-placeholder">无图</div>;
  return (
    <img
      alt={image.altText || image.title || cat.name}
      className="community-thumbnail"
      src={image.thumbnailUrl || image.sourceUrl}
    />
  );
}

function SelectField({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: Array<{ label: string; value: string }>;
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <label>
      {label}
      <select value={value} onChange={(event) => onChange(event.target.value)}>
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </label>
  );
}

function FormActions({ isSaving, onCancel }: { isSaving: boolean; onCancel: () => void }) {
  return (
    <div className="form-actions">
      <button disabled={isSaving} type="submit">
        {isSaving ? "保存中..." : "保存"}
      </button>
      <button className="secondary-button" disabled={isSaving} type="button" onClick={onCancel}>
        取消
      </button>
    </div>
  );
}

function DescriptionList({ items }: { items: Array<[string, string]> }) {
  return (
    <dl className="description-list">
      {items.map(([label, value]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

function toCatPayload(
  draft: CatDraft,
  existing: CatData | null,
  section: SectionKey,
): CreateCatRequest | UpdateCatRequest {
  const storyJson = mergeCatStoryJson(existing?.storyJson, draft);
  return {
    birthday: draft.birthday || null,
    color: emptyToNull(draft.color),
    gender: emptyToNull(draft.gender),
    ...(section === "kittens" ? { grade: draft.grade || null } : {}),
    lifecycleStatus: draft.lifecycleStatus,
    name: draft.name.trim(),
    personality: emptyToNull(draft.personality),
    storyJson,
    visibility: draft.visibility,
  };
}

function toKittenProfilePayload(draft: CatDraft) {
  if (!draft.kittenLitterId) throw new Error("小猫必须选择窝次");
  return {
    adoptedAt: null,
    litterId: draft.kittenLitterId,
    priceText: emptyToNull(draft.kittenPriceText),
    saleStatus: draft.kittenSaleStatus,
    structureRatingJson: parseJsonOrString(draft.structureRatingRaw),
  };
}

function toBreedingProfilePayload(draft: CatDraft) {
  return {
    category: draft.breedingCategory,
    reproductiveState: draft.breedingReproductiveState,
    sortOrder: Number.parseInt(draft.breedingSortOrder, 10) || 0,
    source: emptyToNull(draft.breedingSource),
    statusLabel: emptyToNull(draft.breedingStatusLabel),
    trait: emptyToNull(draft.breedingTrait),
  };
}

function mergeCatStoryJson(existing: unknown, draft: CatDraft) {
  const base = mergeCatStorySections(existing, draft.storySections);
  const imagePresentation = compactImagePresentation({
    ...(isRecord(base.imagePresentation) ? (base.imagePresentation as ImagePresentation) : {}),
    ...draft.imagePresentation,
  });
  return removeUndefinedObject({
    ...base,
    imagePresentation,
  });
}

function compactImagePresentation(value: ImagePresentation): ImagePresentation | undefined {
  const next = removeUndefinedObject({
    coverPresentations: value.coverPresentations,
    detailCarouselPresentations: value.detailCarouselPresentations,
    detailImagePresentations: value.detailImagePresentations,
    entryCoverSelections: value.entryCoverSelections,
  }) as ImagePresentation;
  return Object.keys(next).length ? next : undefined;
}

function replaceImagePresentationReferences(
  value: ImagePresentation,
  previousId: string,
  replacementId: string,
): ImagePresentation {
  const entryCoverSelections = value.entryCoverSelections
    ? (Object.fromEntries(
        Object.entries(value.entryCoverSelections).map(([entry, selection]) => [
          entry,
          selection?.imageId === previousId
            ? { imageId: replacementId, cropRect: defaultCropRect() }
            : selection,
        ]),
      ) as EntryCoverSelections)
    : undefined;
  return {
    ...value,
    entryCoverSelections,
    detailImagePresentations: omitImageKey(value.detailImagePresentations, previousId),
    detailCarouselPresentations: omitImageKey(value.detailCarouselPresentations, previousId),
  };
}

function omitImageKey<T>(
  value: Record<string, T> | undefined,
  previousId: string,
): Record<string, T> | undefined {
  if (!value || !Object.hasOwn(value, previousId)) return value;
  const next = { ...value };
  delete next[previousId];
  return Object.keys(next).length ? next : undefined;
}

function toCatDraft(cat: CatData): CatDraft {
  const storyJson = isRecord(cat.storyJson) ? cat.storyJson : {};
  const imagePresentation = readImagePresentation(cat);
  return {
    birthday: toDateInputValue(cat.birthday),
    breedingCategory: cat.breedingProfile?.category ?? "king",
    breedingReproductiveState: cat.breedingProfile?.reproductiveState ?? "active",
    breedingSortOrder: String(cat.breedingProfile?.sortOrder ?? 0),
    breedingSource: cat.breedingProfile?.source ?? "",
    breedingStatusLabel: cat.breedingProfile?.statusLabel ?? "",
    breedingTrait: cat.breedingProfile?.trait ?? "",
    color: cat.color ?? "",
    gender: cat.gender ?? "",
    grade: cat.grade ?? "",
    imagePresentation,
    kittenLitterId: cat.kittenProfile?.litterId ?? "",
    kittenPriceText: cat.kittenProfile?.priceText ?? "",
    kittenSaleStatus: cat.kittenProfile?.saleStatus ?? "evaluating",
    lifecycleStatus: cat.lifecycleStatus,
    name: cat.name,
    personality: cat.personality ?? "",
    storySections: readCatStorySections(storyJson, cat.personality, cat.breedingProfile?.trait),
    structureRatingRaw: stringifyJson(cat.kittenProfile?.structureRatingJson),
    visibility: cat.visibility as Visibility,
  };
}

function createEmptyCatDraft(section: SectionKey): CatDraft {
  return {
    ...DEFAULT_CAT_DRAFT,
    lifecycleStatus: section === "studs" ? "breeding" : "growing",
    visibility: "visible",
  };
}

function toLitterDraft(litter: LitterData): LitterDraft {
  return {
    birthDate: toDateInputValue(litter.birthDate),
    colorNote: litter.colorNote ?? "",
    expectedBirthDate: toDateInputValue(litter.expectedBirthDate),
    fatherCatId: litter.fatherCatId,
    motherCatId: litter.motherCatId,
    name: litter.name,
    note: litter.note ?? "",
    possibleColorsRaw: stringifyJson(litter.possibleColorsJson),
    status: litter.status,
    visibility: litter.visibility as Visibility,
  };
}

function toLitterPayload(form: LitterDraft): CreateLitterRequest | UpdateLitterRequest {
  return {
    birthDate: form.birthDate || null,
    colorNote: emptyToNull(form.colorNote),
    expectedBirthDate: form.expectedBirthDate || null,
    fatherCatId: form.fatherCatId,
    motherCatId: form.motherCatId,
    name: form.name.trim(),
    note: emptyToNull(form.note),
    possibleColorsJson: parseJsonOrString(form.possibleColorsRaw),
    status: form.status,
    visibility: form.visibility,
  };
}

function readImagePresentation(cat: CatData): ImagePresentation {
  const source =
    isRecord(cat.storyJson) && isRecord(cat.storyJson.imagePresentation)
      ? cat.storyJson.imagePresentation
      : {};
  return removeUndefinedObject({
    coverPresentations: asObject<CoverPresentations>(
      cat.coverPresentations ?? source.coverPresentations,
    ),
    detailCarouselPresentations: asObject<DetailCarouselPresentations>(
      cat.detailCarouselPresentations ?? source.detailCarouselPresentations,
    ),
    detailImagePresentations: asObject<DetailImagePresentations>(
      cat.detailImagePresentations ?? source.detailImagePresentations,
    ),
    entryCoverSelections: asObject<EntryCoverSelections>(
      cat.entryCoverSelections ?? source.entryCoverSelections,
    ),
  }) as ImagePresentation;
}

function sortMediaByBinding(items: MediaAssetData[], ownerType: string, ownerId: string) {
  return items
    .map((media) => ({
      ...media,
      bindings: media.bindings.filter(
        (binding) =>
          binding.ownerType === ownerType && binding.ownerId === ownerId && !binding.deletedAt,
      ),
    }))
    .filter((media) => media.bindings.length > 0)
    .sort((a, b) => a.bindings[0].sortOrder - b.bindings[0].sortOrder || a.id.localeCompare(b.id));
}

function getPrimaryCatImageDto(cat: CatData) {
  return (
    cat.mediaAssets.find((media) => media.usage === "cover") ??
    cat.mediaAssets.find((media) => media.usage === "gallery") ??
    cat.mediaAssets[0]
  );
}

function getPrimaryCatImageData(cat: CatData, images: MediaAssetData[]) {
  return getPrimaryMedia(images) ?? mediaDtoToAsset(getPrimaryCatImageDto(cat));
}

function getPrimaryMedia(images: MediaAssetData[]) {
  return (
    images.find((media) =>
      media.bindings.some(
        (binding) => binding.usage === "cover" && binding.visibility === "visible",
      ),
    ) ?? images.find((media) => media.bindings.some((binding) => binding.visibility === "visible"))
  );
}

function mediaDtoToAsset(media?: CatMediaAssetData): MediaAssetData | undefined {
  if (!media) return undefined;
  return {
    ...media,
    bindings: [],
    checksum: null,
    createdAt: "",
    deletedAt: null,
    durationSeconds: null,
    metadataJson: null,
    mimeType: media.mimeType ?? null,
    sizeBytes: null,
    status: "active",
    updatedAt: "",
    width: media.width ?? null,
    height: media.height ?? null,
  };
}

function formatCatStatus(cat: CatData, mode: "kittens" | "studs" | "cats") {
  if (mode === "kittens") return cat.kittenProfile?.saleStatus ?? cat.lifecycleStatus;
  if (mode === "studs")
    return (
      cat.breedingProfile?.statusLabel ||
      cat.breedingProfile?.reproductiveState ||
      cat.lifecycleStatus
    );
  return formatOption(cat.lifecycleStatus, CAT_STATUS_OPTIONS);
}

function formatParentOwnership(cat: CatData) {
  const links = cat.parentCatLinks ?? [];
  const link = links.find((item) => item.status === "active") ?? links[0];
  if (!link) return "-";
  const parentName = link.parentProfile?.displayName || link.parentProfileId;
  return `${parentName} / ${formatParentRelationship(link.relationship)}`;
}

function formatParentRelationship(value: string) {
  switch (value) {
    case "owner":
      return "家长";
    case "co_owner":
      return "共同家长";
    case "caregiver":
      return "照护人";
    default:
      return value;
  }
}

function formatImageState(state: ImageUploadState) {
  switch (state) {
    case "pending":
      return "待保存";
    case "uploading":
      return "上传中";
    case "uploaded":
      return "已上传";
    default:
      return "未选择";
  }
}

function parseJsonOrString(value: string) {
  const trimmed = value.trim();
  if (!trimmed) return null;
  try {
    return JSON.parse(trimmed) as unknown;
  } catch {
    return trimmed;
  }
}

function stringifyJson(value: unknown) {
  if (value == null) return "";
  if (typeof value === "string") return value;
  return JSON.stringify(value, null, 2);
}

function serializeDraft(value: unknown) {
  return JSON.stringify(value);
}

function emptyToNull(value: string) {
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

function toDateInputValue(value: string | null) {
  return value ? value.slice(0, 10) : "";
}

function formatGender(value: string | null) {
  if (!value) return "-";
  return formatOption(value, GENDER_OPTIONS);
}

function formatOption(value: string, options: Array<{ label: string; value: string }>) {
  return options.find((option) => option.value === value)?.label ?? value;
}

function formatDate(value: string | null) {
  if (!value) return "-";
  return toDateInputValue(value);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

function asObject<T>(value: unknown): T | undefined {
  return isRecord(value) ? (value as T) : undefined;
}

function removeUndefinedObject<T extends Record<string, unknown>>(value: T) {
  return Object.fromEntries(
    Object.entries(value).filter(([, item]) => item !== undefined),
  ) as Partial<T>;
}

function defaultCropRect(): CropRect {
  return { height: 1, width: 1, x: 0, y: 0 };
}

function getSectionFromHash(): SectionKey {
  if (window.location.hash === "#dashboard") return "dashboard";
  if (window.location.hash === "#kittens") return "kittens";
  if (window.location.hash === "#litters") return "litters";
  if (window.location.hash === "#studs") return "studs";
  if (window.location.hash === "#cats") return "cats";
  if (window.location.hash === "#media") return "media";
  if (window.location.hash === "#fixed-pages" || getFixedPageSlugFromHash(window.location.hash))
    return "fixedPages";
  if (window.location.hash === "#community") return "communityModeration";
  if (window.location.hash === "#community-comments") return "communityComments";
  if (window.location.hash === "#parent-users") return "parentUsers";
  if (window.location.hash === "#parent-applications") return "parentApplications";
  if (window.location.hash === "#selection-applications") return "selectionApplications";
  return "kittens";
}

const SECTION_HASHES: Record<SectionKey, string> = {
  dashboard: "#dashboard",
  kittens: "#kittens",
  litters: "#litters",
  studs: "#studs",
  cats: "#cats",
  media: "#media",
  fixedPages: "#fixed-pages/home",
  communityModeration: "#community",
  communityComments: "#community-comments",
  parentUsers: "#parent-users",
  parentApplications: "#parent-applications",
  selectionApplications: "#selection-applications",
};

const SECTION_TITLES: Record<SectionKey, string> = {
  dashboard: "数据概览",
  kittens: "小猫",
  litters: "窝次",
  studs: "种猫",
  cats: "其它猫咪",
  media: "媒体库",
  fixedPages: "站点内容",
  communityModeration: "动态管理",
  communityComments: "评论管理",
  parentUsers: "家长列表",
  parentApplications: "家长申请审核",
  selectionApplications: "问卷提交",
};

function getFixedPageSlugFromHash(hash: string): FixedPageData["slug"] | null {
  const slug = hash.match(/^#fixed-pages\/([a-z-]+)$/)?.[1];
  return slug && FIXED_PAGE_SLUGS.has(slug) ? (slug as FixedPageData["slug"]) : null;
}

const FIXED_PAGE_SLUGS = new Set([
  "home",
  "about",
  "philosophy",
  "environment",
  "feeding",
  "process",
  "breeding-plan",
  "aftercare",
  "questionnaire",
  "contact",
]);
