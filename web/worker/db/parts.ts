// いくつもの文が埋めて使う SQL の部品(モジュールを読み込む時に決まる定数。基盤 §8.1)

/** 品物 s の数 n(s)(データと照合 §2.5)。`s` は stock_items の別名 */
export const QUANTITY_SQL = `(COALESCE((SELECT SUM(i.stock_quantity) FROM items i WHERE i.stock_item_id = s.id), 0)
  + COALESCE((SELECT SUM(m.delta) FROM stock_moves m WHERE m.stock_item_id = s.id), 0))`

// 額の部品(基盤 §8.4 の E3: 商品の額を足すのはこの部品だけ。文の検査のテストが部品の外の足し算を落とす)

/** 商品の額の和(cond で商品を絞る)。支出の額とその内訳は、この 1 つの式から作る(足し方を変えるときはここだけ) */
const itemAmount = (cond: string) => `(SELECT SUM(amount) FROM items WHERE ${cond})`

/** 支出の額 = 支出 e の商品の額の和(データと照合 §0。列に持たず導く)。`e` は expenses の別名 */
export const AMOUNT_SQL = itemAmount('expense_id = e.id')

/**
 * 支出の額の内訳 = 支出 n.expense_id の、商品カテゴリ n.category_id の商品の額の和。`n` は expense_id・category_id を持つ行の別名。
 * `+category_id` は商品カテゴリの索引でなく支出の索引で引かせる(支出 1 件の商品は少ない)
 */
export const AMOUNT_BY_CATEGORY_SQL = itemAmount('expense_id = n.expense_id AND +category_id = n.category_id')

/**
 * 数える額の行: 月の合計・予算残・へそくり・推移・総計が足す商品の行(商品 1 つごとの支出・日付・商品カテゴリ・種類・額)。
 * FROM に別名を付けて置き、外の WHERE で日付・種類を絞る(SQLite が中に畳むので日付の索引が効く)
 */
export const COUNTED_SQL = `(SELECT i.expense_id, e.spent_on, i.category_id, k.kind, i.amount
  FROM items i JOIN expenses e ON e.id = i.expense_id JOIN categories k ON k.id = i.category_id)`

/** 支出 e の紐づいた明細データの額の和と支出の額の差(金額不一致。表 A-3)。`e` は expenses の別名 */
export const DIFF_SQL = `(SELECT SUM(amount) FROM card_charges WHERE expense_id = e.id) - ${AMOUNT_SQL}`

/** 商品カテゴリ c の、月 ?(YYYY-MM)に効く予算(from_month がその月以前で最も新しい行。データと照合 §1.4)。`c` は categories の別名 */
export const BUDGET_SQL = '(SELECT b.amount FROM budgets b WHERE b.category_id = c.id AND b.from_month <= ? ORDER BY b.from_month DESC LIMIT 1)'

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
/** CHARGE_BY_KEY の 6 つの値。明細データを指さないとき(null)は全部 NULL(CHARGE_BY_KEY が NULL になる) */
export const chargeKeyBinds = (k: ChargeKey | null) => [
  k?.billingMonth ?? null,
  k?.usedOn ?? null,
  k?.merchant ?? null,
  k?.cardUser ?? null,
  k?.amountCell ?? null,
  k?.ordinal ?? null,
]
