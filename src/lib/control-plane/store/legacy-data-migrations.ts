import type { DataMigration } from "@/lib/council/schema-migration";

/** Migrations from before Kairen was published: none, a new database holds nothing to migrate. */
export const LEGACY_DATA_MIGRATIONS: readonly DataMigration[] = [];
