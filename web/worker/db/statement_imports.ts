// 金融機関の明細の取り込みの記録(statement_imports)。正本: docs/設計/データと照合.md §1.8

/** 取り込んだ請求月(重ならない)。batch に入れる */
export function billingMonthsStmt(db: D1Database) {
  return db.prepare('SELECT DISTINCT billing_month FROM statement_imports')
}

export function insertImportStmt(
  db: D1Database,
  r: { key: string; billingMonth: string; importedBy: number; at: string; rowsInFile: number; rowsNew: number; rowsChanged: number; rowsMissing: number },
) {
  return db
    .prepare(
      `INSERT INTO statement_imports (client_request_id, billing_month, imported_by, imported_at, rows_in_file, rows_new, rows_changed, rows_missing)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(r.key, r.billingMonth, r.importedBy, r.at, r.rowsInFile, r.rowsNew, r.rowsChanged, r.rowsMissing)
}
