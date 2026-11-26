// 口が自分で作る要求の鍵(client_request_id)の前置き。利用者・外の AI が送る鍵はこれで始められない(先に取られると、口の作る入出金が「もうある」として飛ばされる)。
// サーバーが作る要求のキーはここの前置きで作る(worker/recurring.ts・worker/routes/statements.ts・worker/services/reconcile.ts)
export const SERVER_KEY = {
  recurring: 'recurring-',
  import: 'import-',
  statementFee: 'stmt-fee-',
  statementPurchase: 'stmt-purchase-',
} as const

/** 口の鍵の前置きで始まるか(利用者の送る鍵なら断る) */
export const isServerKey = (key: string) => Object.values(SERVER_KEY).some((p) => key.startsWith(p))
