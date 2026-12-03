/** 商品カテゴリの色の点と名前(ホームの予算の行・推移の凡例・予算の画面で同じ形)。color は色のトークンの名前(例 '--c1'。振り方は lib/itemCategories) */
export function CategoryName({ name, color }: { name: string; color: string }) {
  return (
    <>
      <span className="dot" style={{ background: `var(${color})` }} />
      <span className="name">{name}</span>
    </>
  )
}
