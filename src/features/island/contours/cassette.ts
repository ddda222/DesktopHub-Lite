/**
 * 磁带随身听（cassette）贴顶轮廓：矩形主体 + 左右半圆带轴耳 + 底边两段梯形凸台。
 * 轮廓几何常量集中在这里，供 notchPath.ts、IslandEntry.vue（HRGN 侧耳补区）与断言脚本共用。
 */

/** 侧耳半径（px） */
export const CASSETTE_EAR_RADIUS = 6
/** 侧耳向上凸出顶边的高度：收起 3px → 展开 5px */
export const CASSETTE_EAR_PROTRUDE_MIN = 3
export const CASSETTE_EAR_PROTRUDE_MAX = 5
/** 底边梯形凸台高度：收起 3px → 展开 5px（设计文档 3.3：收起 3px → 展开 5px） */
export const CASSETTE_STEP_MIN = 3
export const CASSETTE_STEP_MAX = 5
/** 底边中间留给「磁头」的凹口宽度 */
export const CASSETTE_HEAD_NOTCH = 14
