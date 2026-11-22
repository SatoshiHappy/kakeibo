// いくつもの文が埋めて使う SQL の部品(ファイルをまたいで使うものだけ。基盤 §8.1)

/** 品物 s の数 n(s)(データと照合 §2.5)。`s` は stock_items の別名 */
export const QUANTITY_SQL = `(COALESCE((SELECT SUM(i.stock_quantity) FROM items i WHERE i.stock_item_id = s.id), 0)
  + COALESCE((SELECT SUM(m.delta) FROM stock_moves m WHERE m.stock_item_id = s.id), 0))`

/** 支出 e の紐づいた明細データの額の和と商品の額の和の差(金額不一致。表 A-3)。`e` は expenses の別名 */
export const DIFF_SQL = `(SELECT SUM(amount) FROM card_charges WHERE expense_id = e.id) - (SELECT SUM(amount) FROM items WHERE expense_id = e.id)`
