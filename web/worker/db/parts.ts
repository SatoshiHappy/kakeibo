// いくつもの文が埋めて使う SQL の部品(モジュールを読み込む時に決まる定数。基盤 §8.1)
import { originsWith } from '../../shared/origins'
import { burdensByCategoryKind } from '../../shared/burdens'

/** 出所の印の表(shared/origins.ts)から作る出所の値の並び `('a', 'b')`。出所で分ける文は `origin IN ${...}` で埋める(出所の名前を文に書かない) */
const originList = (flag: Parameters<typeof originsWith>[0]) => `(${originsWith(flag).map((o) => `'${o}'`).join(', ')})`
/** 人が入れた出所 */
export const BY_PERSON_ORIGINS = originList('byPerson')
/** 明細データ 1 つの代わりにアプリが作った出所(未登録の支出) */
export const STANDS_FOR_ROW_ORIGINS = originList('standsForRow')
/**
 * まとめる(§2.4): 入出金 id = ? が、どの明細データからも指されなくなった未登録の支出か(束ねる値は id を 2 回)。
 * 消す文(deleteOrphanUnregisteredExpense)と、消す前の内容を残す文(insertOrphanHistory)が同じ条件を使う。列は entries の名前で書く(別名を使わない)
 */
export const ORPHAN_UNREGISTERED_SQL = `entries.id = ? AND entries.origin IN ${STANDS_FOR_ROW_ORIGINS} AND NOT EXISTS (SELECT 1 FROM statement_rows WHERE entry_id = ?)`

/**
 * 立て替えの名義 = 支出 e の出る資産が人の財布なら、その名義の利用者の id(ほかは NULL)。`e` は entries の別名。
 * 立て替え(データと照合 表 PF・表 TR)を読む文はこの 1 つで見分ける: 振込の額・記録の写しは `IS NOT NULL`・`= ?`、突き合わせと要確認の候補は `IS NULL` で埋める。
 * 書く側(口の確かめ・PF7 のトリガー)は決済方法 `wallet` で見る。2 つが同じ支出を指すのは、移行 0006 のトリガー(決済方法 `wallet` ⇔ 出る資産が人の財布)が守る
 */
export const ADVANCE_OWNER_SQL = `(SELECT a.owner_id FROM assets a WHERE a.id = e.from_asset_id AND a.kind = 'wallet')`

/** 家計の口座 = 名義が世帯の財布(1 つ。索引 assets_household_account。表 AB)の id */
export const HOUSEHOLD_ACCOUNT_SQL = `(SELECT id FROM assets WHERE kind = 'wallet' AND owner_id IS NULL)`

/** 人の支出 `e` に紐づいた明細データの数(自由の定義の部品) */
const LINKED_ROWS_OF_EXPENSE_SQL = '(SELECT count(*) FROM statement_rows c WHERE c.entry_id = e.id)'
/** 突き合わせの相手になりうる人の支出 `e`(支出・人の出所・立て替えでない)。紐づいた明細データの有無は見ない(自由かは FREE_PERSON_EXPENSE_SQL) */
const MATCHABLE_PERSON_EXPENSE_SQL = `e.kind = 'expense' AND e.origin IN ${BY_PERSON_ORIGINS} AND ${ADVANCE_OWNER_SQL} IS NULL`
/**
 * 明細データの相手になる「自由な人の支出」`e`(データと照合 §3.0 の自由な支出 P。立て替えは相手にしない = 表 PF の PF7)。
 * 突き合わせが読む文と、自動の紐づけを書く時の照らし(表 VR の VR22)が同じ条件を使う。`e` は entries の別名
 */
export const FREE_PERSON_EXPENSE_SQL = `${MATCHABLE_PERSON_EXPENSE_SQL} AND ${LINKED_ROWS_OF_EXPENSE_SQL} = 0`
/** 紐づいた明細データ 1 つを外すと自由になる人の支出 `e`(FREE_PERSON_EXPENSE_SQL の外した後の形。「別の買い物」が評価に重ねる) */
export const FREE_AFTER_ONE_RELEASE_SQL = `${MATCHABLE_PERSON_EXPENSE_SQL} AND ${LINKED_ROWS_OF_EXPENSE_SQL} = 1`

/**
 * 突き合わせの相手になる「自由な明細データ」`sr`(データと照合 §3.0 の自由な行 R: 紐づいていないか、未登録の支出の行)。`sr` は statement_rows の別名。
 * 突き合わせ・要確認の一覧・探して足すが同じ条件を使う(棚卸し C-1)
 */
export const FREE_STATEMENT_ROW_SQL = `(sr.entry_id IS NULL OR sr.entry_origin IN ${STANDS_FOR_ROW_ORIGINS})`
/** 未登録の支出の行なら、その支出の id(人の支出に紐づいた・紐づいていない行は NULL)。`sr` は statement_rows の別名 */
export const UNREGISTERED_EXPENSE_OF_ROW_SQL = `CASE WHEN sr.entry_origin IN ${STANDS_FOR_ROW_ORIGINS} THEN sr.entry_id END`

// 額の部品(基盤 §8.4 の E3: 商品の額を足すのはこの部品だけ。文の検査のテストが部品の外の足し算を落とす)

/** 商品の額の和(cond で商品を絞る)。支出の額とその内訳は、この 1 つの式から作る(足し方を変えるときはここだけ) */
/**
 * 商品 i(商品カテゴリ k)の区分(データと照合 表 BD): 負担が商品カテゴリの種類で分ける負担(家計費)なら商品カテゴリの種類、ほかは負担の code。
 * 集計・振込・へそくりが分ける値(表 M の印を当てる値)を作るのはこの式だけ。`i` は items・`k` は item_categories の別名
 */
/** 区分の式(負担の列と商品カテゴリの種類の列から。商品にも固定費入力にも同じ規則 = 表 BD) */
export const classSql = (burden: string, kind: string) => `CASE WHEN ${burden} IN (${burdensByCategoryKind().map((b) => `'${b}'`).join(', ')}) THEN ${kind} ELSE ${burden} END`
const CLASS_SQL = classSql('i.burden', 'k.kind')

const itemAmount = (cond: string) => `(SELECT SUM(amount) FROM items WHERE ${cond})`

/** 支出の額 = 支出 e の商品の額の和(データと照合 §0。列に持たず導く)。`e` は entries の別名 */
export const AMOUNT_SQL = itemAmount('entry_id = e.id')

/**
 * 支出の額の内訳 = 支出 n.entry_id の、商品カテゴリ n.category_id の商品の額の和。`n` は entry_id・category_id を持つ行の別名。
 * `+category_id` は商品カテゴリの索引でなく支出の索引で引かせる(支出 1 件の商品は少ない)
 */
export const AMOUNT_BY_CATEGORY_SQL = itemAmount('entry_id = n.entry_id AND +category_id = n.category_id')

/** 支出 g.entry_id の商品のうち、負担と負担の人が g.burden・g.burden_user_id の額の和(手数料の支出が負担を引き継ぐ = 表 F の注)。`g` は負担の組の別名 */
export const AMOUNT_BY_BURDEN_SQL = itemAmount('entry_id = g.entry_id AND burden = g.burden AND burden_user_id IS g.burden_user_id')

/** 支出 e の商品のうち、区分(表 BD)が json_each(?)(束ねる値 = 種類の code の JSON の配列)の額の和(無ければ 0)。`e` は entries の別名 */
export const AMOUNT_OF_KINDS_SQL = `COALESCE((SELECT SUM(i.amount) FROM items i JOIN item_categories k ON k.id = i.category_id WHERE i.entry_id = e.id AND ${CLASS_SQL} IN (SELECT value FROM json_each(?))), 0)`

/**
 * 数える額の行: 月の合計・予算残・へそくり・推移・総計・上乗せが足す商品の行(商品 1 つごとの支出・日付・商品カテゴリ・区分(`kind`。表 BD)・負担の人・額)。
 * FROM に別名を付けて置き、外の WHERE で日付・種類を絞る(SQLite が中に畳むので日付の索引が効く)
 */
export const COUNTED_SQL = `(SELECT i.entry_id, e.occurred_on, i.category_id, ${CLASS_SQL} AS kind, i.burden_user_id, i.amount
  FROM items i JOIN entries e ON e.id = i.entry_id JOIN item_categories k ON k.id = i.category_id)`

/**
 * 支出 e の紐づいた明細データの額の和と支出の額の差(金額不一致。表 A-3)。紐づいた明細データが無ければ NULL。`e` は entries の別名。
 * 差を出すのはこの部品だけ(API の JS で額から引き直さない。突き合わせの定義を 1 つに = 棚卸し C-1)
 */
export const DIFF_SQL = `((SELECT CASE WHEN count(*) > 0 THEN COALESCE(SUM(amount), 0) END FROM statement_rows WHERE entry_id = e.id) - ${AMOUNT_SQL})`

/** 商品カテゴリ c の、月 month(YYYY-MM の式)に効く予算の行(from_month がその月以前で最も新しい行。データと照合 §1.4)の列 col。`c` は item_categories の別名 */
const budgetAt = (col: 'amount' | 'from_month', month: string) =>
  `(SELECT b.${col} FROM budgets b WHERE b.category_id = c.id AND b.from_month <= ${month} ORDER BY b.from_month DESC LIMIT 1)`
/** 月 ?(束ねる値)に効く予算 */
export const BUDGET_SQL = budgetAt('amount', '?')
/** 月 ?(束ねる値)に効く予算の行の from_month(どの月から続く額か。行が無ければ NULL。予算の画面 §4.11) */
export const BUDGET_FROM_SQL = budgetAt('from_month', '?')
/** 月の列 months.m に効く予算(月を並べる読みが使う) */
export const BUDGET_OF_MONTH_SQL = budgetAt('amount', 'months.m')

// 自然な鍵で行を指す副問い合わせ。同じ tx で前の文が入れた行も既にある行も、いつもこれで引く(基盤 §8.1)

/** 入出金を client_request_id で指す(? が 1 つ) */
export const ENTRY_BY_KEY = '(SELECT id FROM entries WHERE client_request_id = ?)'
/** レシートを client_request_id で指す(? が 1 つ) */
export const RECEIPT_BY_KEY = '(SELECT id FROM receipts WHERE client_request_id = ?)'
/** 取り込みを client_request_id で指す(? が 1 つ) */
export const IMPORT_BY_KEY = '(SELECT id FROM statement_imports WHERE client_request_id = ?)'
/** 明細データを自然な鍵(取り込み先と行の鍵)で指す(? が 2 つ = rowKeyBinds) */
export const ROW_BY_KEY = '(SELECT id FROM statement_rows WHERE source = ? AND row_key = ?)'

/** 明細データの自然な鍵(データと照合 §1.9。行の鍵は取り込み先の変換が作る) */
export type RowKey = { source: string; rowKey: string }
/** ROW_BY_KEY の 2 つの値。明細データを指さないとき(null)は両方 NULL(ROW_BY_KEY が NULL になる) */
export const rowKeyBinds = (k: RowKey | null) => [k?.source ?? null, k?.rowKey ?? null]

/**
 * 版(updated_at)を必ず進める式。時刻は秒までなので、同じ秒の 2 回目の直しは 1 秒足す(同じ版のまま後の直しが通らないように)。
 * ? に今の時刻を 2 回。版を書く文(支出・固定費入力)は全部この式を使う(データと照合の表 VR)
 */
export const BUMP_VERSION_SQL = `CASE WHEN ? > updated_at THEN ? ELSE strftime('%Y-%m-%dT%H:%M:%SZ', updated_at, '+1 second') END`
