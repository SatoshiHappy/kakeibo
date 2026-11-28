// 突き合わせを掛ける(読む → 評価する → 書く)。正本: docs/設計/データと照合.md §3.0・§2.3・§2.4
// 書く文は、元の操作(支出の保存・直し・削除、金融機関の明細の取り込み)の文と同じ 1 つの batch に入れる。
// そのため評価は「読んだデータに、今回の操作が書くものを重ねた写し」で行う(overlay)。
// 書く文は明細データ・支出を自然な鍵で指す(同じ batch で入るものも既にあるものも同じ文。基盤 §8.1)
import { insertOrphanHistory } from '../db/entry_history'
import { carrySettlement } from '../db/extra_settlements'
import { SERVER_KEY } from '../../shared/server-keys'
import { isStaleAutoLink, linkKeyToPerson, linkToUnregisteredExpense, refuseStaleAutoLink } from '../db/statement_rows'
import { deleteOrphanUnregisteredExpense, deleteUnlinkedCreated, insertExpense } from '../db/entries'
import { insertItem } from '../db/items'
import type { RowKey } from '../db/parts'
import { freeExpensesInRange, reconcileRows, rejectionsInRange } from '../db/reads/reconcile'
import { STATEMENT_PAYMENT_METHOD } from '../domain/statement-csv'
import { run, type Write, type Db } from '../db/run'
import { dayDiff, Matcher, type FreeExpense, type FreeRow } from '../domain/match'
import { addDays, nowIso } from '../../shared/dates'

type Env = { MATCH_WINDOW_DAYS: string }

/** 突き合わせの日の幅 w(設定の MATCH_WINDOW_DAYS を数にする。API と突き合わせが同じ読み方をする)。0 以上の整数でなければ設定の誤りとして投げる */
export function matchWindowDays(env: Env): number {
  if (typeof env.MATCH_WINDOW_DAYS !== 'string' || !/^\d+$/.test(env.MATCH_WINDOW_DAYS)) throw new Error(`MATCH_WINDOW_DAYS が 0 以上の整数でない: ${env.MATCH_WINDOW_DAYS}`)
  return Number(env.MATCH_WINDOW_DAYS)
}

export type Overlay = {
  /** 同じ batch で入る新しい明細データ(id は負の仮の番号。key は自然な鍵、description は相手の名前) */
  newRows?: (FreeRow & { key: RowKey; description: string })[]
  /**
   * 同じ batch で入る・直される・自由になる人の支出(自由なときだけ渡す。id は新しいなら負の仮の番号。key は client_request_id)。
   * version = 書く時に照らす版(表 VR の VR22): 同じ batch で作る・版を進める支出は null、読んだだけの支出(紐づけを外して自由になる)は読んだ版
   */
  expense?: FreeExpense & { key: string; version: string | null }
  /** 同じ batch で消える人の支出(紐づいていた明細データは自由になる) */
  removedExpenseId?: number
  /** 同じ batch で人の支出から外れる明細データ(自由になる) */
  freedRowIds?: number[]
  /** 同じ batch で人の支出に紐づく明細データ・紐づく支出(自由でなくなる) */
  excludeRowIds?: number[]
  excludeExpenseIds?: number[]
  /** 同じ batch で入る拒否の組 */
  extraRejections?: { rowId: number; expenseId: number }[]
}

/**
 * dates の各日の前後(突き合わせの日の幅)に入る自由な行に表 A-1 を掛ける文を返す。
 * 呼ぶ側は、操作の前と後の支出の日付と、操作で人の支出から外れた行の利用日を dates に入れる(§3.0 の掛け直す範囲)。
 */
export async function reconcileStatements(db: Db, env: Env, dates: string[], overlay: Overlay = {}): Promise<Write[]> {
  const sorted = [...dates].sort()
  const first = sorted[0]
  const last = sorted.at(-1)
  if (first === undefined || last === undefined) return []
  const w = matchWindowDays(env)
  // 対象の行は ±w、その候補の支出と D(P) の行は ±2w の中にある
  const from = addDays(first, -2 * w)
  const to = addDays(last, 2 * w)
  const removed = overlay.removedExpenseId ?? -1
  const freed = overlay.freedRowIds ?? []

  const [rowsRes, expensesRes, rejectionsRes] = await run(db, reconcileRows(from, to, removed, freed), freeExpensesInRange(from, to), rejectionsInRange(from, to))

  /** 明細データの自然な鍵と、未登録の支出を作るときの日・相手の名前・額 */
  const statementRowKeys = new Map<number, { key: RowKey; occurredOn: string; description: string; amount: number }>()
  const excludedRows = new Set(overlay.excludeRowIds ?? [])
  const rows: FreeRow[] = []
  for (const r of rowsRes) {
    if (excludedRows.has(r.id)) continue
    rows.push({ id: r.id, occurredOn: r.occurred_on, amount: r.amount, unregisteredExpenseId: r.unregistered_expense_id })
    statementRowKeys.set(r.id, { key: { source: r.source, rowKey: r.row_key }, occurredOn: r.occurred_on, description: r.description, amount: r.amount })
  }
  for (const nr of overlay.newRows ?? []) {
    rows.push({ id: nr.id, occurredOn: nr.occurredOn, amount: nr.amount, unregisteredExpenseId: null })
    statementRowKeys.set(nr.id, { key: nr.key, occurredOn: nr.occurredOn, description: nr.description, amount: nr.amount })
  }
  const excludedExpenses = new Set(overlay.excludeExpenseIds ?? [])
  // 支出の自然な鍵と、読んだ版(同じ batch で作る・直す支出は null = 版を照らさない)
  const expenseKeys = new Map<number, { key: string; version: string | null }>()
  const expenses: FreeExpense[] = []
  for (const e of expensesRes) {
    if (e.id === removed || e.id === overlay.expense?.id || excludedExpenses.has(e.id)) continue
    expenses.push({ id: e.id, occurredOn: e.occurred_on, amount: e.amount, cardCompatible: e.card_compatible === 1 })
    expenseKeys.set(e.id, { key: e.client_request_id, version: e.updated_at })
  }
  if (overlay.expense) {
    const { key, version, ...e } = overlay.expense
    expenses.push(e)
    expenseKeys.set(e.id, { key, version })
  }
  const rejections = rejectionsRes
    .map((r) => ({ rowId: r.statement_row_id, expenseId: r.entry_id }))
    .filter((r) => r.expenseId !== removed)
    .concat(overlay.extraRejections ?? [])

  const inRange = (r: FreeRow) => dates.some((d) => dayDiff(r.occurredOn, d) <= w)
  const targetIds = new Set(rows.filter(inRange).map((r) => r.id))
  const decisions = new Matcher(rows, expenses, rejections, w).evaluate(targetIds)

  /** 評価に掛けた明細データ・支出は、どれも上で鍵を持たせた(無ければ組み立ての誤り) */
  const keyOf = <K>(keys: Map<number, K>, id: number, what: string): K => {
    const k = keys.get(id)
    if (k === undefined) throw new Error(`reconcile: ${what} ${id} の自然な鍵が無い`)
    return k
  }
  const now = nowIso()
  const statements: Write[] = []
  const createdKeys: string[] = []
  for (const d of decisions) {
    const statementRow = keyOf(statementRowKeys, d.rowId, '明細データ')
    const r = statementRow.key
    if (d.kind === 'link') {
      // 読んだときの値を WHERE に入れる(書き込みの守り)。消える支出に紐づいていた明細データは、同じ batch の前の文で NULL になっている。
      // 支出の側が読んだときのままでなく書けなかったら、次の文が batch ごと断る(表 VR の VR22)
      statements.push(linkKeyToPerson(keyOf(expenseKeys, d.expenseId, '支出'), r, d.unregisteredExpenseId), refuseStaleAutoLink(r, d.unregisteredExpenseId))
      // まとめる(§2.4): 明細データが人の支出に移ったら未登録の支出を消す
      // 消す前の内容を残す(表 EH の EH10。自動の突き合わせは人を持たない)
      if (d.unregisteredExpenseId !== null)
        statements.push(
          // 精算済みの印を人の支出に移す(§1.25)
          carrySettlement(keyOf(expenseKeys, d.expenseId, '支出').key, d.unregisteredExpenseId),
          insertOrphanHistory(d.unregisteredExpenseId, { via: 'system', doneBy: null }, now),
          deleteOrphanUnregisteredExpense(d.unregisteredExpenseId),
        )
    } else {
      const key = `${SERVER_KEY.statementPurchase}${crypto.randomUUID()}`
      createdKeys.push(key)
      statements.push(
        insertExpense(
          {
            origin: 'statement_purchase',
            key,
            receiptId: null,
            feeRow: null,
            recurringId: null,
            occurredOn: statementRow.occurredOn,
            storeName: statementRow.description,
            paymentMethod: STATEMENT_PAYMENT_METHOD,
            fromAssetId: null,
            // 未登録の支出は登録者を持たない(用語集)
            registeredBy: null,
          },
          now,
        ),
        insertItem(key, { position: 1, name: null, itemCategoryId: null, taxRate: null, baseAmount: statementRow.amount, amount: statementRow.amount, stockItemId: null, stockQuantity: null }),
        linkToUnregisteredExpense(key, r),
      )
    }
  }
  // この batch で作った未登録の支出のうち、どの明細データからも指されないものを消す(他の人が先に同じ明細データを紐づけたとき)
  if (createdKeys.length > 0) statements.push(deleteUnlinkedCreated(createdKeys))
  return statements
}

/**
 * 突き合わせを掛ける口の本体 body を走らせ、自動の紐づけが読んだ後の変化で断られたら(表 VR の VR22。利用者の入力が古いのではない)
 * body を 1 回だけ呼び直す(対象を読む・確かめる・突き合わせを読んで評価する・batch の全部)。2 回目も断られたら onStale(VR23)
 */
export async function retryOnStaleAutoLink<T>(body: (attempt: number) => Promise<T>, onStale: () => T): Promise<T> {
  for (let i = 0; i < 2; i++) {
    try {
      return await body(i)
    } catch (e) {
      if (!isStaleAutoLink(e)) throw e
    }
  }
  return onStale()
}
