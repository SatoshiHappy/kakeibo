// batch の中で明細データ・支出などを指す SQL の式(既にあるものは id、同じ batch で入るものは自然な鍵の副問い合わせ)。
// いくつものファイルの文が埋めるので、作る関数はここにだけ置く
export type Ref = { sql: string; binds: unknown[] }
export const idRef = (id: number): Ref => ({ sql: '?', binds: [id] })

/** 同じ batch で入る支出を client_request_id で指す */
export const expenseByRequestRef = (clientRequestId: string): Ref => ({ sql: '(SELECT id FROM expenses WHERE client_request_id = ?)', binds: [clientRequestId] })

/** 同じ batch で入るレシートを client_request_id で指す */
export const receiptByRequestRef = (clientRequestId: string): Ref => ({ sql: '(SELECT id FROM receipts WHERE client_request_id = ?)', binds: [clientRequestId] })

/** 同じ batch で入る取り込みを client_request_id で指す */
export const importByRequestRef = (clientRequestId: string): Ref => ({ sql: '(SELECT id FROM statement_imports WHERE client_request_id = ?)', binds: [clientRequestId] })

/** 明細データの自然な鍵 */
export type ChargeKey = { usedOn: string; merchant: string; cardUser: string; amountCell: string; ordinal: number }

/** 同じ batch で入る明細データを自然な鍵で指す */
export function chargeRef(billingMonth: string, r: ChargeKey): Ref {
  return {
    sql: `(SELECT id FROM card_charges WHERE billing_month = ? AND used_on = ? AND merchant = ? AND card_user = ? AND amount_cell = ? AND ordinal = ?)`,
    binds: [billingMonth, r.usedOn, r.merchant, r.cardUser, r.amountCell, r.ordinal],
  }
}

/** 同じ利用日・店・利用者で額のある明細データがちょうど 1 つならそれ、無いか 2 つ以上なら NULL を指す(手数料の元の明細データ。表 F) */
export function soleSiblingRef(r: { usedOn: string; merchant: string; cardUser: string }): Ref {
  return {
    sql: `(SELECT CASE WHEN COUNT(*) = 1 THEN MAX(id) END FROM card_charges
           WHERE used_on = ? AND merchant = ? AND card_user = ? AND amount IS NOT NULL)`,
    binds: [r.usedOn, r.merchant, r.cardUser],
  }
}
