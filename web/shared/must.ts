// 型で表せない不変条件(起きないこと)を確かめて値を返す。`!` の代わりに使う(web/CLAUDE.md の「型で表せない不変条件」)。
// 破れたら黙って undefined を流さずに投げる(理由の文はログに出る)
export function must<T>(value: T | null | undefined, reason: string): T {
  if (value === null || value === undefined) throw new Error(`invariant: ${reason}`)
  return value
}
