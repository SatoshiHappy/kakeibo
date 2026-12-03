// レシートの写真を撮る・選ぶ(撮る画面の前置き = データと照合 §2.1)。フッターの「撮る」・ホームの「レシートを撮る」・撮る画面のボタンは、
// 押すとすぐカメラを開く(2026-12-03 利用者「手入力とか写真から選ぶことあんまりないから、フッターのカメラマークでカメラ起動しても良いかも」)。
// カメラの入力欄は画面の外(body)に 1 つだけ置く: 押した画面から撮る画面へ移っても、撮った写真の change を受けられるように
// (画面の中に置くと、移るときに外れて写真を失う)。縮めている間と誤りは、撮る画面が usePhotoState で出す
import { useSyncExternalStore } from 'react'
import { addPhotos } from './trayStore'

type PhotoState = { busy: string | null; error: string | null }

let state: PhotoState = { busy: null, error: null }
const listeners = new Set<() => void>()
function update(next: PhotoState) {
  state = next
  for (const l of listeners) l()
}

/** 撮った・選んだ写真を送る前の並びに足す(撮る画面の「写真から選ぶ」も同じ) */
export async function addPicked(files: File[]) {
  if (files.length === 0) return
  update({ busy: '写真を縮めています…', error: null })
  try {
    await addPhotos(files)
    update({ busy: null, error: null })
  } catch (err) {
    console.error(err)
    update({ busy: null, error: '写真を読み込めませんでした。撮り直すか、別の写真を選んでください。' })
  }
}

let input: HTMLInputElement | null = null
function cameraInput() {
  if (input) return input
  const el = document.createElement('input')
  el.type = 'file'
  el.accept = 'image/*'
  el.setAttribute('capture', 'environment')
  el.hidden = true
  el.addEventListener('change', () => {
    const files = Array.from(el.files ?? [])
    el.value = '' // 同じ写真を続けて撮っても change が出るように
    void addPicked(files)
  })
  document.body.append(el)
  input = el
  return el
}
/** カメラを開く。押した処理の中で同期に呼ぶ(iOS は利用者の操作の外では開かない。入力欄は最初に押したときに作り、同じ処理の中で開く) */
export function openCamera() {
  cameraInput().click()
}

export function clearPhotoError() {
  update({ ...state, error: null })
}

const subscribe = (l: () => void) => {
  listeners.add(l)
  return () => void listeners.delete(l)
}
export function usePhotoState(): PhotoState {
  return useSyncExternalStore(subscribe, () => state)
}
