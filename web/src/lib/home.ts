// ホームの応答(設計 §4.5)。印(撮る・在庫・設定)はどの画面でも、端末に残したホームの応答から読む
import { useQuery } from '@tanstack/react-query'
import type { Res } from '../../shared/contracts'
import { pathOf } from './api'
import { currentMonth } from './format'
import { api, refetchAfterSave } from './query'

export type HomeResponse = Res<'GET /api/home'>

/** ホームの応答は月ごとに残す。ToDo・口座の残高は月によらないので、保存の後は全部の月のホームを読み直す */
export const homeQueries = { predicate: (x: { queryKey: readonly unknown[] }) => String(x.queryKey[0]).startsWith(pathOf('GET /api/home')) }
export const refetchHome = () => refetchAfterSave(homeQueries)

/** 印に使う今月のホームの応答。取りに行かず、端末に残した物だけを読む(ホームを開いたときと、保存の後の refetchAfterSave で取り直す) */
export function useBadgeCounts() {
  const params = { month: currentMonth() }
  const { data } = useQuery({ queryKey: [pathOf('GET /api/home', params)], queryFn: () => api.get('GET /api/home', params), enabled: false })
  return { draft: data?.draftCount ?? 0, review: data?.reviewCount ?? 0, stock: data?.stockSoon.length ?? 0 }
}
