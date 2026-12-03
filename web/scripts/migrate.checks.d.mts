// scripts/migrate.checks.mjs の型(scripts/lib/migrate-compare.test.ts が読む)
import type { DatabaseSync } from 'node:sqlite'

export type Check = { name: string; before: string | ((db: DatabaseSync) => unknown[]); after: string | ((db: DatabaseSync) => unknown[]) }
export const MIGRATIONS: readonly string[]
export function checks(internal: readonly string[]): Check[]
export const EXTRA: {
  before: (db: DatabaseSync) => unknown
  after: (db: DatabaseSync, remembered: unknown) => { problems: string[]; lines: string[] }
}
