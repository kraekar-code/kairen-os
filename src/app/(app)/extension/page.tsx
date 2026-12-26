import type { Metadata } from "next";
import { Card, CardHeader, EmptyState, PageHeader, buttonClass, cx } from "@/components/control/ui";
import { extensionVersion } from "@/lib/extension/package";
import { currentUser } from "../data";

export const metadata: Metadata = { title: "Browser extension — Kairen" };

/** The sideload steps: the extension is not on the Chrome Web Store, so Chrome and Edge load it unpacked. */
const INSTALL_STEPS = [
  "Unzip the download into a folder you keep (Chrome loads the extension from it).",
  "Open chrome://extensions (edge://extensions in Edge).",
  "Turn on Developer mode.",
  "Choose Load unpacked and select the unzipped folder, or drag the folder onto the page.",
] as const;

/**
 * The Kairen browser extension for Chrome and Edge, opened from the account
 * menu next to the Mac app (Mission #401): download this deploy's build as a
 * .zip (`/api/extension/download`) and load it unpacked.
 */
export default async function ExtensionPage() {
  await currentUser();
  const version = extensionVersion();

  return (
    <div className="space-y-4 px-4 py-6 sm:px-6 lg:px-8 lg:py-8">
      <PageHeader eyebrow="Kairen for Chrome and Edge" title="Browser extension" description="Comment on a site you are testing and send it to Kairen as a mission or an instruction, from the side panel. The download is built from this deploy, so it matches the Kairen you are using." />

      <Card>
        <CardHeader title="Download" description={version ? `Version ${version} · Chrome and Edge` : "The extension built with this deploy, for Chrome and Edge."} />
        {version ? (
          <div className="flex flex-col gap-3 px-5 py-4 sm:flex-row sm:items-center sm:justify-between">
            <div className="min-w-0 text-sm text-muted-foreground">
              <p className="truncate font-mono text-xs text-foreground">kairen-extension-{version}.zip</p>
              <p className="mt-1 text-xs">The extension is not on the Chrome Web Store: load it unpacked with the steps below. To update it, download it again, replace the folder and choose Reload on chrome://extensions.</p>
            </div>
            <a href="/api/extension/download" download className={cx(buttonClass("primary"), "pointer-coarse:min-h-11 shrink-0")}>
              Download for Chrome/Edge
            </a>
          </div>
        ) : (
          <EmptyState title="No build in this deploy">The extension is built by npm run build; it appears here after the next deploy.</EmptyState>
        )}
      </Card>

      <Card>
        <CardHeader title="Install" description="Four steps, once." />
        <ol className="list-decimal space-y-1.5 py-4 pl-10 pr-5 text-sm text-foreground">
          {INSTALL_STEPS.map((step) => (
            <li key={step}>{step}</li>
          ))}
        </ol>
      </Card>
    </div>
  );
}
