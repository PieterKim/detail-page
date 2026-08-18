import http from "node:http";
import { URL } from "node:url";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { promisify } from "node:util";
import sharp from "sharp";

if (existsSync(join(process.cwd(), ".env"))) {
  for (const line of readFileSync(join(process.cwd(), ".env"), "utf8").split(
    /\r?\n/,
  )) {
    const match = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (match && !process.env[match[1]])
      process.env[match[1]] = match[2].replace(/^['"]|['"]$/g, "");
  }
}

const port = Number(process.env.PORT || 4174);
const MAX_HTML_BYTES = 5 * 1024 * 1024;
const generatedDir = join(process.cwd(), "generated");
let latestBrowserImport = null;
const execFileAsync = promisify(execFile);
const bundledPython = join(
  process.env.USERPROFILE || "",
  ".cache",
  "codex-runtimes",
  "codex-primary-runtime",
  "dependencies",
  "python",
  "python.exe",
);
const pythonExecutable =
  process.env.PYTHON_EXECUTABLE ||
  (existsSync(bundledPython) ? bundledPython : "python");
const ocrScriptPath = join(process.cwd(), "ocr", "rapid_ocr.py");

const createRequestId = () =>
  `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;

const logServer = (requestId, event, details = {}) => {
  const timestamp = new Date().toISOString();
  console.log(
    `[${timestamp}] [detail-page] [${requestId}] ${event} ${JSON.stringify(details)}`,
  );
};

const errorMessage = (error) =>
  error instanceof Error ? error.message : String(error);

const getResponseOutputText = (result) => {
  if (typeof result?.output_text === "string" && result.output_text.trim())
    return result.output_text;
  return (result?.output || [])
    .flatMap((item) => item?.content || [])
    .filter(
      (part) => part?.type === "output_text" && typeof part.text === "string",
    )
    .map((part) => part.text)
    .join("\n");
};

const parseAiJson = (result) => {
  const raw = getResponseOutputText(result).trim();
  const json = raw.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  return JSON.parse(json || "{}");
};

const scoreProductText = (text) => {
  const value = `${text.original || ""} ${text.className || ""}`.toLowerCase();
  if (
    /로그인|회원가입|고객센터|장바구니|주문조회|전체 카테고리|검색|공지사항|이벤트|쿠폰|배송지/.test(
      value,
    )
  )
    return -10;
  let score = text.inDetailContent
    ? 12
    : text.role === "title"
      ? 8
      : text.role === "subtitle"
        ? 5
        : 2;
  if (
    /상품|제품|성분|용량|사용법|효능|특징|point|benefit|ingredient|how to/.test(
      value,
    )
  )
    score += 5;
  if (text.tag && /^h[1-4]$/.test(text.tag)) score += 3;
  if ((text.original || "").length >= 8) score += 1;
  return score;
};

const scoreProductAsset = (asset) => {
  const value =
    `${asset.name || ""} ${asset.alt || ""} ${asset.className || ""} ${asset.context || ""} ${asset.nearbyText || ""}`.toLowerCase();
  if (
    /logo|sprite|tracking|favicon|header|footer|gnb|nav|ads?\b|banner.*event|택배\s*없는|배송\s*안내|배송\s*공지|휴무\s*안내|배송\s*지연/.test(
      value,
    )
  )
    return -10;
  const width = Number(asset.bounds?.width) || 0;
  const height = Number(asset.bounds?.height) || 0;
  let score =
    asset.selectedByUser || asset.selectedDetailByUser
      ? 100
      : asset.inDetailContent
        ? 16
        : asset.type === "product"
          ? 5
          : asset.type === "banner"
            ? 3
            : 1;
  if (width >= 240 && height >= 160) score += 5;
  if (width * height >= 120000) score += 3;
  if (/product|goods|detail|item|제품|상품/.test(value)) score += 4;
  if (width < 80 || height < 80) score -= 3;
  return score;
};

const buildLocalContentSelection = ({ texts = [], assets = [] }) => {
  const selectedTexts = texts
    .map((item) => ({ item, score: scoreProductText(item) }))
    .filter(({ score }) => score >= 2)
    .sort((a, b) => b.score - a.score)
    .slice(0, 40)
    .map(({ item }) => item);
  const selectedAssets = assets
    .map((item) => ({ item, score: scoreProductAsset(item) }))
    .filter(({ score }) => score >= 3)
    .sort((a, b) => b.score - a.score)
    .slice(0, 60)
    .map(({ item }) => item);
  const userSelectedAssets = assets.filter(
    (item) => item.selectedByUser || item.selectedDetailByUser,
  );
  return {
    provider: "local-content-selector",
    selectedTexts: selectedTexts.length ? selectedTexts : texts.slice(0, 20),
    selectedAssets: userSelectedAssets.length
      ? userSelectedAssets
      : selectedAssets.length
        ? selectedAssets
        : assets.slice(0, 12),
    rationale: userSelectedAssets.length
      ? "사용자가 직접 선택한 대표 상품 이미지와 실제 상품 설명 이미지만 보존했습니다."
      : "상품 상세 컨테이너 하위 요소를 최우선으로 보존하고, 그 밖의 요소는 상품 관련 키워드·DOM 역할·이미지 크기와 파일 힌트로 선별했습니다.",
  };
};

const getAiContentSelection = async ({ texts, assets, pageTitle }) => {
  if (!process.env.OPENAI_API_KEY) return null;
  const input = {
    pageTitle,
    texts: texts.map(
      ({ id, original, role, tag, className, inDetailContent }) => ({
        id,
        original,
        role,
        tag,
        className,
        inDetailContent,
      }),
    ),
    assets: assets.map(
      ({
        id,
        name,
        type,
        alt,
        bounds,
        className,
        context,
        nearbyText,
        inDetailContent,
        selectedByUser,
        selectedDetailByUser,
      }) => ({
        id,
        name,
        type,
        alt,
        bounds,
        className,
        context,
        nearbyText,
        inDetailContent,
        selectedByUser,
        selectedDetailByUser,
      }),
    ),
  };
  const response = await fetch("https://api.openai.com/v1/responses", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${process.env.OPENAI_API_KEY}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model: process.env.OPENAI_MODEL || "gpt-5-mini",
      store: false,
      input: `You are a product-detail content selection agent. Select only product-detail content. Elements marked inDetailContent=true are inside the detected product detail container and should normally be retained unless they are clearly ads or global UI. Exclude global navigation, headers, footers, account/cart controls, recommendations, ads and unrelated site UI. Keep product title, claims, descriptions, specifications, usage and meaningful product/detail imagery. Return only JSON: {"textIds": string[], "assetIds": string[], "rationale": string}.\n${JSON.stringify(input)}`,
      text: { format: { type: "json_object" } },
    }),
    signal: AbortSignal.timeout(30000),
  });
  if (!response.ok)
    throw new Error(`콘텐츠 선별 AI 요청 실패: HTTP ${response.status}`);
  return parseAiJson(await response.json());
};

const getAiVisionContentSelection = async ({ assets, pageTitle }) => {
  if (!process.env.OPENAI_API_KEY) return null;
  const candidates = assets
    .filter((asset) => asset.sourceUrl)
    .filter((asset) => (Number(asset.bounds?.width) || 0) >= 80)
    .filter((asset) => (Number(asset.bounds?.height) || 0) >= 80)
    .sort(
      (a, b) =>
        Number(b.inDetailContent) - Number(a.inDetailContent) ||
        (Number(b.bounds?.width) || 0) * (Number(b.bounds?.height) || 0) -
          (Number(a.bounds?.width) || 0) * (Number(a.bounds?.height) || 0),
    )
    .slice(0, 36);
  if (candidates.length === 0) return null;
  const content = [
    {
      type: "input_text",
      text: `You are a vision agent for ecommerce product detail pages. The page title is ${JSON.stringify(pageTitle || "")}. Inspect every numbered candidate image. Select images that belong to this exact product: the main product image, images that repeatedly depict the same product, and product-detail explanation images. Exclude shipping/logistics notices, site navigation, logos, recommendations for other products, ads, reviews, and unrelated promotional banners. Return only JSON: {"assetIds": string[], "primaryAssetId": string, "rationale": string}.`,
    },
    ...candidates.flatMap((asset) => [
      {
        type: "input_text",
        text: `Candidate asset id=${asset.id}; filename=${asset.name}; alt=${asset.alt || ""}; nearby text=${asset.nearbyText || ""}`,
      },
      { type: "input_image", image_url: asset.sourceUrl, detail: "low" },
    ]),
  ];
  const response = await fetch("https://api.openai.com/v1/responses", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${process.env.OPENAI_API_KEY}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model:
        process.env.OPENAI_VISION_MODEL ||
        process.env.OPENAI_MODEL ||
        "gpt-5-mini",
      store: false,
      input: [{ role: "user", content }],
      text: { format: { type: "json_object" } },
    }),
    signal: AbortSignal.timeout(60000),
  });
  if (!response.ok)
    throw new Error(`비전 콘텐츠 선별 요청 실패: HTTP ${response.status}`);
  return parseAiJson(await response.json());
};

const getAiImageComponents = async (asset) => {
  if (!process.env.OPENAI_API_KEY)
    throw new Error("이미지 컴포넌트 분리에는 OPENAI_API_KEY가 필요합니다.");
  const response = await fetch("https://api.openai.com/v1/responses", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${process.env.OPENAI_API_KEY}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model:
        process.env.OPENAI_VISION_MODEL ||
        process.env.OPENAI_MODEL ||
        "gpt-5-mini",
      store: false,
      input: [
        {
          role: "user",
          content: [
            {
              type: "input_text",
              text: "Analyze this ecommerce image. Return only JSON: {components:[{label:string,type:'product'|'decoration'|'background',x:number,y:number,width:number,height:number}],texts:[{text:string,x:number,y:number,width:number,height:number}]}. Coordinates must be normalized 0..1. Extract meaningful product objects and reusable decorations; do not return the full image as a component. Read visible text accurately.",
            },
            { type: "input_image", image_url: asset.sourceUrl, detail: "high" },
          ],
        },
      ],
      text: { format: { type: "json_object" } },
    }),
    signal: AbortSignal.timeout(60000),
  });
  if (!response.ok)
    throw new Error(`이미지 분석 요청 실패: HTTP ${response.status}`);
  return parseAiJson(await response.json());
};

const clampUnit = (value) => Math.max(0, Math.min(1, Number(value) || 0));

const getAiImageTranslation = async (
  asset,
  imageDataUrl,
  ocrCandidates,
  translationDirection,
) => {
  if (!process.env.OPENAI_API_KEY)
    throw new Error("이미지 번역에는 OPENAI_API_KEY가 필요합니다.");
  const response = await fetch("https://api.openai.com/v1/responses", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${process.env.OPENAI_API_KEY}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model:
        process.env.OPENAI_VISION_MODEL ||
        process.env.OPENAI_MODEL ||
        "gpt-5-mini",
      store: false,
      input: [
        {
          role: "user",
          content: [
            {
              type: "input_text",
              text: `You are an ecommerce localization specialist. Extract EVERY visible ${translationDirection === "en-to-ko" ? "English" : "Korean"} marketing text block from this image, translate it naturally into concise ${translationDirection === "en-to-ko" ? "Korean" : "English"}, and preserve its visual hierarchy. OCR candidates are supplied below only as a noisy hint: correct their text, split or merge blocks as the image requires, and never copy unreadable OCR gibberish. Return only JSON: {texts:[{original:string,translated:string,x:number,y:number,width:number,height:number,fontWeight:'normal'|'bold',color:string,align:'left'|'center'|'right',fontScale:number}]}. Coordinates are normalized 0..1 and must tightly cover text. Include headings, labels, callouts, claims and captions. Exclude text printed on product packaging, watermark, and decorative brand marks. OCR candidates: ${JSON.stringify(ocrCandidates)}`,
            },
            { type: "input_image", image_url: imageDataUrl, detail: "high" },
          ],
        },
      ],
      text: { format: { type: "json_object" } },
    }),
    signal: AbortSignal.timeout(60000),
  });
  if (!response.ok)
    throw new Error(`이미지 번역 분석 실패: HTTP ${response.status}`);
  return parseAiJson(await response.json());
};

const getAiTranslatedLayout = async (imageDataUrl, texts) => {
  if (!process.env.OPENAI_API_KEY)
    throw new Error("배치 최적화에는 OPENAI_API_KEY가 필요합니다.");
  const response = await fetch("https://api.openai.com/v1/responses", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${process.env.OPENAI_API_KEY}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model:
        process.env.OPENAI_VISION_MODEL ||
        process.env.OPENAI_MODEL ||
        "gpt-5-mini",
      store: false,
      input: [
        {
          role: "user",
          content: [
            {
              type: "input_text",
              text: `You are a final layout QA agent for a localized ecommerce detail image. The image is a text-removed restored background. Place each translated text object so it follows the source composition while maximizing readability. Never cover the product, face, package, important visual feature, or image edge. Preserve grouping and hierarchy. Return only JSON: {layouts:[{id:string,x:number,y:number,width:number,height:number,fontScale:number,color:string,align:'left'|'center'|'right'}]}. All coordinates are normalized 0..1. Return one layout for every supplied text id. Existing translated text candidates: ${JSON.stringify(texts)}`,
            },
            { type: "input_image", image_url: imageDataUrl, detail: "high" },
          ],
        },
      ],
      text: { format: { type: "json_object" } },
    }),
    signal: AbortSignal.timeout(60000),
  });
  if (!response.ok)
    throw new Error(`배치 최적화 요청 실패: HTTP ${response.status}`);
  return parseAiJson(await response.json());
};

const readGeneratedImage = async (sourceUrl) => {
  const parsed = new URL(sourceUrl);
  if (!parsed.pathname.startsWith("/generated/"))
    throw new Error("복원된 배경 이미지만 배치 최적화할 수 있습니다.");
  const fileName = basename(parsed.pathname);
  if (!fileName || fileName !== parsed.pathname.slice("/generated/".length))
    throw new Error("복원 이미지 경로가 올바르지 않습니다.");
  return readFile(join(generatedDir, fileName));
};

const downloadImageAsPng = async (sourceUrl) => {
  const response = await fetch(assertPublicUrl(sourceUrl), {
    headers: { "User-Agent": "DetailPageTransformer/0.1" },
  });
  if (!response.ok)
    throw new Error(`원본 이미지 다운로드 실패: HTTP ${response.status}`);
  return sharp(Buffer.from(await response.arrayBuffer()))
    .png()
    .toBuffer();
};

const runImageOcrBuffer = async (image, name = "source.png") => {
  const folder = await mkdtemp(join(tmpdir(), "detail-page-ocr-"));
  const imagePath = join(folder, name.replace(/[^a-zA-Z0-9_.-]/g, "-"));
  try {
    await writeFile(imagePath, image);
    const { stdout } = await execFileAsync(
      pythonExecutable,
      [ocrScriptPath, imagePath],
      {
        timeout: 120000,
        maxBuffer: 5 * 1024 * 1024,
        env: { ...process.env, PYTHONPATH: join(process.cwd(), ".rapidocr") },
      },
    );
    const result = JSON.parse(stdout.trim().split(/\r?\n/).at(-1));
    if (!result.ok)
      throw new Error(result.error || "OCR 엔진이 결과를 반환하지 않았습니다.");
    return result.texts || [];
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
};

const createTextMask = async (width, height, texts) => {
  const rectangles = texts
    .map((text) => {
      const padding = Math.max(8, Math.round(Math.min(width, height) * 0.012));
      const x = Math.max(0, Math.round(clampUnit(text.x) * width) - padding);
      const y = Math.max(0, Math.round(clampUnit(text.y) * height) - padding);
      const w = Math.min(
        width - x,
        Math.round(clampUnit(text.width) * width) + padding * 2,
      );
      const h = Math.min(
        height - y,
        Math.round(clampUnit(text.height) * height) + padding * 2,
      );
      return `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="black"/>`;
    })
    .join("");
  return sharp({
    create: {
      width,
      height,
      channels: 4,
      background: { r: 255, g: 255, b: 255, alpha: 1 },
    },
  })
    .composite([
      {
        input: Buffer.from(
          `<svg width="${width}" height="${height}" xmlns="http://www.w3.org/2000/svg">${rectangles}</svg>`,
        ),
        blend: "dest-out",
      },
    ])
    .png()
    .toBuffer();
};

const inpaintTextBackground = async (
  sourcePng,
  maskPng,
  texts,
  width,
  height,
) => {
  const form = new FormData();
  form.append("model", process.env.OPENAI_IMAGE_MODEL || "gpt-image-1.5");
  form.append(
    "prompt",
    "Remove only the visible Korean text inside the transparent mask areas. Reconstruct the underlying background naturally. Preserve every product, package, decoration, color, composition, and unmasked pixel. Do not add any text, logo, watermark, or new object.",
  );
  form.append(
    "image",
    new Blob([sourcePng], { type: "image/png" }),
    "source.png",
  );
  form.append("mask", new Blob([maskPng], { type: "image/png" }), "mask.png");
  form.append("size", height > width ? "1024x1536" : "1536x1024");
  form.append("output_format", "png");
  const response = await fetch("https://api.openai.com/v1/images/edits", {
    method: "POST",
    headers: { Authorization: `Bearer ${process.env.OPENAI_API_KEY}` },
    body: form,
    signal: AbortSignal.timeout(120000),
  });
  if (!response.ok) {
    const detail = await response.text();
    throw new Error(
      `배경 복원 요청 실패: HTTP ${response.status}${detail ? ` - ${detail.slice(0, 1200)}` : ""}`,
    );
  }
  const result = await response.json();
  const base64 = result.data?.[0]?.b64_json;
  if (!base64) throw new Error("배경 복원 이미지가 반환되지 않았습니다.");
  return Buffer.from(base64, "base64");
};

const sendJson = (response, status, payload) => {
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "Content-Type",
    "Access-Control-Allow-Methods": "GET, POST, PATCH, OPTIONS",
  });
  response.end(JSON.stringify(payload));
};

const startSse = (response) => {
  response.writeHead(200, {
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-cache, no-transform",
    Connection: "keep-alive",
    "Access-Control-Allow-Origin": "*",
  });
  response.flushHeaders?.();
};

const sendSse = (response, event, payload) => {
  response.write(`event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`);
};

const sendBinary = (response, status, contentType, buffer) => {
  response.writeHead(status, {
    "Content-Type": contentType,
    "Cache-Control": "public, max-age=300",
    "Access-Control-Allow-Origin": "*",
  });
  response.end(buffer);
};

const readBody = async (request) => {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  const raw = Buffer.concat(chunks).toString("utf8");
  return raw ? JSON.parse(raw) : {};
};

const normalizeBrowserImport = (body) => {
  const sourceUrl = body?.metadata?.sourceUrl;
  assertPublicUrl(sourceUrl);
  const texts = Array.isArray(body.texts) ? body.texts.slice(0, 120) : [];
  const assets = Array.isArray(body.assets) ? body.assets.slice(0, 150) : [];
  const ocrTexts = Array.isArray(body.ocrTexts)
    ? body.ocrTexts.slice(0, 200)
    : [];
  const imageAssets = Array.isArray(body.imageAssets)
    ? body.imageAssets.slice(0, 200)
    : [];
  const normalizeText = (text, index, source) => ({
    id: `${source}-text-${index + 1}`,
    original: String(text.original || text.text || "").slice(0, 500),
    translated: "",
    role: ["title", "subtitle", "body", "button"].includes(text.role)
      ? text.role
      : "body",
    source,
    tag: String(text.tag || "").slice(0, 30),
    className: String(text.className || "").slice(0, 240),
    position: text.position,
    inDetailContent: Boolean(text.inDetailContent),
  });
  const normalizeAsset = (asset, index, source, extractedFrom) => ({
    id: `${source}-asset-${index + 1}`,
    name: String(asset.name || `asset-${index + 1}`).slice(0, 200),
    type: ["product", "banner", "icon", "background", "decoration"].includes(
      asset.type,
    )
      ? asset.type
      : "product",
    source,
    status: ["original", "restored", "regenerated"].includes(asset.status)
      ? asset.status
      : "original",
    placement: "unplaced",
    extractedFrom,
    sourceUrl: String(asset.sourceUrl || ""),
    alt: String(asset.alt || "").slice(0, 300),
    className: String(asset.className || "").slice(0, 240),
    bounds: asset.bounds,
    context: String(asset.context || "").slice(0, 240),
    nearbyText: String(asset.nearbyText || "").slice(0, 500),
    inDetailContent: Boolean(asset.inDetailContent),
    selectedByUser: Boolean(asset.selectedByUser),
    selectedDetailByUser: Boolean(asset.selectedDetailByUser),
  });
  return {
    id: `browser-import-${Date.now()}`,
    importedAt: new Date().toISOString(),
    metadata: {
      sourceUrl,
      title: String(body?.metadata?.title || "").slice(0, 300),
    },
    theme: {
      backgroundColor: String(body?.theme?.backgroundColor || "#ffffff").slice(
        0,
        40,
      ),
      textColor: String(body?.theme?.textColor || "#243328").slice(0, 40),
      headingColor: String(
        body?.theme?.headingColor || body?.theme?.textColor || "#164b3b",
      ).slice(0, 40),
      accentColor: String(body?.theme?.accentColor || "#234f42").slice(0, 40),
      fontFamily: String(body?.theme?.fontFamily || "Arial, sans-serif").slice(
        0,
        200,
      ),
      buttonRadius: Number.isFinite(Number(body?.theme?.buttonRadius))
        ? Math.min(Math.max(Number(body.theme.buttonRadius), 0), 80)
        : 8,
    },
    texts: texts
      .map((text, index) => normalizeText(text, index, "html"))
      .filter((text) => text.original.length >= 2),
    ocrTexts: ocrTexts
      .map((text, index) => normalizeText(text, index, "ocr"))
      .filter((text) => text.original.length >= 2),
    assets: assets
      .map((asset, index) =>
        normalizeAsset(asset, index, "html", "사용자 Chrome 탭"),
      )
      .filter((asset) => {
        try {
          return assertPublicUrl(asset.sourceUrl);
        } catch {
          return false;
        }
      }),
    imageAssets: imageAssets
      .map((asset, index) =>
        normalizeAsset(asset, index, "ocr-layer", "이미지 내부 에셋 분할"),
      )
      .filter((asset) => {
        try {
          return assertPublicUrl(asset.sourceUrl);
        } catch {
          return false;
        }
      }),
  };
};

const assertPublicUrl = (value) => {
  const url = new URL(value);
  if (!["http:", "https:"].includes(url.protocol))
    throw new Error("HTTP 또는 HTTPS URL만 사용할 수 있습니다.");
  if (["localhost", "127.0.0.1", "0.0.0.0", "::1"].includes(url.hostname))
    throw new Error("로컬 주소는 분석할 수 없습니다.");
  return url;
};

const runImageOcr = async (asset) => {
  const target = assertPublicUrl(asset.sourceUrl);
  const response = await fetch(target, {
    headers: { "User-Agent": "DetailPageTransformer/0.1" },
    signal: AbortSignal.timeout(30000),
  });
  if (!response.ok)
    throw new Error(
      `${asset.name} 이미지를 불러오지 못했습니다. HTTP ${response.status}`,
    );
  const contentType = response.headers.get("content-type") || "";
  if (!contentType.startsWith("image/"))
    throw new Error(`${asset.name}은 이미지 파일이 아닙니다.`);
  const image = Buffer.from(await response.arrayBuffer());
  if (image.byteLength > MAX_HTML_BYTES)
    throw new Error(`${asset.name} 이미지가 5MB를 초과합니다.`);
  const folder = await mkdtemp(join(tmpdir(), "detail-page-ocr-"));
  const extension = contentType.includes("png")
    ? "png"
    : contentType.includes("webp")
      ? "webp"
      : "jpg";
  const imagePath = join(folder, `source.${extension}`);
  try {
    await writeFile(imagePath, image);
    const { stdout } = await execFileAsync(
      pythonExecutable,
      [ocrScriptPath, imagePath],
      {
        timeout: 120000,
        maxBuffer: 5 * 1024 * 1024,
        env: { ...process.env, PYTHONPATH: join(process.cwd(), ".rapidocr") },
      },
    );
    const result = JSON.parse(stdout.trim().split(/\r?\n/).at(-1));
    if (!result.ok)
      throw new Error(result.error || "OCR 엔진이 결과를 반환하지 않았습니다.");
    return result.texts || [];
  } catch (error) {
    const stdout = error?.stdout?.toString().trim();
    const stderr = error?.stderr?.toString().trim();
    if (stdout) {
      try {
        const output = JSON.parse(stdout.split(/\r?\n/).at(-1));
        if (output?.error) throw new Error(output.error);
      } catch (parseError) {
        if (parseError instanceof SyntaxError) {
          // Python이 구조화되지 않은 출력으로 실패한 경우 아래의 stderr를 사용한다.
        } else {
          throw parseError;
        }
      }
    }
    if (stderr) throw new Error(stderr);
    if (error instanceof Error && error.message.includes("ENOENT"))
      throw new Error(
        "Python을 찾을 수 없습니다. PYTHON_EXECUTABLE 환경 변수를 설정하세요.",
      );
    throw error;
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
};

const route = async (request, response) => {
  if (request.method === "OPTIONS") return sendJson(response, 204, {});
  const url = new URL(request.url, `http://localhost:${port}`);
  const requestId = createRequestId();
  const startedAt = Date.now();
  logServer(requestId, "request.start", {
    method: request.method,
    path: url.pathname,
  });
  response.once("finish", () =>
    logServer(requestId, "request.complete", {
      method: request.method,
      path: url.pathname,
      status: response.statusCode,
      durationMs: Date.now() - startedAt,
    }),
  );
  try {
    if (request.method === "GET" && url.pathname === "/api/health")
      return sendJson(response, 200, {
        ok: true,
        service: "detail-page-transformer",
      });
    if (request.method === "POST" && url.pathname === "/api/content/select") {
      const body = await readBody(request);
      const texts = Array.isArray(body.texts) ? body.texts.slice(0, 120) : [];
      const assets = Array.isArray(body.assets)
        ? body.assets.slice(0, 150)
        : [];
      const localSelection = buildLocalContentSelection({ texts, assets });
      logServer(requestId, "content-selection.start", {
        textCount: texts.length,
        assetCount: assets.length,
        visionEnabled: Boolean(process.env.OPENAI_API_KEY),
      });
      let selection = localSelection;
      const userSelectedAssets = assets.filter(
        (item) => item.selectedByUser || item.selectedDetailByUser,
      );
      try {
        const visionSelection = await getAiVisionContentSelection({
          assets,
          pageTitle: body.pageTitle || "",
        });
        const visionIds = new Set(visionSelection?.assetIds || []);
        const selectedAssets = assets.filter((item) => visionIds.has(item.id));
        if (selectedAssets.length) {
          selection = {
            provider: "openai-vision-content-selector",
            selectedTexts: localSelection.selectedTexts,
            selectedAssets,
            rationale:
              visionSelection.rationale ||
              "비전 모델이 실제 이미지 내용을 기준으로 상품 관련 에셋을 선별했습니다.",
          };
          return sendJson(response, 200, {
            ...selection,
            inputCounts: { texts: texts.length, assets: assets.length },
            excludedCounts: {
              texts: texts.length - selection.selectedTexts.length,
              assets: assets.length - selection.selectedAssets.length,
            },
          });
        }
      } catch (error) {
        console.warn(
          "비전 콘텐츠 선별 실패. 텍스트 기반 선별을 사용합니다.",
          error instanceof Error ? error.message : error,
        );
      }
      try {
        const aiSelection = await getAiContentSelection({
          texts,
          assets,
          pageTitle: body.pageTitle || "",
        });
        if (aiSelection) {
          const textIds = new Set(aiSelection.textIds || []);
          const assetIds = new Set(aiSelection.assetIds || []);
          const selectedTexts = texts.filter(
            (item) => textIds.has(item.id) && scoreProductText(item) >= 2,
          );
          const selectedAssets = assets.filter(
            (item) => assetIds.has(item.id) && scoreProductAsset(item) >= 3,
          );
          const protectedDetailTexts = texts.filter(
            (item) => item.inDetailContent && scoreProductText(item) >= 2,
          );
          const protectedDetailAssets = assets.filter(
            (item) => item.inDetailContent && scoreProductAsset(item) >= 3,
          );
          selection = {
            provider: "openai-content-selector",
            selectedTexts: [
              ...protectedDetailTexts,
              ...selectedTexts.filter(
                (item) =>
                  !protectedDetailTexts.some(
                    (protectedItem) => protectedItem.id === item.id,
                  ),
              ),
            ].slice(0, 40),
            selectedAssets: userSelectedAssets.length
              ? userSelectedAssets
              : [
                  ...protectedDetailAssets,
                  ...selectedAssets.filter(
                    (item) =>
                      !protectedDetailAssets.some(
                        (protectedItem) => protectedItem.id === item.id,
                      ),
                  ),
                ].slice(0, 60),
            rationale: aiSelection.rationale || localSelection.rationale,
          };
        }
      } catch (error) {
        console.warn(
          "콘텐츠 선별 AI 실패. 로컬 선별을 사용합니다.",
          error instanceof Error ? error.message : error,
        );
      }
      return sendJson(response, 200, {
        ...selection,
        inputCounts: { texts: texts.length, assets: assets.length },
        excludedCounts: {
          texts: texts.length - selection.selectedTexts.length,
          assets: assets.length - selection.selectedAssets.length,
        },
      });
    }
    if (
      request.method === "POST" &&
      url.pathname === "/api/imports/current-page"
    ) {
      const body = await readBody(request);
      const imported = normalizeBrowserImport(body);
      latestBrowserImport = imported;
      logServer(requestId, "browser-import.complete", {
        importType: "source",
        title: imported.metadata.title,
        textCount: imported.texts.length,
        assetCount: imported.assets.length,
      });
      return sendJson(response, 201, {
        ok: true,
        importType,
        id: imported.id,
        textCount: imported.texts.length,
        assetCount: imported.assets.length,
      });
    }
    if (request.method === "GET" && url.pathname === "/api/imports/latest") {
      return latestBrowserImport
        ? sendJson(response, 200, latestBrowserImport)
        : sendJson(response, 404, {
            error: "Chrome 확장 프로그램에서 아직 가져온 페이지가 없습니다.",
          });
    }
    if (
      request.method === "POST" &&
      url.pathname === "/api/imports/latest/ocr"
    ) {
      if (!latestBrowserImport)
        return sendJson(response, 404, {
          error: "Chrome 확장 프로그램에서 아직 가져온 페이지가 없습니다.",
        });
      const body = await readBody(request);
      const requestedIds = Array.isArray(body.assetIds)
        ? new Set(body.assetIds)
        : null;
      const targets = latestBrowserImport.assets
        .filter((asset) => !requestedIds || requestedIds.has(asset.id))
        .slice(0, 20);
      if (targets.length === 0)
        return sendJson(response, 400, {
          error: "OCR 대상 이미지 에셋을 선택하세요.",
        });
      const ocrTexts = [];
      const errors = [];
      logServer(requestId, "ocr.job.start", { assetCount: targets.length });
      for (const asset of targets) {
        try {
          const results = await runImageOcr(asset);
          logServer(requestId, "ocr.asset.complete", {
            assetId: asset.id,
            name: asset.name,
            textCount: results.length,
          });
          results.forEach((result, index) =>
            ocrTexts.push({
              id: `ocr-${asset.id}-${index + 1}`,
              original: result.text,
              translated: "",
              role: "body",
              source: "ocr",
              placement: "unplaced",
              assetId: asset.id,
              confidence: result.confidence,
              bounds: result.bounds,
            }),
          );
        } catch (error) {
          logServer(requestId, "ocr.asset.failed", {
            assetId: asset.id,
            error: errorMessage(error),
          });
          errors.push({
            assetId: asset.id,
            name: asset.name,
            error: error instanceof Error ? error.message : "OCR 처리 실패",
          });
        }
      }
      latestBrowserImport.ocrTexts = ocrTexts;
      logServer(requestId, "ocr.job.complete", {
        textCount: ocrTexts.length,
        errorCount: errors.length,
      });
      return sendJson(response, 200, {
        ok: true,
        textCount: ocrTexts.length,
        ocrTexts,
        errors,
      });
    }
    if (
      request.method === "POST" &&
      url.pathname === "/api/imports/latest/components"
    ) {
      if (!latestBrowserImport)
        return sendJson(response, 404, {
          error: "가져온 원본 페이지가 없습니다.",
        });
      const body = await readBody(request);
      const ids = new Set(Array.isArray(body.assetIds) ? body.assetIds : []);
      const targets = latestBrowserImport.assets
        .filter((asset) => ids.has(asset.id))
        .slice(0, 6);
      if (!targets.length)
        return sendJson(response, 400, {
          error: "분리할 페이지 에셋을 선택하세요.",
        });
      const imageAssets = [];
      const ocrTexts = [];
      const errors = [];
      logServer(requestId, "component-extraction.start", {
        assetCount: targets.length,
      });
      for (const asset of targets) {
        try {
          const result = await getAiImageComponents(asset);
          logServer(requestId, "component-extraction.asset.analysis", {
            assetId: asset.id,
            componentCount: (result.components || []).length,
            textCount: (result.texts || []).length,
          });
          (result.components || []).slice(0, 12).forEach((component, index) => {
            const crop = [
              component.x,
              component.y,
              component.width,
              component.height,
            ].map(Number);
            if (
              crop.some((value) => !Number.isFinite(value)) ||
              crop[2] < 0.04 ||
              crop[3] < 0.04
            )
              return;
            imageAssets.push({
              id: `component-${asset.id}-${index + 1}`,
              name: `${asset.name}-${component.label || "component"}-${index + 1}`,
              type: ["product", "decoration", "background"].includes(
                component.type,
              )
                ? component.type
                : "decoration",
              source: "ocr-layer",
              status: "original",
              placement: "unplaced",
              extractedFrom: `AI 이미지 분리: ${asset.name}`,
              sourceUrl: asset.sourceUrl,
              crop: {
                x: Math.max(0, crop[0]),
                y: Math.max(0, crop[1]),
                width: Math.min(1, crop[2]),
                height: Math.min(1, crop[3]),
              },
            });
          });
          (result.texts || []).slice(0, 20).forEach((text, index) =>
            ocrTexts.push({
              id: `vision-text-${asset.id}-${index + 1}`,
              original: String(text.text || ""),
              translated: "",
              role: "body",
              source: "ocr",
              placement: "unplaced",
              bounds: text,
            }),
          );
        } catch (error) {
          logServer(requestId, "component-extraction.asset.failed", {
            assetId: asset.id,
            error: errorMessage(error),
          });
          errors.push({
            assetId: asset.id,
            error: error instanceof Error ? error.message : "이미지 분리 실패",
          });
        }
      }
      latestBrowserImport.imageAssets = imageAssets;
      latestBrowserImport.ocrTexts = ocrTexts;
      logServer(requestId, "component-extraction.complete", {
        imageAssetCount: imageAssets.length,
        textCount: ocrTexts.length,
        errorCount: errors.length,
      });
      return sendJson(response, 200, {
        ok: true,
        imageAssets,
        ocrTexts,
        errors,
      });
    }
    if (
      request.method === "POST" &&
      url.pathname === "/api/imports/latest/translate-images"
    ) {
      if (!latestBrowserImport)
        return sendJson(response, 404, {
          error: "가져온 원본 페이지가 없습니다.",
        });
      const body = await readBody(request);
      const translationDirection =
        body.translationDirection === "en-to-ko" ? "en-to-ko" : "ko-to-en";
      const ids = new Set(Array.isArray(body.assetIds) ? body.assetIds : []);
      const targetCandidates = latestBrowserImport.assets.filter((asset) =>
        ids.has(asset.id),
      );
      const seenImageUrls = new Set();
      const targets = targetCandidates
        .filter((asset) => {
          if (!asset.sourceUrl || seenImageUrls.has(asset.sourceUrl))
            return false;
          seenImageUrls.add(asset.sourceUrl);
          return true;
        })
        .slice(0, 8);
      if (!targets.length)
        return sendJson(response, 400, {
          error: "번역할 페이지 이미지를 선택하세요.",
        });
      startSse(response);
      sendSse(response, "started", {
        assetCount: targets.length,
        translationDirection,
      });
      logServer(requestId, "translation.job.start", {
        assetCount: targets.length,
        translationDirection,
        duplicateSkippedCount: targetCandidates.length - targets.length,
        assets: targets.map((asset) => ({ id: asset.id, name: asset.name })),
      });
      await mkdir(generatedDir, { recursive: true });
      const translatedTexts = [];
      const restoredAssets = [];
      const errors = [];
      const requestedConcurrency = Number(process.env.TRANSLATION_CONCURRENCY);
      const translationConcurrency = Math.min(
        targets.length,
        Math.max(1, Math.min(3, Number.isFinite(requestedConcurrency) ? requestedConcurrency : 2)),
      );
      let nextTargetIndex = 0;
      logServer(requestId, "translation.job.parallelism", {
        workerCount: translationConcurrency,
        configuredConcurrency: Number.isFinite(requestedConcurrency)
          ? requestedConcurrency
          : null,
      });
      const workers = Array.from({ length: translationConcurrency }, (_, workerIndex) =>
        (async () => {
          while (nextTargetIndex < targets.length) {
            const asset = targets[nextTargetIndex];
            nextTargetIndex += 1;
            if (!asset) return;
        const assetStartedAt = Date.now();
        logServer(requestId, "translation.asset.start", {
          assetId: asset.id,
          name: asset.name,
          workerIndex: workerIndex + 1,
        });
        try {
          const sourcePng = await downloadImageAsPng(asset.sourceUrl);
          const meta = await sharp(sourcePng).metadata();
          if (!meta.width || !meta.height)
            throw new Error("원본 이미지 크기를 확인하지 못했습니다.");
          logServer(requestId, "translation.asset.downloaded", {
            assetId: asset.id,
            bytes: sourcePng.byteLength,
            width: meta.width,
            height: meta.height,
          });
          let ocrCandidates = [];
          try {
            ocrCandidates = await runImageOcrBuffer(sourcePng, asset.name);
            logServer(requestId, "translation.asset.ocr.complete", {
              assetId: asset.id,
              textCount: ocrCandidates.length,
              durationMs: Date.now() - assetStartedAt,
            });
          } catch (ocrError) {
            logServer(requestId, "translation.asset.ocr.failed", {
              assetId: asset.id,
              error: errorMessage(ocrError),
            });
          }
          const visionInput = await sharp(sourcePng)
            .resize({
              width: 2048,
              height: 2048,
              fit: "inside",
              withoutEnlargement: true,
            })
            .jpeg({ quality: 92 })
            .toBuffer();
          const analysis = await getAiImageTranslation(
            asset,
            `data:image/jpeg;base64,${visionInput.toString("base64")}`,
            ocrCandidates.map((item) => ({
              text: item.text,
              x: Number(item.bounds?.x || 0) / meta.width,
              y: Number(item.bounds?.y || 0) / meta.height,
              width: Number(item.bounds?.width || 0) / meta.width,
              height: Number(item.bounds?.height || 0) / meta.height,
              confidence: item.confidence,
            })),
            translationDirection,
          );
          const textBlocks = (analysis.texts || [])
            .filter(
              (item) =>
                String(item.original || "").trim() &&
                String(item.translated || "").trim(),
            )
            .slice(0, 30);
          logServer(requestId, "translation.asset.vision.complete", {
            assetId: asset.id,
            translatedTextCount: textBlocks.length,
            ocrHintCount: ocrCandidates.length,
            durationMs: Date.now() - assetStartedAt,
          });
          if (!textBlocks.length) {
            const restoredAsset = {
              ...asset,
              id: `restored-${asset.id}`,
              status: "restored",
              source: "generated",
              extractedFrom: "AI 이미지 번역: 텍스트 없음",
            };
            restoredAssets.push(restoredAsset);
            sendSse(response, "asset-complete", {
              restoredAsset,
              translatedTexts: [],
              sourceIndex: targets.findIndex((target) => target.id === asset.id),
              completedAssetCount: restoredAssets.length,
              totalAssetCount: targets.length,
            });
            logServer(requestId, "translation.asset.skipped", {
              assetId: asset.id,
              reason: "no-text-detected",
              durationMs: Date.now() - assetStartedAt,
            });
            continue;
          }
          logServer(requestId, "translation.asset.inpaint.start", {
            assetId: asset.id,
            maskBlockCount: textBlocks.length,
          });
          const maskPng = await createTextMask(
            meta.width,
            meta.height,
            textBlocks,
          );
          const restored = await inpaintTextBackground(
            sourcePng,
            maskPng,
            textBlocks,
            meta.width,
            meta.height,
          );
          const fileName = `restored-${Date.now()}-${asset.id.replace(/[^a-z0-9_-]/gi, "-")}.png`;
          await writeFile(join(generatedDir, fileName), restored);
          const restoredUrl = `http://localhost:${port}/generated/${fileName}`;
          const restoredAsset = {
            ...asset,
            id: `restored-${asset.id}`,
            name: `restored-${asset.name}`,
            source: "generated",
            status: "restored",
            extractedFrom: "AI 텍스트 제거·배경 복원",
            sourceUrl: restoredUrl,
          };
          restoredAssets.push(restoredAsset);
          const assetTranslations = textBlocks.map((text, index) =>
            ({
              id: `translation-${asset.id}-${index + 1}`,
              original: String(text.original),
              translated: String(text.translated),
              role: index === 0 ? "title" : "body",
              source: "ocr",
              placement: "unplaced",
              assetId: `restored-${asset.id}`,
              position: { x: clampUnit(text.x), y: clampUnit(text.y) },
              bounds: {
                x: clampUnit(text.x),
                y: clampUnit(text.y),
                width: clampUnit(text.width),
                height: clampUnit(text.height),
              },
              fontSize: Math.max(
                14,
                Math.round(
                  clampUnit(text.height) *
                    1100 *
                    Math.max(0.7, Math.min(1.6, Number(text.fontScale) || 1)),
                ),
              ),
              fontWeight: text.fontWeight === "bold" ? "700" : "400",
              color: String(text.color || "#1f2937"),
              align: ["left", "center", "right"].includes(text.align)
                ? text.align
                : "left",
            })
          );
          translatedTexts.push(...assetTranslations);
          sendSse(response, "asset-complete", {
            restoredAsset,
            translatedTexts: assetTranslations,
            sourceIndex: targets.findIndex((target) => target.id === asset.id),
            completedAssetCount: restoredAssets.length,
            totalAssetCount: targets.length,
          });
          logServer(requestId, "translation.asset.complete", {
            assetId: asset.id,
            restoredFile: fileName,
            translatedTextCount: textBlocks.length,
            durationMs: Date.now() - assetStartedAt,
            workerIndex: workerIndex + 1,
          });
        } catch (error) {
          logServer(requestId, "translation.asset.failed", {
            assetId: asset.id,
            name: asset.name,
            error: errorMessage(error),
            durationMs: Date.now() - assetStartedAt,
            workerIndex: workerIndex + 1,
          });
          errors.push({
            assetId: asset.id,
            name: asset.name,
            error: error instanceof Error ? error.message : "이미지 번역 실패",
          });
        }
          }
        })(),
      );
      await Promise.all(workers);
      if (!restoredAssets.length && errors.length) {
        logServer(requestId, "translation.job.failed", {
          restoredAssetCount: 0,
          errorCount: errors.length,
        });
        sendSse(response, "error", {
          error: "이미지 번역·배경 복원에 실패했습니다.",
          errors,
        });
        response.end();
        return;
      }
      logServer(requestId, "translation.job.complete", {
        restoredAssetCount: restoredAssets.length,
        translatedTextCount: translatedTexts.length,
        errorCount: errors.length,
        durationMs: Date.now() - startedAt,
      });
      sendSse(response, "complete", {
        ok: true,
        restoredAssets,
        translatedTexts,
        errors,
      });
      response.end();
      return;
    }
    if (
      request.method === "POST" &&
      url.pathname === "/api/imports/latest/optimize-translated-layout"
    ) {
      const body = await readBody(request);
      const assets = Array.isArray(body.assets) ? body.assets.slice(0, 8) : [];
      const texts = Array.isArray(body.texts) ? body.texts.slice(0, 120) : [];
      if (!assets.length || !texts.length)
        return sendJson(response, 400, {
          error: "복원 배경 이미지와 번역 텍스트가 필요합니다.",
        });
      logServer(requestId, "layout-optimization.start", {
        assetCount: assets.length,
        textCount: texts.length,
      });
      const layouts = [];
      const errors = [];
      for (const asset of assets) {
        const assetTexts = texts
          .filter((text) => text.assetId === asset.id)
          .map((text) => ({
            id: String(text.id),
            translated: String(text.translated || text.original || ""),
            bounds: text.bounds,
            fontSize: text.fontSize,
            fontWeight: text.fontWeight,
            color: text.color,
            align: text.align,
          }));
        if (!assetTexts.length) continue;
        const assetStartedAt = Date.now();
        try {
          const sourcePng = await readGeneratedImage(String(asset.sourceUrl || ""));
          const visionInput = await sharp(sourcePng)
            .resize({ width: 2048, height: 2048, fit: "inside", withoutEnlargement: true })
            .jpeg({ quality: 92 })
            .toBuffer();
          const result = await getAiTranslatedLayout(
            `data:image/jpeg;base64,${visionInput.toString("base64")}`,
            assetTexts,
          );
          const requestedIds = new Set(assetTexts.map((text) => text.id));
          const optimized = (result.layouts || [])
            .filter((layout) => requestedIds.has(String(layout.id)))
            .map((layout) => ({
              id: String(layout.id),
              bounds: {
                x: clampUnit(layout.x),
                y: clampUnit(layout.y),
                width: clampUnit(layout.width),
                height: clampUnit(layout.height),
              },
              fontScale: Math.max(0.55, Math.min(1.8, Number(layout.fontScale) || 1)),
              color: String(layout.color || ""),
              align: ["left", "center", "right"].includes(layout.align)
                ? layout.align
                : undefined,
            }));
          layouts.push(...optimized);
          logServer(requestId, "layout-optimization.asset.complete", {
            assetId: asset.id,
            requestedTextCount: assetTexts.length,
            optimizedTextCount: optimized.length,
            durationMs: Date.now() - assetStartedAt,
          });
        } catch (error) {
          errors.push({ assetId: asset.id, error: errorMessage(error) });
          logServer(requestId, "layout-optimization.asset.failed", {
            assetId: asset.id,
            error: errorMessage(error),
            durationMs: Date.now() - assetStartedAt,
          });
        }
      }
      logServer(requestId, "layout-optimization.complete", {
        optimizedTextCount: layouts.length,
        errorCount: errors.length,
      });
      return sendJson(response, 200, { ok: true, layouts, errors });
    }
    if (request.method === "GET" && url.pathname.startsWith("/generated/")) {
      const fileName = url.pathname.slice("/generated/".length);
      if (!/^[a-zA-Z0-9_.-]+$/.test(fileName))
        return sendJson(response, 400, { error: "잘못된 파일명입니다." });
      const filePath = join(generatedDir, fileName);
      if (!existsSync(filePath))
        return sendJson(response, 404, {
          error: "생성 이미지를 찾지 못했습니다.",
        });
      return sendBinary(response, 200, "image/png", await readFile(filePath));
    }
    if (request.method === "GET" && url.pathname === "/api/assets/proxy") {
      const assetUrl = url.searchParams.get("url");
      if (!assetUrl)
        return sendJson(response, 400, { error: "url이 필요합니다." });
      const target = assertPublicUrl(assetUrl);
      const result = await fetch(target, {
        headers: { "User-Agent": "DetailPageTransformer/0.1" },
        signal: AbortSignal.timeout(15000),
      });
      if (!result.ok)
        return sendJson(response, 422, {
          error: `에셋을 불러오지 못했습니다. HTTP ${result.status}`,
        });
      const contentType =
        result.headers.get("content-type") || "application/octet-stream";
      if (!contentType.startsWith("image/"))
        return sendJson(response, 422, { error: "이미지 에셋이 아닙니다." });
      const buffer = Buffer.from(await result.arrayBuffer());
      if (buffer.byteLength > MAX_HTML_BYTES)
        return sendJson(response, 422, {
          error: "에셋 크기가 5MB를 초과합니다.",
        });
      return sendBinary(response, 200, contentType, buffer);
    }
    return sendJson(response, 404, { error: "요청한 API를 찾을 수 없습니다." });
  } catch (error) {
    logServer(requestId, "request.error", {
      path: url.pathname,
      error: errorMessage(error),
      durationMs: Date.now() - startedAt,
    });
    return sendJson(response, 422, {
      error:
        error instanceof Error ? error.message : "분석 중 오류가 발생했습니다.",
    });
  }
};

http
  .createServer((request, response) => {
    route(request, response).catch((error) =>
      sendJson(response, 500, { error: String(error) }),
    );
  })
  .listen(port, () => {
    console.log(
      `Detail Page Transformer API listening on http://localhost:${port}`,
    );
  });
