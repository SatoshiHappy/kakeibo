// 結婚資金の月の額の履歴(wedding_fund_amounts)。正本: docs/設計/データと照合.md §1.22・表 AB
import { z } from 'zod'
import { intOrNull, text } from './columns'
import { read, write } from './run'

/** 結婚資金の月の額の履歴(新しい月の順) */
export const weddingFundAmounts = read('SELECT from_month, amount FROM wedding_fund_amounts ORDER BY from_month DESC', z.strictObject({ from_month: text, amount: intOrNull }))

/** ある月から効く結婚資金の月の額を書く(同じ月の行は置き換える。null は「この月から積み立てない」) */
export const upsertWeddingFundAmount = write(
  `INSERT INTO wedding_fund_amounts (from_month, amount) VALUES (?, ?)
   ON CONFLICT (from_month) DO UPDATE SET amount = excluded.amount`,
  (fromMonth: string, amount: number | null) => [fromMonth, amount],
)
