// いくつもの文が埋めて使う SQL の部品(モジュールを読み込む時に決まる定数。基盤 §8.1)

/** 品物 s の数 n(s)(データと照合 §2.5)。`s` は stock_items の別名 */
export const QUANTITY_SQL = `(COALESCE((SELECT SUM(i.stock_quantity) FROM items i WHERE i.stock_item_id = s.id), 0)
  + COALESCE((SELECT SUM(m.delta) FROM stock_moves m WHERE m.stock_item_id = s.id), 0))`

/** 支出 e の紐づいた明細データの額の和と商品の額の和の差(金額不一致。表 A-3)。`e` は expenses の別名 */
export const DIFF_SQL = `(SELECT SUM(amount) FROM card_charges WHERE expense_id = e.id) - (SELECT SUM(amount) FROM items WHERE expense_id = e.id)`

// 自然な鍵で行を指す副問い合わせ。同じ batch で前の文が入れた行も既にある行も、いつもこれで引く(基盤 §8.1)

/** 支出を client_request_id で指す(? が 1 つ) */
export const EXPENSE_BY_KEY = '(SELECT id FROM expenses WHERE client_request_id = ?)'
/** レシートを client_request_id で指す(? が 1 つ) */
export const RECEIPT_BY_KEY = '(SELECT id FROM receipts WHERE client_request_id = ?)'
/** 取り込みを client_request_id で指す(? が 1 つ) */
export const IMPORT_BY_KEY = '(SELECT id FROM statement_imports WHERE client_request_id = ?)'
/** 明細データを自然な鍵で指す(? が 6 つ = chargeKeyBinds) */
export const CHARGE_BY_KEY =
  '(SELECT id FROM card_charges WHERE billing_month = ? AND used_on = ? AND merchant = ? AND card_user = ? AND amount_cell = ? AND ordinal = ?)'

/** 明細データの自然な鍵 */
export type ChargeKey = { billingMonth: string; usedOn: string; merchant: string; cardUser: string; amountCell: string; ordinal: number }
export const chargeKeyBinds = (k: ChargeKey) => [k.billingMonth, k.usedOn, k.merchant, k.cardUser, k.amountCell, k.ordinal]
