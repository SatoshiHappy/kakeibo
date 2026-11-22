// batch の中で明細データ・支出を指す SQL の式(既にあるものは id、同じ batch で入るものは自然な鍵の副問い合わせ)
export type Ref = { sql: string; binds: unknown[] }
export const idRef = (id: number): Ref => ({ sql: '?', binds: [id] })
