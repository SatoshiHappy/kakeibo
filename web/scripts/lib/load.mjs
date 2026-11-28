// .mjs のスクリプトから Worker の TS のファイル(と scripts/lib の TS)を読む。Vite の runnerImport で読む
// (Worker のファイルの拡張子の無い読み込みと import.meta.glob をそのまま通す。設定のファイルは読まない = Cloudflare の部品を通さない)
import { join } from 'node:path'
import { runnerImport } from 'vite'

const root = new URL('../..', import.meta.url).pathname

/** web/ からのパスのモジュールを読む */
export async function load(path) {
  return (await runnerImport(join(root, path), { configFile: false, root, logLevel: 'error' })).module
}
