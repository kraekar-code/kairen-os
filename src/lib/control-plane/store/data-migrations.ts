import type { DataMigration } from "@/lib/council/schema-migration";
import { LEGACY_DATA_MIGRATIONS } from "./legacy-data-migrations";

/**
 * One-time changes to the control plane's stored data, run in this order,
 * once per database, after the schema statements (see `DataMigration` for the
 * rules). Append only: never edit, reorder or remove a migration once it has
 * shipped, write a new one instead.
 */
export const CONTROL_DATA_MIGRATIONS: readonly DataMigration[] = [
  ...LEGACY_DATA_MIGRATIONS,
  // The next one is 0008.
];
