import { RbCounter } from '@/components/rb'
import type { WeatherSnapshot } from '@/lib/desktop/desktop'
import { classifyWeatherCode, formatTemperature, weatherConditionLabel, type WeatherKind } from '../weatherFormat'

export interface WeatherBadgeProps {
  snapshot: WeatherSnapshot
}

function WeatherGlyph({ kind }: { kind: WeatherKind }) {
  switch (kind) {
    case 'clear-day':
      return (
        <svg className="capsule-weather-icon" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <circle cx="12" cy="12" r="4.2" fill="currentColor" fillOpacity="0.18" />
          <path d="M12 2.8v2.1M12 19.1v2.1M4.9 4.9l1.5 1.5M17.6 17.6l1.5 1.5M2.8 12h2.1M19.1 12h2.1M4.9 19.1l1.5-1.5M17.6 6.4l1.5-1.5" />
        </svg>
      )
    case 'clear-night':
      return (
        <svg className="capsule-weather-icon" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M19.2 14.8A7.6 7.6 0 1 1 9.2 4.8a6.2 6.2 0 0 0 10 10Z" fill="currentColor" fillOpacity="0.14" />
        </svg>
      )
    case 'partly-cloudy-day':
      return (
        <svg className="capsule-weather-icon" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.85" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M11 4.2V2.6M5.7 6.4 4.6 5.3M16.3 6.4l1.1-1.1" />
          <path d="M7.6 12.1a3.6 3.6 0 0 1 6.7-1.6" />
          <path d="M7 18.6h9.6a3.4 3.4 0 0 0 .3-6.8 4.8 4.8 0 0 0-9.1-1.3A3.8 3.8 0 0 0 7 18.6Z" fill="currentColor" fillOpacity="0.14" />
        </svg>
      )
    case 'partly-cloudy-night':
      return (
        <svg className="capsule-weather-icon" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.85" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M18.6 9.8a3.2 3.2 0 0 1-3.8-4.5 3.8 3.8 0 1 0 3.8 4.5Z" />
          <path d="M6.8 18.6h9.4a3.2 3.2 0 0 0 .3-6.4 4.6 4.6 0 0 0-8.7-1.1A3.6 3.6 0 0 0 6.8 18.6Z" fill="currentColor" fillOpacity="0.14" />
        </svg>
      )
    case 'fog':
      return (
        <svg className="capsule-weather-icon" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.85" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M6.5 14h10.8a3.2 3.2 0 0 0 .4-6.4A4.7 4.7 0 0 0 9 6.6a3.6 3.6 0 0 0-2.5 6.4" fill="currentColor" fillOpacity="0.12" />
          <path d="M4.5 17.5h15M6.5 20.5h11" />
        </svg>
      )
    case 'rain':
      return (
        <svg className="capsule-weather-icon" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.85" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M6.5 14.5h10.7a3.3 3.3 0 0 0 .4-6.6 4.8 4.8 0 0 0-9-1.2 3.7 3.7 0 0 0-2.1 7.8Z" fill="currentColor" fillOpacity="0.14" />
          <path d="m9.2 17.5-.9 2.6M13.2 17.5l-.9 2.6M16.8 17.5l-.9 2.6" />
        </svg>
      )
    case 'snow':
      return (
        <svg className="capsule-weather-icon" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.85" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M6.5 14.2h10.7a3.3 3.3 0 0 0 .4-6.6 4.8 4.8 0 0 0-9-1.2 3.7 3.7 0 0 0-2.1 7.8Z" fill="currentColor" fillOpacity="0.14" />
          <circle cx="9" cy="18.2" r="1" fill="currentColor" stroke="none" />
          <circle cx="12.8" cy="19.6" r="1" fill="currentColor" stroke="none" />
          <circle cx="16.2" cy="18" r="1" fill="currentColor" stroke="none" />
        </svg>
      )
    case 'thunder':
      return (
        <svg className="capsule-weather-icon" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.85" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M6.4 14.2h11a3.2 3.2 0 0 0 .4-6.4 4.7 4.7 0 0 0-8.9-1.2 3.6 3.6 0 0 0-2.5 7.6Z" fill="currentColor" fillOpacity="0.14" />
          <path d="m12.8 14.2-2.2 4h3l-1.8 3.6" />
        </svg>
      )
    case 'cloudy':
    default:
      return (
        <svg className="capsule-weather-icon" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.85" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M6.6 17.6h10.6a3.5 3.5 0 0 0 .3-7 4.9 4.9 0 0 0-9.3-1.3 3.9 3.9 0 0 0-1.6 8.3Z" fill="currentColor" fillOpacity="0.15" />
        </svg>
      )
  }
}

/** 收起态时钟前紧凑天气徽标：13px 精致矢量图标 + 等宽温度读数。 */
export default function WeatherBadge({ snapshot }: WeatherBadgeProps) {
  const kind = classifyWeatherCode(snapshot.weatherCode, snapshot.isDay)
  const label = weatherConditionLabel(snapshot.weatherCode, snapshot.isDay)
  const tempText = formatTemperature(snapshot.temperatureC)
  const titleParts = [snapshot.cityName, label, tempText].filter(Boolean)
  if (snapshot.stale) titleParts.push('缓存')
  const title = titleParts.join(' · ')

  return (
    <span className={`capsule-weather kind-${kind}${snapshot.stale ? ' is-stale' : ''}`} title={title} aria-label={title}>
      <WeatherGlyph kind={kind} />
      <span className="capsule-weather-temp tnum">
        {snapshot.temperatureC !== null && Number.isFinite(snapshot.temperatureC) ? (
          <RbCounter value={Math.round(snapshot.temperatureC)} decimals={0} suffix="°" compact throttleMs={180} />
        ) : (
          tempText
        )}
      </span>
    </span>
  )
}
