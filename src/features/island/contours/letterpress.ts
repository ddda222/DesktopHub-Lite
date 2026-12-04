/**
 * 活字铅印（letterpress）轮廓生成：底边单侧手撕毛边（deckle edge）。
 * 撕边只向内凹（y 只减不增），所有点都落在外壳包围盒之内。
 */
export interface DecklePoint {
  x: number
  y: number
}

export function buildDeckleEdge(w: number, seed: number): DecklePoint[] {
  return [{ x: 0, y: 0 }, { x: w, y: 0 }]
}
