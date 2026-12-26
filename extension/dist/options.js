import { loadSettings, saveSettings } from "./settings.js";
const form = document.getElementById("settings-form");
const baseUrlInput = document.getElementById("base-url");
const tokenInput = document.getElementById("token");
const rows = document.getElementById("mappings");
const addButton = document.getElementById("add-mapping");
const messages = document.getElementById("messages");
function addRow(mapping = { domain: "", project: "" }) {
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
function readMappings() {
    return Array.from(rows.querySelectorAll(".mapping")).map((row) => ({
        domain: row.querySelector(".mapping-domain").value,
        project: row.querySelector(".mapping-project").value,
    }));
}
function show(lines, kind) {
    messages.replaceChildren(...lines.map((line) => {
        const p = document.createElement("p");
        p.textContent = line;
        return p;
    }));
    messages.setAttribute("role", kind === "error" ? "alert" : "status");
}
async function init() {
    const settings = await loadSettings(chrome.storage.local);
    baseUrlInput.value = settings.baseUrl;
    tokenInput.value = settings.token;
    rows.replaceChildren();
    for (const mapping of settings.mappings)
        addRow(mapping);
    if (settings.mappings.length === 0)
        addRow();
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
        if (result.ok)
            show(["Settings saved."], "success");
        else
            show(result.errors, "error");
    })();
});
void init();
