// 商品カテゴリを追加する・直す小窓(データと照合 §4.11)。商品カテゴリの画面の行と、予算の画面のカテゴリ名から開く。
// 1 つの商品カテゴリを直すのに、ほかの商品カテゴリの一覧を通らない(2026-12-03 利用者「個別の編集と、全体の編集に依存関係がある必要はない」)。
// やめる・消すは画面に置かない(2026-12-03 利用者「削除はレアケースなので機能にしなくて良い。したい時にAIに依頼してマイグレーション作ってもらう」)。種類の説明(i)も置かない(同「説明いらない」)
import { useMutation } from '@tanstack/react-query'
import { useId, useState, type FormEvent } from 'react'
import type { Body } from '../../shared/contracts'
import { kindRule } from '../../shared/kinds'
import { kindOptions } from '../lib/prefs'
import { api } from '../lib/query'
import { categoryErrorText, refetchAfterCategoryChange } from './itemCategorySave'
import type { useItemCategorySheet } from './useItemCategorySheet'
import { EditWaiting } from './EditWaiting'
import { InfoTip } from './InfoTip'
import { Sheet } from './Sheet'
import { useEditDialog } from './useEditDialog'

export function ItemCategorySheet({ sheet }: { sheet: ReturnType<typeof useItemCategorySheet> }) {
  const { edit, addKind } = sheet
  const kindId = useId()
  const [error, setError] = useState<string | null>(null)
  const view = edit.view
  // 開くたびに前の誤りを消す(描く前 = 前の誤りを一瞬も出さない)
  const { open, ready } = useEditDialog(view, () => setError(null))
  const close = edit.close
  const send = useMutation({
    mutationFn: (b: { id: null; body: Body<'POST /api/item-categories'> } | { id: number; body: Body<'PATCH /api/item-categories/:id'> }) =>
      b.id === null ? api.request('POST /api/item-categories', {}, b.body) : api.request('PATCH /api/item-categories/:id', { id: b.id }, b.body),
    onMutate: () => setError(null),
    onSuccess: close,
    onError: (e) => setError(categoryErrorText(e)),
    onSettled: refetchAfterCategoryChange,
  })
  // 入力を作った時の商品カテゴリ(表 E の E6)
  const target = view.kind === 'edit' ? view.item : null
  const waiting = open && !ready
  const title = waiting ? '商品カテゴリを直す' : target ? `「${target.name}」を直す` : '商品カテゴリを追加する'
  const initialKind = target?.kind ?? addKind

  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    const f = new FormData(e.currentTarget)
    // 直すときは、変えた値だけを送る(選べない種類の商品カテゴリの名前だけを直しても種類を変えない = 表 M の M0。
    // ほかの人が同時に直したもう一方の値を、開いた時の値で戻さない = データと照合の表 VR の規則)
    const kind = String(f.get('kind'))
    const name = String(f.get('name')).trim()
    // 繰り越すは予算を持つ種類(表 M の monthly)のときだけ出す。ほかの種類では欄が隠れていても値は送らない(今のまま)
    const carriesOver = kindRule(kind).monthly ? f.get('carriesOver') === 'on' : undefined
    if (target === null) return send.mutate({ id: null, body: { name, kind, ...(carriesOver ? { carriesOver } : {}) } })
    const body = {
      ...(name !== target.name ? { name } : {}),
      ...(kind !== target.kind ? { kind } : {}),
      ...(carriesOver !== undefined && carriesOver !== target.carriesOver ? { carriesOver } : {}),
    }
    if (Object.keys(body).length === 0) return close()
    send.mutate({ id: target.id, body })
  }

  return (
    <Sheet open={open} title={title} onClose={close}>
      {waiting ? (
        <EditWaiting failed={view.kind === 'failed'} onClose={close} />
      ) : ready ? (
        <form key={target?.id ?? `new-${addKind}`} onSubmit={submit}>
          <label className="fld">
            <span>名前</span>
            <input name="name" required maxLength={30} defaultValue={target?.name ?? ''} autoComplete="off" />
          </label>
          <div className="fld">
            <label htmlFor={kindId}>種類</label>
            <select id={kindId} name="kind" defaultValue={initialKind}>
              {kindOptions(target?.kind ?? null).map((k) => (
                // data-monthly: 予算を持つ種類を選んだときだけ「繰り越す」を出す(CSS の :has)
                <option key={k.code} value={k.code} data-monthly={kindRule(k.code).monthly ? '' : undefined}>
                  {k.label}
                </option>
              ))}
            </select>
          </div>
          <div className="carryfld">
            <label className="tcont">
              <input type="checkbox" name="carriesOver" defaultChecked={target?.carriesOver ?? false} />
              予算の残りを次の月へ繰り越す
            </label>
            <InfoTip label="繰り越すの説明">
              <p>電気代のように払う月が偏るものに使います。残り(使いすぎはマイナス)を次の月へ持ち越し、へそくりでなく取り置きに数えます。</p>
            </InfoTip>
          </div>
          {error && (
            <p className="ferr" role="alert">
              {error}
            </p>
          )}
          <div className="sheet-actions">
            <button className="cancel" type="button" onClick={close}>
              やめる
            </button>
            <button className="pbtn" type="submit" disabled={send.isPending}>
              {send.isPending ? '保存中…' : '保存'}
            </button>
          </div>
        </form>
      ) : null}
    </Sheet>
  )
}
