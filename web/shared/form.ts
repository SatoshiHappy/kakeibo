// 契約の欄(shared/contracts の form)の値から FormData を作る。画面(写真・明細の取り込み)と MCP のツールが使う。
// zod を持たない(画面のバンドルに入れるため。欄の名前は契約の型が縛る)
import type { Body, FormFields, FormKey } from './contracts'

/** 欄の値から FormData を作る。省いた欄(undefined)は入れず、並びのファイルは同じ名前で順に足す */
export function formBody<K extends FormKey>(_key: K, fields: FormFields<K>): Body<K> {
  const form = new FormData()
  for (const [name, value] of Object.entries(fields as Record<string, string | File | File[] | undefined>)) {
    if (value === undefined) continue
    if (Array.isArray(value)) for (const v of value) form.append(name, v)
    else form.set(name, value)
  }
  return form as Body<K>
}
