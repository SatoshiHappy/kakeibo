// 撮る(見本はモック 14 版の capture)。正本: データと照合 §2.1 の前置き・§4.6・表 R
import { useRef, useState, type ChangeEvent } from 'react'
import { Link } from 'react-router'
import { Icon } from '../components/Icon'
import { InfoTip } from '../components/InfoTip'
import { Screen, TopBar } from '../components/Shell'
import { whenLabel, yen } from '../lib/format'
import { pathOf } from '../lib/api'
import { useApiQuery } from '../lib/query'
import type { AiErrorKind } from '../../shared/contracts/common'
import { readFailure } from '../lib/expenseForm'
import { canContinue, failureLabel, groupPhotos, MAX_PHOTOS_PER_RECEIPT, type SendFailure, type PhotoGroup, type TrayPhoto } from '../lib/tray'
import { addPhotos, dismissRejected, hasRejected, isStalled, photoUrl, removePhoto, resumeSending, sendTray, setContinued, TooManyPhotos, useTray } from '../lib/trayStore'
import { must } from '../../shared/must'

type Draft = {
  id: number
  uploadedAt: string
  read: 'reading' | 'timed_out' | 'read' | 'failed'
  errorKind: AiErrorKind | null
  storeName: string | null
  printedTotal: number | null
  imageCount: number
}

export function Capture() {
  const camera = useRef<HTMLInputElement>(null)
  const library = useRef<HTMLInputElement>(null)
  const tray = useTray()
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const onPick = async (e: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.currentTarget.files ?? [])
    e.currentTarget.value = '' // 同じ写真を続けて選んでも change が出るように
    if (files.length === 0) return
    setError(null)
    setBusy('写真を縮めています…')
    try {
      await addPhotos(files)
    } catch (err) {
      console.error(err)
      setError('写真を読み込めませんでした。撮り直すか、別の写真を選んでください。')
    } finally {
      setBusy(null)
    }
  }

  // 「送る」の誤り(写真の上限だけ。端末に読み書きできないときは投げずに知らせる = 表 DW)。送り終えて並びが空になったら出さない(並びの写真への注意なので)
  const [sendError, setSendError] = useState<string | null>(null)
  const onSend = async () => {
    setSendError(null)
    try {
      await sendTray() // 送信待ちにするまで。送るのは裏で進む(表 D)
    } catch (err) {
      console.error(err)
      setSendError(
        err instanceof TooManyPhotos
          ? `1 枚のレシートの写真は ${MAX_PHOTOS_PER_RECEIPT} 枚までです。「前の続き」を外して分けてください。`
          : '保存できませんでした。もう一度押してください。',
      )
    }
  }

  const groups = groupPhotos(tray.photos)
  const queued = groups.filter((g) => g[0].queued)
  const unsent = groups.filter((g) => !g[0].queued)

  return (
    <Screen label="撮る" tabs top={<TopBar title="撮る" right={<CaptureInfo />} />}>
      <input ref={camera} type="file" accept="image/*" capture="environment" hidden onChange={onPick} />
      <input ref={library} type="file" accept="image/*" multiple hidden onChange={onPick} />
      <button className="cta" type="button" disabled={busy !== null} onClick={() => camera.current?.click()}>
        <Icon name="camera" size={24} />
        <b>レシートを撮る</b>
      </button>
      <div className="row2">
        <button className="sbtn" type="button" disabled={busy !== null} onClick={() => library.current?.click()}>
          <Icon name="image" />
          写真から選ぶ
        </button>
        <Link className="sbtn" to="/expenses/new">
          <Icon name="pencil" />
          手で入力
        </Link>
      </div>
      {busy && (
        <p className="note" role="status">
          {busy}
        </p>
      )}
      {error && (
        <div className="errline" role="alert">
          <span>{error}</span>
          <button className="textbtn" type="button" onClick={() => setError(null)}>
            閉じる
          </button>
        </div>
      )}
      {/* 端末の読み書きをやり直している間だけ出す(データと照合の表 DW)。store が自動でやり直し、読めた・書けたら消える
          (利用者から見れば時間がかかっただけ。2026-11-28 ユーザーの決定)。並びが空でも出す */}
      {tray.retrying && (
        <p className="note" role="status">
          処理に時間がかかっています。
        </p>
      )}
      {sendError && tray.photos.length > 0 && (
        <div className="errline" role="alert">
          <span>{sendError}</span>
          <button className="textbtn" type="button" onClick={() => setSendError(null)}>
            閉じる
          </button>
        </div>
      )}
      {hasRejected(tray) && (
        <div className="errline" role="alert">
          <span>送れなかったレシートを「送る前の写真」に戻しました。もう一度送ってください。</span>
          <button className="textbtn" type="button" onClick={() => void dismissRejected()}>
            閉じる
          </button>
        </div>
      )}
      {queued.length > 0 && <SendingPanel groups={queued} stalled={isStalled(tray)} failure={tray.lastFailure} />}
      {unsent.length > 0 && <TrayPanel photos={tray.photos} groups={unsent} disabled={busy !== null} onSend={onSend} />}
      <Drafts />
    </Screen>
  )
}

/** 撮る画面の説明(長いレシートのつなぎ方と、写真の置き場) */
function CaptureInfo() {
  return (
    <InfoTip label="撮り方の説明">
      <p>長いレシートは続けて撮り、2 枚目からの「前の続き」で 1 枚にまとめる({MAX_PHOTOS_PER_RECEIPT} 枚まで)。</p>
      <p>写真は「送る」までこの iPhone の中だけにあります。送った後はほかの画面に移っても送り続けます。アプリを閉じると止まり、次に開いた時・通信が戻った時に続きを送ります。</p>
    </InfoTip>
  )
}

/** 送信待ちのレシート(表 D)。裏で送っている間は回る印、止まっていれば(D2・D3)「今送る」 */
function SendingPanel({ groups, stalled, failure }: { groups: PhotoGroup[]; stalled: boolean; failure: SendFailure | null }) {
  return (
    <section className="panel sending" aria-labelledby="sending-title">
      <h2 id="sending-title">
        {/* 止まった・送っているの移り変わりを読み上げで知らせる */}
        <span role="status">{stalled ? '送れていません' : '送っています'}</span>
        <span className="faint">残り {groups.length} 枚</span>
      </h2>
      <div className="sendrow">
        {stalled ? (
          <Icon name="alert" size={28} />
        ) : (
          <progress className="spinner" aria-label="レシートを送っています" />
        )}
        <ul className="plain sendthumbs">
          {groups.map((g) => (
            <li key={g[0].id}>
              <img className="thumb" src={photoUrl(g[0])} alt="" />
            </li>
          ))}
        </ul>
      </div>
      {stalled && failure && <p className="note pad faint">詳しく: {failureLabel(failure)}</p>}
      {stalled && (
        <button className="pbtn" type="button" onClick={() => void resumeSending()}>
          今送る
        </button>
      )}
    </section>
  )
}

/** 送る前の写真。1 枚ずつ別のレシート、「前の続き」で前のレシートにつなぐ。groups = 送る前のレシート(送信待ちは SendingPanel) */
function TrayPanel({ photos, groups, disabled, onSend }: { photos: TrayPhoto[]; groups: PhotoGroup[]; disabled: boolean; onSend: () => void }) {
  const receiptNo = new Map(groups.flatMap((g, i) => g.map((p) => [p.id, i + 1] as const)))
  const shown = groups.flat()
  return (
    <section className="panel tray" aria-labelledby="tray-title">
      <h2 id="tray-title">
        <span>送る前の写真({shown.length})</span>
        <span className="faint">レシート {groups.length} 枚</span>
      </h2>
      <ul className="plain tgrid">
        {shown.map((p, i) => {
          const no = must(receiptNo.get(p.id), '番号は同じ並びから振る')
          const first = must(groups[no - 1], '番号は同じ並びから振る')[0] === p
          const label = first ? `レシート ${no}` : `レシート ${no} の続き`
          return (
            <li key={p.id} className="tphoto">
              <span className="tframe">
                <img className="thumb-lg" src={photoUrl(p)} alt={`${i + 1} 枚目の写真(${label})`} />
                <button className="tremove" type="button" disabled={disabled} aria-label={`${i + 1} 枚目の写真を消す`} onClick={() => void removePhoto(p.id)}>
                  <Icon name="close" size={16} />
                </button>
              </span>
              <span className="tlabel">{label}</span>
              {i > 0 && (
                <label className="tcont">
                  <input
                    type="checkbox"
                    checked={!first}
                    disabled={disabled || (first && !canContinue(photos, p.id))}
                    onChange={(e) => void setContinued(p.id, e.currentTarget.checked)}
                  />
                  前の続き
                </label>
              )}
            </li>
          )
        })}
      </ul>
      {groups.some((g) => g.length >= MAX_PHOTOS_PER_RECEIPT) && <p className="note">1 枚のレシートの写真は {MAX_PHOTOS_PER_RECEIPT} 枚までです。</p>}
      <button className="pbtn" type="button" disabled={disabled} onClick={onSend}>
        送る({groups.length} 枚)
      </button>
    </section>
  )
}

const POLL_MS = 5000

/** まだ支出にしていない下書き(§4.6)。読み取り中があれば 5 秒ごとに読み直す */
function Drafts() {
  const q = useApiQuery('GET /api/receipts', {}, {
    refetchInterval: (query) => (query.state.data?.drafts.some((d) => d.read === 'reading') ? POLL_MS : false),
  })
  if (!q.data) return q.isError ? <p className="note">下書きを読み込めませんでした。</p> : null
  const drafts = q.data.drafts
  if (drafts.length === 0) return null
  return (
    <section aria-labelledby="drafts-title">
      <h2 className="sect" id="drafts-title">
        <span>下書き({drafts.length})</span>
      </h2>
      <ul className="plain drafts">
        {drafts.map((d) => (
          <li key={d.id}>
            <DraftCard d={d} />
          </li>
        ))}
      </ul>
    </section>
  )
}

function DraftCard({ d }: { d: Draft }) {
  const when = `${whenLabel(d.uploadedAt)}${d.imageCount > 1 ? ` · ${d.imageCount} 枚` : ''}`
  const img = <img className="thumb-lg" src={pathOf('GET /api/receipts/:id/images/:position', { id: d.id, position: 1 })} alt="" loading="lazy" />
  return (
    <Link className="draft" to={`/receipts/${d.id}`}>
      {img}
      {d.read === 'read' ? (
        <>
          <span className="tag ok">読めた・確かめる</span>
          <span className="dname">{d.storeName ?? '店名なし'}</span>
          {d.printedTotal !== null && <span className="num dname">{yen(d.printedTotal)}</span>}
        </>
      ) : d.read === 'reading' ? (
        <>
          {/* 表 V の V2: 開くと「待たずに手で入力する」を選べる */}
          <span className="tag wait">読み取り中…</span>
        </>
      ) : (
        <>
          <span className="tag ng">{readFailure(d.read, d.errorKind).tag}</span>
          <span className="dname">手で入力する</span>
        </>
      )}
      <span className="when">{when}</span>
    </Link>
  )
}
