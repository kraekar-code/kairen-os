import type { AgentRole, ProjectSettings } from "@/lib/control-plane/domain/types";

/**
 * What an extension declares to Kairen. An extension lives in its own folder
 * (`src/extensions/<id>/`) and is enabled by its line in `enabled.ts`; the
 * core reads this and never imports the folder. This half is data and pure
 * functions: some of it reaches the browser, so nothing here may import
 * server code.
 */
export interface KairenExtension {
  /** Lower-case, unique. */
  id: string;
  /** Its tables: only `CREATE … IF NOT EXISTS` and `ADD COLUMN IF NOT EXISTS`, as in `CONTROL_POSTGRES_SCHEMA_STATEMENTS`. */
  schemaStatements?: readonly string[];
  /** Its card among the project's integrations (Knowledge & settings): the `id` its slot gives the card, and its name. */
  integration?: { anchor: string; name: string };
  /** The seats it gives work to, among `EXTENSION_ROLES`, and how the team describes them. */
  roles?: Partial<Record<AgentRole, { tagline: string; description: string }>>;
  /** What it adds to each project of `GET /api/projects`. */
  projectFields?(settings: ProjectSettings): Record<string, unknown>;
}
