const sourceButton = document.querySelector("#source-button");
const status = document.querySelector("#status");

const setStatus = (message, isError = false) => {
  status.textContent = message;
  status.classList.toggle("error", isError);
};

const setLoading = (loading) => {
  sourceButton.disabled = loading;
};

async function importCurrentPage(importType) {
  setLoading(true);
  setStatus(
    `${importType === "reference" ? "기준" : "원본"} 페이지를 분석하고 있습니다...`,
  );
  try {
    const [tab] = await chrome.tabs.query({
      active: true,
      currentWindow: true,
    });
    if (!tab?.id || !tab.url?.startsWith("http"))
      throw new Error("HTTP 또는 HTTPS 상세페이지 탭을 열어주세요.");
    const [{ result }] = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: extractDetailPage,
    });
    const response = await chrome.runtime.sendMessage({
      type: "IMPORT_CURRENT_PAGE",
      importType,
      payload: result,
    });
    if (!response?.ok)
      throw new Error(response?.error || "프로젝트 서버 전송에 실패했습니다.");
    setStatus(
      `완료: 텍스트 ${result.texts.length}개, 이미지 ${result.assets.length}개`,
    );
    await chrome.runtime.sendMessage({ type: "OPEN_EDITOR", importType });
  } catch (error) {
    setStatus(
      error instanceof Error
        ? error.message
        : "가져오기 중 오류가 발생했습니다.",
      true,
    );
  } finally {
    setLoading(false);
  }
}

sourceButton.addEventListener("click", () => void importCurrentPage("source"));

async function extractDetailPage() {
  const normalize = (value) => value.replace(/\s+/g, " ").trim();
  const expandDetail = async () => {
    const button = [
      ...document.querySelectorAll("button,a,[role='button']"),
    ].find((element) =>
      /상품설명\s*더보기|상세\s*(보기|더보기)|상품\s*더보기/.test(
        normalize(element.textContent || ""),
      ),
    );
    if (!button) return;
    button.scrollIntoView({ block: "center" });
    button.click();
    await new Promise((resolve) => setTimeout(resolve, 700));
  };
  await expandDetail();
  const initialScrollY = window.scrollY;
  const pageHeight = Math.max(
    document.body.scrollHeight,
    document.documentElement.scrollHeight,
  );
  const scrollStep = Math.max(600, Math.round(window.innerHeight * 0.8));
  for (let y = 0; y < pageHeight; y += scrollStep) {
    window.scrollTo(0, y);
    await new Promise((resolve) => setTimeout(resolve, 90));
  }
  window.scrollTo(0, initialScrollY);
  await new Promise((resolve) => setTimeout(resolve, 120));
  const toColor = (value, fallback) =>
    value && value !== "transparent" && value !== "rgba(0, 0, 0, 0)"
      ? value
      : fallback;
  const bodyStyle = getComputedStyle(document.body);
  const heading = document.querySelector("h1,h2,h3");
  const headingStyle = heading ? getComputedStyle(heading) : bodyStyle;
  const action = document.querySelector(
    'button,[role="button"],a[class*="button"]',
  );
  const actionStyle = action ? getComputedStyle(action) : bodyStyle;
  const theme = {
    backgroundColor: toColor(bodyStyle.backgroundColor, "#ffffff"),
    textColor: toColor(bodyStyle.color, "#243328"),
    headingColor: toColor(headingStyle.color, bodyStyle.color),
    accentColor: toColor(actionStyle.backgroundColor, "#234f42"),
    fontFamily: bodyStyle.fontFamily || "Arial, sans-serif",
    buttonRadius: Number.parseFloat(actionStyle.borderRadius) || 8,
  };
  const detailSelectors = [
    "#goodsDetail",
    "#goods_detail",
    "#productDetail",
    "#product-description",
    "#aplus",
    "#productDescription",
    "[id*='goodsDetail']",
    "[id*='goods_detail']",
    "[class*='goodsDetail']",
    "[class*='goods_detail']",
    "[class*='product-detail']",
    "[class*='productDetail']",
    "[class*='prd-detail']",
    "[class*='detail-content']",
  ];
  const detailLabels =
    /상품\s*(설명|상세|정보)|제품\s*(설명|상세|정보)|상세\s*설명|product\s*(detail|description)/i;
  const detailRoots = new Set(
    document.querySelectorAll(detailSelectors.join(",")),
  );
  [...document.querySelectorAll("h1,h2,h3,h4,h5,strong,dt,button,a,span")]
    .filter((element) =>
      detailLabels.test(normalize(element.textContent || "")),
    )
    .forEach((element) => {
      const section = element.closest(
        "section,article,[role='tabpanel'],.detail,.tab-cont,div",
      );
      if (section) detailRoots.add(section);
    });
  const rootList = [...detailRoots].filter((element) => {
    const hint = `${element.id} ${element.className}`.toLowerCase();
    return !/header|footer|recommend|related|review|nav|gnb/.test(hint);
  });
  const isDetailContent = (element) =>
    rootList.some((root) => root.contains(element));
  const ancestorContext = (element) => {
    const parts = [];
    let parent = element.parentElement;
    for (let depth = 0; parent && depth < 5; depth += 1) {
      parts.push(`${parent.id} ${parent.className}`);
      parent = parent.parentElement;
    }
    return parts.join(" ").slice(0, 500);
  };
  const nearbyText = (element) => {
    let parent = element.parentElement;
    for (let depth = 0; parent && depth < 3; depth += 1) {
      const value = normalize(parent.innerText || "");
      if (value) return value.slice(0, 500);
      parent = parent.parentElement;
    }
    return "";
  };
  const lazyImageUrl = (image) =>
    image.currentSrc ||
    image.src ||
    image.dataset.src ||
    image.dataset.original ||
    image.dataset.lazySrc ||
    image.getAttribute("data-src") ||
    "";
  const textSelectors = "h1,h2,h3,h4,p,button,li,strong,em,span";
  const seenText = new Set();
  const texts = [...document.querySelectorAll(textSelectors)]
    .flatMap((element) => {
      const text = normalize(element.textContent || "");
      const rect = element.getBoundingClientRect();
      if (
        text.length < 2 ||
        text.length > 300 ||
        rect.width === 0 ||
        rect.height === 0 ||
        seenText.has(text)
      )
        return [];
      seenText.add(text);
      const tag = element.tagName.toLowerCase();
      return [
        {
          id: `browser-text-${seenText.size}`,
          original: text,
          translated: "",
          role: /^h[1-3]$/.test(tag)
            ? "title"
            : tag === "button"
              ? "button"
              : "body",
          tag,
          className: ancestorContext(element).slice(0, 240),
          inDetailContent: isDetailContent(element),
          source: "html",
          position: {
            x: Math.round(rect.x + window.scrollX),
            y: Math.round(rect.y + window.scrollY),
          },
        },
      ];
    })
    .sort(
      (a, b) =>
        Number(b.inDetailContent) - Number(a.inDetailContent) ||
        b.position.y - a.position.y,
    )
    .slice(0, 120);
  const seenAssets = new Set();
  const assets = [...document.images]
    .flatMap((image) => {
      const src = lazyImageUrl(image);
      const rect = image.getBoundingClientRect();
      if (
        !src ||
        !src.startsWith("http") ||
        rect.width < 20 ||
        rect.height < 20 ||
        seenAssets.has(src)
      )
        return [];
      seenAssets.add(src);
      const hint = `${image.alt} ${src}`.toLowerCase();
      const type = /logo|icon|badge/.test(hint)
        ? "icon"
        : /banner|hero/.test(hint)
          ? "banner"
          : /background|\/bg[_.-]/.test(hint)
            ? "background"
            : "product";
      return [
        {
          id: `browser-asset-${seenAssets.size}`,
          name:
            src.split("/").pop()?.split("?")[0] ||
            `asset-${seenAssets.size}.jpg`,
          type,
          source: "html",
          status: "original",
          placement: "unplaced",
          extractedFrom: "사용자 Chrome 탭",
          sourceUrl: src,
          alt: image.alt || "",
          className: ancestorContext(image).slice(0, 240),
          inDetailContent: isDetailContent(image),
          context: ancestorContext(image),
          nearbyText: nearbyText(image),
          bounds: {
            x: Math.round(rect.x + window.scrollX),
            y: Math.round(rect.y + window.scrollY),
            width: Math.round(rect.width),
            height: Math.round(rect.height),
          },
        },
      ];
    })
    .sort(
      (a, b) =>
        Number(b.inDetailContent) - Number(a.inDetailContent) ||
        b.bounds.width * b.bounds.height - a.bounds.width * a.bounds.height,
    )
    .slice(0, 150);
  return {
    metadata: {
      sourceUrl: location.href,
      title: document.title,
      importedAt: new Date().toISOString(),
      captureMode: "automatic-agent",
    },
    theme,
    texts,
    assets,
  };
}
