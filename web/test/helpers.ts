// テスト用のログインの証明。Worker の検証は本番と同じ道を通す(検証を外す切り替えは作らない。基盤 §3.2)。
// 公開鍵は「チームのドメイン + /cdn-cgi/access/certs」への fetch を差し替えて返す。
import { env } from 'cloudflare:workers'
import { exportJWK, generateKeyPair, SignJWT, type CryptoKey } from 'jose'
import { expect, vi } from 'vitest'
import { z } from 'zod'
import { contracts, type ContractKey } from '../shared/contracts'
import { front } from '../worker/front'
import { registeredHouseholds } from './db'
import type { Bindings } from '../worker/types'

export const KID = 'test-key'
const keys = await generateKeyPair('RS256')
const otherKeys = await generateKeyPair('RS256')
const publicJwk = { ...(await exportJWK(keys.publicKey)), kid: KID, alg: 'RS256', use: 'sig' }

/** 差し替える前の fetch(読み込んだ時に取る。spyOn は同じ spy を返すので、前のテストの差し替えが残っていても自分を呼ばない) */
const realFetch = globalThis.fetch

export function serveTestCerts() {
  const certsUrl = `${env.ACCESS_TEAM_DOMAIN}/cdn-cgi/access/certs`
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = input instanceof Request ? input.url : String(input)
    if (url === certsUrl) return Response.json({ keys: [publicJwk] })
    return realFetch(input, init)
  })
}

type TokenOptions = {
  email?: string
  iss?: string
  aud?: string
  expiresIn?: string | number
  signWith?: 'test' | 'other'
}

export async function accessToken(opts: TokenOptions = {}) {
  const key: CryptoKey = opts.signWith === 'other' ? otherKeys.privateKey : keys.privateKey
  return new SignJWT({ email: opts.email ?? 'alice@example.com' })
    .setProtectedHeader({ alg: 'RS256', kid: KID })
    .setIssuer(opts.iss ?? env.ACCESS_TEAM_DOMAIN)
    .setAudience(opts.aud ?? env.ACCESS_AUD)
    .setIssuedAt()
    .setExpirationTime(opts.expiresIn ?? '1h')
    .sign(key)
}

export const ORIGIN = 'http://kakeibo.test'

/**
 * 契約の鍵(「メソッド + パス」)ごとのパスの形。パスの中の値(:名前)は 1 つの区切りに当たる。
 * 値の少ない形を先に見る(`/api/contributions/wedding-fund` を `/api/contributions/:userId` より先に当てる。口のルーターも値の形を数字に絞る)
 */
const contractPatterns = (Object.keys(contracts) as ContractKey[])
  .map((key) => {
    const [method, path] = key.split(' ') as [string, string]
    return { key, method, params: (path.match(/:[a-zA-Z]+/g) ?? []).length, re: new RegExp(`^${path.replace(/:[a-zA-Z]+/g, '[^/]+')}$`) }
  })
  .sort((a, b) => a.params - b.params)

/** 要求に当たる契約の鍵(無ければ null = 対応表に無いパス。404 を確かめるテストなど) */
function contractKeyOf(method: string, path: string): ContractKey | null {
  const pathname = path.split('?')[0]!
  return contractPatterns.find((p) => p.method === method && p.re.test(pathname))?.key ?? null
}

/** このファイルのテストが成功の応答を受けた契約の鍵(contracts.test.ts が全部の鍵を通したかを数える) */
export const calledContracts = new Set<ContractKey>()

/** 成功の応答を契約に通す(基盤 §8.4 の E2)。外れたら投げる */
async function checkContract(key: ContractKey, res: Response) {
  const spec: { kind: string; schema?: z.ZodType; contentType?: string } = contracts[key].response
  if (spec.kind === 'json') {
    const parsed = spec.schema!.safeParse(await res.clone().json())
    if (!parsed.success) throw new Error(`契約に外れた応答: ${key}\n${z.prettifyError(parsed.error)}`)
  } else if (spec.kind === 'empty') {
    if (res.status !== 204) throw new Error(`契約に外れた応答: ${key} は 204 のはずが ${res.status}`)
  } else if (spec.kind === 'body') {
    if (res.headers.get('content-type') !== spec.contentType) throw new Error(`契約に外れた応答: ${key} の Content-Type が ${res.headers.get('content-type')}`)
  } else if (spec.kind === 'websocket') {
    if (res.status !== 101 || !res.webSocket) throw new Error(`契約に外れた応答: ${key} は WebSocket の 101 のはずが ${res.status}`)
  }
  calledContracts.add(key)
}

/** Worker の環境(世帯の対応 = 秘密の値 HOUSEHOLD_MAP は、テストで足した利用者から作る。vars で差し替えられる) */
export const workerEnv = (vars: Partial<Bindings> = {}) => ({ ...env, HOUSEHOLD_MAP: JSON.stringify(Object.fromEntries(registeredHouseholds)), ...vars })

/**
 * ブラウザと同じく、状態を変える要求には同じオリジンの Origin を付ける(テストで上書きできる)。
 * Worker の入口から世帯の今の DO に届く(本番と同じ道)。成功の応答(2xx)は、契約の対応表(shared/contracts)の schema に通す。
 * vars は Worker の環境の値を差し替える(書き込みを止めた版など。DO の環境には届かない)
 */
export async function request(path: string, init: RequestInit = {}, vars: Partial<Bindings> = {}) {
  const headers = new Headers(init.headers)
  if (!headers.has('origin')) headers.set('origin', ORIGIN)
  const res = await front.request(`${ORIGIN}${path}`, { ...init, headers }, workerEnv(vars))
  const key = contractKeyOf((init.method ?? 'GET').toUpperCase(), path)
  if (key && (res.ok || res.status === 101)) await checkContract(key, res)
  return res
}

/**
 * 時計を at に合わせて fn を呼ぶ(口が記録する時刻を過去・先にする。表の時刻を書き換えない)。Date だけを偽にし、待ちの関数は本物のまま。
 * 前提: ログインの証明は本物の時刻で作り、有効は 1 時間(accessToken の expiresIn)。偽の時計で 1 時間より先にすると切れて 401 になる。
 * 検証は発行の時刻(iat)の古さを見ない(worker/auth.ts)。先へ 1 時間を超えて進めるか iat の古さを見るようにしたら、証明を at で作り直す。
 * 口が応答を返した後に回す処理(waitUntil など)は本物の時刻で記録する。偽の時計の中から呼ばない(入れ子にすると外の偽の時計を外すので断る)
 */
export async function atTime<T>(at: Date | string, fn: () => T | Promise<T>): Promise<T> {
  if (vi.isFakeTimers()) throw new Error('atTime: もう偽の時計の中にいる')
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(at)
  try {
    return await fn()
  } finally {
    vi.useRealTimers()
  }
}

/** 支出の今の版(PUT の baseUpdatedAt に渡す)。口(GET /api/expenses/:id)の updatedAt を読む */
export async function versionOf(id: number, token: string) {
  const res = await request(`/api/expenses/${id}`, { headers: { 'cf-access-jwt-assertion': token } })
  if (res.status !== 200) throw new Error(`versionOf: ${res.status}`)
  return (await res.json<{ updatedAt: string }>()).updatedAt
}

/** 支出を消す口のパス(今の版を baseUpdatedAt に付ける。表 VR の VR3) */
export async function deletePathOf(id: number, token: string) {
  return `/api/expenses/${id}?${new URLSearchParams({ baseUpdatedAt: await versionOf(id, token) })}`
}

/** 明細の CSV の 1 行(楽天カードの形)。shop・fee・payment は省けば既定 */
export type StatementLine = { date: string; shop?: string; amount: number | '-'; fee?: number; payment?: string }

/** 楽天カードの明細の CSV(billingMonth = 見出しの「◯月支払金額」の月。YYYY-MM) */
export function statementCsv(lines: StatementLine[], billingMonth: string) {
  const m = Number(billingMonth.slice(5, 7))
  const header = `"利用日","利用店名・商品名","利用者","支払方法","利用金額","手数料/利息","支払総額","${m}月支払金額","当月請求額","${(m % 12) + 1}月繰越残高","新規サイン"`
  return [
    header,
    ...lines.map(
      (l) =>
        `"${l.date.replace(/-/g, '/')}","${l.shop ?? 'ショップ'}","本人","${l.payment ?? '1回払い'}","${l.amount}","${l.fee ?? 0}","${l.amount}","${l.amount}","${l.amount}","0","*"`,
    ),
  ].join('\n')
}

/** レシートの写真 1 枚で下書きを作る(口で。中身は JPEG の始まりと終わりだけ)。下書きの id を返す */
export async function uploadReceipt(token: string, clientRequestId: string) {
  const form = new FormData()
  form.set('clientRequestId', clientRequestId)
  form.append('images', new File([new Uint8Array([0xff, 0xd8, 0xff, 0xd9])], 'r.jpg', { type: 'image/jpeg' }))
  const res = await request('/api/receipts', { method: 'POST', headers: { 'cf-access-jwt-assertion': token }, body: form })
  if (res.status !== 201) throw new Error(`receipt upload: ${res.status}`)
  return (await res.json<{ id: number }>()).id
}

let expenseSeq = 0
type ExpenseItem = { name: string; itemCategoryId: number; burden?: string; burdenUserId?: number | null; taxRate: number | null; baseAmount: number }

/** 人の支出を口で保存して id と自然な鍵(client_request_id)を返す。既定は商品 1 つ(額 amount)・商品カテゴリ 1・楽天カード(明細データの相手になる)。items を渡すと商品はそれだけになり、amount は使わない */
export async function saveExpense(token: string, occurredOn: string, amount: number, opts: { paymentMethod?: string; storeName?: string; items?: ExpenseItem[] } = {}) {
  const key = `save-${++expenseSeq}`
  const res = await request('/api/expenses', {
    method: 'POST',
    headers: { 'cf-access-jwt-assertion': token, 'content-type': 'application/json' },
    body: JSON.stringify({
      clientRequestId: key,
      receiptId: null,
      occurredOn,
      storeName: opts.storeName ?? '店',
      paymentMethod: opts.paymentMethod ?? 'rakuten_card',
      items: opts.items ?? [{ name: 'x', itemCategoryId: 1, burden: 'household', burdenUserId: null, taxRate: null, baseAmount: amount }],
      adjustments: [],
    }),
  })
  expect(res.status).toBe(201)
  return { id: (await res.json<{ id: number }>()).id, key }
}

/** 楽天カードの明細の CSV(statementCsv)を口で取り込む。応答をそのまま返す */
export function importCsv(token: string, lines: StatementLine[], billingMonth: string) {
  const form = new FormData()
  form.set('file', new File([statementCsv(lines, billingMonth)], 'enavi.csv', { type: 'text/csv' }))
  return request('/api/statements', { method: 'POST', headers: { 'cf-access-jwt-assertion': token }, body: form })
}
