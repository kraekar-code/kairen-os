// Minimal ambient typing for the extension APIs used so far.
type ChromeTab = { id?: number; windowId: number; url?: string; title?: string };
type ChromeEvent<T> = { addListener(callback: T): void; removeListener(callback: T): void };
type ChromeStorageArea = {
  get(keys: string | string[]): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
  remove(keys: string | string[]): Promise<void>;
};

declare const chrome: {
  runtime: {
    onInstalled: { addListener(callback: () => void): void };
    onMessage: {
      addListener(callback: (message: unknown, sender: { tab?: ChromeTab }, sendResponse: (response?: unknown) => void) => boolean | void): void;
    };
    sendMessage(message: unknown): Promise<unknown>;
    getURL(path: string): string;
    openOptionsPage(): Promise<void>;
  };
  storage: {
    local: ChromeStorageArea;
    session: ChromeStorageArea;
    onChanged: ChromeEvent<(changes: Record<string, unknown>, areaName: string) => void>;
  };
  tabs: {
    query(query: { active: boolean; currentWindow: boolean }): Promise<ChromeTab[]>;
    captureVisibleTab(windowId: number, options: { format: "jpeg" | "png"; quality?: number }): Promise<string>;
    create(properties: { url: string; active: boolean }): Promise<ChromeTab>;
    remove(tabId: number): Promise<void>;
    onUpdated: ChromeEvent<(tabId: number, changeInfo: { status?: string; url?: string }) => void>;
    onRemoved: ChromeEvent<(tabId: number) => void>;
  };
  identity: {
    getRedirectURL(path?: string): string;
    launchWebAuthFlow(details: { url: string; interactive: boolean }): Promise<string | undefined>;
  };
  sidePanel: {
    open(options: { windowId: number }): Promise<void>;
  };
  scripting: {
    executeScript(injection: { target: { tabId: number }; files: string[] }): Promise<unknown[]>;
    executeScript<T>(injection: { target: { tabId: number }; func: () => T }): Promise<Array<{ result?: T }>>;
  };
  action: {
    setBadgeText(details: { tabId?: number; text: string }): Promise<void>;
    openPopup?(): Promise<void>;
  };
};
