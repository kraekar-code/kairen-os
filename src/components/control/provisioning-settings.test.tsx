import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { ProvisioningApiError, provisioningClientsFromEnv, type VercelClient, type VercelProjectRef } from "@/lib/control-plane/provisioning";
import { createHarness } from "@/lib/control-plane/test-harness";
import { ProvisioningSettings } from "./ProjectForm";

/** Mission #325: the provisioning section of the project settings, and its "Réessayer". */

const noop = async () => ({});

/** A Vercel client that records each call; `projectUrls` fails while `failUrls` is set. */
function fakeVercel() {
  const calls: string[] = [];
  const projects = new Map<string, VercelProjectRef>();
  const state = { failUrls: true };
  const vercel: VercelClient = {
    findProject: async (name) => (calls.push("findProject"), projects.get(name)),
    createProject: async ({ name, productionBranch }) => {
      calls.push("createProject");
      const project = { id: `prj_${name}`, name, productionBranch };
      projects.set(name, project);
      return project;
    },
    listEnvVars: async () => (calls.push("listEnvVars"), []),
    createEnvVar: async () => void calls.push("createEnvVar"),
    projectUrls: async () => {
      calls.push("projectUrls");
      if (state.failUrls) throw new ProvisioningApiError("Vercel answered 500: Internal error");
      return { productionUrl: "https://snapnotes.vercel.app" };
    },
  };
  return { vercel, calls, state };
}

test("without KAIREN_VERCEL_TOKEN the section says Vercel n'est pas configuré, offers no button, and nothing is fetched", async () => {
  let fetched = 0;
  const fetchImpl = (async () => {
    fetched += 1;
    return new Response("{}");
  }) as typeof fetch;
  const clients = provisioningClientsFromEnv({}, fetchImpl);
  assert.equal(clients, undefined);

  const harness = createHarness({ provisioning: clients });
  const project = await harness.createProject({ repository: "acme/snapnotes", techStack: "Next.js, Postgres" });
  const status = await harness.service.provisioningStatus(project.ownerId, project.slug);
  const html = renderToStaticMarkup(<ProvisioningSettings status={status} hasRepository provisionAction={noop} />);

  assert.match(html, /Vercel n&#x27;est pas configuré/);
  assert.doesNotMatch(html, /Réessayer|Provisionner/);
  assert.doesNotMatch(html, /Projet Vercel/);
  assert.equal(fetched, 0);
});

test("configured: each step with its status and the failure's message, then Réessayer runs only the steps not done", async () => {
  const { vercel, calls, state } = fakeVercel();
  const harness = createHarness({ provisioning: { vercel, secrets: ["token"] } });
  const project = await harness.createProject({ repository: "acme/snapnotes", techStack: "Next.js" });

  const before = renderToStaticMarkup(<ProvisioningSettings status={await harness.service.provisioningStatus(project.ownerId, project.slug)} hasRepository provisionAction={noop} />);
  assert.equal(before.match(/À faire/g)?.length, 4);
  assert.match(before, />Provisionner</);

  const first = await harness.service.provisionProject(project.ownerId, project.slug);
  assert.deepEqual(first.result, { status: "failed", step: "urls", message: "Vercel answered 500: Internal error" });

  const failed = renderToStaticMarkup(<ProvisioningSettings status={await harness.service.provisioningStatus(project.ownerId, project.slug)} hasRepository provisionAction={noop} />);
  for (const label of ["Projet Vercel", "Base de données", "Variables d&#x27;environnement", "URLs preview et production"]) assert.match(failed, new RegExp(label));
  assert.equal(failed.match(/>Fait</g)?.length, 3);
  assert.equal(failed.match(/>Échec</g)?.length, 1);
  assert.match(failed, /Vercel answered 500: Internal error/);
  assert.match(failed, />Réessayer</);

  // Réessayer: the Vercel project (done) is not created again; only the URLs step runs.
  state.failUrls = false;
  calls.length = 0;
  const retried = await harness.service.provisionProject(project.ownerId, project.slug);
  assert.deepEqual(retried.result, { status: "done" });
  assert.deepEqual(calls, ["findProject", "projectUrls"]);

  const done = renderToStaticMarkup(<ProvisioningSettings status={await harness.service.provisioningStatus(project.ownerId, project.slug)} hasRepository provisionAction={noop} />);
  assert.equal(done.match(/>Fait</g)?.length, 4);
  assert.doesNotMatch(done, /Réessayer/);
  assert.match(done, /https:\/\/snapnotes\.vercel\.app/);
});
