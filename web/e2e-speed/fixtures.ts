// 速さの基準でホームの口が返す固定の応答(今の応答の形)。基盤 §8.3 の段 2 で契約の schema を作ったら、`satisfies` でその型に合わせる
export const HOME_RESPONSE = {
  month: '2026-11',
  categories: [],
  draftCount: 0,
  reviewCount: 0,
  savings: { total: 0, months: 0, current: null },
  stockSoon: [],
}
