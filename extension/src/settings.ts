// Owner settings kept in chrome.storage.local: Kairen base URL, the optional
// API token (the fallback when there is no Kairen session) and the site
// domain -> Kairen project slug mappings.
export const SETTINGS_KEY = "kairenSettings";

export type DomainMapping = { domain: string; project: string };
export type Settings = { baseUrl: string; token: string; mappings: DomainMapping[] };

export type StorageArea = {
  get(keys: string | string[]): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
};

export type ValidationResult =
  | { ok: true; settings: Settings }
  | { ok: false; errors: string[] };

const DOMAIN_RE = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]*[a-z0-9])?)(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$/;
const SLUG_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;

/** Validates the raw form values; nothing is persisted unless every entry is valid. */
export function validateSettings(input: {
  baseUrl: string;
  token: string;
  mappings: DomainMapping[];
}): ValidationResult {
  const errors: string[] = [];

  let baseUrl = input.baseUrl.trim();
  try {
    const url = new URL(baseUrl);
    if (url.protocol !== "https:" && url.protocol !== "http:") throw new Error("protocol");
    baseUrl = url.origin + url.pathname.replace(/\/+$/, "");
  } catch {
    errors.push("Kairen URL must be a valid http(s) URL, e.g. https://kairen.example.com.");
  }

  // Optional: the Kairen session authenticates the calls; the token is the fallback without one.
  const token = input.token.trim();

  const mappings: DomainMapping[] = [];
  const seen = new Set<string>();
  if (input.mappings.length === 0) errors.push("Add at least one domain-to-project mapping.");
  input.mappings.forEach((m, i) => {
    const row = i + 1;
    const domain = m.domain.trim().toLowerCase();
    const project = m.project.trim().toLowerCase();
    if (!domain || !project) {
      errors.push(`Mapping ${row} is empty: enter both a domain and a project slug.`);
    } else if (!DOMAIN_RE.test(domain)) {
      errors.push(`Mapping ${row}: "${m.domain.trim()}" is not a valid domain (e.g. filmlab.example).`);
    } else if (!SLUG_RE.test(project)) {
      errors.push(`Mapping ${row}: "${m.project.trim()}" is not a valid project slug (lowercase letters, digits, dashes).`);
    } else if (seen.has(domain)) {
      errors.push(`Mapping ${row}: domain "${domain}" is mapped twice.`);
    } else {
      seen.add(domain);
      mappings.push({ domain, project });
    }
  });

  return errors.length > 0 ? { ok: false, errors } : { ok: true, settings: { baseUrl, token, mappings } };
}

/** Reads the saved settings; missing or malformed stored data yields empty values. */
export async function loadSettings(area: StorageArea): Promise<Settings> {
  const stored = (await area.get(SETTINGS_KEY))[SETTINGS_KEY];
  if (!stored || typeof stored !== "object") return { baseUrl: "", token: "", mappings: [] };
  const s = stored as Partial<Settings>;
  const mappings = Array.isArray(s.mappings)
    ? s.mappings.filter(
        (m): m is DomainMapping =>
          !!m && typeof m.domain === "string" && typeof m.project === "string",
      )
    : [];
  return {
    baseUrl: typeof s.baseUrl === "string" ? s.baseUrl : "",
    token: typeof s.token === "string" ? s.token : "",
    mappings,
  };
}

/** Validates then persists. On invalid input the stored settings stay untouched. */
export async function saveSettings(
  area: StorageArea,
  input: { baseUrl: string; token: string; mappings: DomainMapping[] },
): Promise<ValidationResult> {
  const result = validateSettings(input);
  if (result.ok) await area.set({ [SETTINGS_KEY]: result.settings });
  return result;
}
