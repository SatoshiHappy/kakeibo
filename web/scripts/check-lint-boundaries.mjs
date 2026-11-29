// 依存の向きの lint(.oxlintrc.json の no-restricted-imports。web/CLAUDE.md「Worker の置き場と依存の向き」)が効いているかを、
// 違反の見本で毎回確かめる(npm test の最初のステップ)。override の files の直し・規則の重なりで黙って外れたら落ちる。
// 見本のファイルをその置き場に一時に作り、oxlint を掛けて、破る見本は落ち、許す見本は通ることを見る(終わったら必ず消す)
import { execFileSync } from 'node:child_process'
import { rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const root = new URL('..', import.meta.url).pathname
const NAME = '__lint_probe'

/** [置き場, import の文, 落ちるか] */
const PROBES = [
  ['src/lib', "import { x } from '../../worker/app'", true],
  ['src/lib', "import { z } from 'zod'", true],
  ['src/lib', "import type { Res } from '../../shared/contracts'", false],
  ['shared', "import { x } from '../worker/app'", true],
  ['shared', "import { x } from '../src/lib/format'", true],
  ['shared/contracts', "import { x } from '../../worker/app'", true],
  ['worker', "import { x } from './routes/home'", true],
  ['worker', "import { x } from '../src/lib/format'", true],
  ['worker/routes', "import { x } from './home'", true],
  ['worker/routes', "import { x } from '../recurring'", true],
  ['worker/routes', "import { x } from '../services/review'", false],
  ['worker/services', "import { x } from '../routes/home'", true],
  ['worker/services', "import { x } from '../http/form'", true],
  ['worker/services', "import { x } from '../notify'", true],
  ['worker/services', "import { x } from '../db/reads/recurring'", false],
  ['worker/http', "import { x } from '../services/review'", true],
  ['worker/http', "import { x } from '../domain/match'", true],
  ['worker/domain', "import { x } from '../db/run'", true],
  ['worker/domain', "import type { X } from '../db/run'", false],
  ['worker/domain', "import { x } from '../services/review'", true],
  ['worker/db', "import { x } from '../domain/match'", true],
  ['worker/db/reads', "import { x } from '../../services/review'", true],
  ['worker/db/reads', "import { x } from '../parts'", false],
  ['worker/ai', "import { x } from '../routes/receipts'", true],
  ['worker/ai', "import { x } from '../db/run'", true],
  ['worker/ai', "import { x } from '../domain/match'", true],
  ['worker/ai', "import { x } from './model'", false],
  ['worker/db', "import { x } from '../recurring'", true],
  ['worker/db/reads', "import { x } from '../../notify'", true],
  ['worker/db', "import { x } from '../ai/reader'", true],
  ['worker/services', "import { x } from '../ai/reader'", true],
  ['worker/http', "import { x } from '../ai/reader'", true],
  ['worker/domain', "import { x } from '../households'", true],
  ['worker/routes', "import { x } from '../ai/reader'", false],
  ['worker/services', "import { x } from '../domain/recurring'", false],
  // API・services は DO のストレージに触れない(tx を始めるのは run.ts の包みだけ = 基盤 §9.2 の R2。決定のレビューの I6)
  ['worker/routes', 'declare const db: { store: unknown }\nexport const s = db.store', true, 'no-restricted-properties'],
  ['worker/services', 'declare const db: { store: unknown }\nexport const s = db.store', true, 'no-restricted-properties'],
]

const files = PROBES.map(([dir], i) => join(dir, `${NAME}${i}.ts`))
try {
  PROBES.forEach(([, line], i) => writeFileSync(join(root, files[i]), `${line}\nexport const probe${i} = 1\n`))
  let out = ''
  try {
    out = execFileSync('npx', ['oxlint', '--format', 'unix', ...files], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
  } catch (e) {
    out = `${e.stdout ?? ''}${e.stderr ?? ''}`
  }
  const problems = []
  PROBES.forEach(([dir, line, shouldFail, rule = 'no-restricted-imports'], i) => {
    const hit = out.split('\n').some((l) => l.startsWith(files[i]) && l.includes(rule))
    if (hit !== shouldFail) problems.push(`${dir}: ${line} → ${shouldFail ? '落ちるはずが通った' : '通るはずが落ちた'}`)
  })
  if (problems.length > 0) {
    console.error(`依存の向きの lint が見本と合わない(${problems.length} 件):\n${problems.join('\n')}`)
    process.exitCode = 1
  } else {
    console.log(`依存の向きの lint: 見本 ${PROBES.length} 個のとおり(破る ${PROBES.filter((p) => p[2]).length}・許す ${PROBES.filter((p) => !p[2]).length})`)
  }
} finally {
  for (const f of files) rmSync(join(root, f), { force: true })
}
