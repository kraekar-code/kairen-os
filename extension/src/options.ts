import { loadSettings, saveSettings, type DomainMapping } from "./settings.js";

const form = document.getElementById("settings-form") as HTMLFormElement;
const baseUrlInput = document.getElementById("base-url") as HTMLInputElement;
const tokenInput = document.getElementById("token") as HTMLInputElement;
const rows = document.getElementById("mappings") as HTMLElement;
const addButton = document.getElementById("add-mapping") as HTMLButtonElement;
const messages = document.getElementById("messages") as HTMLElement;

function addRow(mapping: DomainMapping = { domain: "", project: "" }): void {
  const row = document.createElement("div");
  row.className = "mapping";
  const domain = document.createElement("input");
  domain.className = "mapping-domain";
  domain.placeholder = "filmlab.example";
  domain.setAttribute("aria-label", "Domain");
  domain.value = mapping.domain;
  const project = document.createElement("input");
  project.className = "mapping-project";
  project.placeholder = "filmlab";
  project.setAttribute("aria-label", "Project slug");
  project.value = mapping.project;
  const remove = document.createElement("button");
  remove.type = "button";
  remove.textContent = "Remove";
  remove.addEventListener("click", () => row.remove());
  row.append(domain, project, remove);
  rows.append(row);
}

function readMappings(): DomainMapping[] {
  return Array.from(rows.querySelectorAll(".mapping")).map((row) => ({
    domain: (row.querySelector(".mapping-domain") as HTMLInputElement).value,
    project: (row.querySelector(".mapping-project") as HTMLInputElement).value,
  }));
}

function show(lines: string[], kind: "error" | "success"): void {
  messages.replaceChildren(
    ...lines.map((line) => {
      const p = document.createElement("p");
      p.textContent = line;
      return p;
    }),
  );
  messages.setAttribute("role", kind === "error" ? "alert" : "status");
}

async function init(): Promise<void> {
  const settings = await loadSettings(chrome.storage.local);
  baseUrlInput.value = settings.baseUrl;
  tokenInput.value = settings.token;
  rows.replaceChildren();
  for (const mapping of settings.mappings) addRow(mapping);
  if (settings.mappings.length === 0) addRow();
}

addButton.addEventListener("click", () => addRow());
form.addEventListener("submit", (event) => {
  event.preventDefault();
  void (async () => {
    const result = await saveSettings(chrome.storage.local, {
      baseUrl: baseUrlInput.value,
      token: tokenInput.value,
      mappings: readMappings(),
    });
    if (result.ok) show(["Settings saved."], "success");
    else show(result.errors, "error");
  })();
});

void init();
