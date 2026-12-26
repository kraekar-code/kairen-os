import type { ProjectSettings } from "@/lib/control-plane/domain/types";
import { EXTENSIONS } from "./enabled";
import type { KairenExtension } from "./types";

/** Refuses a list two extensions of which share an id. */
export function checkExtensions(list: readonly KairenExtension[]): readonly KairenExtension[] {
  const ids = list.map((extension) => extension.id);
  const twice = ids.find((id, index) => ids.indexOf(id) !== index);
  if (twice) throw new Error(`Two extensions are named ${twice}`);
  return list;
}

const enabled = checkExtensions(EXTENSIONS);

/** The enabled extensions' tables, in their order. */
export function extensionSchema(list: readonly KairenExtension[] = enabled): string[] {
  return list.flatMap((extension) => extension.schemaStatements ?? []);
}

/** The cards the enabled extensions add to a project's integrations. */
export function extensionIntegrations(list: readonly KairenExtension[] = enabled): Array<{ anchor: string; name: string }> {
  return list.flatMap((extension) => (extension.integration ? [extension.integration] : []));
}

/** The seats the enabled extensions give work to, with their description. */
export function extensionRoles(list: readonly KairenExtension[] = enabled): NonNullable<KairenExtension["roles"]> {
  return Object.assign({}, ...list.map((extension) => extension.roles ?? {}));
}

/** What the enabled extensions add to a project of `GET /api/projects`. */
export function extensionProjectFields(settings: ProjectSettings, list: readonly KairenExtension[] = enabled): Record<string, unknown> {
  return Object.assign({}, ...list.map((extension) => extension.projectFields?.(settings) ?? {}));
}
