// 下から出るシートの計算(見た目.md §5 の「足す・直すはシート」)。動きは src/components/useSheetDrag.ts

/** 閉じるのに、つまみと題(つかむ所)を引く長さ(px) */
export const SHEET_CLOSE_PX = 80

/** 引いた長さ dy(下が正)で離したら閉じるか */
export const sheetDragCloses = (dy: number) => dy >= SHEET_CLOSE_PX

/** <dialog> の上の押した位置が、シートの外(::backdrop)か。dialog の余白を押しても e.target は dialog なので、位置で分ける */
export const isBackdropPoint = (x: number, y: number, r: { left: number; right: number; top: number; bottom: number }) =>
  x < r.left || x > r.right || y < r.top || y > r.bottom
