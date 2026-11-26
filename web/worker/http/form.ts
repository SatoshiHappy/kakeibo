// 体が FormData の API が、契約の欄の名前(shared/contracts の form)で値を読む(欄の名前を API のコードに書き写さない)
import { contracts, type FormKey, type FormRead } from '../../shared/contracts'

/** 欄の値を読む(text・file は 1 つ = 無ければ null、files は並び)。値の検査は API の側がする */
export function readForm<K extends FormKey>(key: K, form: FormData): FormRead<K> {
  const spec: Record<string, string> = contracts[key].form
  return Object.fromEntries(Object.entries(spec).map(([name, kind]) => [name, kind === 'files' ? form.getAll(name) : form.get(name)])) as FormRead<K>
}
