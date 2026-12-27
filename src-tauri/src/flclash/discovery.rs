use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};

use super::*;

fn unquote_yaml_scalar(raw: &str) -> String {
    let t = raw.trim();
    if t.len() >= 2
        && ((t.starts_with('"') && t.ends_with('"')) || (t.starts_with('\'') && t.ends_with('\'')))
    {
        return t[1..t.len() - 1].to_string();
    }
    t.to_string()
}

/// 从 `shared_preferences.json` 与 `config.yaml` 文本解析本机代理入口与认证信息（纯函数）。
pub fn parse_flclash_local_proxy(
    shared_prefs_json: Option<&str>,
    config_yaml: Option<&str>,
) -> Option<LocalProxyEndpoint> {
    let mut mixed_port: Option<u16> = None;
    let mut fallback_port: Option<u16> = None;
    let mut auth_basic: Option<String> = None;
    let mut tun_enabled: Option<bool> = None;

    if let Some(yaml) = config_yaml {
        let mut in_auth_block = false;
        let mut in_tun_block = false;
        for line in yaml.lines() {
            let trimmed_end = line.trim_end();
            if trimmed_end.trim().is_empty() || trimmed_end.trim_start().starts_with('#') {
                continue;
            }
            let indent = trimmed_end.len() - trimmed_end.trim_start().len();
            let content = trimmed_end.trim();
            if indent == 0 {
                in_auth_block = false;
                in_tun_block = false;
                if let Some(rest) = content.strip_prefix("mixed-port:") {
                    if let Ok(p) = unquote_yaml_scalar(rest).parse::<u16>() {
                        if p > 0 {
                            mixed_port = Some(p);
                        }
                    }
                } else if let Some(rest) = content.strip_prefix("port:") {
                    if let Ok(p) = unquote_yaml_scalar(rest).parse::<u16>() {
                        if p > 0 {
                            fallback_port = Some(p);
                        }
                    }
                } else if let Some(rest) = content.strip_prefix("authentication:") {
                    let r = rest.trim();
                    if r.is_empty() {
                        in_auth_block = true;
                    } else if r.starts_with('[') && r.ends_with(']') {
                        let inner = &r[1..r.len() - 1];
                        if let Some(first) = inner.split(',').next() {
                            let val = unquote_yaml_scalar(first);
                            if val.contains(':') {
                                auth_basic = Some(val);
                            }
                        }
                    }
                } else if content.starts_with("tun:") {
                    in_tun_block = true;
                }
            } else if in_auth_block && auth_basic.is_none() {
                if let Some(rest) = content.strip_prefix('-') {
                    let val = unquote_yaml_scalar(rest);
                    if val.contains(':') {
                        auth_basic = Some(val);
                    }
                }
            } else if in_tun_block && tun_enabled.is_none() {
                if let Some(rest) = content.strip_prefix("enable:") {
                    let val = unquote_yaml_scalar(rest).to_ascii_lowercase();
                    if val == "true" {
                        tun_enabled = Some(true);
                    } else if val == "false" {
                        tun_enabled = Some(false);
                    }
                }
            }
        }
    }

    if let Some(sp_text) = shared_prefs_json {
        if let Ok(root) = serde_json::from_str::<serde_json::Value>(sp_text) {
            let raw_cfg = root.get("flutter.config");
            let parsed_cfg: Option<serde_json::Value> = match raw_cfg {
                Some(serde_json::Value::String(s)) => serde_json::from_str(s).ok(),
                Some(other) => Some(other.clone()),
                None => None,
            };
            if let Some(patch) = parsed_cfg.and_then(|v| v.get("patchClashConfig").cloned()) {
                if mixed_port.is_none() {
                    if let Some(p) = patch.get("mixed-port").and_then(|v| v.as_u64()) {
                        if (1..=65535).contains(&p) {
                            mixed_port = Some(p as u16);
                        }
                    }
                }
                if fallback_port.is_none() {
                    if let Some(p) = patch.get("port").and_then(|v| v.as_u64()) {
                        if (1..=65535).contains(&p) {
                            fallback_port = Some(p as u16);
                        }
                    }
                }
                if tun_enabled.is_none() {
                    tun_enabled = patch
                        .get("tun")
                        .and_then(|t| t.get("enable"))
                        .and_then(|v| v.as_bool());
                }
                if auth_basic.is_none() {
                    if let Some(arr) = patch.get("authentication").and_then(|v| v.as_array()) {
                        for item in arr {
                            if let Some(s) = item.as_str() {
                                let clean = s.trim();
                                if clean.contains(':') {
                                    auth_basic = Some(clean.to_string());
                                    break;
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    let port = mixed_port.or(fallback_port)?;
    Some(LocalProxyEndpoint {
        host: "127.0.0.1".to_string(),
        port,
        auth_basic,
        tun_enabled,
    })
}


/// 判断节点名是否为机场信息占位假节点（剩余流量/到期/重置/官网/更新提示等）。
/// 注意：严禁单独用「流量」二字过滤，以免误杀含「流量紧张」字样的真实地区节点。
pub fn is_info_placeholder_node(name: &str) -> bool {
    let trimmed = name.trim();
    if trimmed.is_empty() {
        return true;
    }
    let lower = trimmed.to_ascii_lowercase();
    const KEYWORDS: &[&str] = &[
        "剩余流量",
        "套餐到期",
        "距离下次重置",
        "下次重置",
        "未到期",
        "到期时间",
        "过期时间",
        "流量重置",
        "每月刷新",
        "最新地址",
        "最新网址",
        "官网",
        "网址",
        "续费",
        "更新订阅",
        "更新一次订阅",
        "失联",
        "防失联",
        "客服",
        "公告",
        "通知：",
        "通知:",
    ];
    if KEYWORDS.iter().any(|k| lower.contains(k)) {
        return true;
    }
    if lower.starts_with("到期") || lower.starts_with("重置") || lower.starts_with("剩余") {
        return true;
    }
    if lower.contains("剩余")
        && (lower.contains("gb")
            || lower.contains("tb")
            || lower.contains("mb")
            || lower.contains("天"))
    {
        return true;
    }
    false
}

/// 去除非引号内的行尾 `#` 注释并解包 YAML 单/双引号标量。
fn decode_yaml_scalar(raw: &str) -> String {
    let s = raw.trim();
    if s.is_empty() {
        return String::new();
    }
    let bytes = s.as_bytes();
    if bytes[0] == b'\'' {
        let mut out = String::new();
        let mut i = 1usize;
        while i < bytes.len() {
            if bytes[i] == b'\'' {
                if i + 1 < bytes.len() && bytes[i + 1] == b'\'' {
                    out.push('\'');
                    i += 2;
                    continue;
                }
                break;
            }
            let ch = s[i..].chars().next().unwrap();
            out.push(ch);
            i += ch.len_utf8();
        }
        return out.trim().to_string();
    }
    if bytes[0] == b'"' {
        let mut end = 1usize;
        let mut escaped = false;
        while end < bytes.len() {
            let b = bytes[end];
            if escaped {
                escaped = false;
            } else if b == b'\\' {
                escaped = true;
            } else if b == b'"' {
                end += 1;
                break;
            }
            end += 1;
        }
        if let Ok(decoded) = serde_json::from_str::<String>(&s[..end]) {
            return decoded.trim().to_string();
        }
        let inner = &s[1..end.saturating_sub(1).max(1)];
        return inner.trim().to_string();
    }
    // 无引号标量：遇到空白后的 `#` 作为行尾注释截断
    let mut cut = s.len();
    let mut prev_ws = false;
    for (idx, ch) in s.char_indices() {
        if ch == '#' && prev_ws {
            cut = idx;
            break;
        }
        prev_ws = ch.is_whitespace();
    }
    s[..cut].trim().to_string()
}

/// 计算前导空格数（Tab 视为 2 空格）。
fn leading_indent(line: &str) -> usize {
    let mut count = 0usize;
    for b in line.bytes() {
        match b {
            b' ' => count += 1,
            b'\t' => count += 2,
            _ => break,
        }
    }
    count
}

/// 在流式映射 `{ ... }` 内部按引号/括号嵌套感知定位顶层 `name` 与 `type`。
fn parse_flow_proxy_entry(content: &str) -> Option<ExtractedYamlProxy> {
    let trimmed = content.trim();
    if !trimmed.starts_with('{') || !trimmed.ends_with('}') {
        return None;
    }
    let inner_start = 1usize;
    let inner_end = trimmed.len() - 1;
    let bytes = trimmed.as_bytes();
    let mut i = inner_start;
    let mut depth_brace = 0i32;
    let mut depth_bracket = 0i32;
    let mut in_quote: Option<u8> = None;
    let mut escaped = false;
    let mut pair_start = inner_start;

    let mut name_info: Option<(String, (usize, usize))> = None;
    let mut protocol = String::new();

    let mut inspect_pair = |start: usize, end: usize| {
        let seg = &trimmed[start..end];
        let seg_trim_start = start + (seg.len() - seg.trim_start().len());
        let seg_trimmed = seg.trim();
        if seg_trimmed.is_empty() {
            return;
        }
        // 查找首个不在引号内的 ':'
        let sb = seg_trimmed.as_bytes();
        let mut q: Option<u8> = None;
        let mut esc = false;
        let mut colon_pos: Option<usize> = None;
        let mut k = 0usize;
        while k < sb.len() {
            let b = sb[k];
            if let Some(qc) = q {
                if qc == b'"' {
                    if esc {
                        esc = false;
                    } else if b == b'\\' {
                        esc = true;
                    } else if b == b'"' {
                        q = None;
                    }
                } else if b == b'\'' {
                    if k + 1 < sb.len() && sb[k + 1] == b'\'' {
                        k += 1;
                    } else {
                        q = None;
                    }
                }
            } else if b == b'\'' || b == b'"' {
                q = Some(b);
            } else if b == b':' && (k + 1 == sb.len() || sb[k + 1].is_ascii_whitespace()) {
                colon_pos = Some(k);
                break;
            }
            k += 1;
        }
        let Some(cp) = colon_pos else {
            return;
        };
        let key = decode_yaml_scalar(&seg_trimmed[..cp]);
        let val_rel = cp + 1;
        let raw_after_colon = &seg_trimmed[val_rel..];
        let leading_ws = raw_after_colon.len() - raw_after_colon.trim_start().len();
        let trailing_ws = raw_after_colon.len() - raw_after_colon.trim_end().len();
        let val_start = seg_trim_start + val_rel + leading_ws;
        let val_end = (seg_trim_start + seg_trimmed.len()).saturating_sub(trailing_ws);
        if val_start > val_end {
            return;
        }
        let val_str = &trimmed[val_start..val_end];
        if key == "name" {
            let decoded = decode_yaml_scalar(val_str);
            if !decoded.is_empty() {
                name_info = Some((decoded, (val_start, val_end)));
            }
        } else if key == "type" {
            protocol = decode_yaml_scalar(val_str);
        }
    };

    while i < inner_end {
        let b = bytes[i];
        if let Some(q) = in_quote {
            if q == b'"' {
                if escaped {
                    escaped = false;
                } else if b == b'\\' {
                    escaped = true;
                } else if b == b'"' {
                    in_quote = None;
                }
            } else if b == b'\'' {
                if i + 1 < inner_end && bytes[i + 1] == b'\'' {
                    i += 1;
                } else {
                    in_quote = None;
                }
            }
        } else {
            match b {
                b'\'' | b'"' => in_quote = Some(b),
                b'{' => depth_brace += 1,
                b'}' => depth_brace -= 1,
                b'[' => depth_bracket += 1,
                b']' => depth_bracket -= 1,
                b',' if depth_brace == 0 && depth_bracket == 0 => {
                    inspect_pair(pair_start, i);
                    pair_start = i + 1;
                }
                _ => {}
            }
        }
        i += 1;
    }
    inspect_pair(pair_start, inner_end);

    let (orig_name, name_value_span) = name_info?;
    Some(ExtractedYamlProxy {
        orig_name,
        protocol,
        raw_entry: YamlProxyEntryFormat::Flow {
            content: trimmed.to_string(),
            name_value_span,
        },
    })
}

/// 解析块式 YAML 节点条目（同时兼容 `- name: ...` 与独立 `-` 行后缩进属性两种写法）。
fn parse_block_proxy_entry(first_after_dash: &str, body_lines: &[&str]) -> Option<ExtractedYamlProxy> {
    let mut prop_lines: Vec<(usize, &str)> = Vec::new();

    let first_trim = first_after_dash.trim();
    if !first_trim.is_empty() && !first_trim.starts_with('#') {
        prop_lines.push((0, first_trim));
    }

    let min_body_indent = body_lines
        .iter()
        .filter(|l| {
            let t = l.trim();
            !t.is_empty() && !t.starts_with('#')
        })
        .map(|l| leading_indent(l))
        .min();

    let shift_base = min_body_indent.unwrap_or(0);

    for &line in body_lines {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        let indent = leading_indent(line);
        let rel = indent.saturating_sub(shift_base);
        prop_lines.push((rel, trimmed));
    }

    let mut orig_name = String::new();
    let mut protocol = String::new();
    let mut other_lines: Vec<(usize, String)> = Vec::new();
    let mut skipped_name = false;

    for (rel, trimmed) in prop_lines {
        if rel == 0 && !trimmed.starts_with('-') {
            if let Some((k, v)) = trimmed.split_once(':') {
                let key = decode_yaml_scalar(k);
                if key == "name" && !skipped_name {
                    orig_name = decode_yaml_scalar(v);
                    skipped_name = true;
                    continue;
                }
                if key == "type" && protocol.is_empty() {
                    protocol = decode_yaml_scalar(v);
                }
            }
        }
        other_lines.push((rel, trimmed.to_string()));
    }

    if orig_name.is_empty() {
        return None;
    }
    Some(ExtractedYamlProxy {
        orig_name,
        protocol,
        raw_entry: YamlProxyEntryFormat::Block { other_lines },
    })
}

/// 从 Clash YAML 文本中纯 Rust 抽取 `proxies:` 序列下的全部节点条目。
/// 完整保留所有原始字段与嵌套缩进，绝不丢弃 reality-opts/ws-opts/xhttp-opts/alpn 等参数。
pub fn extract_proxies_from_yaml(yaml_text: &str) -> Vec<ExtractedYamlProxy> {
    let cleaned = yaml_text.strip_prefix('\u{feff}').unwrap_or(yaml_text);
    let lines: Vec<&str> = cleaned.lines().collect();

    let mut start_idx: Option<usize> = None;
    for (idx, line) in lines.iter().enumerate() {
        if leading_indent(line) != 0 {
            continue;
        }
        let t = line.trim();
        if let Some(rest) = t.strip_prefix("proxies:") {
            let r = rest.trim();
            if r.starts_with('[') && r.ends_with(']') {
                // 内联空列表 `proxies: []`
                return Vec::new();
            }
            if r.is_empty() || r.starts_with('#') {
                start_idx = Some(idx + 1);
                break;
            }
        }
    }
    let Some(mut i) = start_idx else {
        return Vec::new();
    };

    // 收集 `proxies:` 区块内全部行，直至下一个 0 缩进非空非注释且非 `-` 的顶级键
    let mut section_end = lines.len();
    for j in i..lines.len() {
        let l = lines[j];
        let t = l.trim();
        if t.is_empty() || t.starts_with('#') {
            continue;
        }
        if leading_indent(l) == 0 && !t.starts_with('-') {
            section_end = j;
            break;
        }
    }

    // 找到列表项 `-` 的基准缩进
    let mut item_indent: Option<usize> = None;
    for j in i..section_end {
        let t = lines[j].trim();
        if t.is_empty() || t.starts_with('#') {
            continue;
        }
        if t == "-" || t.starts_with("- ") || t.starts_with("-\t") {
            item_indent = Some(leading_indent(lines[j]));
            break;
        }
    }
    let Some(dash_indent) = item_indent else {
        return Vec::new();
    };

    let mut out = Vec::new();
    while i < section_end {
        let line = lines[i];
        let t = line.trim();
        if t.is_empty() || t.starts_with('#') {
            i += 1;
            continue;
        }
        let indent = leading_indent(line);
        let is_dash = indent == dash_indent && (t == "-" || t.starts_with("- ") || t.starts_with("-\t"));
        if !is_dash {
            i += 1;
            continue;
        }
        let after_dash = if t == "-" { "" } else { &t[1..] }.trim_start();
        let body_start = i + 1;
        let mut body_end = body_start;
        while body_end < section_end {
            let bl = lines[body_end];
            let bt = bl.trim();
            if bt.is_empty() || bt.starts_with('#') {
                body_end += 1;
                continue;
            }
            let bindent = leading_indent(bl);
            if bindent == dash_indent && (bt == "-" || bt.starts_with("- ") || bt.starts_with("-\t")) {
                break;
            }
            body_end += 1;
        }

        let parsed = if after_dash.starts_with('{') && after_dash.trim_end().ends_with('}') {
            parse_flow_proxy_entry(after_dash)
        } else {
            // 若行尾带注释的流式对象也尝试剥离注释后再解析
            let stripped = after_dash.trim_end();
            if stripped.starts_with('{') && stripped.contains('}') {
                parse_flow_proxy_entry(stripped)
            } else {
                parse_block_proxy_entry(after_dash, &lines[body_start..body_end])
            }
        };

        if let Some(item) = parsed {
            out.push(item);
        }
        i = body_end;
    }

    out
}

/// 抽取某个 profile 的真实节点列表（优先 `profiles/<id>.yaml`，为空时回退 `profiles/providers/<id>/proxies/*`）。
pub fn extract_profile_proxies(data_dir: &Path, profile: &FlClashProfileRecord) -> Vec<ExtractedYamlProxy> {
    let profile_path = data_dir.join("profiles").join(format!("{}.yaml", profile.id));
    let mut found: Vec<ExtractedYamlProxy> = Vec::new();
    if let Ok(text) = std::fs::read_to_string(&profile_path) {
        found = extract_proxies_from_yaml(&text)
            .into_iter()
            .filter(|p| !is_info_placeholder_node(&p.orig_name))
            .collect();
    }
    if !found.is_empty() {
        return found;
    }
    // 回退扫描 provider 缓存目录（忽略 `.subscription-info` 等元数据文件）
    let prov_dir = data_dir
        .join("profiles")
        .join("providers")
        .join(&profile.id)
        .join("proxies");
    if let Ok(entries) = std::fs::read_dir(&prov_dir) {
        let mut files: Vec<PathBuf> = entries
            .filter_map(Result::ok)
            .map(|e| e.path())
            .filter(|p| {
                p.is_file()
                    && !p
                        .file_name()
                        .and_then(|n| n.to_str())
                        .map(|n| n.ends_with(".subscription-info") || n.starts_with('.'))
                        .unwrap_or(true)
            })
            .collect();
        files.sort();
        for fp in files {
            if let Ok(text) = std::fs::read_to_string(&fp) {
                for p in extract_proxies_from_yaml(&text) {
                    if !is_info_placeholder_node(&p.orig_name) {
                        found.push(p);
                    }
                }
            }
        }
    }
    found
}


/// 从 `shared_preferences.json` 文本中解析 FlClash 控制接口、密钥与当前激活配置 ID。
pub fn parse_shared_preferences(
    json_text: &str,
) -> Result<(Option<String>, Option<String>, Option<String>), String> {
    let root: serde_json::Value =
        serde_json::from_str(json_text).map_err(|e| format!("无法解析 shared_preferences.json：{e}"))?;
    let raw_cfg = root
        .get("flutter.config")
        .ok_or_else(|| "shared_preferences.json 中缺少 flutter.config 字段".to_string())?;
    let cfg: serde_json::Value = match raw_cfg {
        serde_json::Value::String(s) => serde_json::from_str(s)
            .map_err(|e| format!("无法解析 flutter.config JSON 字符串：{e}"))?,
        other => other.clone(),
    };

    let current_profile_id = cfg.get("currentProfileId").and_then(|v| match v {
        serde_json::Value::String(s) if !s.trim().is_empty() => Some(s.trim().to_string()),
        serde_json::Value::Number(n) => Some(n.to_string()),
        _ => None,
    });

    let patch = cfg.get("patchClashConfig");
    let controller = patch
        .and_then(|p| p.get("external-controller"))
        .and_then(|v| v.as_str())
        .map(normalize_controller_addr)
        .filter(|s| !s.is_empty());

    let secret = patch
        .and_then(|p| p.get("secret"))
        .and_then(|v| v.as_str())
        .map(|s| s.to_string())
        .filter(|s| !s.is_empty());

    Ok((current_profile_id, controller, secret))
}

fn normalize_controller_addr(raw: &str) -> String {
    let trimmed = raw.trim().trim_end_matches('/');
    if trimmed.is_empty() {
        return String::new();
    }
    let without_scheme = trimmed
        .strip_prefix("http://")
        .or_else(|| trimmed.strip_prefix("https://"))
        .unwrap_or(trimmed);
    if let Some(port) = without_scheme.strip_prefix(':') {
        format!("127.0.0.1:{port}")
    } else if let Some(rest) = without_scheme.strip_prefix("0.0.0.0:") {
        format!("127.0.0.1:{rest}")
    } else {
        without_scheme.to_string()
    }
}

/// 零外部依赖的纯 Rust 只读 SQLite3 解析器：
/// 直接读取 `database.sqlite`（并兼容读取同目录 `-wal` 帧），绝不加锁、绝不写入，
/// 查询 `profiles` 表中全部配置的脱敏元数据（绝不读取订阅 `url` 或私钥字段）。
pub fn read_all_profiles_from_sqlite(db_path: &Path) -> Result<Vec<FlClashProfileRecord>, String> {
    let main_bytes =
        std::fs::read(db_path).map_err(|e| format!("无法只读打开 FlClash 数据库：{e}"))?;
    let wal_path = PathBuf::from(format!("{}-wal", db_path.to_string_lossy()));
    let wal_bytes = std::fs::read(&wal_path).ok();
    parse_all_profiles_from_sqlite_bytes(&main_bytes, wal_bytes.as_deref())
}

/// 兼容旧入口：查询 `profiles` 表中 `id == target_profile_id` 的单条记录。
#[allow(dead_code)]
pub fn read_profile_from_sqlite_readonly(
    db_path: &Path,
    target_profile_id: &str,
) -> Result<Option<FlClashProfileRecord>, String> {
    let all = read_all_profiles_from_sqlite(db_path)?;
    let target_trim = target_profile_id.trim();
    Ok(all.into_iter().find(|p| p.id == target_trim))
}

#[derive(Clone, Debug)]
enum SqliteValue {
    Null,
    Int(i64),
    Text(String),
    Other,
}

impl SqliteValue {
    fn as_string(&self) -> Option<String> {
        match self {
            SqliteValue::Text(s) => Some(s.clone()),
            SqliteValue::Int(n) => Some(n.to_string()),
            _ => None,
        }
    }

    fn as_i64(&self) -> Option<i64> {
        match self {
            SqliteValue::Int(n) => Some(*n),
            SqliteValue::Text(s) => s.parse::<i64>().ok(),
            _ => None,
        }
    }
}

struct ReadonlySqlite<'a> {
    db: &'a [u8],
    page_size: usize,
    wal_pages: HashMap<u32, &'a [u8]>,
}

impl<'a> ReadonlySqlite<'a> {
    fn open(db: &'a [u8], wal: Option<&'a [u8]>) -> Result<Self, String> {
        if db.len() < 100 || &db[0..16] != b"SQLite format 3\0" {
            return Err("不是有效的 SQLite3 数据库文件".into());
        }
        let raw_ps = u16::from_be_bytes([db[16], db[17]]) as usize;
        let page_size = if raw_ps == 1 { 65536 } else { raw_ps };
        if page_size < 512 || !page_size.is_power_of_two() {
            return Err("SQLite3 页大小无效".into());
        }

        let mut wal_pages = HashMap::new();
        if let Some(wal_data) = wal {
            if wal_data.len() >= 32 {
                let magic = u32::from_be_bytes([wal_data[0], wal_data[1], wal_data[2], wal_data[3]]);
                if magic == 0x377f_0682 || magic == 0x377f_0683 {
                    let wal_ps = u32::from_be_bytes([wal_data[8], wal_data[9], wal_data[10], wal_data[11]]) as usize;
                    if wal_ps == page_size {
                        let salt1 = &wal_data[16..20];
                        let salt2 = &wal_data[20..24];
                        let frame_len = 24 + page_size;
                        let mut offset = 32usize;
                        let mut pending: Vec<(u32, &'a [u8])> = Vec::new();
                        while offset + frame_len <= wal_data.len() {
                            let hdr = &wal_data[offset..offset + 24];
                            if &hdr[8..12] != salt1 || &hdr[12..16] != salt2 {
                                break;
                            }
                            let pgno = u32::from_be_bytes([hdr[0], hdr[1], hdr[2], hdr[3]]);
                            let db_size_after_commit = u32::from_be_bytes([hdr[4], hdr[5], hdr[6], hdr[7]]);
                            let page_slice = &wal_data[offset + 24..offset + frame_len];
                            pending.push((pgno, page_slice));
                            if db_size_after_commit > 0 {
                                for (p, s) in pending.drain(..) {
                                    wal_pages.insert(p, s);
                                }
                            }
                            offset += frame_len;
                        }
                    }
                }
            }
        }

        Ok(Self {
            db,
            page_size,
            wal_pages,
        })
    }

    fn page(&self, pgno: u32) -> Result<&'a [u8], String> {
        if pgno == 0 {
            return Err("SQLite 页号不能为 0".into());
        }
        if let Some(wal_page) = self.wal_pages.get(&pgno) {
            return Ok(*wal_page);
        }
        let start = (pgno as usize - 1) * self.page_size;
        let end = start + self.page_size;
        if end > self.db.len() {
            return Err(format!("SQLite 页 {pgno} 超出文件范围"));
        }
        Ok(&self.db[start..end])
    }

    /// 递归遍历表 B-tree，返回每行的 `(rowid, columns)`。
    fn scan_table(&self, root_pgno: u32) -> Result<Vec<(i64, Vec<SqliteValue>)>, String> {
        let mut rows = Vec::new();
        let mut visited = HashSet::new();
        self.scan_table_page(root_pgno, &mut rows, &mut visited)?;
        Ok(rows)
    }

    fn scan_table_page(
        &self,
        pgno: u32,
        out: &mut Vec<(i64, Vec<SqliteValue>)>,
        visited: &mut HashSet<u32>,
    ) -> Result<(), String> {
        if !visited.insert(pgno) {
            return Err("SQLite B-tree 出现循环页引用".into());
        }
        let page = self.page(pgno)?;
        let header_off = if pgno == 1 { 100 } else { 0 };
        if page.len() < header_off + 8 {
            return Err("SQLite 页头截断".into());
        }
        let page_type = page[header_off];
        let cell_count = u16::from_be_bytes([page[header_off + 3], page[header_off + 4]]) as usize;

        match page_type {
            0x05 => {
                // Table B-Tree Interior Page
                if page.len() < header_off + 12 {
                    return Err("SQLite 内部页头截断".into());
                }
                let right_child = u32::from_be_bytes([
                    page[header_off + 8],
                    page[header_off + 9],
                    page[header_off + 10],
                    page[header_off + 11],
                ]);
                let ptr_start = header_off + 12;
                for idx in 0..cell_count {
                    let p_off = ptr_start + idx * 2;
                    if p_off + 2 > page.len() {
                        break;
                    }
                    let cell_off = u16::from_be_bytes([page[p_off], page[p_off + 1]]) as usize;
                    if cell_off + 4 > page.len() {
                        continue;
                    }
                    let left_child = u32::from_be_bytes([
                        page[cell_off],
                        page[cell_off + 1],
                        page[cell_off + 2],
                        page[cell_off + 3],
                    ]);
                    self.scan_table_page(left_child, out, visited)?;
                }
                self.scan_table_page(right_child, out, visited)?;
            }
            0x0d => {
                // Table B-Tree Leaf Page
                let ptr_start = header_off + 8;
                let usable = self.page_size;
                let max_local = usable.saturating_sub(35);
                let min_local = ((usable.saturating_sub(12)) * 32 / 255).saturating_sub(23);

                for idx in 0..cell_count {
                    let p_off = ptr_start + idx * 2;
                    if p_off + 2 > page.len() {
                        break;
                    }
                    let cell_off = u16::from_be_bytes([page[p_off], page[p_off + 1]]) as usize;
                    if cell_off >= page.len() {
                        continue;
                    }
                    let (payload_len_u64, n1) = read_sqlite_varint(&page[cell_off..])?;
                    let (rowid_u64, n2) = read_sqlite_varint(&page[cell_off + n1..])?;
                    let payload_start = cell_off + n1 + n2;
                    let payload_len = payload_len_u64 as usize;

                    let payload = if payload_len <= max_local {
                        if payload_start + payload_len > page.len() {
                            return Err("SQLite 叶节点载荷越界".into());
                        }
                        page[payload_start..payload_start + payload_len].to_vec()
                    } else {
                        let k = min_local + ((payload_len - min_local) % usable.saturating_sub(4));
                        let local_len = if k <= max_local { k } else { min_local };
                        if payload_start + local_len + 4 > page.len() {
                            return Err("SQLite 溢出载荷头越界".into());
                        }
                        let mut buf = Vec::with_capacity(payload_len);
                        buf.extend_from_slice(&page[payload_start..payload_start + local_len]);
                        let mut next_overflow = u32::from_be_bytes([
                            page[payload_start + local_len],
                            page[payload_start + local_len + 1],
                            page[payload_start + local_len + 2],
                            page[payload_start + local_len + 3],
                        ]);
                        let mut guard = 0usize;
                        while buf.len() < payload_len && next_overflow != 0 && guard < 1024 {
                            guard += 1;
                            let ov_page = self.page(next_overflow)?;
                            next_overflow = u32::from_be_bytes([
                                ov_page[0],
                                ov_page[1],
                                ov_page[2],
                                ov_page[3],
                            ]);
                            let remain = payload_len - buf.len();
                            let take = remain.min(usable.saturating_sub(4));
                            buf.extend_from_slice(&ov_page[4..4 + take]);
                        }
                        buf
                    };

                    let cols = parse_sqlite_record(&payload)?;
                    out.push((rowid_u64 as i64, cols));
                }
            }
            _ => {
                return Err(format!("不支持的 SQLite 表页类型：0x{page_type:02x}"));
            }
        }
        Ok(())
    }
}

fn read_sqlite_varint(data: &[u8]) -> Result<(u64, usize), String> {
    let mut val: u64 = 0;
    for i in 0..9 {
        let Some(&b) = data.get(i) else {
            return Err("SQLite varint 截断".into());
        };
        if i == 8 {
            val = (val << 8) | u64::from(b);
            return Ok((val, 9));
        }
        val = (val << 7) | u64::from(b & 0x7f);
        if (b & 0x80) == 0 {
            return Ok((val, i + 1));
        }
    }
    Err("SQLite varint 解析失败".into())
}

fn read_be_signed(bytes: &[u8]) -> i64 {
    let mut val: i64 = if bytes[0] & 0x80 != 0 { -1 } else { 0 };
    for &b in bytes {
        val = (val << 8) | i64::from(b);
    }
    val
}

fn parse_sqlite_record(payload: &[u8]) -> Result<Vec<SqliteValue>, String> {
    let (hdr_len_u64, first_n) = read_sqlite_varint(payload)?;
    let hdr_len = hdr_len_u64 as usize;
    if hdr_len > payload.len() || hdr_len < first_n {
        return Err("SQLite 记录头长度无效".into());
    }

    let mut serial_types = Vec::new();
    let mut pos = first_n;
    while pos < hdr_len {
        let (st, n) = read_sqlite_varint(&payload[pos..hdr_len])?;
        serial_types.push(st);
        pos += n;
    }

    let mut val_pos = hdr_len;
    let mut values = Vec::with_capacity(serial_types.len());
    for st in serial_types {
        let val = match st {
            0 => SqliteValue::Null,
            1 => {
                let s = payload.get(val_pos..val_pos + 1).ok_or("记录数据截断")?;
                val_pos += 1;
                SqliteValue::Int(read_be_signed(s))
            }
            2 => {
                let s = payload.get(val_pos..val_pos + 2).ok_or("记录数据截断")?;
                val_pos += 2;
                SqliteValue::Int(read_be_signed(s))
            }
            3 => {
                let s = payload.get(val_pos..val_pos + 3).ok_or("记录数据截断")?;
                val_pos += 3;
                SqliteValue::Int(read_be_signed(s))
            }
            4 => {
                let s = payload.get(val_pos..val_pos + 4).ok_or("记录数据截断")?;
                val_pos += 4;
                SqliteValue::Int(read_be_signed(s))
            }
            5 => {
                let s = payload.get(val_pos..val_pos + 6).ok_or("记录数据截断")?;
                val_pos += 6;
                SqliteValue::Int(read_be_signed(s))
            }
            6 => {
                let s = payload.get(val_pos..val_pos + 8).ok_or("记录数据截断")?;
                val_pos += 8;
                SqliteValue::Int(read_be_signed(s))
            }
            7 => {
                val_pos += 8;
                SqliteValue::Other
            }
            8 => SqliteValue::Int(0),
            9 => SqliteValue::Int(1),
            10 | 11 => SqliteValue::Other,
            n if n >= 12 && n % 2 == 0 => {
                let len = ((n - 12) / 2) as usize;
                if val_pos + len > payload.len() {
                    return Err("SQLite BLOB 数据越界".into());
                }
                val_pos += len;
                SqliteValue::Other
            }
            n if n >= 13 && n % 2 == 1 => {
                let len = ((n - 13) / 2) as usize;
                let s = payload.get(val_pos..val_pos + len).ok_or("SQLite TEXT 数据越界")?;
                val_pos += len;
                SqliteValue::Text(String::from_utf8_lossy(s).into_owned())
            }
            _ => SqliteValue::Other,
        };
        values.push(val);
    }
    Ok(values)
}

/// 从 `CREATE TABLE "profiles" (...)` SQL 中解析顶层列名顺序。
fn parse_create_table_columns(sql: &str) -> Vec<String> {
    let Some(open) = sql.find('(') else {
        return Vec::new();
    };
    let Some(close) = sql.rfind(')') else {
        return Vec::new();
    };
    if close <= open {
        return Vec::new();
    }
    let body = &sql[open + 1..close];
    let mut parts = Vec::new();
    let mut depth = 0i32;
    let mut in_quote: Option<char> = None;
    let mut start = 0usize;
    for (idx, ch) in body.char_indices() {
        if let Some(q) = in_quote {
            if ch == q {
                in_quote = None;
            }
            continue;
        }
        match ch {
            '"' | '\'' | '`' => in_quote = Some(ch),
            '(' => depth += 1,
            ')' => depth -= 1,
            ',' if depth == 0 => {
                parts.push(body[start..idx].trim());
                start = idx + 1;
            }
            _ => {}
        }
    }
    if start < body.len() {
        parts.push(body[start..].trim());
    }

    let mut cols = Vec::new();
    for part in parts {
        let upper = part.to_ascii_uppercase();
        if upper.starts_with("PRIMARY ")
            || upper.starts_with("FOREIGN ")
            || upper.starts_with("UNIQUE ")
            || upper.starts_with("CHECK ")
            || upper.starts_with("CONSTRAINT ")
        {
            continue;
        }
        let first_token = if let Some(rest) = part.strip_prefix('"') {
            rest.split('"').next().unwrap_or("")
        } else if let Some(rest) = part.strip_prefix('`') {
            rest.split('`').next().unwrap_or("")
        } else if let Some(rest) = part.strip_prefix('[') {
            rest.split(']').next().unwrap_or("")
        } else {
            part.split_whitespace().next().unwrap_or("")
        };
        if !first_token.is_empty() {
            cols.push(first_token.to_ascii_lowercase());
        }
    }
    cols
}

/// 解析 `selected_map` JSON 字符串（策略组名 -> 上次选中的节点名）。
fn parse_selected_map_json(raw: &str) -> HashMap<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed == "null" {
        return HashMap::new();
    }
    serde_json::from_str::<HashMap<String, String>>(trimmed).unwrap_or_default()
}

/// 从内存字节流解析 `profiles` 表中全部配置记录（绝不读取 `url` / `age_secret_key`）。
pub fn parse_all_profiles_from_sqlite_bytes(
    db_bytes: &[u8],
    wal_bytes: Option<&[u8]>,
) -> Result<Vec<FlClashProfileRecord>, String> {
    let reader = ReadonlySqlite::open(db_bytes, wal_bytes)?;
    let master_rows = reader.scan_table(1)?;

    let mut profiles_root: Option<u32> = None;
    let mut profiles_sql: Option<String> = None;
    for (_rowid, cols) in master_rows {
        let obj_type = cols.first().and_then(SqliteValue::as_string).unwrap_or_default();
        let name = cols.get(1).and_then(SqliteValue::as_string).unwrap_or_default();
        if obj_type == "table" && name == "profiles" {
            profiles_root = cols.get(3).and_then(SqliteValue::as_i64).map(|n| n as u32);
            profiles_sql = cols.get(4).and_then(SqliteValue::as_string);
            break;
        }
    }

    let Some(root_pgno) = profiles_root else {
        return Ok(Vec::new());
    };
    let col_names = profiles_sql
        .as_deref()
        .map(parse_create_table_columns)
        .unwrap_or_default();

    let col_index = |name: &str, fallback: usize| -> usize {
        col_names.iter().position(|c| c == name).unwrap_or(fallback)
    };
    let id_idx = col_index("id", 0);
    let label_idx = col_index("label", 2);
    let current_group_idx = col_names.iter().position(|c| c == "current_group_name");
    let url_idx = col_names.iter().position(|c| c == "url");
    let extend_idx = col_index("extend_type", 7);
    let script_idx = col_index("script_id", 8);
    let sub_info_idx = col_names.iter().position(|c| c == "subscription_info");
    let selected_map_idx = col_names.iter().position(|c| c == "selected_map");
    let last_update_idx = col_names.iter().position(|c| c == "last_update_date");
    let order_idx = col_names.iter().position(|c| c == "order");

    let profile_rows = reader.scan_table(root_pgno)?;
    let mut out = Vec::with_capacity(profile_rows.len());

    for (rowid, cols) in profile_rows {
        let id_str = cols
            .get(id_idx)
            .and_then(SqliteValue::as_string)
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| rowid.to_string());
        let label = cols
            .get(label_idx)
            .and_then(SqliteValue::as_string)
            .unwrap_or_default();
        let current_group_name = current_group_idx
            .and_then(|idx| cols.get(idx))
            .and_then(SqliteValue::as_string)
            .filter(|s| !s.trim().is_empty());
        let subscription_info = sub_info_idx
            .and_then(|idx| cols.get(idx))
            .and_then(SqliteValue::as_string)
            .and_then(|raw| parse_subscription_info_json(&raw));
        let extend_type = cols
            .get(extend_idx)
            .and_then(SqliteValue::as_string)
            .unwrap_or_default();
        let script_id = cols
            .get(script_idx)
            .and_then(SqliteValue::as_string)
            .filter(|s| !s.trim().is_empty());
        let selected_map = selected_map_idx
            .and_then(|idx| cols.get(idx))
            .and_then(SqliteValue::as_string)
            .map(|raw| parse_selected_map_json(&raw))
            .unwrap_or_default();
        let last_update_date = last_update_idx
            .and_then(|idx| cols.get(idx))
            .and_then(SqliteValue::as_i64)
            .filter(|&ts| ts > 0);
        let order = order_idx
            .and_then(|idx| cols.get(idx))
            .and_then(SqliteValue::as_i64);
        let has_remote_url = url_idx
            .and_then(|idx| cols.get(idx))
            .and_then(SqliteValue::as_string)
            .map(|u| {
                let t = u.trim().to_ascii_lowercase();
                t.starts_with("http://") || t.starts_with("https://")
            })
            .unwrap_or(false);

        out.push(FlClashProfileRecord {
            id: id_str,
            label,
            current_group_name,
            subscription_info,
            extend_type,
            script_id,
            selected_map,
            last_update_date,
            order,
            has_remote_url,
        });
    }

    out.sort_by(|a, b| {
        a.order
            .is_none()
            .cmp(&b.order.is_none())
            .then_with(|| a.order.unwrap_or(i64::MAX).cmp(&b.order.unwrap_or(i64::MAX)))
            .then_with(|| a.label.to_ascii_lowercase().cmp(&b.label.to_ascii_lowercase()))
            .then_with(|| a.id.cmp(&b.id))
    });
    Ok(out)
}

/// 仅在 Rust 后端内存中读取各订阅的远程 HTTP/HTTPS URL（绝不序列化给前端或写入日志）。
pub(super) fn read_profile_subscription_urls(db_path: &Path) -> Result<HashMap<String, String>, String> {
    let main_bytes =
        std::fs::read(db_path).map_err(|e| format!("无法只读打开 FlClash 数据库：{e}"))?;
    let wal_path = PathBuf::from(format!("{}-wal", db_path.to_string_lossy()));
    let wal_bytes = std::fs::read(&wal_path).ok();
    let reader = ReadonlySqlite::open(&main_bytes, wal_bytes.as_deref())?;
    let master_rows = reader.scan_table(1)?;

    let mut profiles_root: Option<u32> = None;
    let mut profiles_sql: Option<String> = None;
    for (_rowid, cols) in master_rows {
        let obj_type = cols.first().and_then(SqliteValue::as_string).unwrap_or_default();
        let name = cols.get(1).and_then(SqliteValue::as_string).unwrap_or_default();
        if obj_type == "table" && name == "profiles" {
            profiles_root = cols.get(3).and_then(SqliteValue::as_i64).map(|n| n as u32);
            profiles_sql = cols.get(4).and_then(SqliteValue::as_string);
            break;
        }
    }
    let Some(root_pgno) = profiles_root else {
        return Ok(HashMap::new());
    };
    let col_names = profiles_sql
        .as_deref()
        .map(parse_create_table_columns)
        .unwrap_or_default();
    let id_idx = col_names.iter().position(|c| c == "id").unwrap_or(0);
    let Some(url_idx) = col_names.iter().position(|c| c == "url") else {
        return Ok(HashMap::new());
    };

    let rows = reader.scan_table(root_pgno)?;
    let mut map = HashMap::new();
    for (rowid, cols) in rows {
        let id = cols
            .get(id_idx)
            .and_then(SqliteValue::as_string)
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| rowid.to_string());
        if let Some(raw_url) = cols.get(url_idx).and_then(SqliteValue::as_string) {
            let trimmed = raw_url.trim();
            let lower = trimmed.to_ascii_lowercase();
            if lower.starts_with("http://") || lower.starts_with("https://") {
                map.insert(id, trimmed.to_string());
            }
        }
    }
    Ok(map)
}

/// 解析订阅 HTTP 响应头 `Subscription-Userinfo`（大小写无关，兼容浮点/科学计数法数字）。
pub(crate) fn parse_subscription_userinfo_header(raw: &str) -> Option<SubscriptionTrafficInfo> {
    let mut upload = 0u64;
    let mut download = 0u64;
    let mut total = 0u64;
    let mut expire: Option<u64> = None;
    let mut matched = false;

    for part in raw.split(';') {
        let Some((k, v)) = part.split_once('=') else {
            continue;
        };
        let key = k.trim().to_ascii_lowercase();
        let val_str = v.trim();
        let parsed = val_str
            .parse::<u64>()
            .ok()
            .or_else(|| {
                val_str
                    .parse::<f64>()
                    .ok()
                    .filter(|n| n.is_finite() && *n >= 0.0)
                    .map(|n| n as u64)
            });
        let Some(num) = parsed else {
            continue;
        };
        match key.as_str() {
            "upload" => {
                upload = num;
                matched = true;
            }
            "download" => {
                download = num;
                matched = true;
            }
            "total" => {
                total = num;
                matched = true;
            }
            "expire" => {
                if num > 0 {
                    expire = Some(num);
                    matched = true;
                }
            }
            _ => {}
        }
    }
    if !matched {
        return None;
    }
    Some(SubscriptionTrafficInfo {
        upload,
        download,
        total,
        expire,
    })
}

/// 从内存字节流解析 `profiles` 表中指定 `id` 的记录。
#[allow(dead_code)]
pub fn parse_profile_from_sqlite_bytes(
    db_bytes: &[u8],
    wal_bytes: Option<&[u8]>,
    target_profile_id: &str,
) -> Result<Option<FlClashProfileRecord>, String> {
    let all = parse_all_profiles_from_sqlite_bytes(db_bytes, wal_bytes)?;
    let target_trim = target_profile_id.trim();
    Ok(all.into_iter().find(|p| p.id == target_trim))
}

/// 解析默认 FlClash 数据目录（`%APPDATA%\com.follow\clash`）或自定义覆写路径。
pub fn resolve_flclash_data_dir(custom: Option<&str>) -> PathBuf {
    if let Some(dir) = custom.map(str::trim).filter(|s| !s.is_empty()) {
        return PathBuf::from(dir);
    }
    if let Ok(appdata) = std::env::var("APPDATA") {
        if !appdata.trim().is_empty() {
            return PathBuf::from(appdata).join("com.follow").join("clash");
        }
    }
    PathBuf::from(r"C:\Users\Public\com.follow\clash")
}

/// 只读探测本机 FlClash 混合代理端口与认证配置（供邮箱等模块安全回退）。
pub(crate) fn discover_local_proxy_endpoint(custom_data_dir: Option<&str>) -> Option<LocalProxyEndpoint> {
    let data_dir = resolve_flclash_data_dir(custom_data_dir);
    let sp_text = std::fs::read_to_string(data_dir.join("shared_preferences.json")).ok();
    let yaml_text = std::fs::read_to_string(data_dir.join("config.yaml")).ok();
    parse_flclash_local_proxy(sp_text.as_deref(), yaml_text.as_deref())
}

/// 自动发现本机 FlClash 配置、全部已导入订阅与当前激活脚本信息（完全只读）。
pub fn discover_flclash_in_dir(data_dir: &Path) -> FlClashDiscovery {
    let mut info = FlClashDiscovery {
        data_dir: data_dir.to_path_buf(),
        controller: None,
        secret: None,
        current_profile_id: None,
        active_profile_label: None,
        current_group_name: None,
        profile_subscription_info: None,
        extend_type: None,
        script_id: None,
        script_path: None,
        script_has_hook: false,
        active_profile_has_script: false,
        script_has_universal_hook: false,
        script_has_tiered_dom_hook: false,
        backup_exists: false,
        all_profiles: Vec::new(),
    };

    let sp_path = data_dir.join("shared_preferences.json");
    if let Ok(text) = std::fs::read_to_string(&sp_path) {
        if let Ok((profile_id, controller, secret)) = parse_shared_preferences(&text) {
            info.current_profile_id = profile_id;
            info.controller = controller;
            info.secret = secret;
        }
    }

    let db_path = data_dir.join("database.sqlite");
    if db_path.exists() {
        if let Ok(all) = read_all_profiles_from_sqlite(&db_path) {
            info.all_profiles = all;
        }
    }

    if let Some(ref pid) = info.current_profile_id {
        if let Some(rec) = info.all_profiles.iter().find(|p| p.id == *pid).cloned() {
            info.active_profile_label = Some(rec.label);
            info.current_group_name = rec.current_group_name;
            info.profile_subscription_info = rec.subscription_info;
            info.extend_type = Some(rec.extend_type.clone());
            info.active_profile_has_script =
                rec.extend_type.eq_ignore_ascii_case("script") && rec.script_id.is_some();
            if let Some(sid) = rec.script_id {
                let sp = data_dir.join("scripts").join(format!("{sid}.js"));
                let bak = backup_path_for_script(&sp);
                if let Ok(content) = std::fs::read_to_string(&sp) {
                    info.script_has_hook =
                        content.contains(HOOK_START_MARKER) && content.contains(HOOK_END_MARKER);
                    info.script_has_universal_hook =
                        info.active_profile_has_script && script_contains_universal_hook(&content);
                    info.script_has_tiered_dom_hook =
                        info.active_profile_has_script && script_contains_tiered_dom_hook(&content);
                }
                info.backup_exists = bak.exists();
                info.script_id = Some(sid);
                info.script_path = Some(sp);
            }
        }
    }

    info
}
