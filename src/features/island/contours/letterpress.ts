/**
 * 活字铅印（letterpress）轮廓生成：底边单侧手撕毛边（deckle edge）。
 *
 * 实际实现放在 `../notchPath`：该文件被 `scripts/verify-notch-svg.mjs` 用 `vm.runInNewContext`
 * 离线加载（上下文里没有 `require`），任何静态 import 都会让校验脚本直接崩。
 * 这里只做再导出，供其它模块按主题路径引用。
 */
export {
  DECKLE_BAND,
  DECKLE_MAX_DEPTH,
  DECKLE_MAX_TEETH,
  DECKLE_MIN_DEPTH,
  DECKLE_MIN_TEETH,
  buildDeckleEdge,
  deckleEdgeCommands,
  type DecklePoint
} from '../notchPath'
