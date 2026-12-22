//! 今日天气服务：通过 Open-Meteo 获取实时温度与天气代码，支持城市搜索、自动粗定位与本地缓存。
//!
//! - 前端 CSP 限制禁止直连外网，因此所有天气与地理编码请求统一在 Rust 侧执行；
//! - 冷启动立即返回上次缓存快照，后台每 30 分钟低频刷新（偏好变更时立即唤醒刷新）；
//! - `qa_mode` 下跳过一切外网请求，返回稳定可控快照（晴 23° 上海）。

use crate::{storage::Store, AppState};
use serde::{Deserialize, Serialize};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Manager, State};
use tokio::sync::Notify;

pub const WEATHER_EVENT: &str = "island-weather";
const CACHE_FILE: &str = "weather-cache.json";
const REFRESH_INTERVAL: Duration = Duration::from_secs(30 * 60);
const STALE_AFTER_MS: i64 = 90 * 60 * 1000;
const CONNECT_TIMEOUT: Duration = Duration::from_secs(4);
const REQUEST_TIMEOUT: Duration = Duration::from_secs(6);

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct WeatherSnapshot {
    pub available: bool,
    pub temperature_c: Option<f64>,
    pub weather_code: Option<u32>,
    pub is_day: bool,
    pub city_name: String,
    pub updated_at_ms: i64,
    pub stale: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct WeatherCityCandidate {
    pub name: String,
    pub admin1: String,
    pub country: String,
    pub latitude: f64,
    pub longitude: f64,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
struct WeatherCache {
    temperature_c: Option<f64>,
    weather_code: Option<u32>,
    is_day: bool,
    city_name: String,
    latitude: Option<f64>,
    longitude: Option<f64>,
    auto_city_name: String,
    auto_lat: Option<f64>,
    auto_lon: Option<f64>,
    updated_at_ms: i64,
}

pub struct WeatherState {
    qa_mode: bool,
    snapshot: Mutex<WeatherSnapshot>,
    cache: Mutex<WeatherCache>,
    notify: Arc<Notify>,
    client: Option<reqwest::Client>,
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as i64
}

fn valid_coords(lat: f64, lon: f64) -> bool {
    lat.is_finite()
        && lon.is_finite()
        && (-90.0..=90.0).contains(&lat)
        && (-180.0..=180.0).contains(&lon)
}

fn qa_snapshot() -> WeatherSnapshot {
    WeatherSnapshot {
        available: true,
        temperature_c: Some(23.0),
        weather_code: Some(0),
        is_day: true,
        city_name: "上海".into(),
        updated_at_ms: now_ms(),
        stale: false,
    }
}

fn snapshot_from_cache(cache: &WeatherCache, current_ms: i64) -> WeatherSnapshot {
    match cache.temperature_c.filter(|t| t.is_finite()) {
        Some(temp) => WeatherSnapshot {
            available: true,
            temperature_c: Some(temp),
            weather_code: cache.weather_code,
            is_day: cache.is_day,
            city_name: cache.city_name.clone(),
            updated_at_ms: cache.updated_at_ms,
            stale: cache.updated_at_ms <= 0
                || current_ms.saturating_sub(cache.updated_at_ms) > STALE_AFTER_MS,
        },
        None => WeatherSnapshot {
            is_day: true,
            ..Default::default()
        },
    }
}

fn build_http_client() -> Option<reqwest::Client> {
    reqwest::Client::builder()
        .connect_timeout(CONNECT_TIMEOUT)
        .timeout(REQUEST_TIMEOUT)
        .user_agent("DesktopHub-Lite/0.1")
        .build()
        .ok()
}

impl WeatherState {
    pub fn load(store: &Store, qa_mode: bool) -> Self {
        if qa_mode {
            return Self {
                qa_mode: true,
                snapshot: Mutex::new(qa_snapshot()),
                cache: Mutex::new(WeatherCache::default()),
                notify: Arc::new(Notify::new()),
                client: None,
            };
        }
        let cache = store.read::<WeatherCache>(CACHE_FILE).unwrap_or_default();
        let snapshot = snapshot_from_cache(&cache, now_ms());
        Self {
            qa_mode: false,
            snapshot: Mutex::new(snapshot),
            cache: Mutex::new(cache),
            notify: Arc::new(Notify::new()),
            client: build_http_client(),
        }
    }

    pub fn snapshot(&self) -> WeatherSnapshot {
        self.snapshot.lock().unwrap_or_else(|e| e.into_inner()).clone()
    }

    fn cache_snapshot(&self) -> WeatherCache {
        self.cache.lock().unwrap_or_else(|e| e.into_inner()).clone()
    }

    fn store_snapshot(&self, next: WeatherSnapshot) -> bool {
        let mut guard = self.snapshot.lock().unwrap_or_else(|e| e.into_inner());
        if *guard == next {
            return false;
        }
        *guard = next;
        true
    }

    fn mark_stale(&self) -> Option<WeatherSnapshot> {
        let mut guard = self.snapshot.lock().unwrap_or_else(|e| e.into_inner());
        if guard.available && !guard.stale {
            guard.stale = true;
            return Some(guard.clone());
        }
        None
    }

    fn set_cache(&self, next: WeatherCache) {
        *self.cache.lock().unwrap_or_else(|e| e.into_inner()) = next;
    }

    fn wake(&self) {
        self.notify.notify_one();
    }
}

/// 通知天气后台任务偏好已变更，立即唤醒重新拉取。
pub fn notify_preferences_changed(app: &AppHandle) {
    if let Some(state) = app.try_state::<WeatherState>() {
        state.wake();
    }
}

fn parse_open_meteo_current(body: &serde_json::Value) -> Option<(f64, Option<u32>, bool)> {
    let current = body.get("current")?;
    let temp = current.get("temperature_2m")?.as_f64()?;
    if !temp.is_finite() {
        return None;
    }
    let code = current
        .get("weather_code")
        .and_then(|v| v.as_u64())
        .map(|v| v as u32);
    let is_day = current
        .get("is_day")
        .and_then(|v| v.as_i64())
        .map(|v| v != 0)
        .unwrap_or(true);
    Some((temp, code, is_day))
}

fn parse_geocoding_candidates(body: &serde_json::Value) -> Vec<WeatherCityCandidate> {
    let Some(items) = body.get("results").and_then(|v| v.as_array()) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for item in items {
        let Some(name) = item.get("name").and_then(|v| v.as_str()).map(str::trim).filter(|s| !s.is_empty()) else {
            continue;
        };
        let (Some(lat), Some(lon)) = (
            item.get("latitude").and_then(|v| v.as_f64()),
            item.get("longitude").and_then(|v| v.as_f64()),
        ) else {
            continue;
        };
        if !valid_coords(lat, lon) {
            continue;
        }
        let admin1 = item.get("admin1").and_then(|v| v.as_str()).unwrap_or("").trim().to_string();
        let country = item.get("country").and_then(|v| v.as_str()).unwrap_or("").trim().to_string();
        out.push(WeatherCityCandidate {
            name: name.to_string(),
            admin1,
            country,
            latitude: lat,
            longitude: lon,
        });
    }
    out
}

fn parse_ipwho_location(body: &serde_json::Value) -> Option<(f64, f64, String)> {
    if body.get("success").and_then(|v| v.as_bool()) == Some(false) {
        return None;
    }
    let lat = body.get("latitude")?.as_f64()?;
    let lon = body.get("longitude")?.as_f64()?;
    if !valid_coords(lat, lon) {
        return None;
    }
    let city = body
        .get("city")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("当前位置")
        .to_string();
    Some((lat, lon, city))
}

fn parse_ipapi_location(body: &serde_json::Value) -> Option<(f64, f64, String)> {
    if body.get("error").and_then(|v| v.as_bool()) == Some(true) {
        return None;
    }
    let lat = body.get("latitude")?.as_f64()?;
    let lon = body.get("longitude")?.as_f64()?;
    if !valid_coords(lat, lon) {
        return None;
    }
    let city = body
        .get("city")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("当前位置")
        .to_string();
    Some((lat, lon, city))
}

async fn query_geocoding(
    client: &reqwest::Client,
    query: &str,
    count: usize,
) -> Result<Vec<WeatherCityCandidate>, String> {
    let trimmed = query.trim();
    if trimmed.is_empty() {
        return Ok(Vec::new());
    }
    let url = reqwest::Url::parse_with_params(
        "https://geocoding-api.open-meteo.com/v1/search",
        &[
            ("name", trimmed),
            ("count", &count.to_string()),
            ("language", "zh"),
        ],
    )
    .map_err(|_| "城市搜索地址构造失败".to_string())?;
    let resp = client
        .get(url)
        .send()
        .await
        .map_err(|_| "无法连接城市搜索服务".to_string())?;
    if !resp.status().is_success() {
        return Err(format!("城市搜索服务返回异常状态：{}", resp.status().as_u16()));
    }
    let body: serde_json::Value = resp
        .json()
        .await
        .map_err(|_| "城市搜索结果解析失败".to_string())?;
    Ok(parse_geocoding_candidates(&body))
}

async fn locate_by_ip(client: &reqwest::Client) -> Option<(f64, f64, String)> {
    if let Ok(resp) = client.get("https://ipwho.is/").send().await {
        if resp.status().is_success() {
            if let Ok(body) = resp.json::<serde_json::Value>().await {
                if let Some(loc) = parse_ipwho_location(&body) {
                    return Some(loc);
                }
            }
        }
    }
    if let Ok(resp) = client.get("https://ipapi.co/json/").send().await {
        if resp.status().is_success() {
            if let Ok(body) = resp.json::<serde_json::Value>().await {
                if let Some(loc) = parse_ipapi_location(&body) {
                    return Some(loc);
                }
            }
        }
    }
    None
}

async fn fetch_open_meteo_current(
    client: &reqwest::Client,
    lat: f64,
    lon: f64,
) -> Result<(f64, Option<u32>, bool), String> {
    let url = reqwest::Url::parse_with_params(
        "https://api.open-meteo.com/v1/forecast",
        &[
            ("latitude", format!("{lat:.4}")),
            ("longitude", format!("{lon:.4}")),
            ("current", "temperature_2m,weather_code,is_day".to_string()),
            ("timezone", "auto".to_string()),
        ],
    )
    .map_err(|_| "天气请求地址构造失败".to_string())?;
    let resp = client
        .get(url)
        .send()
        .await
        .map_err(|e| format!("天气请求失败：{e}"))?;
    if !resp.status().is_success() {
        return Err(format!("天气服务返回状态码：{}", resp.status().as_u16()));
    }
    let body: serde_json::Value = resp
        .json()
        .await
        .map_err(|e| format!("天气响应解析失败：{e}"))?;
    parse_open_meteo_current(&body).ok_or_else(|| "天气响应缺少实时温度字段".to_string())
}

async fn refresh_once(app: &AppHandle) -> WeatherSnapshot {
    let Some(weather_state) = app.try_state::<WeatherState>() else {
        return WeatherSnapshot::default();
    };
    if weather_state.qa_mode {
        return weather_state.snapshot();
    }
    let Some(app_state) = app.try_state::<AppState>() else {
        return weather_state.snapshot();
    };
    let appearance = app_state.ui.snapshot().island_appearance;
    if !appearance.show_weather {
        return weather_state.snapshot();
    }
    let Some(client) = weather_state.client.clone() else {
        return weather_state.snapshot();
    };

    let mut cache = weather_state.cache_snapshot();
    let city_pref = appearance.weather_city.trim().to_string();

    // 1. 优先使用用户手选成对坐标；2. 否则按手填城市名搜索；3. 再回退自动定位缓存或 IP 粗定位。
    let resolved = match (appearance.weather_lat, appearance.weather_lon) {
        (Some(lat), Some(lon)) if valid_coords(lat, lon) => {
            let label = if !city_pref.is_empty() {
                city_pref.clone()
            } else {
                cache.city_name.clone()
            };
            Some((lat, lon, label))
        }
        _ if !city_pref.is_empty() => match query_geocoding(&client, &city_pref, 1).await {
            Ok(mut hits) if !hits.is_empty() => {
                let first = hits.remove(0);
                Some((first.latitude, first.longitude, first.name))
            }
            Ok(_) => {
                crate::log_warn!("未找到天气城市：{city_pref}");
                None
            }
            Err(err) => {
                crate::log_warn!("解析天气城市失败：{err}");
                None
            }
        },
        _ => match (cache.auto_lat, cache.auto_lon) {
            (Some(lat), Some(lon)) if valid_coords(lat, lon) => {
                let label = if !cache.auto_city_name.trim().is_empty() {
                    cache.auto_city_name.clone()
                } else {
                    "当前位置".into()
                };
                Some((lat, lon, label))
            }
            _ => {
                let located = locate_by_ip(&client).await;
                if let Some((lat, lon, ref city)) = located {
                    cache.auto_lat = Some(lat);
                    cache.auto_lon = Some(lon);
                    cache.auto_city_name = city.clone();
                }
                located
            }
        },
    };

    let Some((lat, lon, city_name)) = resolved else {
        if let Some(stale) = weather_state.mark_stale() {
            crate::windows::emit_to_existing(app, &[crate::windows::BAR], WEATHER_EVENT, &stale);
        }
        return weather_state.snapshot();
    };

    match fetch_open_meteo_current(&client, lat, lon).await {
        Ok((temp, code, is_day)) => {
            let ts = now_ms();
            cache.temperature_c = Some(temp);
            cache.weather_code = code;
            cache.is_day = is_day;
            cache.city_name = city_name.clone();
            cache.latitude = Some(lat);
            cache.longitude = Some(lon);
            cache.updated_at_ms = ts;
            weather_state.set_cache(cache.clone());
            if let Err(err) = app_state.store.write(CACHE_FILE, &cache) {
                crate::log_warn!("写入天气缓存失败：{err}");
            }
            let next = WeatherSnapshot {
                available: true,
                temperature_c: Some(temp),
                weather_code: code,
                is_day,
                city_name,
                updated_at_ms: ts,
                stale: false,
            };
            if weather_state.store_snapshot(next.clone()) {
                crate::windows::emit_to_existing(app, &[crate::windows::BAR], WEATHER_EVENT, &next);
            }
            next
        }
        Err(err) => {
            crate::log_warn!("{err}");
            if let Some(stale) = weather_state.mark_stale() {
                crate::windows::emit_to_existing(app, &[crate::windows::BAR], WEATHER_EVENT, &stale);
            }
            weather_state.snapshot()
        }
    }
}

/// 启动天气后台低频刷新任务（QA 模式下跳过外网请求）。
pub fn start(app: AppHandle) {
    let Some(state) = app.try_state::<WeatherState>() else {
        return;
    };
    if state.qa_mode {
        return;
    }
    let notify = state.notify.clone();
    tauri::async_runtime::spawn(async move {
        // 延迟首刷避免与冷启动首帧资源争抢。
        tokio::select! {
            _ = tokio::time::sleep(Duration::from_millis(1500)) => {}
            _ = notify.notified() => {}
        }
        loop {
            let running = app
                .try_state::<AppState>()
                .map(|s| s.running.load(std::sync::atomic::Ordering::Relaxed))
                .unwrap_or(false);
            if !running {
                break;
            }
            let _ = refresh_once(&app).await;
            tokio::select! {
                _ = tokio::time::sleep(REFRESH_INTERVAL) => {}
                _ = notify.notified() => {}
            }
        }
    });
}

#[tauri::command]
pub fn get_weather_snapshot(state: State<'_, WeatherState>) -> WeatherSnapshot {
    state.snapshot()
}

#[tauri::command]
pub async fn refresh_weather(app: AppHandle) -> WeatherSnapshot {
    refresh_once(&app).await
}

#[tauri::command]
pub async fn search_weather_cities(
    state: State<'_, WeatherState>,
    query: String,
) -> Result<Vec<WeatherCityCandidate>, String> {
    let trimmed = query.trim();
    if trimmed.is_empty() {
        return Ok(Vec::new());
    }
    if state.qa_mode {
        let presets = [
            WeatherCityCandidate {
                name: "上海".into(),
                admin1: "上海市".into(),
                country: "中国".into(),
                latitude: 31.2304,
                longitude: 121.4737,
            },
            WeatherCityCandidate {
                name: "北京".into(),
                admin1: "北京市".into(),
                country: "中国".into(),
                latitude: 39.9042,
                longitude: 116.4074,
            },
        ];
        return Ok(presets
            .into_iter()
            .filter(|c| c.name.contains(trimmed) || c.admin1.contains(trimmed))
            .collect());
    }
    let client = state
        .client
        .clone()
        .ok_or_else(|| "天气网络客户端不可用".to_string())?;
    query_geocoding(&client, trimmed, 6).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_open_meteo_current_payload() {
        let ok = serde_json::json!({
            "current": { "temperature_2m": 22.6, "weather_code": 61, "is_day": 0 }
        });
        assert_eq!(parse_open_meteo_current(&ok), Some((22.6, Some(61), false)));

        let default_day = serde_json::json!({
            "current": { "temperature_2m": -3.2 }
        });
        assert_eq!(parse_open_meteo_current(&default_day), Some((-3.2, None, true)));

        let missing = serde_json::json!({ "current": {} });
        assert_eq!(parse_open_meteo_current(&missing), None);
    }

    #[test]
    fn parses_geocoding_and_filters_invalid_coords() {
        let body = serde_json::json!({
            "results": [
                { "name": "上海", "admin1": "上海市", "country": "中国", "latitude": 31.23, "longitude": 121.47 },
                { "name": "异常城市", "latitude": 999.0, "longitude": 12.0 },
                { "name": "   ", "latitude": 30.0, "longitude": 120.0 }
            ]
        });
        let list = parse_geocoding_candidates(&body);
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].name, "上海");
        assert_eq!(list[0].admin1, "上海市");
        assert_eq!(list[0].country, "中国");
    }

    #[test]
    fn parses_ip_location_providers_and_rejects_failures() {
        let ipwho_ok = serde_json::json!({
            "success": true,
            "city": "Hangzhou",
            "latitude": 30.2741,
            "longitude": 120.1551
        });
        assert_eq!(
            parse_ipwho_location(&ipwho_ok),
            Some((30.2741, 120.1551, "Hangzhou".into()))
        );
        let ipwho_fail = serde_json::json!({ "success": false });
        assert_eq!(parse_ipwho_location(&ipwho_fail), None);

        let ipapi_ok = serde_json::json!({
            "city": "Shenzhen",
            "latitude": 22.5431,
            "longitude": 114.0579
        });
        assert_eq!(
            parse_ipapi_location(&ipapi_ok),
            Some((22.5431, 114.0579, "Shenzhen".into()))
        );
        let ipapi_err = serde_json::json!({ "error": true });
        assert_eq!(parse_ipapi_location(&ipapi_err), None);
    }

    #[test]
    fn validates_coords_and_qa_snapshot_is_stable() {
        assert!(valid_coords(31.23, 121.47));
        assert!(!valid_coords(f64::NAN, 121.47));
        assert!(!valid_coords(-91.0, 0.0));
        assert!(!valid_coords(0.0, 181.0));

        let snap = qa_snapshot();
        assert!(snap.available);
        assert_eq!(snap.temperature_c, Some(23.0));
        assert_eq!(snap.weather_code, Some(0));
        assert!(snap.is_day);
        assert_eq!(snap.city_name, "上海");
        assert!(!snap.stale);
    }

    #[test]
    fn cache_snapshot_marks_old_data_as_stale() {
        let now = 10_000_000;
        let fresh = WeatherCache {
            temperature_c: Some(19.0),
            weather_code: Some(2),
            is_day: true,
            city_name: "南京".into(),
            updated_at_ms: now - 5 * 60 * 1000,
            ..Default::default()
        };
        let s1 = snapshot_from_cache(&fresh, now);
        assert!(s1.available && !s1.stale);
        assert_eq!(s1.city_name, "南京");

        let old = WeatherCache {
            updated_at_ms: now - STALE_AFTER_MS - 1,
            ..fresh
        };
        let s2 = snapshot_from_cache(&old, now);
        assert!(s2.available && s2.stale);
    }
}
