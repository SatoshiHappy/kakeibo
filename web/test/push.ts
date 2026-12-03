// Web Push のテストの鍵(テストのたびに作る。リポジトリに鍵を置かない)。通知を送るテストが読む
import type { Bindings } from '../worker/types'

const b64url = (bytes: ArrayBuffer | Uint8Array) =>
  btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')

const vapidPair = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])) as CryptoKeyPair

/** 送る側(Worker)の VAPID の鍵。環境に重ねて使う(無ければ通知の部分が投げる = vapid_not_configured) */
export const TEST_VAPID: Pick<Bindings, 'VAPID_PUBLIC_KEY' | 'VAPID_PRIVATE_KEY' | 'VAPID_SUBJECT'> = {
  VAPID_PUBLIC_KEY: b64url((await crypto.subtle.exportKey('raw', vapidPair.publicKey)) as ArrayBuffer),
  VAPID_PRIVATE_KEY: ((await crypto.subtle.exportKey('jwk', vapidPair.privateKey)) as JsonWebKey).d!,
  VAPID_SUBJECT: 'mailto:test@example.com',
}

/** 受ける側(端末)の購読の鍵 */
export async function pushClientKeys() {
  const pair = (await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits'])) as CryptoKeyPair
  return {
    p256dh: b64url((await crypto.subtle.exportKey('raw', pair.publicKey)) as ArrayBuffer),
    auth: b64url(crypto.getRandomValues(new Uint8Array(16))),
  }
}
