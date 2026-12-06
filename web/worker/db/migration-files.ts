// 表の形の移行のファイル(正本 = migrations/*.sql。世帯の DO が起きるときに当てる = 基盤 §9.4・表 IM)。名前の順に並べる
import { must } from '../../shared/must'

const files = import.meta.glob<string>('../../migrations/*.sql', { query: '?raw', import: 'default', eager: true })

export type MigrationFile = { name: string; sql: string }

/** 移行のファイルの名前(拡張子を除く。例 `0001_init`)の順の一覧 */
export const MIGRATIONS: readonly MigrationFile[] = Object.entries(files)
  .map(([path, sql]) => ({ name: must(path.split('/').at(-1), 'glob はファイルのパスを返す').replace(/\.sql$/, ''), sql }))
  .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
