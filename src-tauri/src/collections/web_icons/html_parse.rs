//! 网页图标发现的纯解析模块：HTML 标签与属性扫描、语义分类、URL 解析、图片类型嗅探。

use std::collections::HashMap;

use base64::engine::general_purpose;
use base64::Engine as _;

use super::WebIconRef;

#[derive(Debug)]
pub(super) struct HtmlTag {
    pub(super) name: String,
    pub(super) attrs: HashMap<String, String>,
}

pub(super) struct DataUrlPayload {
    pub(super) bytes: Vec<u8>,
    pub(super) media_type: String,
}

pub(super) fn data_url_payload(data_url: &str) -> Result<DataUrlPayload, String> {
    let Some(comma) = data_url.find(',') else {
        return Err("asset data URL must be a base64 image".to_string());
    };
    let meta = data_url[..comma].to_ascii_lowercase();
    if !meta.starts_with("data:image/") || !meta.ends_with(";base64") {
        return Err("asset data URL must be a base64 image".to_string());
    }
    let media_type = meta
        .trim_start_matches("data:")
        .split(';')
        .next()
        .unwrap_or("")
        .to_string();
    let bytes = general_purpose::STANDARD
        .decode(&data_url[comma + 1..])
        .map_err(|e| format!("decode asset data URL failed: {e}"))?;
    Ok(DataUrlPayload { bytes, media_type })
}

pub(super) fn resolve_web_icon_image_type(
    reference: &WebIconRef,
    content_type: &str,
    final_url: &str,
    payload: &[u8],
) -> Result<(String, String), String> {
    if let Some(result) = media_type_to_ext(&reference.media_type) {
        return Ok(result);
    }
    if let Some(result) = media_type_to_ext(content_type) {
        return Ok(result);
    }
    if let Ok(parsed) = url::Url::parse(final_url) {
        let ext = std::path::Path::new(parsed.path())
            .extension()
            .and_then(|value| value.to_str())
            .map(|value| value.to_ascii_lowercase())
            .unwrap_or_default();
        if let Some(result) = ext_to_media_type(&ext) {
            return Ok(result);
        }
    }
    if let Some(result) = sniff_image_type(payload) {
        return Ok(result);
    }
    Err("web icon content type is not supported".to_string())
}

/// media type → (规范扩展名, media type)
fn media_type_to_ext(value: &str) -> Option<(String, String)> {
    let media_type = value
        .trim()
        .to_ascii_lowercase()
        .split(';')
        .next()
        .unwrap_or("")
        .trim()
        .to_string();
    match media_type.as_str() {
        "image/png" => Some(("png".to_string(), "image/png".to_string())),
        "image/jpeg" | "image/jpg" => Some(("jpg".to_string(), "image/jpeg".to_string())),
        "image/webp" => Some(("webp".to_string(), "image/webp".to_string())),
        "image/gif" => Some(("gif".to_string(), "image/gif".to_string())),
        "image/x-icon" | "image/vnd.microsoft.icon" | "image/ico" => {
            Some(("ico".to_string(), "image/x-icon".to_string()))
        }
        "image/svg+xml" => Some(("svg".to_string(), "image/svg+xml".to_string())),
        _ => None,
    }
}

fn ext_to_media_type(ext: &str) -> Option<(String, String)> {
    match ext.trim().trim_start_matches('.').to_ascii_lowercase().as_str() {
        "png" => Some(("png".to_string(), "image/png".to_string())),
        "jpg" | "jpeg" => Some(("jpg".to_string(), "image/jpeg".to_string())),
        "webp" => Some(("webp".to_string(), "image/webp".to_string())),
        "gif" => Some(("gif".to_string(), "image/gif".to_string())),
        "ico" => Some(("ico".to_string(), "image/x-icon".to_string())),
        "svg" => Some(("svg".to_string(), "image/svg+xml".to_string())),
        _ => None,
    }
}

pub(super) fn sniff_image_type(payload: &[u8]) -> Option<(String, String)> {
    if payload.starts_with(b"\x89PNG\r\n\x1a\n") {
        return ext_to_media_type("png");
    }
    if payload.starts_with(b"\xFF\xD8\xFF") {
        return ext_to_media_type("jpg");
    }
    if payload.starts_with(b"GIF87a") || payload.starts_with(b"GIF89a") {
        return ext_to_media_type("gif");
    }
    if payload.len() >= 12 && &payload[0..4] == b"RIFF" && &payload[8..12] == b"WEBP" {
        return ext_to_media_type("webp");
    }
    if payload.len() >= 4 && payload[0] == 0 && payload[1] == 0 && payload[2] == 1 && payload[3] == 0
    {
        return ext_to_media_type("ico");
    }
    let head = &payload[..payload.len().min(256)];
    let lower = String::from_utf8_lossy(head).to_ascii_lowercase();
    if lower.contains("<svg") {
        return ext_to_media_type("svg");
    }
    None
}

pub(super) fn web_icon_candidate_label(
    reference: &WebIconRef,
    width: Option<u32>,
    height: Option<u32>,
) -> String {
    let mut size_text = reference.sizes.trim().to_string();
    if size_text.is_empty() {
        if let (Some(width), Some(height)) = (width, height) {
            size_text = format!("{width}x{height}");
        }
    }
    if size_text.is_empty() {
        reference.label.clone()
    } else {
        format!("{} {}", reference.label, size_text)
    }
}

pub(super) fn public_web_icon_url(raw_url: &str) -> String {
    if raw_url.to_ascii_lowercase().starts_with("data:") {
        return "inline:data-url".to_string();
    }
    raw_url.to_string()
}

pub(super) fn resolve_web_icon_url(base_url: &url::Url, value: &str) -> Option<String> {
    let value = value.trim();
    if value.is_empty() {
        return None;
    }
    if value.to_ascii_lowercase().starts_with("data:image/") {
        return Some(value.to_string());
    }
    let resolved = base_url.join(value).ok()?;
    if resolved.scheme() != "http" && resolved.scheme() != "https" {
        return None;
    }
    if resolved.host_str().map(|h| h.is_empty()).unwrap_or(true) {
        return None;
    }
    Some(resolved.to_string())
}

// ── 语义与来源判定 ──────────────────────────────────────────────────────────

pub(super) fn rel_tokens(rel: &str) -> std::collections::HashSet<String> {
    rel.to_ascii_lowercase()
        .split_whitespace()
        .map(|token| token.to_string())
        .collect()
}

pub(super) fn has_rel_token(tokens: &std::collections::HashSet<String>, token: &str) -> bool {
    tokens.contains(token)
}

pub(super) fn classify_link_icon_rel(
    tokens: &std::collections::HashSet<String>,
) -> Option<(&'static str, &'static str, i64)> {
    if has_rel_token(tokens, "apple-touch-icon")
        || has_rel_token(tokens, "apple-touch-icon-precomposed")
    {
        Some(("Apple Touch 图标", "html", 14))
    } else if has_rel_token(tokens, "mask-icon") {
        Some(("Mask SVG 图标", "html", 24))
    } else if has_rel_token(tokens, "fluid-icon") {
        Some(("Fluid 图标", "html", 34))
    } else if has_rel_token(tokens, "icon") {
        Some(("Favicon", "html", 30))
    } else {
        None
    }
}

pub(super) fn html_tag_semantic_text(tag: &HtmlTag) -> String {
    let keys = [
        "id", "class", "alt", "title", "aria-label", "itemprop", "property", "name", "role",
        "src", "srcset", "href", "data-src", "data-lazy-src", "data-original",
    ];
    let parts: Vec<String> = keys
        .iter()
        .filter_map(|key| tag.attrs.get(*key))
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
        .collect();
    parts.join(" ").to_ascii_lowercase()
}

pub(super) fn has_logo_semantic(text: &str) -> bool {
    if text.is_empty() {
        return false;
    }
    [
        "logo",
        "brand",
        "site-logo",
        "site_logo",
        "navbar-brand",
        "header-logo",
        "masthead",
        "wordmark",
    ]
    .iter()
    .any(|needle| text.contains(needle))
}

pub(super) fn has_avatar_semantic(text: &str) -> bool {
    if text.is_empty() {
        return false;
    }
    [
        "avatar",
        "author",
        "creator",
        "channel",
        "profile",
        "userpic",
        "user-pic",
        "headshot",
        "face",
    ]
    .iter()
    .any(|needle| text.contains(needle))
}

pub(super) fn image_url_from_tag(tag: &HtmlTag) -> Option<String> {
    for key in ["src", "data-src", "data-lazy-src", "data-original", "data-url"] {
        if let Some(value) = tag.attrs.get(key).map(|value| value.trim()).filter(|v| !v.is_empty()) {
            return Some(value.to_string());
        }
    }
    best_srcset_url(
        tag.attrs
            .get("srcset")
            .or_else(|| tag.attrs.get("data-srcset"))
            .map(|value| value.as_str())
            .unwrap_or(""),
    )
}

fn best_srcset_url(srcset: &str) -> Option<String> {
    let mut best_url = String::new();
    let mut best_score = 0.0f64;
    for raw_part in srcset.split(',') {
        let part = raw_part.trim();
        if part.is_empty() {
            continue;
        }
        let fields: Vec<&str> = part.split_whitespace().collect();
        if fields.is_empty() {
            continue;
        }
        let mut score = 1.0f64;
        if fields.len() > 1 {
            let descriptor = fields[1].trim();
            if let Some(value) = descriptor.strip_suffix('w') {
                if let Ok(width) = value.parse::<f64>() {
                    score = width;
                }
            } else if let Some(value) = descriptor.strip_suffix('x') {
                if let Ok(density) = value.parse::<f64>() {
                    score = density * 1000.0;
                }
            }
        }
        if !fields[0].is_empty() && score >= best_score {
            best_url = fields[0].to_string();
            best_score = score;
        }
    }
    if best_url.is_empty() {
        None
    } else {
        Some(best_url)
    }
}

pub(super) fn max_declared_icon_size(sizes: &str) -> u32 {
    let mut max_size = 0u32;
    for field in sizes.to_ascii_lowercase().split_whitespace() {
        let Some((left, right)) = field.split_once('x') else {
            continue;
        };
        let (Ok(width), Ok(height)) = (left.parse::<u32>(), right.parse::<u32>()) else {
            continue;
        };
        if width == 0 || height == 0 {
            continue;
        }
        max_size = max_size.max(width).max(height);
    }
    max_size
}

// ── HTML 扫描 ───────────────────────────────────────────────────────────────

pub(super) fn scan_html_tags(html: &str) -> Vec<HtmlTag> {
    let bytes = html.as_bytes();
    let mut tags = Vec::new();
    let mut index = 0usize;
    while index < bytes.len() {
        if bytes[index] != b'<' {
            index += 1;
            continue;
        }
        if bytes[index..].starts_with(b"<!--") {
            if let Some(end) = find_bytes(&bytes[index + 4..], b"-->") {
                index += 4 + end + 3;
                continue;
            }
            index += 1;
            continue;
        }
        let Some(end) = html_tag_end(html, index + 1) else {
            break;
        };
        let content = html[index + 1..end].trim();
        index = end + 1;
        if content.is_empty()
            || content.starts_with('/')
            || content.starts_with('!')
            || content.starts_with('?')
        {
            continue;
        }
        let (name, attrs) = parse_html_tag_content(content);
        if name.is_empty() {
            continue;
        }
        tags.push(HtmlTag { name, attrs });
    }
    tags
}

fn find_bytes(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    if needle.is_empty() || haystack.len() < needle.len() {
        return None;
    }
    haystack
        .windows(needle.len())
        .position(|window| window == needle)
}

pub(super) fn html_tag_end(html: &str, start: usize) -> Option<usize> {
    let bytes = html.as_bytes();
    let mut quote = 0u8;
    let mut index = start;
    while index < bytes.len() {
        let ch = bytes[index];
        if quote != 0 {
            if ch == quote {
                quote = 0;
            }
            index += 1;
            continue;
        }
        if ch == b'\'' || ch == b'"' {
            quote = ch;
            index += 1;
            continue;
        }
        if ch == b'>' {
            return Some(index);
        }
        index += 1;
    }
    None
}

pub(super) fn parse_html_tag_content(content: &str) -> (String, HashMap<String, String>) {
    let content = content.trim();
    let content = content.strip_suffix('/').unwrap_or(content);
    let name_end = content
        .find(|c: char| is_html_space(c as u8))
        .unwrap_or(content.len());
    let name = content[..name_end].trim().to_ascii_lowercase();
    let attrs = parse_html_attrs(&content[name_end..]);
    (name, attrs)
}

fn parse_html_attrs(input: &str) -> HashMap<String, String> {
    let bytes = input.as_bytes();
    let mut attrs = HashMap::new();
    let mut index = 0usize;
    while index < bytes.len() {
        while index < bytes.len() && is_html_space(bytes[index]) {
            index += 1;
        }
        if index >= bytes.len() {
            break;
        }
        let name_start = index;
        while index < bytes.len() && !is_html_space(bytes[index]) && bytes[index] != b'=' {
            index += 1;
        }
        let name = input[name_start..index].trim().to_ascii_lowercase();
        while index < bytes.len() && is_html_space(bytes[index]) {
            index += 1;
        }
        let mut value = String::new();
        if index < bytes.len() && bytes[index] == b'=' {
            index += 1;
            while index < bytes.len() && is_html_space(bytes[index]) {
                index += 1;
            }
            if index < bytes.len() && (bytes[index] == b'\'' || bytes[index] == b'"') {
                let quote = bytes[index];
                index += 1;
                let value_start = index;
                while index < bytes.len() && bytes[index] != quote {
                    index += 1;
                }
                value = input[value_start..index].to_string();
                if index < bytes.len() {
                    index += 1;
                }
            } else {
                let value_start = index;
                while index < bytes.len() && !is_html_space(bytes[index]) {
                    index += 1;
                }
                value = input[value_start..index].to_string();
            }
        }
        if !name.is_empty() {
            attrs.insert(name, html_unescape(value.trim()));
        }
    }
    attrs
}

fn is_html_space(ch: u8) -> bool {
    matches!(ch, b' ' | b'\n' | b'\r' | b'\t' | 0x0c)
}

fn html_unescape(value: &str) -> String {
    value
        .replace("&amp;", "&")
        .replace("&#38;", "&")
        .replace("&quot;", "\"")
        .replace("&#34;", "\"")
        .replace("&#39;", "'")
        .replace("&apos;", "'")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
}

pub(super) fn attr(tag: &HtmlTag, name: &str) -> Option<String> {
    tag.attrs
        .get(name)
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
}

pub(super) fn limit_strings(values: &[String], max: usize) -> Vec<String> {
    values.iter().take(max).cloned().collect()
}

pub(super) fn hex_lower(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        out.push_str(&format!("{byte:02x}"));
    }
    out
}
