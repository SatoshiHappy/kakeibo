// scripts/lib/migrate-compare.mjs の型(scripts/lib/migrate-compare.test.ts が読む)
import type { DatabaseSync } from 'node:sqlite'
import type { MigrationFile } from '../../worker/db/migration-files'
import type * as Checks from '../migrate.checks.mjs'

export type Compared = { stopped: string } | { lines: string[]; problems: string[]; count: number }
export function compareMigration(
  ls: { INTERNAL_TABLES: readonly string[]; applyMigrations: (db: DatabaseSync, pending: readonly MigrationFile[], now: string) => void },
  db: DatabaseSync,
  pending: readonly MigrationFile[],
  now: string,
  list: typeof Checks,
): Compared
