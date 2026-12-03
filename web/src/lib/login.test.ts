// 表 K の K2・K3 の再読み込みの URL(Service Worker を通さない印)
import { describe, expect, it } from 'vitest'
import indexHtml from '../../index.html?raw'
import { LOGIN_PARAM, loginReloadUrl, withoutLoginParam } from './login'

describe('ログインのための読み込みの URL', () => {
  it('K2・K3 の再読み込みは _login=1 を付ける(ほかの検索の条件と # は残す)', () => {
    expect(loginReloadUrl('https://k.example/list?month=2026-11#x')).toBe('https://k.example/list?month=2026-11&_login=1#x')
    expect(loginReloadUrl('https://k.example/?_login=1')).toBe('https://k.example/?_login=1')
  })
  it('読み込んだ後は _login だけを消す。無ければ何もしない(null)', () => {
    expect(withoutLoginParam('https://k.example/list?month=2026-11&_login=1#x')).toBe('/list?month=2026-11#x')
    expect(withoutLoginParam('https://k.example/recurring?_login=1')).toBe('/recurring')
    expect(withoutLoginParam('https://k.example/recurring')).toBeNull()
  })
})

describe('画面を描けないときの守り(基盤 表 BF)の「ログインし直す」', () => {
  it('ログインのための読み込みと同じ URL で読み込む(Service Worker を通らない)', () => {
    const u = new URL(loginReloadUrl('https://k.example/'))
    expect(u.searchParams.has(LOGIN_PARAM)).toBe(true)
    expect(indexHtml).toContain(`href="${u.pathname}${u.search}"`)
  })
})
