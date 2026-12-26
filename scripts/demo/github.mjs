/**
 * GitHub, for the demo only: loaded before Kairen (NODE_OPTIONS=--import=…),
 * it answers Kairen's reads with one run in progress and nothing else, so no
 * request leaves the machine.
 */
const real = globalThis.fetch;
const started = new Date(Date.now() - 10 * 60_000).toISOString();
const run = { id: 9048, name: "Kairen developer", display_title: "Kairen developer demo-dispatch", path: ".github/workflows/kairen-developer.yml", event: "workflow_dispatch", status: "in_progress", conclusion: null, html_url: "https://github.com/acme/kairen/actions/runs/9048", created_at: started, updated_at: started };

globalThis.fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  if (url.hostname !== "api.github.com") return real(input, init);
  if (url.pathname.endsWith("/runs")) return Response.json({ total_count: 1, workflow_runs: [run] });
  if (/\/(comments|commits|pulls|issues|files|reviews)$/.test(url.pathname) || url.pathname.includes("/matching-refs/")) return Response.json([]);
  return Response.json({ message: "Not part of the demo" }, { status: 404 });
};
