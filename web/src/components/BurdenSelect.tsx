// 負担の欄(データと照合 表 BD。誰のお金から出すか)。支出の商品と固定費入力が使う
import { burdenChoices, burdenKey, burdenOfKey, type BurdenCode } from '../../shared/burdens'

type Burden = { burden: BurdenCode; burdenUserId: number | null }

/**
 * 値は負担と自費の人の組。onChange を渡すと選んだ組を返す(入力を手で持つ画面)。
 * name を渡すとフォームの値になる(送るときに burdenOfKey で戻す)。row = 横並びの行(明細の支出の画面)
 */
const keyOf = (o: { burden: BurdenCode; userId: number | null }) => burdenKey({ burden: o.burden, burdenUserId: o.userId })

export function BurdenSelect(props: {
  people: readonly { userId: number; name: string }[]
  value: Burden
  onChange?: (v: Burden) => void
  name?: string
  row?: boolean
}) {
  const options = burdenChoices(props.people, props.value)
  const { onChange } = props
  return (
    <label className={props.row ? 'frow' : 'fld'}>
      <span>負担</span>
      <select
        name={props.name}
        {...(onChange
          ? {
              value: burdenKey(props.value),
              onChange: (e: React.ChangeEvent<HTMLSelectElement>) => {
                const v = burdenOfKey(options, e.currentTarget.value)
                if (v) onChange(v)
              },
            }
          : { defaultValue: burdenKey(props.value) })}
      >
        {options.map((o) => (
          <option key={keyOf(o)} value={keyOf(o)}>
            {o.label}
          </option>
        ))}
      </select>
    </label>
  )
}
