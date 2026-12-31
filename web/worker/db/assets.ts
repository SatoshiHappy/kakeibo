// 資産(assets)。正本: docs/設計/データと照合.md §1.18・表 PF
import { z } from 'zod'
import { int, intOrNull, text, textOrNull } from './columns'
import { read, write } from './run'

/** 人の財布(名義のある財布の資産。名義の利用者の id の順) */
export const wallets = read(
  "SELECT id, name, owner_id, retired_at FROM assets WHERE kind = 'wallet' AND owner_id IS NOT NULL ORDER BY owner_id",
  z.strictObject({ id: int, name: text, owner_id: int, retired_at: textOrNull }),
)

/** 支払元の判定に使う資産の値(表 PF)。無ければ 0 行 */
export const assetForPaidFrom = read(
  'SELECT id, kind, owner_id, retired_at FROM assets WHERE id = ?',
  z.strictObject({ id: int, kind: text, owner_id: intOrNull, retired_at: textOrNull }),
  (id: number) => [id],
)

/** 人の財布の名前を呼び名に合わせる(表 UR。財布の無い人なら 0 行) */
export const renameWalletOf = write("UPDATE assets SET name = ? WHERE kind = 'wallet' AND owner_id = ?", (ownerId: number, displayName: string) => [`${displayName}の財布`, ownerId])
