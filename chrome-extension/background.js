chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message.type === "OPEN_EDITOR") {
    const importType =
      message.importType === "reference" ? "reference" : "source";
    const editorUrl = `http://localhost:5173/?import=${importType}`;
    chrome.tabs.query({ url: ["http://localhost:5173/*"] }, (tabs) => {
      const editorTab = tabs.find((tab) => tab.id);
      if (editorTab?.id) {
        chrome.tabs.update(editorTab.id, { active: true, url: editorUrl });
      } else {
        chrome.tabs.create({ url: editorUrl });
      }
      sendResponse({ ok: true });
    });
    return true;
  }
  if (message.type !== "IMPORT_CURRENT_PAGE") return;
  fetch("http://localhost:4174/api/imports/current-page", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      ...message.payload,
      importType: message.importType,
    }),
  })
    .then(async (response) => ({ ok: response.ok, ...(await response.json()) }))
    .then(sendResponse)
    .catch((error) => sendResponse({ ok: false, error: error.message }));
  return true;
});
