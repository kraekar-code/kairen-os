import type { ComponentType, ReactNode } from "react";
import type { IntegrationStatus } from "@/components/control/project-settings-sections";
import type { Exploration, Project } from "@/lib/control-plane/domain/types";

/**
 * The places of the control center where an extension shows something. The
 * core's pages say where (`<ExtensionSlot name="release-sync" …/>`); an
 * extension's server component loads what it needs and renders it, or
 * renders nothing.
 */

export interface ProjectSlotProps {
  userId: string;
  slug: string;
}

export type SearchParams = Record<string, string | string[] | undefined>;

/** The places, and what each gives the component it shows. */
interface SlotProps {
  /** The project's overview, above what changed since the last visit. */
  "project-overview": ProjectSlotProps;
  /** Explore, between the question form and the list. */
  "explore-launchers": ProjectSlotProps;
  /** An exploration, under its next step: what became of an analysis of the extension's. */
  "exploration-analysis": ProjectSlotProps & { project: Project; exploration: Exploration };
  /** Releases, between the deliverables and the history. */
  "release-sync": ProjectSlotProps;
  /** Knowledge & settings, Integrations: its card, with the manifest's `integration.anchor` as its id. */
  "settings-integrations": ProjectSlotProps & { searchParams: SearchParams };
}

export type SlotName = keyof SlotProps;
export type ExtensionSlots = { [Name in SlotName]?: ComponentType<SlotProps[Name]> };

/** The screen half of an extension. */
export interface ScreenExtension {
  /** As in its manifest. */
  id: string;
  slots: ExtensionSlots;
  /** Its row in the overview of a project's integrations. */
  integrationRow?(props: ProjectSlotProps): Promise<{ id: string; name: string; hint: string; status: IntegrationStatus }>;
  /** Whether the settings page was opened for its card, by a query of its own (the way back from a consent page). */
  opensIntegrations?(searchParams: SearchParams): boolean;
}

export type SlotUse = { [Name in SlotName]: { name: Name } & SlotProps[Name] }[SlotName];

/** What `extensions` show at `name`: nothing when none does. */
export function SlotOf({ name, extensions, ...props }: SlotUse & { extensions: readonly ScreenExtension[] }): ReactNode {
  return extensions.map((extension) => {
    // `SlotUse` pairs the name with its props; TypeScript loses the pairing once they are apart.
    const Slot = extension.slots[name] as ComponentType<typeof props> | undefined;
    return Slot ? <Slot key={extension.id} {...props} /> : null;
  });
}

export function extensionIntegrationRows(props: ProjectSlotProps, extensions: readonly ScreenExtension[]) {
  return Promise.all(extensions.flatMap((extension) => (extension.integrationRow ? [extension.integrationRow(props)] : [])));
}

export function opensIntegrations(searchParams: SearchParams, extensions: readonly ScreenExtension[]): boolean {
  return extensions.some((extension) => extension.opensIntegrations?.(searchParams) ?? false);
}
