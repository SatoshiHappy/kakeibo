// 一時の診断(2026-11-19): 携帯回線で写真の送信だけが一瞬で失敗する(手入力の保存は通る)原因を、送る大きさと送り方の組み合わせで切り分ける。
// 口は /api/diag/echo(体を読んで捨て、数だけ返す)。原因が分かったら、この画面・設定の入口・口を一緒に消す
import { useState } from 'react'
import { Screen, TopBar } from '../components/Shell'
import { ApiError } from '../lib/api'
import { api } from '../lib/query'

const SIZES = [1_000, 16_000, 128_000, 640_000]
const KINDS = ['JSON', 'バイト列', 'Blob', 'フォーム'] as const
type Kind = (typeof KINDS)[number]

/** 1 回の結果。○ / × と、かかった秒・元の誤り */
type Cell = { ok: boolean; text: string }

function bytes(n: number): Uint8Array<ArrayBuffer> {
  const b = new Uint8Array(n)
  for (let i = 0; i < n; i++) b[i] = (i * 31 + 7) & 0xff
  return b
}

async function trial(kind: Kind, size: number): Promise<Cell> {
  const started = performance.now()
  try {
    const path = '/api/diag/echo'
    if (kind === 'JSON') await api.request(path, { method: 'POST', json: { data: 'a'.repeat(size) } })
    else if (kind === 'バイト列') await api.request(path, { method: 'POST', body: bytes(size).buffer, contentType: 'application/octet-stream' })
    else if (kind === 'Blob') await api.request(path, { method: 'POST', body: new Blob([bytes(size)], { type: 'image/jpeg' }), contentType: 'image/jpeg' })
    else {
      const form = new FormData()
      form.append('images', new File([bytes(size)], '1.jpg', { type: 'image/jpeg' }))
      await api.request(path, { method: 'POST', body: form })
    }
    return { ok: true, text: `○ ${((performance.now() - started) / 1000).toFixed(1)}秒` }
  } catch (e) {
    const why = e instanceof ApiError ? (e.status ?? (e.cause instanceof Error ? e.cause.message : e.code)) : String(e)
    return { ok: false, text: `× ${why} ${((performance.now() - started) / 1000).toFixed(1)}秒` }
  }
}

const label = (n: number) => (n >= 1_000_000 ? `${n / 1_000_000}MB` : `${n / 1_000}KB`)

export function Diag() {
  const [cells, setCells] = useState<Record<string, Cell>>({})
  const [running, setRunning] = useState(false)

  const run = async () => {
    setRunning(true)
    setCells({})
    for (const size of SIZES) {
      for (const kind of KINDS) {
        const cell = await trial(kind, size)
        setCells((c) => ({ ...c, [`${kind}:${size}`]: cell }))
      }
    }
    setRunning(false)
  }

  const summary = SIZES.map((size) => `${label(size)} ` + KINDS.map((k) => `${k}${cells[`${k}:${size}`]?.text ?? '-'}`).join(' ')).join(' / ')

  return (
    <Screen label="送信の診断" tabs={false} top={<TopBar title="送信の診断" left={{ to: '/settings', label: '設定へ戻る' }} />}>
      <p className="note">Wi-Fi をオフにして「試す」を押してください。大きさと送り方を変えて 16 回送ります(何も残りません)。</p>
      <button className="pbtn" type="button" disabled={running} onClick={() => void run()}>
        {running ? '試しています…' : '試す'}
      </button>
      <section className="panel" aria-label="結果">
        <table className="diag">
          <thead>
            <tr>
              <th scope="col">大きさ</th>
              {KINDS.map((k) => (
                <th key={k} scope="col">
                  {k}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {SIZES.map((size) => (
              <tr key={size}>
                <th scope="row">{label(size)}</th>
                {KINDS.map((k) => {
                  const c = cells[`${k}:${size}`]
                  return <td key={k} className={c ? (c.ok ? 'ok' : 'ng') : undefined}>{c?.text ?? '-'}</td>
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </section>
      <p className="note">下の文を長押しで全部コピーして、Claude に貼ってください。</p>
      <p className="note diagtext">{summary}</p>
      <p className="note">{navigator.userAgent}</p>
    </Screen>
  )
}
