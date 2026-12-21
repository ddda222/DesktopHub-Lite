/**
 * WMO 天气代码分类与温度格式化纯函数（供收起态天气组件与 Node 单测复用）。
 */

export type WeatherKind =
  | 'clear-day'
  | 'clear-night'
  | 'partly-cloudy-day'
  | 'partly-cloudy-night'
  | 'cloudy'
  | 'fog'
  | 'rain'
  | 'snow'
  | 'thunder'

/** 将 Open-Meteo WMO `weather_code` 与昼夜标志映射为统一天气图标分类。 */
export function classifyWeatherCode(code: number | null | undefined, isDay = true): WeatherKind {
  if (typeof code !== 'number' || !Number.isFinite(code)) {
    return isDay ? 'clear-day' : 'clear-night'
  }
  const c = Math.trunc(code)
  if (c === 0) return isDay ? 'clear-day' : 'clear-night'
  if (c === 1 || c === 2) return isDay ? 'partly-cloudy-day' : 'partly-cloudy-night'
  if (c === 3) return 'cloudy'
  if (c === 45 || c === 48) return 'fog'
  if ((c >= 51 && c <= 67) || (c >= 80 && c <= 82)) return 'rain'
  if ((c >= 71 && c <= 77) || c === 85 || c === 86) return 'snow'
  if (c >= 95 && c <= 99) return 'thunder'
  return 'cloudy'
}

/** 获取 WMO 天气代码的简洁中文状态标签（用于悬停提示与无障碍读屏）。 */
export function weatherConditionLabel(code: number | null | undefined, isDay = true): string {
  const kind = classifyWeatherCode(code, isDay)
  switch (kind) {
    case 'clear-day':
      return '晴'
    case 'clear-night':
      return '晴夜'
    case 'partly-cloudy-day':
    case 'partly-cloudy-night':
      return '多云'
    case 'cloudy':
      return '阴'
    case 'fog':
      return '雾'
    case 'rain':
      return '雨'
    case 'snow':
      return '雪'
    case 'thunder':
      return '雷阵雨'
  }
}

/** 将摄氏温度格式化为紧凑整数读数（如 `23°`、`-5°`，避免 `-0°`）。 */
export function formatTemperature(tempC: number | null | undefined): string {
  if (typeof tempC !== 'number' || !Number.isFinite(tempC)) return '--°'
  const rounded = Math.round(tempC)
  return `${Object.is(rounded, -0) ? 0 : rounded}°`
}
