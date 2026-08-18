import { ChangeEvent, useEffect, useRef, useState } from "react";
import {
  Canvas,
  FabricImage,
  FabricObject,
  IText,
  Rect,
  Textbox,
} from "fabric";
import JSZip from "jszip";

const DEFAULT_WIDTH = 860;
const DEFAULT_HEIGHT = 1200;
const MAX_FILE_SIZE = 5 * 1024 * 1024;

type ExportFormat = "png" | "jpeg";
type WorkflowStep = "input" | "analyzing" | "ready" | "generated";
type TextRole = "title" | "subtitle" | "body" | "button";
type AssetType = "product" | "banner" | "icon" | "background" | "decoration";
type LibraryMenu = "html-text" | "ocr-text" | "page-assets" | "image-assets";
type TranslationDirection = "ko-to-en" | "en-to-ko";

type ProjectText = {
  id: string;
  objectId?: string;
  original: string;
  translated: string;
  role: TextRole;
  source: "html" | "ocr";
  placement?: "unplaced" | "placed";
  tag?: string;
  className?: string;
  position?: { x: number; y: number };
  bounds?: { x: number; y: number; width: number; height: number };
  fontSize?: number;
  fontWeight?: string;
  color?: string;
  align?: "left" | "center" | "right";
  assetId?: string;
  inDetailContent?: boolean;
  selectedByUser?: boolean;
  selectedDetailByUser?: boolean;
};

type ProjectAsset = {
  id: string;
  objectId?: string;
  name: string;
  type: AssetType;
  source: "html" | "ocr-layer" | "generated";
  status: "original" | "restored" | "regenerated";
  placement: "unplaced" | "placed";
  extractedFrom?: string;
  sourceUrl?: string;
  thumbnail?: string;
  alt?: string;
  className?: string;
  bounds?: { x: number; y: number; width: number; height: number };
  context?: string;
  nearbyText?: string;
  inDetailContent?: boolean;
  crop?: { x: number; y: number; width: number; height: number };
};

type BrowserImport = {
  id: string;
  metadata: { sourceUrl: string; title: string };
  texts: ProjectText[];
  assets: ProjectAsset[];
  ocrTexts?: ProjectText[];
  imageAssets?: ProjectAsset[];
};

type OptimizedTextLayout = {
  id: string;
  bounds?: ProjectText["bounds"];
  fontScale?: number;
  color?: string;
  align?: ProjectText["align"];
};

type ContentSelection = {
  provider: string;
  selectedTexts: ProjectText[];
  selectedAssets: ProjectAsset[];
  inputCounts: { texts: number; assets: number };
  excludedCounts: { texts: number; assets: number };
  rationale: string;
};

const textTheme = {
  textColor: "#243328",
  headingColor: "#164b3b",
  accentColor: "#234f42",
  fontFamily: "Arial, sans-serif",
};

const safeFileName = (name: string, fallback: string) =>
  name.replace(/[^a-zA-Z0-9가-힣_-]/g, "-").replace(/-+/g, "-") || fallback;

function App() {
  const canvasElement = useRef<HTMLCanvasElement>(null);
  const canvasRef = useRef<Canvas | null>(null);
  const assetInputRef = useRef<HTMLInputElement>(null);
  const backgroundInputRef = useRef<HTMLInputElement>(null);
  const [canvasSize, setCanvasSize] = useState({
    width: DEFAULT_WIDTH,
    height: DEFAULT_HEIGHT,
  });
  const [selectedObject, setSelectedObject] = useState<FabricObject | null>(
    null,
  );
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [, forceRender] = useState(0);
  const [exportFormat, setExportFormat] = useState<ExportFormat>("png");
  const [workflow, setWorkflow] = useState<WorkflowStep>("input");
  const [sourceUrl, setSourceUrl] = useState("");
  const [texts, setTexts] = useState<ProjectText[]>([]);
  const [assets, setAssets] = useState<ProjectAsset[]>([]);
  const [selectedAssetIds, setSelectedAssetIds] = useState<Set<string>>(
    new Set(),
  );
  const [activeLibraryMenu, setActiveLibraryMenu] =
    useState<LibraryMenu>("html-text");
  const [browserImport, setBrowserImport] = useState<BrowserImport | null>(
    null,
  );
  const [isContentSelecting, setIsContentSelecting] = useState(false);
  const [isImageTranslating, setIsImageTranslating] = useState(false);
  const [isLayoutOptimizing, setIsLayoutOptimizing] = useState(false);
  const [translationDirection, setTranslationDirection] =
    useState<TranslationDirection>("ko-to-en");
  const [notice, setNotice] = useState(
    "기준 URL과 원본 URL을 입력한 뒤 분석을 시작하세요.",
  );
  const htmlTexts = texts.filter((item) => item.source === "html");
  const ocrTexts = texts.filter((item) => item.source === "ocr");
  const pageAssets = assets.filter(
    (item) => item.source === "html" || item.source === "generated",
  );
  const imageAssets = assets.filter((item) => item.source === "ocr-layer");
  const visibleTexts = activeLibraryMenu === "html-text" ? htmlTexts : ocrTexts;
  const visibleAssets =
    activeLibraryMenu === "page-assets" ? pageAssets : imageAssets;
  const selectedVisibleAssetCount = visibleAssets.filter((asset) =>
    selectedAssetIds.has(asset.id),
  ).length;

  useEffect(() => {
    if (!canvasElement.current) return;
    const canvas = new Canvas(canvasElement.current, {
      width: DEFAULT_WIDTH,
      height: DEFAULT_HEIGHT,
      backgroundColor: "#ffffff",
      preserveObjectStacking: true,
    });
    canvasRef.current = canvas;
    const syncSelection = () => {
      const object = canvas.getActiveObject();
      setSelectedObject(object ?? null);
      setSelectedId(
        (object as (FabricObject & { projectId?: string }) | undefined)
          ?.projectId ?? null,
      );
      forceRender((value) => value + 1);
    };
    canvas.on("selection:created", syncSelection);
    canvas.on("selection:updated", syncSelection);
    canvas.on("selection:cleared", () => {
      setSelectedObject(null);
      setSelectedId(null);
    });
    canvas.on("object:modified", () => forceRender((value) => value + 1));
    return () => {
      canvas.dispose();
      canvasRef.current = null;
    };
  }, []);

  useEffect(() => {
    canvasRef.current?.setDimensions(canvasSize);
    canvasRef.current?.requestRenderAll();
  }, [canvasSize]);

  useEffect(() => {
    const handleDeleteKey = (event: KeyboardEvent) => {
      if (event.key !== "Delete" && event.key !== "Backspace") return;
      const target = event.target as HTMLElement | null;
      if (target?.matches("input, textarea, select, [contenteditable='true']"))
        return;
      const canvas = canvasRef.current;
      const object = canvas?.getActiveObject();
      if (!canvas || !object) return;
      event.preventDefault();
      const id = (object as FabricObject & { projectId?: string }).projectId;
      canvas.remove(object);
      canvas.discardActiveObject();
      canvas.requestRenderAll();
      setTexts((items) =>
        items.map((item) =>
          item.id === id
            ? { ...item, placement: "unplaced", objectId: undefined }
            : item,
        ),
      );
      setAssets((items) =>
        items.map((item) =>
          item.id === id
            ? { ...item, placement: "unplaced", objectId: undefined }
            : item,
        ),
      );
      setSelectedObject(null);
      setSelectedId(null);
      setNotice(
        "선택한 요소를 캔버스에서 제거했습니다. 목록에서 다시 배치할 수 있습니다.",
      );
    };
    window.addEventListener("keydown", handleDeleteKey);
    return () => window.removeEventListener("keydown", handleDeleteKey);
  }, []);

  const readAsDataUrl = (file: File) =>
    new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(new Error("파일을 읽을 수 없습니다."));
      reader.readAsDataURL(file);
    });

  const validateImage = (file: File) => {
    if (!["image/png", "image/jpeg"].includes(file.type)) {
      setNotice("PNG, JPG, JPEG 파일만 사용할 수 있습니다.");
      return false;
    }
    if (file.size > MAX_FILE_SIZE) {
      setNotice("파일 크기는 5MB 이하만 사용할 수 있습니다.");
      return false;
    }
    return true;
  };

  const addProjectObject = (object: FabricObject, projectId: string) => {
    (object as FabricObject & { projectId?: string }).projectId = projectId;
  };

  const placeText = (id: string, index = 0) => {
    const canvas = canvasRef.current;
    const item = texts.find((text) => text.id === id);
    if (!canvas || !item) return;
    const existing = canvas
      .getObjects()
      .find(
        (object) =>
          (object as FabricObject & { projectId?: string }).projectId === id,
      );
    if (existing) {
      canvas.setActiveObject(existing);
      canvas.requestRenderAll();
      setSelectedObject(existing);
      setSelectedId(id);
      return;
    }
    const isTitle = item.role === "title";
    const text = new IText(item.translated || item.original, {
      left: item.position ? item.position.x * canvasSize.width : 70,
      top: item.position
        ? item.position.y * canvasSize.height
        : 100 + index * 105,
      fill:
        item.color ||
        (item.role === "button"
          ? textTheme.accentColor
          : isTitle
            ? textTheme.headingColor
            : textTheme.textColor),
      fontSize: item.fontSize ?? (isTitle ? 42 : item.role === "subtitle" ? 24 : 18),
      fontFamily: textTheme.fontFamily,
      fontWeight: item.fontWeight ?? (isTitle ? "700" : "400"),
      textAlign: item.align ?? "left",
      width: item.bounds ? item.bounds.width * canvasSize.width : 700,
      padding: 8,
      cornerStyle: "circle",
      transparentCorners: false,
    });
    addProjectObject(text, item.id);
    canvas.add(text);
    canvas.setActiveObject(text);
    canvas.requestRenderAll();
    setTexts((items) =>
      items.map((current) =>
        current.id === id
          ? { ...current, objectId: id, placement: "placed" }
          : current,
      ),
    );
    setSelectedObject(text);
    setSelectedId(id);
    setNotice(
      `${item.translated || item.original} 텍스트를 캔버스에 배치했습니다.`,
    );
  };

  const placeAllTexts = () => {
    texts.forEach((text, index) => placeText(text.id, index));
    setNotice(`${texts.length}개 텍스트 컴포넌트를 자동 배치했습니다.`);
  };

  const selectProductContent = async (imported: BrowserImport) => {
    const candidateTexts = [...imported.texts, ...(imported.ocrTexts || [])];
    const candidateAssets = [
      ...imported.assets,
      ...(imported.imageAssets || []),
    ];
    setIsContentSelecting(true);
    try {
      const response = await fetch("http://localhost:4174/api/content/select", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          pageTitle: imported.metadata.title,
          texts: candidateTexts,
          assets: candidateAssets,
        }),
      });
      const result = (await response
        .json()
        .catch(() => ({}))) as ContentSelection;
      if (!response.ok) throw new Error("상품 콘텐츠 선별에 실패했습니다.");
      return result;
    } finally {
      setIsContentSelecting(false);
    }
  };

  const importBrowserPage = async () => {
    setNotice("Chrome 확장 프로그램이 보낸 현재 페이지를 확인하고 있습니다...");
    try {
      const response = await fetch(
        "http://localhost:4174/api/imports/latest",
      );
      const imported = await response.json().catch(() => ({}));
      if (!response.ok)
        throw new Error(imported.error || "현재 페이지를 찾지 못했습니다.");
      setBrowserImport(imported);
      setSourceUrl(imported.metadata.sourceUrl);
      const selection = await selectProductContent(imported);
      setTexts(
        selection.selectedTexts.map((item: ProjectText) => ({
          ...item,
          translated: item.original,
          placement: "unplaced",
        })),
      );
      setAssets(
        selection.selectedAssets.map((item: ProjectAsset) => ({
          ...item,
          placement: "unplaced",
        })),
      );
      setSelectedAssetIds(new Set());
      setWorkflow("ready");
      setNotice(
        `상품 콘텐츠 선별 완료: 텍스트 ${selection.selectedTexts.length}개, 이미지 ${selection.selectedAssets.length}개를 남기고 공통 UI ${selection.excludedCounts.texts + selection.excludedCounts.assets}개를 제외했습니다.`,
      );
    } catch (error) {
      setNotice(
        error instanceof Error
          ? error.message
          : "현재 페이지를 가져오지 못했습니다.",
      );
    }
  };

  useEffect(() => {
    if (new URLSearchParams(window.location.search).get("import") === "source") {
      void importBrowserPage();
      window.history.replaceState({}, "", window.location.pathname);
    }
  }, []);

  const selectProjectItem = (id: string) => {
    const canvas = canvasRef.current;
    const object = canvas
      ?.getObjects()
      .find(
        (item) =>
          (item as FabricObject & { projectId?: string }).projectId === id,
      );
    if (canvas && object) {
      canvas.setActiveObject(object);
      canvas.requestRenderAll();
      setSelectedObject(object);
      setSelectedId(id);
      return;
    }
    if (!object && assets.some((asset) => asset.id === id)) void placeAsset(id);
    if (!object && texts.some((text) => text.id === id)) placeText(id);
  };

  const updateSelectedText = (id: string, value: string) => {
    setTexts((items) =>
      items.map((item) =>
        item.id === id ? { ...item, translated: value } : item,
      ),
    );
    const object = canvasRef.current
      ?.getObjects()
      .find(
        (item) =>
          (item as FabricObject & { projectId?: string }).projectId === id,
      );
    if (object && object.type === "i-text") {
      (object as IText).set({ text: value });
      object.setCoords();
      canvasRef.current?.requestRenderAll();
    }
  };

  const uploadAsset = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file || !validateImage(file)) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const image = await FabricImage.fromURL(await readAsDataUrl(file));
    const scale = Math.min(
      (canvasSize.width - 80) / (image.width || 1),
      (canvasSize.height - 80) / (image.height || 1),
      1,
    );
    image.set({
      left: 40,
      top: 40,
      scaleX: scale,
      scaleY: scale,
      cornerStyle: "circle",
      transparentCorners: false,
    });
    const item: ProjectAsset = {
      id: `asset-${Date.now()}`,
      name: file.name,
      type: "product",
      source: "generated",
      status: "original",
      placement: "placed",
      extractedFrom: "사용자 업로드",
    };
    addProjectObject(image, item.id);
    canvas.add(image);
    canvas.setActiveObject(image);
    canvas.requestRenderAll();
    setAssets((items) => [...items, item]);
    setSelectedId(item.id);
    setNotice(`${file.name} 에셋을 추가했습니다.`);
  };

  const placeAsset = async (id: string, index = 0) => {
    const canvas = canvasRef.current;
    const item = assets.find((asset) => asset.id === id);
    if (!canvas || !item) return;
    const existing = canvas
      .getObjects()
      .find(
        (object) =>
          (object as FabricObject & { projectId?: string }).projectId === id,
      );
    if (existing) {
      canvas.setActiveObject(existing);
      canvas.requestRenderAll();
      setSelectedObject(existing);
      setSelectedId(id);
      return;
    }
    let object: FabricObject;
    if (item.sourceUrl) {
      try {
        const proxyUrl = item.sourceUrl.startsWith(
          "http://localhost:4174/generated/",
        )
          ? item.sourceUrl
          : `http://localhost:4174/api/assets/proxy?url=${encodeURIComponent(item.sourceUrl)}`;
        const image = await FabricImage.fromURL(proxyUrl, {
          crossOrigin: "anonymous",
        });
        if (item.crop) {
          const fullWidth = image.width || 1;
          const fullHeight = image.height || 1;
          image.set({
            cropX: fullWidth * item.crop.x,
            cropY: fullHeight * item.crop.y,
            width: fullWidth * item.crop.width,
            height: fullHeight * item.crop.height,
          });
        }
        const scale = Math.min(
          (canvasSize.width - 80) / (image.width || 1),
          canvasSize.height / (image.height || 1),
          1,
        );
        image.set({
          left: 40,
          top: 500 + index * 125,
          scaleX: scale,
          scaleY: scale,
          cornerStyle: "circle",
          transparentCorners: false,
        });
        object = image;
      } catch {
        object = new Rect({
          left: 50,
          top: 510 + index * 125,
          width: 620,
          height: 90,
          fill: "#e7e7ec",
          rx: 12,
          ry: 12,
        });
      }
    } else {
      const colors: Record<AssetType, string> = {
        product: "#dcebe1",
        banner: "#e7e7ec",
        icon: "#e4e8f4",
        background: "#f1f1ef",
        decoration: "#f1e5cf",
      };
      const widths: Record<AssetType, number> = {
        product: 620,
        banner: 700,
        icon: 180,
        background: 760,
        decoration: 220,
      };
      object = new Rect({
        left: 50 + (index % 2) * 45,
        top: 510 + index * 125,
        width: widths[item.type],
        height: item.type === "background" ? 100 : 90,
        rx: 12,
        ry: 12,
        fill: colors[item.type],
        stroke: "#ffffff",
        strokeWidth: 4,
      });
    }
    addProjectObject(object, item.id);
    canvas.add(object);
    canvas.setActiveObject(object);
    canvas.requestRenderAll();
    setAssets((items) =>
      items.map((asset) =>
        asset.id === id ? { ...asset, placement: "placed" } : asset,
      ),
    );
    setSelectedObject(object);
    setSelectedId(id);
    setNotice(`${item.name} 에셋을 캔버스에 배치했습니다.`);
  };

  const autoPlaceAssets = () => {
    if (assets.length === 0) {
      setNotice("먼저 원본 페이지 분석을 실행하세요.");
      return;
    }
    assets.forEach((asset, index) => {
      void placeAsset(asset.id, index);
    });
    setNotice(
      `${assets.length}개 추출 에셋을 자동 배치했습니다. 캔버스에서 개별 수정할 수 있습니다.`,
    );
  };

  const toggleAssetSelection = (id: string) => {
    setSelectedAssetIds((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleAllAssets = () => {
    setSelectedAssetIds((current) =>
      visibleAssets.length > 0 &&
      visibleAssets.every((asset) => current.has(asset.id))
        ? new Set()
        : new Set([...current, ...visibleAssets.map((asset) => asset.id)]),
    );
  };

  const placeSelectedAssets = async () => {
    const selected = assets.filter((asset) => selectedAssetIds.has(asset.id));
    if (selected.length === 0) {
      setNotice("목록에서 배치할 에셋을 선택하세요.");
      return;
    }
    for (const [index, asset] of selected.entries())
      await placeAsset(asset.id, index);
    setNotice(`${selected.length}개 선택 에셋을 캔버스에 배치했습니다.`);
  };

  const runOcrForSelectedAssets = async () => {
    const selected = pageAssets.filter((asset) =>
      selectedAssetIds.has(asset.id),
    );
    if (selected.length === 0) {
      setNotice("페이지 에셋 메뉴에서 OCR할 이미지를 선택하세요.");
      return;
    }
    setNotice(`${selected.length}개 이미지에서 OCR을 실행하고 있습니다...`);
    try {
      const response = await fetch(
        "http://localhost:4174/api/imports/latest/ocr",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ assetIds: selected.map((asset) => asset.id) }),
        },
      );
      const result = await response.json().catch(() => ({}));
      if (!response.ok)
        throw new Error(result.error || "OCR 실행에 실패했습니다.");
      setTexts((items) => [
        ...items.filter((item) => item.source !== "ocr"),
        ...(result.ocrTexts || []).map((item: ProjectText) => ({
          ...item,
          placement: "unplaced",
        })),
      ]);
      setActiveLibraryMenu("ocr-text");
      const failureNote = result.errors?.length
        ? ` 실패 ${result.errors.length}개: ${result.errors
            .slice(0, 2)
            .map(
              (item: { name?: string; error?: string }) =>
                `${item.name || "이미지"} (${item.error || "알 수 없는 오류"})`,
            )
            .join(", ")}`
        : "";
      setNotice(
        `OCR 완료: 이미지 내부 텍스트 ${result.textCount || 0}개를 추출했습니다.${failureNote}`,
      );
    } catch (error) {
      setNotice(
        error instanceof Error
          ? error.message
          : "OCR 실행 중 오류가 발생했습니다.",
      );
    }
  };

  const extractComponentsForSelectedAssets = async () => {
    const selected = pageAssets.filter((asset) =>
      selectedAssetIds.has(asset.id),
    );
    if (!selected.length)
      return setNotice("페이지 에셋에서 분리할 이미지를 선택하세요.");
    setNotice(
      `${selected.length}개 이미지에서 상품·장식·텍스트 컴포넌트를 분석하고 있습니다...`,
    );
    try {
      const response = await fetch(
        "http://localhost:4174/api/imports/latest/components",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ assetIds: selected.map((asset) => asset.id) }),
        },
      );
      const result = await response.json().catch(() => ({}));
      if (!response.ok)
        throw new Error(result.error || "이미지 컴포넌트 분리에 실패했습니다.");
      setAssets((items) => [
        ...items.filter((item) => item.source !== "ocr-layer"),
        ...(result.imageAssets || []),
      ]);
      setTexts((items) => [
        ...items.filter((item) => item.source !== "ocr"),
        ...(result.ocrTexts || []).map((item: ProjectText) => ({
          ...item,
          placement: "unplaced",
        })),
      ]);
      setActiveLibraryMenu("image-assets");
      setNotice(
        `AI 이미지 분리 완료: 내부 에셋 ${result.imageAssets?.length || 0}개, 텍스트 ${result.ocrTexts?.length || 0}개.`,
      );
    } catch (error) {
      setNotice(
        error instanceof Error
          ? error.message
          : "이미지 분리 중 오류가 발생했습니다.",
      );
    }
  };

  const translateSelectedImages = async () => {
    const selected = pageAssets.filter((asset) =>
      selectedAssetIds.has(asset.id),
    );
    const targets = selected.length ? selected : pageAssets;
    const directionLabel =
      translationDirection === "ko-to-en" ? "한글 → 영어" : "영어 → 한글";
    setIsImageTranslating(true);
    setNotice(
      `AI가 ${targets.length}개 이미지를 분석해 ${directionLabel} 텍스트 레이어를 만들고 배경을 복원하고 있습니다...`,
    );
    const restoredIds = new Set(targets.map((asset) => asset.id));
    const streamedRestored: ProjectAsset[] = [];
    const streamedTranslations: ProjectText[] = [];
    canvasRef.current?.clear();
    if (canvasRef.current) {
      canvasRef.current.backgroundColor = "#ffffff";
      canvasRef.current.requestRenderAll();
    }
    setAssets((items) => items.filter((item) => !restoredIds.has(item.id)));
    setTexts((items) =>
      items.filter((item) => !String(item.id).startsWith("translation-")),
    );
    try {
      const response = await fetch(
        "http://localhost:4174/api/imports/latest/translate-images",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            assetIds: targets.map((asset) => asset.id),
            translationDirection,
          }),
        },
      );
      if (!response.ok) {
        const result = await response.json().catch(() => ({}));
        const detail = result.errors?.[0]?.error;
        throw new Error(
          `${result.error || "이미지 번역에 실패했습니다."}${detail ? ` 첫 오류: ${detail}` : ""}`,
        );
      }
      if (!response.body) throw new Error("번역 진행 스트림을 시작하지 못했습니다.");
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      let completedErrors: unknown[] = [];
      const handleEvent = async (event: string, payload: Record<string, unknown>) => {
        if (event === "asset-complete") {
          const restoredAsset = payload.restoredAsset as ProjectAsset;
          const assetTranslations = (payload.translatedTexts || []) as ProjectText[];
          if (!restoredAsset?.id) return;
          streamedRestored.push({ ...restoredAsset, placement: "unplaced" });
          streamedTranslations.push(
            ...assetTranslations.map((item) => ({ ...item, placement: "unplaced" as const })),
          );
          setAssets((items) => [
            ...items.filter((item) => item.id !== restoredAsset.id),
            { ...restoredAsset, placement: "unplaced" as const },
          ]);
          setTexts((items) => [
            ...items.filter((item) => !assetTranslations.some((text) => text.id === item.id)),
            ...assetTranslations.map((item) => ({ ...item, placement: "unplaced" as const })),
          ]);
          await appendTranslatedAsset(
            restoredAsset,
            assetTranslations,
            Number(payload.sourceIndex) || 0,
          );
          setSelectedAssetIds(new Set(streamedRestored.map((asset) => asset.id)));
          setActiveLibraryMenu("ocr-text");
          setNotice(
            `번역 결과 수신: ${Number(payload.completedAssetCount) || streamedRestored.length}/${Number(payload.totalAssetCount) || targets.length} 이미지 · 이동 가능한 번역 텍스트 ${streamedTranslations.length}개`,
          );
        }
        if (event === "error") throw new Error(String(payload.error || "이미지 번역에 실패했습니다."));
        if (event === "complete") completedErrors = Array.isArray(payload.errors) ? payload.errors : [];
      };
      while (true) {
        const { value, done } = await reader.read();
        buffer += decoder.decode(value || new Uint8Array(), { stream: !done });
        const messages = buffer.split(/\r?\n\r?\n/);
        buffer = messages.pop() || "";
        for (const message of messages) {
          const event = message.match(/^event:\s*(.+)$/m)?.[1];
          const raw = message.match(/^data:\s*(.+)$/m)?.[1];
          if (event && raw) await handleEvent(event, JSON.parse(raw));
        }
        if (done) break;
      }
      if (!streamedRestored.length)
        throw new Error("복원된 배경 이미지가 생성되지 않았습니다.");
      setNotice(
        `번역 완료 (${directionLabel}): 복원 배경 ${streamedRestored.length}개, 이동 가능한 번역 텍스트 ${streamedTranslations.length}개.${completedErrors.length ? ` 실패 ${completedErrors.length}개` : ""}`,
      );
    } catch (error) {
      setNotice(
        error instanceof Error
          ? error.message
          : "이미지 번역 중 오류가 발생했습니다.",
      );
    } finally {
      setIsImageTranslating(false);
    }
  };

  const optimizeTranslatedLayout = async () => {
    const restored = assets.filter(
      (asset) =>
        asset.source === "generated" &&
        asset.status === "restored" &&
        Boolean(asset.sourceUrl?.includes("/generated/")),
    );
    const restoredIds = new Set(restored.map((asset) => asset.id));
    const translations = texts.filter(
      (text) =>
        String(text.id).startsWith("translation-") &&
        restoredIds.has(text.assetId || ""),
    );
    if (!restored.length || !translations.length) {
      setNotice("먼저 AI 이미지 번역·배경 복원을 완료하세요.");
      return;
    }
    setIsLayoutOptimizing(true);
    setNotice("AI 배치 최적화 Agent가 제품·얼굴·여백을 피해서 번역 텍스트를 조정하고 있습니다...");
    try {
      const response = await fetch(
        "http://localhost:4174/api/imports/latest/optimize-translated-layout",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ assets: restored, texts: translations }),
        },
      );
      const result = await response.json().catch(() => ({}));
      if (!response.ok)
        throw new Error(result.error || "AI 배치 최적화에 실패했습니다.");
      const layouts = new Map<string, OptimizedTextLayout>(
        (result.layouts || []).map((layout: OptimizedTextLayout) => [
          layout.id,
          layout,
        ]),
      );
      if (!layouts.size)
        throw new Error("배치 최적화 결과가 생성되지 않았습니다.");
      const optimizedTranslations = translations.map((text) => {
        const layout = layouts.get(text.id);
        if (!layout) return text;
        return {
          ...text,
          bounds: layout.bounds || text.bounds,
          fontSize: Math.max(
            12,
            Math.round((text.fontSize || 20) * (layout.fontScale || 1)),
          ),
          color: layout.color || text.color,
          align: layout.align || text.align,
        };
      });
      const optimizedById = new Map(
        optimizedTranslations.map((text) => [text.id, text]),
      );
      setTexts((items) =>
        items.map((item) => optimizedById.get(item.id) || item),
      );
      await composeTranslatedPage(restored, optimizedTranslations);
      setNotice(
        `AI 배치 최적화 완료: 번역 텍스트 ${layouts.size}개를 조정했습니다.${result.errors?.length ? ` 일부 이미지 실패 ${result.errors.length}개` : ""}`,
      );
    } catch (error) {
      setNotice(
        error instanceof Error
          ? error.message
          : "AI 배치 최적화 중 오류가 발생했습니다.",
      );
    } finally {
      setIsLayoutOptimizing(false);
    }
  };

  const appendTranslatedAsset = async (
    asset: ProjectAsset,
    translations: ProjectText[],
    sourceIndex: number,
  ) => {
    const canvas = canvasRef.current;
    if (!canvas || !asset.sourceUrl) return;
    const existing = canvas
      .getObjects()
      .find(
        (object) =>
          (object as FabricObject & { projectId?: string }).projectId === asset.id,
      );
    if (existing) return;
    const source = asset.sourceUrl.startsWith("http://localhost:4174/generated/")
      ? asset.sourceUrl
      : `http://localhost:4174/api/assets/proxy?url=${encodeURIComponent(asset.sourceUrl)}`;
    const image = await FabricImage.fromURL(source, { crossOrigin: "anonymous" });
    const canvasWidth = canvas.getWidth();
    const renderedImages = canvas
      .getObjects()
      .filter((object) => object.type === "image")
      .map((object) => ({
        object,
        sourceIndex:
          Number(
            (object as FabricObject & { translationSourceIndex?: number })
              .translationSourceIndex,
          ) || 0,
      }));
    const previousImages = renderedImages.filter(
      (item) => item.sourceIndex < sourceIndex,
    );
    const top = previousImages.length
      ? Math.max(
          ...previousImages.map(
            (item) => (item.object.top || 0) + item.object.getScaledHeight(),
          ),
        )
      : 0;
    const scale = canvasWidth / (image.width || canvasWidth);
    image.set({
      left: 0,
      top,
      scaleX: scale,
      scaleY: scale,
      selectable: true,
    });
    addProjectObject(image, asset.id);
    (image as FabricObject & { translationSourceIndex?: number }).translationSourceIndex =
      sourceIndex;
    const renderedHeight = (image.height || 0) * scale;
    const hasFollowingImage = renderedImages.some(
      (item) => item.sourceIndex > sourceIndex,
    );
    if (hasFollowingImage) {
      canvas.getObjects().forEach((object) => {
        if ((object.top || 0) >= top) object.set({ top: (object.top || 0) + renderedHeight });
      });
    }
    canvas.add(image);
    for (const textItem of translations) {
      if (!textItem.bounds) continue;
      const width = textItem.bounds.width * canvasWidth;
      const targetHeight = Math.max(18, textItem.bounds.height * renderedHeight);
      const text = new Textbox(textItem.translated || textItem.original, {
        left: textItem.bounds.x * canvasWidth,
        top: top + textItem.bounds.y * renderedHeight,
        width,
        fontSize: Math.max(13, (textItem.fontSize || 20) * scale),
        fill: textItem.color || "#1f2937",
        fontWeight: textItem.fontWeight || "400",
        textAlign: textItem.align || "left",
        fontFamily: "Arial, sans-serif",
        padding: 4,
        cornerStyle: "circle",
        transparentCorners: false,
      });
      while (text.height > targetHeight * 1.25 && text.fontSize > 10) {
        text.set({ fontSize: text.fontSize - 1 });
      }
      addProjectObject(text, textItem.id);
      canvas.add(text);
    }
    const height = Math.max(DEFAULT_HEIGHT, Math.ceil(top + renderedHeight));
    canvas.setDimensions({ width: canvasWidth, height });
    setCanvasSize({ width: canvasWidth, height });
    canvas.requestRenderAll();
  };

  const composeTranslatedPage = async (
    restored: ProjectAsset[],
    translations: ProjectText[],
  ) => {
    const canvas = canvasRef.current;
    if (!canvas || !restored.length) return;
    canvas.clear();
    canvas.backgroundColor = "#ffffff";
    const placements = new Map<
      string,
      { top: number; scale: number; height: number }
    >();
    let cursor = 0;
    for (const asset of restored) {
      const source = asset.sourceUrl?.startsWith(
        "http://localhost:4174/generated/",
      )
        ? asset.sourceUrl
        : `http://localhost:4174/api/assets/proxy?url=${encodeURIComponent(asset.sourceUrl || "")}`;
      const image = await FabricImage.fromURL(source, {
        crossOrigin: "anonymous",
      });
      const scale = canvasSize.width / (image.width || canvasSize.width);
      image.set({
        left: 0,
        top: cursor,
        scaleX: scale,
        scaleY: scale,
        selectable: true,
      });
      addProjectObject(image, asset.id);
      canvas.add(image);
      const renderedHeight = (image.height || 0) * scale;
      placements.set(asset.id, { top: cursor, scale, height: renderedHeight });
      cursor += renderedHeight;
    }
    for (const textItem of translations) {
      const placement = placements.get(textItem.assetId || "");
      if (!placement || !textItem.bounds) continue;
      const width = textItem.bounds.width * canvasSize.width;
      const fontSize = Math.max(
        13,
        (textItem.fontSize || 20) * placement.scale,
      );
      const targetHeight = Math.max(
        18,
        textItem.bounds.height * placement.height,
      );
      const text = new Textbox(textItem.translated || textItem.original, {
        left: textItem.bounds.x * canvasSize.width,
        top: placement.top + textItem.bounds.y * placement.height,
        width,
        fontSize,
        fill: textItem.color || "#1f2937",
        fontWeight: textItem.fontWeight || "400",
        textAlign: textItem.align || "left",
        fontFamily: "Arial, sans-serif",
        padding: 4,
        cornerStyle: "circle",
        transparentCorners: false,
      });
      while (text.height > targetHeight * 1.25 && text.fontSize > 10) {
        text.set({ fontSize: text.fontSize - 1 });
      }
      addProjectObject(text, textItem.id);
      canvas.add(text);
    }
    const nextHeight = Math.max(DEFAULT_HEIGHT, Math.ceil(cursor));
    canvas.setDimensions({ width: canvasSize.width, height: nextHeight });
    setCanvasSize({ width: canvasSize.width, height: nextHeight });
    canvas.requestRenderAll();
  };

  const uploadBackground = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file || !validateImage(file)) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const image = await FabricImage.fromURL(await readAsDataUrl(file));
    const scale = Math.max(
      canvasSize.width / (image.width || 1),
      canvasSize.height / (image.height || 1),
    );
    image.set({
      left: (canvasSize.width - (image.width || 0) * scale) / 2,
      top: (canvasSize.height - (image.height || 0) * scale) / 2,
      scaleX: scale,
      scaleY: scale,
      selectable: false,
      evented: false,
    });
    canvas.backgroundImage = image;
    canvas.requestRenderAll();
    setNotice(`${file.name}을 작업 배경으로 적용했습니다.`);
  };

  const updateSelected = (updates: Record<string, unknown>) => {
    const canvas = canvasRef.current;
    const object = canvas?.getActiveObject();
    if (!canvas || !object) return;
    object.set(updates as never);
    object.setCoords();
    canvas.requestRenderAll();
    forceRender((value) => value + 1);
  };

  const removeSelected = () => {
    const canvas = canvasRef.current;
    const object = canvas?.getActiveObject();
    if (!canvas || !object) return;
    const id = (object as FabricObject & { projectId?: string }).projectId;
    canvas.remove(object);
    canvas.discardActiveObject();
    canvas.requestRenderAll();
    setTexts((items) => items.filter((item) => item.id !== id));
    setAssets((items) => items.filter((item) => item.id !== id));
    setSelectedObject(null);
    setSelectedId(null);
    setNotice("선택한 요소를 삭제했습니다.");
  };

  const moveLayer = (direction: "up" | "down") => {
    const canvas = canvasRef.current;
    const object = canvas?.getActiveObject();
    if (!canvas || !object) return;
    if (direction === "up") canvas.bringObjectForward(object);
    else canvas.sendObjectBackwards(object);
    canvas.requestRenderAll();
  };

  const resetCanvas = () => {
    canvasRef.current?.clear();
    if (canvasRef.current) {
      canvasRef.current.backgroundColor = "#ffffff";
      canvasRef.current.requestRenderAll();
    }
    setTexts([]);
    setAssets([]);
    setWorkflow("input");
    setSelectedObject(null);
    setSelectedId(null);
    setNotice("새 프로젝트를 시작할 수 있습니다.");
  };

  const downloadImage = () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    try {
      const dataUrl = canvas.toDataURL({
        format: exportFormat,
        quality: exportFormat === "jpeg" ? 0.92 : 1,
        multiplier: 1,
      });
      const link = document.createElement("a");
      link.href = dataUrl;
      link.download = `detail-page.${exportFormat === "jpeg" ? "jpg" : "png"}`;
      link.click();
      setNotice("이미지를 다운로드했습니다.");
    } catch {
      setNotice(
        "이미지 내보내기에 실패했습니다. 에셋을 다시 배치한 뒤 재시도하세요.",
      );
    }
  };

  const downloadHtml = async () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    try {
      const zip = new JSZip();
      const pngDataUrl = canvas.toDataURL({ format: "png", multiplier: 1 });
      zip.file("assets/detail-page.png", pngDataUrl.split(",")[1], {
        base64: true,
      });
      const html = `<!doctype html><html lang="ko"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Generated Detail Page</title><style>body{margin:0;background:#f7f5ef}main{margin:0 auto;width:min(100%,${canvasSize.width}px)}img{display:block;width:100%;height:auto}</style></head><body><main><img src="assets/detail-page.png" width="${canvasSize.width}" height="${canvasSize.height}" alt="Generated detail page"></main></body></html>`;
      zip.file("index.html", html);
      const blob = await zip.generateAsync({ type: "blob" });
      const link = document.createElement("a");
      const objectUrl = URL.createObjectURL(blob);
      link.href = objectUrl;
      link.download = "detail-page.zip";
      link.click();
      URL.revokeObjectURL(objectUrl);
      setNotice("HTML ZIP을 다운로드했습니다.");
    } catch {
      setNotice(
        "HTML 내보내기에 실패했습니다. 에셋을 다시 배치한 뒤 재시도하세요.",
      );
    }
  };

  const isText = selectedObject?.type === "i-text";
  const selectedOpacity = Math.round((selectedObject?.opacity ?? 1) * 100);
  const stepLabel =
    workflow === "input"
      ? "INPUT"
      : workflow === "analyzing"
        ? "ANALYZING"
        : workflow === "ready"
          ? "REVIEW"
          : "EDIT";

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand">
          <span className="brand-mark">✦</span>
          <span>Detail Page Transformer</span>
          <span className="version-chip">MVP v2</span>
        </div>
        <div className="topbar-actions">
          <button
            className="button button-ghost import-button"
            onClick={() => void importBrowserPage()}
          >
            현재 페이지 가져오기
          </button>
          <button className="button button-ghost" onClick={resetCanvas}>
            새 작업
          </button>
          <select
            value={exportFormat}
            onChange={(event) =>
              setExportFormat(event.target.value as ExportFormat)
            }
          >
            <option value="png">PNG</option>
            <option value="jpeg">JPG</option>
          </select>
          <button className="button button-ghost" onClick={downloadHtml}>
            HTML ZIP
          </button>
          <button className="button button-primary" onClick={downloadImage}>
            다운로드
          </button>
        </div>
      </header>
      <div className="workflow-bar">
        <span className={workflow !== "input" ? "done" : "active"}>
          01 입력
        </span>
        <i />{" "}
        <span
          className={
            workflow === "analyzing"
              ? "active"
              : workflow === "input"
                ? ""
                : "done"
          }
        >
          02 분석
        </span>
        <i />
        <span
          className={
            workflow === "ready"
              ? "active"
              : workflow === "generated"
                ? "done"
                : ""
          }
        >
          03 자동 생성
        </span>
        <i />
        <span className={workflow === "generated" ? "active" : ""}>
          04 편집
        </span>
        <strong>{stepLabel}</strong>
      </div>
      <main className="workspace">
        <aside className="sidebar left-panel">
          <div className="panel-heading">
            <span>PROJECT INPUT</span>
            <span className="panel-caption">
              {isContentSelecting ? "SELECTING" : "SOURCE"}
            </span>
          </div>
          <div className="url-card source">
            <label>
              원본 상세페이지 URL
              <small>이미지 속 텍스트를 선택한 언어로 번역합니다</small>
            </label>
            <input
              value={sourceUrl}
              onChange={(event) => setSourceUrl(event.target.value)}
              placeholder="https://source-shop.com/..."
            />
          </div>
          <div className="translation-direction" role="group" aria-label="번역 방향">
            <button
              type="button"
              className={translationDirection === "ko-to-en" ? "active" : ""}
              onClick={() => setTranslationDirection("ko-to-en")}
              disabled={isImageTranslating}
            >
              한글 → 영어
            </button>
            <button
              type="button"
              className={translationDirection === "en-to-ko" ? "active" : ""}
              onClick={() => setTranslationDirection("en-to-ko")}
              disabled={isImageTranslating}
            >
              영어 → 한글
            </button>
          </div>
          <button
            className="auto-button"
            onClick={() => void translateSelectedImages()}
            disabled={pageAssets.length === 0 || isImageTranslating}
          >
            {isImageTranslating
              ? "AI 번역·배경 복원 중..."
              : `✦ ${translationDirection === "ko-to-en" ? "한글 → 영어" : "영어 → 한글"} 번역·배경 복원`}
          </button>
          <button
            className="layout-agent-button"
            onClick={() => void optimizeTranslatedLayout()}
            disabled={
              isImageTranslating ||
              isLayoutOptimizing ||
              !texts.some((item) => String(item.id).startsWith("translation-"))
            }
          >
            {isLayoutOptimizing
              ? "AI 최종 배치 최적화 중..."
              : "✦ AI 최종 배치 최적화"}
          </button>
          <div className="divider" />
          <div className="panel-heading list-heading">
            <span>EXTRACTED LIBRARY</span>
            <span className="panel-caption">EDITABLE</span>
          </div>
          <div className="library-scroll-area">
            <div
              className="library-menu"
              role="tablist"
              aria-label="추출 항목 메뉴"
            >
              <button
                className={activeLibraryMenu === "html-text" ? "active" : ""}
                onClick={() => setActiveLibraryMenu("html-text")}
              >
                HTML 텍스트 <span>{htmlTexts.length}</span>
              </button>
              <button
                className={activeLibraryMenu === "ocr-text" ? "active" : ""}
                onClick={() => setActiveLibraryMenu("ocr-text")}
              >
                OCR 텍스트 <span>{ocrTexts.length}</span>
              </button>
              <button
                className={activeLibraryMenu === "page-assets" ? "active" : ""}
                onClick={() => setActiveLibraryMenu("page-assets")}
              >
                페이지 에셋 <span>{pageAssets.length}</span>
              </button>
              <button
                className={activeLibraryMenu === "image-assets" ? "active" : ""}
                onClick={() => setActiveLibraryMenu("image-assets")}
              >
                이미지 내부 에셋 <span>{imageAssets.length}</span>
              </button>
            </div>
            {activeLibraryMenu === "html-text" ||
            activeLibraryMenu === "ocr-text" ? (
              <>
                <button
                  className="batch-action"
                  onClick={() =>
                    visibleTexts.forEach((item, index) =>
                      placeText(item.id, index),
                    )
                  }
                  disabled={visibleTexts.length === 0}
                >
                  {activeLibraryMenu === "ocr-text"
                    ? "OCR 텍스트 전체 배치"
                    : "HTML 텍스트 전체 배치"}
                </button>
                <div className="item-list">
                  {visibleTexts.length === 0 ? (
                    <p className="empty-library">
                      {activeLibraryMenu === "ocr-text"
                        ? "OCR을 실행하면 이미지 안의 텍스트가 이곳에 표시됩니다."
                        : "추출된 HTML 텍스트가 없습니다."}
                    </p>
                  ) : (
                    visibleTexts.map((item) => (
                      <div
                        className={`list-item ${selectedId === item.id ? "selected" : ""}`}
                        key={item.id}
                      >
                        <button
                          className="list-item-main"
                          onClick={() => selectProjectItem(item.id)}
                        >
                          <span className={`source-dot ${item.source}`} />
                          <span>
                            <strong>{item.translated || item.original}</strong>
                            <small>
                              {item.role.toUpperCase()} ·{" "}
                              {item.placement === "placed"
                                ? "PLACED"
                                : "UNPLACED"}
                            </small>
                          </span>
                        </button>
                        <button
                          className="place-button"
                          onClick={() => placeText(item.id)}
                        >
                          {item.placement === "placed" ? "선택" : "배치"}
                        </button>
                      </div>
                    ))
                  )}
                </div>
              </>
            ) : (
              <>
                <div className="asset-batch-actions">
                  <button
                    onClick={toggleAllAssets}
                    disabled={visibleAssets.length === 0}
                  >
                    {visibleAssets.length > 0 &&
                    visibleAssets.every((asset) =>
                      selectedAssetIds.has(asset.id),
                    )
                      ? "전체 해제"
                      : "전체 선택"}
                  </button>
                  <button
                    className="batch-place"
                    onClick={() => void placeSelectedAssets()}
                    disabled={selectedVisibleAssetCount === 0}
                  >
                    선택 {selectedVisibleAssetCount}개 배치
                  </button>
                  {activeLibraryMenu === "page-assets" && (
                    <>
                      <button
                        className="batch-ocr"
                        onClick={() => void runOcrForSelectedAssets()}
                        disabled={selectedVisibleAssetCount === 0}
                      >
                        선택 에셋 OCR
                      </button>
                      <button
                        className="batch-ocr"
                        onClick={() =>
                          void extractComponentsForSelectedAssets()
                        }
                        disabled={selectedVisibleAssetCount === 0}
                      >
                        AI 이미지 컴포넌트 분리
                      </button>
                    </>
                  )}
                </div>
                <div className="asset-list">
                  {visibleAssets.length === 0 ? (
                    <p className="empty-library">
                      이미지 내부 에셋 분할을 실행하면 상품·로고·장식이 이곳에
                      표시됩니다.
                    </p>
                  ) : (
                    visibleAssets.map((item) => (
                      <div
                        className={`asset-row ${selectedId === item.id ? "selected" : ""}`}
                        key={item.id}
                      >
                        <input
                          className="asset-select-check"
                          type="checkbox"
                          checked={selectedAssetIds.has(item.id)}
                          onChange={() => toggleAssetSelection(item.id)}
                          aria-label={`${item.name} 선택`}
                        />
                        <button
                          className="asset-select"
                          onClick={() => selectProjectItem(item.id)}
                        >
                          <span className={`asset-thumb ${item.type}`}>
                            <span>
                              {item.type === "product"
                                ? "▧"
                                : item.type === "decoration"
                                  ? "✦"
                                  : "▤"}
                            </span>
                          </span>
                          <span className="asset-info">
                            <strong>{item.name}</strong>
                            <small>
                              {item.type.toUpperCase()} ·{" "}
                              {item.placement.toUpperCase()}
                            </small>
                          </span>
                        </button>
                        <button
                          className="place-button"
                          onClick={() => void placeAsset(item.id)}
                        >
                          {item.placement === "placed" ? "선택" : "배치"}
                        </button>
                      </div>
                    ))
                  )}
                </div>
              </>
            )}
          </div>
        </aside>
        <section className="stage-area">
          <div className="stage-toolbar">
            <span className="status-dot" />
            <span>{notice}</span>
            <span className="stage-size">
              {canvasSize.width} × {canvasSize.height}px
            </span>
          </div>
          <div className="stage-scroll">
            <div className="canvas-frame">
              <canvas ref={canvasElement} />
            </div>
          </div>
        </section>
        <aside className="sidebar right-panel">
          <button
            className="upload-row"
            onClick={() => assetInputRef.current?.click()}
          >
            ＋ 에셋 추가
          </button>
          <input
            ref={assetInputRef}
            type="file"
            accept="image/png,image/jpeg"
            hidden
            onChange={uploadAsset}
          />
          <button
            className="background-row"
            onClick={() => backgroundInputRef.current?.click()}
          >
            ▧ 작업 배경 업로드
          </button>
          <input
            ref={backgroundInputRef}
            type="file"
            accept="image/png,image/jpeg"
            hidden
            onChange={uploadBackground}
          />
          <div className="divider" />
          <div className="panel-heading">
            <span>INSPECTOR</span>
            <span className="panel-caption">EDIT</span>
          </div>
          <div className="property-section">
            <label className="field-label">작업 영역</label>
            <div className="size-fields">
              <label>
                W
                <input
                  type="number"
                  min="320"
                  value={canvasSize.width}
                  onChange={(event) =>
                    setCanvasSize((size) => ({
                      ...size,
                      width: Number(event.target.value) || 320,
                    }))
                  }
                />
              </label>
              <span>×</span>
              <label>
                H
                <input
                  type="number"
                  min="320"
                  value={canvasSize.height}
                  onChange={(event) =>
                    setCanvasSize((size) => ({
                      ...size,
                      height: Number(event.target.value) || 320,
                    }))
                  }
                />
              </label>
            </div>
          </div>
          {selectedObject ? (
            <>
              <div className="property-section selected-title">
                <label className="field-label">선택한 요소</label>
                <span className="type-pill">{isText ? "TEXT" : "ASSET"}</span>
              </div>
              {isText && (
                <div className="property-section">
                  <label className="field-label">번역 텍스트</label>
                  <input
                    className="full-input"
                    value={
                      texts.find((item) => item.id === selectedId)
                        ?.translated ??
                      (selectedObject as IText).text ??
                      ""
                    }
                    onChange={(event) =>
                      selectedId &&
                      updateSelectedText(selectedId, event.target.value)
                    }
                  />
                  <div className="control-row">
                    <label>
                      크기
                      <input
                        type="number"
                        min="8"
                        value={(selectedObject as IText).fontSize ?? 16}
                        onChange={(event) =>
                          updateSelected({
                            fontSize: Number(event.target.value) || 8,
                          })
                        }
                      />
                    </label>
                    <label>
                      굵기
                      <select
                        value={(selectedObject as IText).fontWeight ?? "normal"}
                        onChange={(event) =>
                          updateSelected({ fontWeight: event.target.value })
                        }
                      >
                        <option value="normal">일반</option>
                        <option value="700">굵게</option>
                      </select>
                    </label>
                  </div>
                </div>
              )}
              <div className="property-section">
                <label className="field-label">
                  불투명도 <span>{selectedOpacity}%</span>
                </label>
                <input
                  className="range-input"
                  type="range"
                  min="0"
                  max="100"
                  value={selectedOpacity}
                  onChange={(event) =>
                    updateSelected({
                      opacity: Number(event.target.value) / 100,
                    })
                  }
                />
                <div className="control-row">
                  <label>
                    X
                    <input
                      type="number"
                      value={Math.round(selectedObject.left ?? 0)}
                      onChange={(event) =>
                        updateSelected({ left: Number(event.target.value) })
                      }
                    />
                  </label>
                  <label>
                    Y
                    <input
                      type="number"
                      value={Math.round(selectedObject.top ?? 0)}
                      onChange={(event) =>
                        updateSelected({ top: Number(event.target.value) })
                      }
                    />
                  </label>
                </div>
              </div>
              <div className="property-section layer-actions">
                <button onClick={() => moveLayer("up")}>앞으로</button>
                <button onClick={() => moveLayer("down")}>뒤로</button>
                <button className="danger-button" onClick={removeSelected}>
                  삭제
                </button>
              </div>
            </>
          ) : (
            <div className="empty-inspector">
              <span>⌁</span>
              <p>
                캔버스 또는 목록에서
                <br />
                요소를 선택하면 편집할 수 있습니다.
              </p>
            </div>
          )}
        </aside>
      </main>
      <footer className="footer">
        <span>LOCAL EDITOR · AI PIPELINE READY</span>
        <span>REFERENCE → SOURCE → TRANSLATE → DESIGN</span>
      </footer>
    </div>
  );
}

export default App;
