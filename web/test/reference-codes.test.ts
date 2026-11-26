// 参照の表の値と、それを値で持つコードの一致(C-3)。種類は test/kinds.test.ts、出所は test/origins.test.ts。
// 表に無い値を書くと外部キーで落ちる(読み取りの失敗が残らない・支出を保存できない)ので、コードの側の値が表の中にあることを確かめる
import { describe, expect, it } from 'vitest'
import { aiErrorKind } from '../shared/contracts/common'
import { AI_PAYMENT_METHODS } from '../worker/ai/reader'
import { aiStatus } from '../worker/db/reads/receipts'
import { WALLET } from '../worker/domain/paidFrom'
import { STATEMENT_PAYMENT_METHOD } from '../worker/domain/statement-csv'
import { historyAction, historyVia } from '../worker/db/entry_history'
import { paymentMethodRows, referenceCodes } from './db'

describe('レシートの読み取り(ai_read_states・ai_error_kinds)', () => {
  it('読み取りの状態は、行の schema の値と表の code が同じ', async () => {
    expect(await referenceCodes('ai_read_states')).toEqual([...aiStatus.options].sort())
  })
  it('失敗の種類は、契約の値(Worker と画面の型の元)と表の code が同じ', async () => {
    expect(await referenceCodes('ai_error_kinds')).toEqual([...aiErrorKind.options].sort())
  })
})

describe('決済方法(payment_methods)', () => {
  it('AI が読む決済方法は、どれも表にある', async () => {
    const codes = (await paymentMethodRows()).map((r) => r.code)
    expect(AI_PAYMENT_METHODS.filter((m) => !codes.includes(m))).toEqual([])
  })
  it('財布(立て替え)は表にあり、人が選べる', async () => {
    expect((await paymentMethodRows()).find((r) => r.code === WALLET)).toMatchObject({ selectable: 1 })
  })
  it('明細データから作る支出の決済方法は表にあり、カードと合い、明細に出る', async () => {
    expect((await paymentMethodRows()).find((r) => r.code === STATEMENT_PAYMENT_METHOD)).toMatchObject({ card_compatible: 1, statement_expected: 1 })
  })
})

describe('消した・直した支出の前の内容(entry_history_actions・entry_history_vias)', () => {
  it('操作と入口は、DB のレイヤーの値と参照テーブルの code が同じ', async () => {
    expect(await referenceCodes('entry_history_actions')).toEqual([...historyAction.options].sort())
    expect(await referenceCodes('entry_history_vias')).toEqual([...historyVia.options].sort())
  })
})
