/**
 * 磁带随身听（cassette）轮廓几何的再导出与 HRGN 侧耳包络辅助。
 *
 * 轮廓生成函数 `buildCassetteContour` 与全部常量实现在 `notchPath.ts` 的 `[theme:cassette]` 顶层标记块内
 * （零 import，使 verify-notch-svg.mjs 的离线 vm 转译无需模块解析即可加载）；本文件只做再导出，
 * 供 IslandEntry.vue（HRGN 侧耳补区）与断言脚本引用。
 */
export {
  CASSETTE_BODY_RADIUS,
  CASSETTE_EAR_PROTRUDE,
  CASSETTE_EAR_RADIUS,
  CASSETTE_HEAD_NOTCH,
  CASSETTE_STEP_MAX,
  CASSETTE_STEP_MIN,
  buildCassetteContour,
  type CassetteContourInput,
  type CassetteContourResult,
  type CassetteEarBox
} from '../notchPath'
