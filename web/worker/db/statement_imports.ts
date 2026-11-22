// 金融機関の明細の取り込みの記録(statement_imports)。正本: docs/設計/データと照合.md §1.8
import { z } from 'zod'
import { text } from './columns'
import { read, write } from './run'

/** 取り込んだ請求月(重ならない) */
export const billingMonths = read('SELECT DISTINCT billing_month FROM statement_imports WHERE billing_month IS NOT NULL', z.strictObject({ billing_month: text }))

export const insertImport = write(
  `INSERT INTO statement_imports (client_request_id, source, billing_month, imported_by, imported_at, rows_in_file, rows_new, rows_changed, rows_missing)
   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  (r: { key: string; source: string; billingMonth: string | null; importedBy: number; at: string; rowsInFile: number; rowsNew: number; rowsChanged: number; rowsMissing: number }) => [
    r.key,
    r.source,
    r.billingMonth,
    r.importedBy,
    r.at,
    r.rowsInFile,
    r.rowsNew,
    r.rowsChanged,
    r.rowsMissing,
  ],
)
