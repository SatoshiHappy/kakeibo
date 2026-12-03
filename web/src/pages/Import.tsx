// 明細の取り込み(見本はモック 14 版の import)。正本: データと照合 表 C・§4.10
import { useMutation } from '@tanstack/react-query'
import { jstDate } from '../../shared/dates'
import { useId, useRef, type ChangeEvent } from 'react'
import { Link } from 'react-router'
import { Icon } from '../components/Icon'
import { InfoTip } from '../components/InfoTip'
import { Screen, TopBar } from '../components/Shell'
import { ApiError, BAR_ERROR_TEXT, shownInBar, pathOf } from '../lib/api'
import { shortDate } from '../lib/format'
import { api, refetchAfterSave, useApiQuery } from '../lib/query'
import { formBody } from '../../shared/form'
import { billingLabel, importErrorText, resultLines, type ImportResult } from '../lib/statementImport'
import { sourceLabel } from '../lib/statementSources'

const PATH = pathOf('GET /api/statements')

export function Import() {
  const input = useRef<HTMLInputElement>(null)
  const historyId = useId()
  const history = useApiQuery('GET /api/statements', {})
  const send = useMutation({
    mutationFn: (file: File) => api.request('POST /api/statements', {}, formBody('POST /api/statements', { file })),
    // 取り込みで突き合わせが変わるので、明細・支出・確かめる・ホームを読み直す
    onSettled: () =>
      refetchAfterSave({
        predicate: (q) => {
          const k = String(q.queryKey[0])
          return k === PATH || k === pathOf('GET /api/review') || k.startsWith(pathOf('GET /api/home')) || k.startsWith(pathOf('GET /api/expenses'))
        },
      }),
  })

  const onPick = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.currentTarget.files?.[0]
    e.currentTarget.value = '' // 同じファイルを続けて選んでも change が出るように
    if (file) send.mutate(file)
  }

  const right = (
    <InfoTip label="CSV の出し方">
      <p>PC のブラウザで:</p>
      <ol>
        <li>楽天 e-NAVI の「ご利用明細」を開く</li>
        <li>請求月を選ぶ</li>
        <li>「明細コピー用 Excel(CSV)」を押す</li>
      </ol>
      <p>アプリとスマホのブラウザでは PDF しか出ません。同じ月を何度取り込んでも二重になりません。過去の月(15 か月前まで)も 1 か月ずつ入れられます。</p>
    </InfoTip>
  )
  const err = send.error
  return (
    <Screen label="明細の取り込み" tabs={false} top={<TopBar title="明細の取り込み" left={{ to: '/settings', label: '設定に戻る' }} right={right} />}>
      <input ref={input} type="file" accept=".csv,text/csv" hidden onChange={onPick} />
      <button className="pbtn" type="button" disabled={send.isPending} onClick={() => input.current?.click()}>
        <Icon name="upload" />
        {send.isPending ? '取り込んでいます…' : 'CSV ファイルを選ぶ'}
      </button>
      {err && (
        <p className="ferrs" role="alert">
          {shownInBar(err)
            ? BAR_ERROR_TEXT
            : err instanceof ApiError && err.status !== null
            ? importErrorText(err.code, typeof err.body?.check === 'string' ? err.body.check : undefined)
            : '通信できませんでした。通信のある所でもう一度選んでください。'}
        </p>
      )}
      {send.data && <Result r={send.data} />}
      <section className="panel" aria-labelledby={`${historyId}-h`}>
        <h2 id={`${historyId}-h`}>
          <span>取り込み済み</span>
        </h2>
        {history.data ? (
          history.data.latest.length === 0 ? (
            <p className="note pad">まだありません。</p>
          ) : (
            <ul className="plain">
              {history.data.latest.map((i) => (
                <li key={i.source} className="lrow">
                  <span>{sourceLabel(i.source)}</span>
                  <span className="faint num">
                    {billingLabel(i.billingMonth)}まで · {shortDate(jstDate(new Date(i.lastImportedAt)))}
                  </span>
                </li>
              ))}
            </ul>
          )
        ) : (
          <p className="note pad">{history.isError ? '読み込めませんでした。' : '読み込み中…'}</p>
        )}
      </section>
    </Screen>
  )
}

function Result({ r }: { r: ImportResult }) {
  return (
    <section className="panel" aria-label="取り込みの結果" role="status">
      <div className="okline">
        <Icon name="ok" />
        {billingLabel(r.billingMonth)}を取り込みました
      </div>
      <dl className="kv num">
        {resultLines(r).map((l) => (
          <div key={l.label} className={l.indent ? 'in' : undefined}>
            <dt>{l.label}</dt>
            <dd className={l.warn ? 'warn' : undefined}>{l.value}</dd>
          </div>
        ))}
      </dl>
      {r.reviewCount > 0 && (
        <div className="pad">
          <Link className="softbtn wide" to="/review">
            要確認({r.reviewCount})へ
          </Link>
        </div>
      )}
    </section>
  )
}
