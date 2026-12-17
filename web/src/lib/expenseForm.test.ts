import { describe, expect, it } from 'vitest'
import {
  adjustmentSummary,
  canResetToRead,
  readFieldsOf,
  signedAdjustment,
  signedItem,
  newEntryDate,
  parseYen,
  readFailure,
  startOf,
  toBody,
  totalLine,
  totals,
  type AiRead,
  fromStoredDraft,
  loadStoredDraft,
  type ExpenseDraft,
  type FormResponse,
  type ReceiptDetail,
  usableStored,
} from './expenseForm'

const NOW = new Date('2026-11-16T10:00:00Z')
const base: FormResponse = {
  itemCategories: [
    { id: 1, name: '食費', kind: 'variable', retired: false, systemRole: null },
    { id: 2, name: '外食', kind: 'variable', retired: true, systemRole: null },
    { id: 19, name: '未分類', kind: 'variable', retired: false, systemRole: 'uncategorized' },
  ],
  paymentMethods: [
    { code: 'rakuten_card', label: '楽天カード', cardCompatible: true },
    { code: 'cash', label: '現金', cardCompatible: false },
  ],
  paidFrom: [
    { paymentMethod: 'rakuten_card', fromAssetId: null, label: '楽天カード' },
    { paymentMethod: 'wallet', fromAssetId: 5, label: 'さとの財布' },
    { paymentMethod: 'household_other', fromAssetId: null, label: 'その他の家計' },
  ],
  wallets: [{ id: 5, name: 'さとの財布' }],
  people: [{ userId: 1, name: 'さと' }],
  receipt: null,
  expense: null,
}
const ai: AiRead = {
  storeName: 'まるや',
  purchasedOn: '2026-11-15',
  paymentMethod: 'rakuten_card',
  items: [
    { name: '牛乳', baseAmount: 238, taxRate: 8, itemCategoryId: 1 },
    { name: 'ランチ', baseAmount: 900, taxRate: 10, itemCategoryId: 2 },
    { name: '謎', baseAmount: 100, taxRate: null, itemCategoryId: 999 },
  ],
  adjustments: [{ kind: 'tax', amount: 19, taxRate: 8 }],
  printedTotal: 1257,
}
// 日本時間 11/16 00:30 に撮った(UTC では 11/15)
const receipt = (over: Partial<ReceiptDetail>): ReceiptDetail => ({
  id: 5,
  uploadedAt: '2026-11-15T15:30:00Z',
  read: 'read',
  errorKind: null,
  result: ai,
  expenseId: null,
  images: [{ position: 1, stored: true }],
  ...over,
})
const withReceipt = (r: ReceiptDetail): FormResponse => ({ ...base, receipt: r })
const mode = { kind: 'receipt', receiptId: 5 } as const

describe('表 V 確かめて保存の画面の始まり', () => {
  it('V1: 読めた下書きは AI の結果。使えない商品カテゴリ(やめた・無い)は未分類', () => {
    const s = startOf(mode, withReceipt(receipt({})), NOW)
    if (s.row !== 'V1') throw new Error(s.row)
    expect(s.draft).toMatchObject({ storeName: 'まるや', occurredOn: '2026-11-15', paymentMethod: 'rakuten_card' })
    expect(s.draft.items.map((i) => [i.name, i.itemCategoryId, i.baseAmount, i.taxRate])).toEqual([
      ['牛乳', 1, '238', 8],
      ['ランチ', 19, '900', 10],
      ['謎', 19, '100', null],
    ])
    expect(s.draft.adjustments.map((a) => [a.kind, a.amount, a.taxRate])).toEqual([['tax', '19', 8]])
  })
  it('V1: 日付が読めない・本当にない日なら撮った日(日本時間)。AI が読んだ決済方法は使わず、支払元は選択肢の先頭(楽天カード。表 PF)', () => {
    for (const paymentMethod of ['emoney', 'cash', 'rakuten_card']) {
      const r = startOf(mode, withReceipt(receipt({ result: { ...ai, paymentMethod } })), NOW)
      if (r.row !== 'V1') throw new Error(r.row)
      expect(r.draft).toMatchObject({ paymentMethod: 'rakuten_card', fromAssetId: null })
    }
    const s = startOf(mode, withReceipt(receipt({ result: { ...ai, purchasedOn: null } })), NOW)
    if (s.row !== 'V1') throw new Error(s.row)
    expect(s.draft.occurredOn).toBe('2026-11-16')
    // 本当にない日に読めたときも撮った日
    for (const purchasedOn of ['2026-02-30', '2026-11-00', '2026-13-01', '2026-12-32']) {
      const bad = startOf(mode, withReceipt(receipt({ result: { ...ai, purchasedOn } })), NOW)
      if (bad.row !== 'V1') throw new Error(bad.row)
      expect(bad.draft.occurredOn).toBe('2026-11-16')
    }
  })
  it('V2: 読み取り中は入力を出さない。「待たずに手で入力する」なら V3 の初めの値', () => {
    expect(startOf(mode, withReceipt(receipt({ read: 'reading', result: null })), NOW).row).toBe('V2')
    expect(startOf(mode, withReceipt(receipt({ read: 'reading', result: null })), NOW, true).row).toBe('V3')
  })
  it('V3: 読めなかった・時間切れは空の入力(日付は撮った日・商品 1 行は未分類・支払元は楽天カード)', () => {
    for (const read of ['failed', 'timed_out'] as const) {
      const s = startOf(mode, withReceipt(receipt({ read, result: null })), NOW)
      if (s.row !== 'V3') throw new Error(s.row)
      expect(s.draft).toMatchObject({ storeName: '', occurredOn: '2026-11-16', paymentMethod: 'rakuten_card', fromAssetId: null, adjustments: [] })
      expect(s.draft.items.map((i) => i.itemCategoryId)).toEqual([19])
    }
  })
  it('V4: もう支出に保存した下書きは、その支出を直す画面へ(読み取りの状態によらない)', () => {
    expect(startOf(mode, withReceipt(receipt({ expenseId: 42, read: 'reading' })), NOW)).toEqual({ row: 'V4', to: '/expenses/42' })
  })
  it('V5: 手入力は空の入力で、日付は今日(日本時間)・支払元は楽天カード', () => {
    const s = startOf({ kind: 'new' }, base, NOW)
    if (s.row !== 'V5') throw new Error(s.row)
    expect(s.draft).toMatchObject({ storeName: '', occurredOn: '2026-11-16', paymentMethod: 'rakuten_card', fromAssetId: null })
    // 選択肢が無い(起きない)なら未選択で、保存の前に知らせる
    const none = startOf({ kind: 'new' }, { ...base, paidFrom: [] }, NOW)
    if (none.row !== 'V5') throw new Error(none.row)
    expect(none.draft.paymentMethod).toBe('')
  })
  it('V6: 人の支出を直すときは支出の値', () => {
    const expense = {
      id: 9,
      origin: 'person' as const,
      statementRows: [],
      receiptId: null,
      occurredOn: '2026-11-02',
      storeName: '薬局',
      paymentMethod: 'cash',
      fromAssetId: null,
      items: [{ position: 1, name: null, itemCategoryId: 2, burden: 'household' as const, burdenUserId: null, taxRate: 10 as const, baseAmount: -50, amount: -50 }],
      amount: -60,
      adjustments: [{ kind: 'discount' as const, amount: -10, taxRate: null }],
      updatedAt: '2026-11-02T01:00:00Z',
    }
    const s = startOf({ kind: 'expense', expenseId: 9 }, { ...base, expense }, NOW)
    if (s.row !== 'V6') throw new Error(s.row)
    expect(s.draft).toMatchObject({ storeName: '薬局', occurredOn: '2026-11-02', paymentMethod: 'cash' })
    expect(s.draft.items[0]).toMatchObject({ name: '', itemCategoryId: 2, baseAmount: '50', minus: true }) // RF3
    expect(s.draft.adjustments[0]).toMatchObject({ kind: 'discount', amount: '10' }) // 額は符号を外して持つ(符号は表 AJ で決める)
    expect(s.draft.baseUpdatedAt).toBe('2026-11-02T01:00:00Z')
    // 端末に残した入力: 同じ版から始めたものだけ戻す。残した後に支出が直されていたら使わない
    const stored = { ...s.draft, storeName: '直しかけ' }
    expect(usableStored('V6', stored, expense, base.paidFrom)).toBe(stored)
    expect(usableStored('V6', stored, { ...expense, updatedAt: '2026-11-03T00:00:00Z' }, base.paidFrom)).toBeNull()
    expect(usableStored('V6', null, expense, base.paidFrom)).toBeNull()
    expect(usableStored('V1', { ...stored, baseUpdatedAt: undefined }, null, base.paidFrom)).toMatchObject({ storeName: '直しかけ', paymentMethod: 'rakuten_card', fromAssetId: null })
    // 新しい支出に残した入力の支払元は選べるものだけ(表 PF の PF5)。財布はそのまま、支払元を足す前の現金は楽天カードに戻す。支出を直す(V6)は今の値のまま
    expect(usableStored('V5', { ...stored, paymentMethod: 'wallet', fromAssetId: 5 }, null, base.paidFrom)).toMatchObject({ paymentMethod: 'wallet', fromAssetId: 5 })
    expect(usableStored('V5', { ...stored, paymentMethod: 'cash', fromAssetId: null }, null, base.paidFrom)).toMatchObject({ paymentMethod: 'rakuten_card' })
    expect(usableStored('V6', stored, expense, base.paidFrom)).toMatchObject({ paymentMethod: 'cash' })
  })
  it('V7: 明細データから作った支出(未登録の支出と手数料の支出)は入力を出さない(商品カテゴリだけ直す画面)', () => {
    const expense = { id: 9, origin: 'statement_purchase' as const, statementRows: [], receiptId: null, occurredOn: '2026-11-02', storeName: 'x', paymentMethod: 'rakuten_card', fromAssetId: null, items: [], adjustments: [], amount: 0, updatedAt: '2026-11-02T00:00:00Z' }
    expect(startOf({ kind: 'expense', expenseId: 9 }, { ...base, expense }, NOW).row).toBe('V7')
  })
})

describe('表 RB 「自動読み取り結果に戻す」を出すか', () => {
  it('RB1 確かめて保存(V1)で読めたレシート → 出す', () => {
    expect(canResetToRead('V1', receipt({}))).toBe(true)
  })
  it('RB2 支出を直す(V6)で読めたレシートがある → 出す', () => {
    expect(canResetToRead('V6', receipt({ expenseId: 9 }))).toBe(true)
  })
  it('RB3 支出を直す(V6)でレシートが無い・読めていない(読めなかった・時間切れ・読み取り中・結果が無い)→ 出さない', () => {
    expect(canResetToRead('V6', null)).toBe(false)
    for (const read of ['failed', 'timed_out', 'reading'] as const) expect(canResetToRead('V6', receipt({ read, result: null }))).toBe(false)
    expect(canResetToRead('V6', receipt({ result: null }))).toBe(false)
  })
  it('RB4 V3(読めなかった・手で入力する・入力中に読み終えて守っている間)→ 出さない(読めた結果があっても)', () => {
    expect(canResetToRead('V3', receipt({}))).toBe(false)
    expect(canResetToRead('V3', receipt({ read: 'failed', result: null }))).toBe(false)
  })
  it('RB5 手入力(V5)→ 出さない', () => {
    expect(canResetToRead('V5', null)).toBe(false)
  })
})

describe('AI が読んだ欄(V1 の初めの値と「自動読み取り結果に戻す」)', () => {
  it('店・日付・商品・値引き外税だけを作り、支払元は持たない(AI が読んだ決済方法は使わない = 表 PF の脚注)。読めていなければ null', () => {
    const read = readFieldsOf(withReceipt(receipt({})))
    expect(read && Object.keys(read).sort()).toEqual(['adjustments', 'items', 'occurredOn', 'storeName'])
    expect(read?.storeName).toBe('まるや')
    expect(read?.items.map((i) => [i.name, i.itemCategoryId])).toEqual([
      ['牛乳', 1],
      ['ランチ', 19],
      ['謎', 19],
    ])
    expect(readFieldsOf(base)).toBeNull()
    expect(readFieldsOf(withReceipt(receipt({ read: 'failed', result: null })))).toBeNull()
  })
})

describe('表 T 合計の行', () => {
  it('T1: 印字の合計が無ければ合計だけ', () => {
    expect(totalLine(1000, null)).toEqual({ row: 'T1', text: null, ok: true })
  })
  it('T2: 印字の合計と等しければ「一致」', () => {
    expect(totalLine(1257, 1257)).toMatchObject({ row: 'T2', text: '✓ レシートの合計と一致', ok: true })
  })
  it('T3: 違えば違う額を出す(多くても少なくても差の大きさ)', () => {
    expect(totalLine(1250, 1257)).toMatchObject({ row: 'T3', text: 'レシートの合計 ¥1,257 と ¥7 違う', ok: false })
    expect(totalLine(1260, 1257).text).toBe('レシートの合計 ¥1,257 と ¥3 違う')
  })
})

const draft = (over: Partial<ExpenseDraft> = {}): ExpenseDraft => ({
  clientRequestId: 'c',
  storeName: ' まるや ',
  occurredOn: '2026-11-15',
  paymentMethod: 'cash',
  fromAssetId: null,
  items: [{ key: 'a', name: '牛乳', itemCategoryId: 1, burden: 'household' as const, burdenUserId: null, taxRate: 8, baseAmount: '1,238', minus: false }],
  adjustments: [{ key: 'b', kind: 'tax', taxRate: 8, amount: '19' }],
  ...over,
})

describe('額と合計', () => {
  it('額は「1,280」「−20」「-20」を読み、ほかは読まない', () => {
    expect(parseYen('1,280')).toBe(1280)
    expect(parseYen('−20')).toBe(-20)
    expect(parseYen('-20')).toBe(-20)
    expect(parseYen('')).toBeNull()
    expect(parseYen('-')).toBeNull()
    expect(parseYen('1.5')).toBeNull()
  })
  it('RF1・RF2 商品の行の符号は返金の印だけで決める(打った額の符号は見ない)', () => {
    expect(signedItem({ baseAmount: '1,200', minus: false })).toBe(1200)
    expect(signedItem({ baseAmount: '-5', minus: false })).toBe(5) // RF1
    expect(signedItem({ baseAmount: '1,200', minus: true })).toBe(-1200) // RF2
    expect(signedItem({ baseAmount: '', minus: true })).toBeNull()
  })
  it('RF3 前の形の端末の入力(額の字の頭の「-」で返金の行)は、返金の印に直して読む', () => {
    const old = { clientRequestId: 'k', storeName: '', occurredOn: '2026-11-01', paymentMethod: 'cash', fromAssetId: null, items: [{ key: 'a', name: '', itemCategoryId: 1, burden: 'household' as const, burdenUserId: null, taxRate: null, baseAmount: '-300' }, { key: 'b', name: '', itemCategoryId: 1, burden: 'household' as const, burdenUserId: null, taxRate: null, baseAmount: '200' }], adjustments: [] }
    expect(fromStoredDraft(old).items.map((i) => [i.minus, i.baseAmount])).toEqual([[true, '300'], [false, '200']])
  })

  it('AJ1・AJ2 値引き・外税の符号は種類とレシートの向きで決める(打った・読んだ符号は見ない)', () => {
    // AJ1 買い物のレシート(商品の額の和が 0 以上): 外税はプラス・値引きはマイナス。AI が値引きをプラスで読んでもそろう
    expect(signedAdjustment({ kind: 'discount', amount: '100' }, 1000)).toBe(-100)
    expect(signedAdjustment({ kind: 'discount', amount: '-100' }, 1000)).toBe(-100)
    expect(signedAdjustment({ kind: 'tax', amount: '1,280' }, 0)).toBe(1280)
    // AJ2 返品のレシート(和が負): 外税はマイナス・値引きはプラス(データと照合 §5)
    expect(signedAdjustment({ kind: 'tax', amount: '80' }, -1000)).toBe(-80)
    expect(signedAdjustment({ kind: 'discount', amount: '-50' }, -1000)).toBe(50)
    expect(signedAdjustment({ kind: 'tax', amount: '' }, 0)).toBeNull()
  })
  it('AJ2 返品のレシートを直して保存すると、値引き・外税は返品の向きの符号で送る', () => {
    const r = toBody(
      draft({
        items: [{ key: 'a', name: '返品', itemCategoryId: 1, burden: 'household' as const, burdenUserId: null, taxRate: 8, baseAmount: '1000', minus: true }],
        adjustments: [
          { key: 'b', kind: 'tax', taxRate: 8, amount: '80' },
          { key: 'c', kind: 'discount', taxRate: null, amount: '50' },
        ],
      }),
    )
    expect(r.ok && r.body.adjustments).toEqual([
      { kind: 'tax', amount: -80, taxRate: 8 },
      { kind: 'discount', amount: 50, taxRate: null },
    ])
  })
  it('AJ3・AJ4 税率は欄に出さず、その率の商品があるときだけ読んだ率で送る(無ければ全部の商品に配る)', () => {
    const items = [
      { key: 'a', name: '食品', itemCategoryId: 1, burden: 'household' as const, burdenUserId: null, taxRate: 8 as const, baseAmount: '1000', minus: false },
      { key: 'b', name: '手で足した', itemCategoryId: 1, burden: 'household' as const, burdenUserId: null, taxRate: null, baseAmount: '500', minus: false },
    ]
    const tax = (taxRate: 8 | 10 | null) => ({ key: 't', kind: 'tax' as const, taxRate, amount: '80' })
    const sent = (taxRate: 8 | 10 | null) => {
      const r = toBody(draft({ items, adjustments: [tax(taxRate)] }))
      return r.ok ? r.body.adjustments[0]?.taxRate : 'error'
    }
    expect(sent(8)).toBe(8) // AJ3
    expect(sent(10)).toBeNull() // AJ4 10% の商品が無い
    expect(sent(null)).toBeNull() // AJ4
  })
  it('合計 = 商品の額の合計 + 値引き・外税(読めない額は 0)', () => {
    expect(totals(draft())).toEqual({ itemsTotal: 1238, adjustmentsTotal: 19, total: 1257 })
    expect(totals(draft({ adjustments: [{ key: 'b', kind: 'discount', taxRate: null, amount: '' }] })).total).toBe(1238)
  })
  it('値引き・外税の説明は種類ごとに額を並べる(税率は出さない)', () => {
    expect(
      adjustmentSummary([
        { key: '1', kind: 'tax', taxRate: 8, amount: '33' },
        { key: '2', kind: 'tax', taxRate: 10, amount: '157' },
        { key: '3', kind: 'discount', taxRate: null, amount: '100' },
      ], 1000),
    ).toBe('外税(¥33 · ¥157) · 値引き(−¥100)')
    expect(adjustmentSummary([], 0)).toBe('')
  })
})

describe('保存の体', () => {
  it('AJ4 読めれば体を作る(店名と品名の前後の空白を外し、空の品名は null。8% の商品の無い外税の率は null)', () => {
    const r = toBody(draft({ items: [{ key: 'a', name: '  ', itemCategoryId: 1, burden: 'household' as const, burdenUserId: null, taxRate: null, baseAmount: '100', minus: false }] }))
    expect(r).toEqual({
      ok: true,
      body: {
        occurredOn: '2026-11-15',
        storeName: 'まるや',
        paymentMethod: 'cash',
        fromAssetId: null,
        items: [{ name: null, itemCategoryId: 1, burden: 'household', burdenUserId: null, taxRate: null, baseAmount: 100 }],
        // AJ4 8% の外税だが 8% の商品が無いので、全部の商品に配る
        adjustments: [{ kind: 'tax', amount: 19, taxRate: null }],
      },
    })
  })
  it('誤りは全部並べる(日付・支払い・額・商品カテゴリ・調整の 0)', () => {
    const r = toBody(
      draft({
        occurredOn: '',
        paymentMethod: '',
        items: [{ key: 'a', name: 'x', itemCategoryId: null, burden: 'household' as const, burdenUserId: null, taxRate: null, baseAmount: 'a', minus: false }],
        adjustments: [{ key: 'b', kind: 'discount', taxRate: null, amount: '0' }],
      }),
    )
    expect(r).toEqual({
      ok: false,
      errors: [
        '日付を入れてください。',
        '支払元を選んでください。',
        '商品 1: 額を数字で入れてください。',
        '商品 1: 商品カテゴリを選んでください。',
        '値引き・外税 1: 0 でない額を数字で入れてください。',
      ],
    })
  })
  it('商品が無ければ保存しない', () => {
    expect(toBody(draft({ items: [] }))).toEqual({ ok: false, errors: ['商品を 1 つ以上入れてください。'] })
  })
  it('日付: 本当にない日は入れ直させ、今日より後は断る(今日は通る。口と同じ)', () => {
    expect(toBody(draft({ occurredOn: '2026-02-30' }), '2026-11-16')).toMatchObject({ ok: false, errors: ['日付を入れてください。'] })
    expect(toBody(draft({ occurredOn: '2026-11-17' }), '2026-11-16')).toMatchObject({ ok: false, errors: ['日付が今日より後です。買った日を入れてください。'] })
    expect(toBody(draft({ occurredOn: '2026-11-16' }), '2026-11-16').ok).toBe(true)
  })
})

describe('読めなかった理由(表 R の R4)', () => {
  it('時間切れは種類より先。上限・形が合わない・その他で文を分け、上限は読み直しを勧めない', () => {
    expect(readFailure('timed_out', null).tag).toBe('読めなかった(時間切れ)')
    expect(readFailure('failed', 'timeout').tag).toBe('読めなかった(時間切れ)')
    expect(readFailure('failed', 'quota')).toEqual({ tag: '読めなかった(AI の上限)', text: expect.stringContaining('手で入力してください') })
    expect(readFailure('failed', 'quota').text).not.toContain('読み直す')
    // ほかの種類は理由だけ(読み直しは画面の「読み直す」のボタンで分かる。2026-11-20 ユーザー指示で操作の説明を消した)
    expect(readFailure('failed', 'invalid_output').text).toBe('AI の答えがレシートの形になりませんでした。')
    expect(readFailure('failed', 'other').text).toContain('AI を呼べませんでした')
    expect(readFailure('failed', null).text).toContain('AI を呼べませんでした')
  })
})

describe('端末に残した入力(段 7 の前の名前)', () => {
  it('段 7 の前の版が残した入力(spentOn・categoryId)を今の名前にする。今の形はそのまま', () => {
    const old = { clientRequestId: 'k', storeName: '店', spentOn: '2026-11-03', paymentMethod: 'cash', items: [{ key: 'a', name: '牛乳', categoryId: 1, taxRate: 8, baseAmount: '200', stockItemId: null, stockQuantity: '' }], adjustments: [] }
    const now = fromStoredDraft(old)
    expect(now).toMatchObject({ occurredOn: '2026-11-03', items: [{ itemCategoryId: 1, name: '牛乳' }] })
    expect(now).not.toHaveProperty('spentOn')
    expect(now.items[0]).not.toHaveProperty('categoryId')
    expect(fromStoredDraft(now)).toEqual(now)
    expect(fromStoredDraft({ ...old, items: [{ ...old.items[0], categoryId: null }] }).items[0]!.itemCategoryId).toBeNull()
  })
})

describe('端末に残した入力を読む', () => {
  it('残っていなければ null、あれば今の形。形が崩れていれば拒否の Promise(画面は誤りの道で受けて読み込み中のまま止まらない)', async () => {
    await expect(loadStoredDraft(async () => undefined)).resolves.toBeNull()
    await expect(loadStoredDraft(async () => ({ clientRequestId: 'k', storeName: '', spentOn: '2026-11-01', paymentMethod: '', items: [], adjustments: [] }))).resolves.toMatchObject({ occurredOn: '2026-11-01' })
    await expect(loadStoredDraft(async () => ({ clientRequestId: 'k' }))).rejects.toThrow()
  })
})

describe('手入力の初めの日付(表 V の V5)', () => {
  it('V5 一覧の日付の「＋」から開いた日で始める。無い・あり得ない日・今日より後なら今日', () => {
    expect(newEntryDate('2026-11-23', '2026-12-04')).toBe('2026-11-23')
    expect(newEntryDate(undefined, '2026-12-04')).toBe('2026-12-04')
    expect(newEntryDate('2026-02-30', '2026-12-04')).toBe('2026-12-04')
    expect(newEntryDate('2026-12-05', '2026-12-04')).toBe('2026-12-04')
  })
})
