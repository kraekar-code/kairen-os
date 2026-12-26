// Comment mode on the tested page: outlines the element under the pointer,
// and on click reports its CSS selector and the page URL to the background,
// which captures the visible tab. The outline and the hint are removed, and
// two frames painted, before the report so the screenshot shows the page as
// it is. Escape cancels. Loaded by content.js with a dynamic import, as
// content scripts cannot be modules.
import { cssSelector } from "./selector.js";
export const PICKED_MESSAGE = "kairen:picked";
const ACTIVE_FLAG = "kairenPicking";
function nextFrame() {
    return new Promise((resolve) => requestAnimationFrame(() => resolve()));
}
export function startPicking() {
    const root = document.documentElement;
    if (root.dataset[ACTIVE_FLAG])
        return;
    root.dataset[ACTIVE_FLAG] = "1";
    const hint = document.createElement("div");
    hint.textContent = "Kairen: click the element to comment on (Esc to cancel)";
    hint.setAttribute("role", "status");
    // System colors only: the page's own styles are unknown.
    hint.style.cssText =
        "position:fixed;z-index:2147483647;top:8px;left:50%;transform:translateX(-50%);padding:6px 12px;border-radius:6px;font:13px system-ui,sans-serif;background:Canvas;color:CanvasText;border:2px solid Highlight;pointer-events:none";
    document.body.append(hint);
    let current;
    let saved = "";
    const unmark = () => {
        if (current)
            current.style.outline = saved;
        current = undefined;
    };
    const mark = (target) => {
        if (!(target instanceof HTMLElement) || target === current || target === hint)
            return;
        unmark();
        current = target;
        saved = target.style.outline;
        target.style.outline = "2px solid Highlight";
    };
    const stop = () => {
        unmark();
        hint.remove();
        document.removeEventListener("mouseover", onOver, true);
        document.removeEventListener("click", onClick, true);
        document.removeEventListener("keydown", onKey, true);
        delete root.dataset[ACTIVE_FLAG];
    };
    const onOver = (event) => mark(event.target);
    const onKey = (event) => {
        if (event.key === "Escape")
            stop();
    };
    const onClick = (event) => {
        event.preventDefault();
        event.stopImmediatePropagation();
        const target = event.target instanceof Element ? event.target : undefined;
        stop();
        if (!target)
            return;
        const selector = cssSelector(target, (s) => {
            try {
                return document.querySelectorAll(s).length === 1;
            }
            catch {
                return false;
            }
        });
        void (async () => {
            await nextFrame();
            await nextFrame();
            await chrome.runtime.sendMessage({ type: PICKED_MESSAGE, selector, url: location.href });
        })();
    };
    document.addEventListener("mouseover", onOver, true);
    document.addEventListener("click", onClick, true);
    document.addEventListener("keydown", onKey, true);
}
