"use client";

import { Children, createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { extensionIntegrations } from "@/extensions/registry";
import { cx } from "./ui";

/**
 * Knowledge & settings, by category: a sidebar on the left (a scrolling row
 * below `lg:`) and only the selected category's cards on the right. Switching
 * is local state, no navigation; a hash naming a category or one of its cards
 * (`#github`, `#customers`…) opens that category.
 */

/** The services the Integrations category holds, an extension's before Customers. */
export function integrationsDescription(added: readonly string[] = extensionIntegrations().map(({ name }) => name)): string {
  return `${["GitHub", "Vercel & Neon", ...added].join(", ")} and Customers: the services this project is connected to.`;
}

export const SETTINGS_CATEGORIES = [
  { id: "general", label: "General & Knowledge", title: "General & Knowledge", description: "What the project is, the knowledge every agent reads, and its design system." },
  { id: "integrations", label: "Integrations", title: "Integrations", description: integrationsDescription() },
  { id: "saas", label: "SaaS & business", title: "SaaS & business", description: "Where the product stands as a business, and what it needs to launch as a SaaS." },
  { id: "agents", label: "Agent rules", title: "Agent rules", description: "How much Kairen does on its own: merging, releases, parallel work and cost." },
  { id: "deployment", label: "Deployment", title: "Deployment", description: "Environments, the version in production, patch releases, and archiving or deleting the project." },
] as const;

/** The categories as shown: "SaaS & business" is only "Business" where the SaaS launch is off. */
export function settingsCategories(saasLaunch = true) {
  return SETTINGS_CATEGORIES.map((category) => (category.id === "saas" && !saasLaunch ? { ...category, label: "Business", title: "Business", description: "Where the product stands as a business." } : category));
}

export type SettingsCategory = (typeof SETTINGS_CATEGORIES)[number]["id"];

export const DEFAULT_SETTINGS_CATEGORY: SettingsCategory = "general";

/** The cards a link can point at (`/settings#customers`), and the category that holds each. */
export const SETTINGS_ANCHOR_CATEGORY: Record<string, SettingsCategory> = {
  github: "integrations",
  customers: "integrations",
  saas: "saas",
  provisioning: "integrations",
  "design-system": "general",
  "danger-zone": "deployment",
  ...Object.fromEntries(extensionIntegrations().map(({ anchor }) => [anchor, "integrations" as const])),
};

export function isSettingsCategory(value: string): value is SettingsCategory {
  return SETTINGS_CATEGORIES.some((category) => category.id === value);
}

/** The category a URL hash opens ("#saas", "#customers"), or none. */
export function categoryFromHash(hash: string): SettingsCategory | undefined {
  const id = decodeURIComponent(hash.replace(/^#/, ""));
  if (isSettingsCategory(id)) return id;
  return SETTINGS_ANCHOR_CATEGORY[id];
}

/** The selected category, or `null` outside the shell (the new-project form shows every section). */
const SettingsCategoryContext = createContext<SettingsCategory | null>(null);

export function useSettingsCategory(): SettingsCategory | null {
  return useContext(SettingsCategoryContext);
}

/** Whether a section of `category` shows: always outside the shell. */
export function useCategoryVisible(category: SettingsCategory): boolean {
  const selected = useSettingsCategory();
  return selected === null || selected === category;
}

function CategoryIcon({ id }: { id: SettingsCategory }) {
  const paths: Record<SettingsCategory, ReactNode> = {
    general: <path d="M4 5h12M4 10h12M4 15h7" />,
    integrations: <path d="M8.5 11.5a3 3 0 004.2 0l2.6-2.6a3 3 0 00-4.2-4.2l-1 1M11.5 8.5a3 3 0 00-4.2 0l-2.6 2.6a3 3 0 004.2 4.2l1-1" />,
    saas: <path d="M4 16V9M10 16V4M16 16v-5" />,
    agents: <path d="M4 6h7M14 6h2M4 14h2M9 14h7M12.5 4v4M7.5 12v4" />,
    deployment: <path d="M10 3c3 2 4.5 5 4 9l-2 2H8l-2-2c-.5-4 1-7 4-9zM8 16l-1.5 1.5M12 16l1.5 1.5" />,
  };
  return (
    <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" className="h-4 w-4 shrink-0" aria-hidden="true">
      {paths[id]}
    </svg>
  );
}

export function SettingsSidebar({ selected, saasLaunch, onSelect }: { selected: SettingsCategory; saasLaunch?: boolean; onSelect: (category: SettingsCategory) => void }) {
  return (
    <nav aria-label="Project settings sections" className="card-premium min-w-0 rounded-2xl border border-surface-border bg-surface p-2 shadow-card lg:sticky lg:top-6 lg:p-3">
      <p className="hidden px-3 pb-1.5 pt-2 text-[10px] font-bold uppercase tracking-[0.14em] text-muted lg:block">Configuration</p>
      <ul className="flex gap-1 overflow-x-auto lg:flex-col lg:overflow-visible">
        {settingsCategories(saasLaunch).map((category) => {
          const current = category.id === selected;
          return (
            <li key={category.id} className="shrink-0">
              <button
                type="button"
                data-settings-category={category.id}
                aria-current={current ? "page" : undefined}
                onClick={() => onSelect(category.id)}
                className={cx(
                  "flex w-full items-center gap-2.5 whitespace-nowrap rounded-lg px-3 py-2.5 text-left text-[13px] transition-colors pointer-coarse:min-h-11",
                  "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent",
                  current ? "bg-accent-soft font-semibold text-accent-strong" : "font-medium text-muted-foreground hover:bg-surface-alt hover:text-foreground",
                )}
              >
                <CategoryIcon id={category.id} />
                {category.label}
              </button>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

/**
 * The sidebar and the selected category's content. Its children are every
 * category's content, each in a `SettingsPanel` (or a `ProjectForm` section)
 * that hides itself unless its category is selected, so the forms keep their
 * fields and their save logic whatever is shown.
 */
export function SettingsShell({ initialCategory = DEFAULT_SETTINGS_CATEGORY, saasLaunch = true, children }: { initialCategory?: SettingsCategory; /** Whether the SaaS launch is on (`saas-launch`). */ saasLaunch?: boolean; children: ReactNode }) {
  const [selected, setSelected] = useState<SettingsCategory>(initialCategory);
  const category = settingsCategories(saasLaunch).find((entry) => entry.id === selected)!;

  useEffect(() => {
    const open = () => {
      const fromHash = categoryFromHash(window.location.hash);
      if (!fromHash) return;
      setSelected(fromHash);
      // The card the hash names, once its category is shown.
      const id = decodeURIComponent(window.location.hash.slice(1));
      requestAnimationFrame(() => document.getElementById(id)?.scrollIntoView({ block: "start" }));
    };
    open();
    window.addEventListener("hashchange", open);
    return () => window.removeEventListener("hashchange", open);
  }, []);

  return (
    <div className="grid gap-5 lg:grid-cols-[13rem_minmax(0,1fr)] lg:items-start lg:gap-6">
      <SettingsSidebar selected={selected} saasLaunch={saasLaunch} onSelect={setSelected} />
      <div className="min-w-0" data-settings-content={selected}>
        <div className="mb-5">
          <h2 className="text-xl font-bold tracking-tight text-foreground sm:text-2xl">{category.title}</h2>
          <p className="mt-1 text-sm text-muted-foreground">{category.description}</p>
        </div>
        <SettingsCategoryContext.Provider value={selected}>
          {/* A gap, not space-y: the hidden panels between the shown ones take no room. */}
          <div className="flex flex-col gap-6">{children}</div>
        </SettingsCategoryContext.Provider>
      </div>
    </div>
  );
}

/** Content of one category: rendered always, shown only while its category is selected. */
export function SettingsPanel({ category, children }: { category: SettingsCategory; children: ReactNode }) {
  const visible = useCategoryVisible(category);
  // Nothing to show (an archived-only card on a live project): no empty box taking a gap.
  if (Children.toArray(children).length === 0) return null;
  return (
    <div data-settings-panel={category} hidden={!visible} className="space-y-6">
      {children}
    </div>
  );
}
