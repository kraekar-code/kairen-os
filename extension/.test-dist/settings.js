"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.SETTINGS_KEY = void 0;
exports.validateSettings = validateSettings;
exports.loadSettings = loadSettings;
exports.saveSettings = saveSettings;
// Owner settings kept in chrome.storage.local: Kairen base URL, the optional
// API token (the fallback when there is no Kairen session) and the site
// domain -> Kairen project slug mappings.
exports.SETTINGS_KEY = "kairenSettings";
const DOMAIN_RE = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]*[a-z0-9])?)(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$/;
const SLUG_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;
/** Validates the raw form values; nothing is persisted unless every entry is valid. */
function validateSettings(input) {
    const errors = [];
    let baseUrl = input.baseUrl.trim();
    try {
        const url = new URL(baseUrl);
        if (url.protocol !== "https:" && url.protocol !== "http:")
            throw new Error("protocol");
        baseUrl = url.origin + url.pathname.replace(/\/+$/, "");
    }
    catch {
        errors.push("Kairen URL must be a valid http(s) URL, e.g. https://kairen.example.com.");
    }
    // Optional: the Kairen session authenticates the calls; the token is the fallback without one.
    const token = input.token.trim();
    const mappings = [];
    const seen = new Set();
    if (input.mappings.length === 0)
        errors.push("Add at least one domain-to-project mapping.");
    input.mappings.forEach((m, i) => {
        const row = i + 1;
        const domain = m.domain.trim().toLowerCase();
        const project = m.project.trim().toLowerCase();
        if (!domain || !project) {
            errors.push(`Mapping ${row} is empty: enter both a domain and a project slug.`);
        }
        else if (!DOMAIN_RE.test(domain)) {
            errors.push(`Mapping ${row}: "${m.domain.trim()}" is not a valid domain (e.g. filmlab.example).`);
        }
        else if (!SLUG_RE.test(project)) {
            errors.push(`Mapping ${row}: "${m.project.trim()}" is not a valid project slug (lowercase letters, digits, dashes).`);
        }
        else if (seen.has(domain)) {
            errors.push(`Mapping ${row}: domain "${domain}" is mapped twice.`);
        }
        else {
            seen.add(domain);
            mappings.push({ domain, project });
        }
    });
    return errors.length > 0 ? { ok: false, errors } : { ok: true, settings: { baseUrl, token, mappings } };
}
/** Reads the saved settings; missing or malformed stored data yields empty values. */
async function loadSettings(area) {
    const stored = (await area.get(exports.SETTINGS_KEY))[exports.SETTINGS_KEY];
    if (!stored || typeof stored !== "object")
        return { baseUrl: "", token: "", mappings: [] };
    const s = stored;
    const mappings = Array.isArray(s.mappings)
        ? s.mappings.filter((m) => !!m && typeof m.domain === "string" && typeof m.project === "string")
        : [];
    return {
        baseUrl: typeof s.baseUrl === "string" ? s.baseUrl : "",
        token: typeof s.token === "string" ? s.token : "",
        mappings,
    };
}
/** Validates then persists. On invalid input the stored settings stay untouched. */
async function saveSettings(area, input) {
    const result = validateSettings(input);
    if (result.ok)
        await area.set({ [exports.SETTINGS_KEY]: result.settings });
    return result;
}
