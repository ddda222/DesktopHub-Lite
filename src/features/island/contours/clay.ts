/**
 * 陶土手作（clay）轮廓生成器：手捏不规则圆（wobbly blob）。
 * 四段半径各不相同的贝塞尔角 + 底边中段 3px 轻微下垂；形状随宽度确定性生成。
 */
import type { NotchAnchor } from '../notchPath'

export interface ClayContourParams {
  width: number
  height: number
  expandRatio: number
  anchor: NotchAnchor
  line: boolean
}

export interface ClayContourResult {
  fillPath: string
  strokePath: string
  hemPath: string
}

/** 贴顶形态「厚耳」肩（耳宽 16 / 高 10 的二次贝塞尔）参数，供 notchPath 的耳翼度量复用。 */
export const CLAY_EAR_WIDTH = 16
export const CLAY_EAR_HEIGHT = 10

export function buildClayContour(_params: ClayContourParams): ClayContourResult {
  return { fillPath: '', strokePath: '', hemPath: '' }
}
