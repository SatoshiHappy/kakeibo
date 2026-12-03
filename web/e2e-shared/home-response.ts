// ホームの口が返す固定の応答(速さの基準 e2e-speed/ と、本番のビルドの E2E e2e-preview/ が使う)。
// どちらも最初の商品カテゴリの名前が出るのを待つ(件数を変えても、待つ物は変わらない)。
// 速さの基準が実際の描画(円グラフ・商品カテゴリの行・在庫アラートの行)を通るよう、本番に近い件数を入れる(額と名前は作り物)
import type { Res } from '../shared/contracts'

const names = ['食費', '外食', '日用品', '趣味', '交通', '衣服', '医療', '交際']

export const HOME_RESPONSE = {
  month: '2026-11',
  itemCategories: [
    ...names.map((name, i) => ({ itemCategoryId: i + 1, name, kind: 'variable', amount: 3000 * (i + 1), budget: 40000 - 2000 * i })),
    { itemCategoryId: 20, name: '家賃', kind: 'fixed', amount: 80000, budget: null },
    { itemCategoryId: 21, name: '通信', kind: 'fixed', amount: 6000, budget: null },
    { itemCategoryId: 30, name: '旅行', kind: 'extra', amount: 25000, budget: null },
  ],
  draftCount: 2,
  reviewCount: 1,
  account: {
    balance: { recordedOn: '2026-11-20', amount: 600000 },
    emergency: 0,
    wedding: 75000,
    fixed: 80000,
    cardUnbilled: 60000,
    receivable: 10000,
    reserved: 25000,
    budgetRest: 30000,
    hesokuri: 340000,
    weddingShortage: 0,
  },
  stockSoon: Array.from({ length: 6 }, (_, i) => ({ id: i + 1, name: `品物${i + 1}`, quantity: 1, forecast: { paceDays: 30, runOutOn: '2026-11-30', daysLeft: 8 + i } })),
  todos: [
    { id: 1, title: '保険の書類を出す', category: 'paper', dueOn: '2026-11-20', priority: false, createdAt: '2026-11-18T01:00:00Z', doneAt: null, notify: null },
    { id: 2, title: '牛乳も買ってきて', category: 'shop', dueOn: null, priority: true, createdAt: '2026-11-21T01:00:00Z', doneAt: null, notify: { to: [1], at: '2026-11-21T01:00:00Z', sent: true } },
    { id: 3, title: 'エアコンのフィルターを掃除する', category: 'chore', dueOn: null, priority: false, createdAt: '2026-11-15T01:00:00Z', doneAt: null, notify: null },
  ],
  members: [
    { id: 1, name: '夫', isMe: false, canNotify: true },
    { id: 2, name: '妻', isMe: true, canNotify: true },
  ],
} satisfies Res<'GET /api/home'>
