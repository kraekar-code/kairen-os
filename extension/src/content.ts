// Injected by the popup's "Pick an element" (chrome.scripting.executeScript).
// Content scripts run as classic scripts, so the picker module is loaded with
// a dynamic import from the extension's web-accessible files.
void (async () => {
  const picker = (await import(chrome.runtime.getURL("picker.js"))) as typeof import("./picker.js");
  picker.startPicking();
})();
