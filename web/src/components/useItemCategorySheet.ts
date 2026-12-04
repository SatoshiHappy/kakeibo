// 商品カテゴリの小窓(ItemCategorySheet)の開け閉め
import { useState } from 'react'
import { DEFAULT_KIND } from '../../shared/kinds'
import { useEditTarget, type Fetched } from '../lib/editView'
import type { PrefItemCategory } from '../lib/prefs'

/**
 * 商品カテゴリの小窓の開け閉めと中身。openEdit(id) でその商品カテゴリを直す・openAdd(種類) でその種類を選んだ足す入力を開く。
 * 直す入力の初めの値は、画面を開いた後に取った応答から作る(表 E。fetched = 画面の読みの fetchedOf)
 */
export function useItemCategorySheet(itemCategories: readonly PrefItemCategory[] | undefined, fetched: Fetched) {
  const edit = useEditTarget(itemCategories, fetched)
  const [addKind, setAddKind] = useState<string>(DEFAULT_KIND)
  return {
    openEdit: (id: number) => edit.open(id),
    openAdd: (kind: string = DEFAULT_KIND) => {
      setAddKind(kind)
      edit.open('new')
    },
    edit,
    addKind,
  }
}
