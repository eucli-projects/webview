//! 网页图标发现：抓取页面、收集图标来源、按内容去重、逐个产出候选。
//!
//! 来源与优先级：manifest / 内联 SVG / 品牌 Logo / 作者头像 / Apple Touch /
//! Mask / Fluid / Favicon / Windows 磁贴 / 站点 Logo 路径 / 约定路径。

use std::collections::HashMap;
use std::time::Duration;

use base64::engine::general_purpose;
use base64::Engine as _;
use serde::Serialize;
use sha1::{Digest, Sha1};

use crate::collections::assets;

mod html_parse;

#[cfg(test)]
mod web_icons_test;

use html_parse::{
    attr, classify_link_icon_rel, data_url_payload, has_avatar_semantic, has_logo_semantic,
    has_rel_token, hex_lower, html_tag_end, html_tag_semantic_text, image_url_from_tag,
    limit_strings, max_declared_icon_size, parse_html_tag_content, public_web_icon_url, rel_tokens,
    resolve_web_icon_image_type, resolve_web_icon_url, scan_html_tags, web_icon_candidate_label,
    HtmlTag,
};

const MAX_HTML_BYTES: usize = 1024 * 1024;
const MAX_MANIFEST_BYTES: usize = 512 * 1024;
const MAX_INLINE_SVG_BYTES: usize = 160 * 1024;
const MAX_CANDIDATES: usize = 24;
const MAX_FETCH_REFS: usize = 48;
const REQUEST_TIMEOUT: Duration = Duration::from_secs(12);
const USER_AGENT: &str = "FastWindowWebview/1.0 WebIconDiscovery";

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WebIconCandidate {
    pub id: String,
    pub label: String,
    pub source: String,
    pub url: String,
    pub media_type: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub sizes: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub width: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub height: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub asset_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub data_url: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WebIconDiscoveryResult {
    pub url: String,
    pub candidates: Vec<WebIconCandidate>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub warnings: Vec<String>,
}

#[derive(Debug, Clone)]
pub(super) struct WebIconRef {
    pub(super) url: String,
    pub(super) label: String,
    pub(super) source: String,
    pub(super) media_type: String,
    pub(super) sizes: String,
    pub(super) priority: i64,
    pub(super) order: usize,
}

/// 发现网页图标。每个成功抓取并保存的候选会经 `on_candidate` 处理（导入资产、上报进度），
/// 处理结果作为最终候选返回。
pub async fn discover<F>(
    raw_url: &str,
    mut on_candidate: F,
) -> Result<WebIconDiscoveryResult, String>
where
    F: FnMut(WebIconCandidate) -> Result<WebIconCandidate, String> + Send,
{
    let target_url = raw_url.trim().to_string();
    let mut target = crate::collections::model::CollectionTarget {
        kind: "url".to_string(),
        url: target_url,
    };
    crate::collections::model::normalize_target(&mut target);
    crate::collections::model::validate_target(&target)?;

    let client = build_client()?;
    let (html_bytes, page_url) = fetch_resource(
        &client,
        &target.url,
        MAX_HTML_BYTES,
        "text/html,application/xhtml+xml;q=0.9,*/*;q=0.6",
    )
    .await
    .map_err(|e| format!("fetch web page failed: {e}"))?;
    let html = String::from_utf8_lossy(&html_bytes).to_string();

    let (mut refs, mut warnings) = discover_refs(&client, &page_url, &html).await?;
    let conventional = conventional_web_icon_refs(&page_url, refs.len());
    let logo_paths = common_logo_path_refs(&page_url, refs.len() + conventional.len());
    refs.extend(logo_paths);
    refs.extend(conventional);
    let refs = normalize_web_icon_refs(refs);

    let mut candidates = Vec::new();
    let mut seen_payloads = std::collections::HashSet::new();
    for reference in refs {
        if candidates.len() >= MAX_CANDIDATES {
            break;
        }
        let fetched = match fetch_web_icon_candidate(&client, &reference).await {
            Ok(fetched) => fetched,
            Err(err) => {
                warnings.push(format!("{}: {err}", reference.url));
                continue;
            }
        };
        if !seen_payloads.insert(fetched.payload_hash.clone()) {
            continue;
        }
        let candidate = on_candidate(fetched.candidate)?;
        candidates.push(candidate);
    }

    if candidates.is_empty() {
        if warnings.is_empty() {
            return Err("no usable web icons found".to_string());
        }
        return Err(format!(
            "no usable web icons found: {}",
            limit_strings(&warnings, 4).join("; ")
        ));
    }
    Ok(WebIconDiscoveryResult {
        url: page_url.to_string(),
        candidates,
        warnings: limit_strings(&warnings, 8),
    })
}

fn build_client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .timeout(REQUEST_TIMEOUT)
        .redirect(reqwest::redirect::Policy::custom(|attempt| {
            if attempt.previous().len() >= 5 {
                attempt.error(std::io::Error::other("too many redirects"))
            } else if attempt.url().scheme() != "http" && attempt.url().scheme() != "https" {
                attempt.error(std::io::Error::other(
                    "redirect target must be http or https",
                ))
            } else {
                attempt.follow()
            }
        }))
        .build()
        .map_err(|e| format!("create web icon client failed: {e}"))
}

async fn fetch_resource(
    client: &reqwest::Client,
    raw_url: &str,
    max_bytes: usize,
    accept: &str,
) -> Result<(Vec<u8>, url::Url), String> {
    let parsed = url::Url::parse(raw_url.trim())
        .map_err(|_| "valid http or https url is required".to_string())?;
    if parsed.scheme() != "http" && parsed.scheme() != "https" {
        return Err("valid http or https url is required".to_string());
    }
    let response = client
        .get(parsed)
        .header(reqwest::header::USER_AGENT, USER_AGENT)
        .header(reqwest::header::ACCEPT, accept)
        .send()
        .await
        .map_err(|e| e.to_string())?;
    if !response.status().is_success() {
        return Err(format!(
            "unexpected HTTP status {}",
            response.status().as_u16()
        ));
    }
    if let Some(length) = response.content_length() {
        if length > max_bytes as u64 {
            return Err(format!("response is too large: max {max_bytes} bytes"));
        }
    }
    let final_url = response.url().clone();
    let payload = response.bytes().await.map_err(|e| e.to_string())?;
    if payload.len() > max_bytes {
        return Err(format!("response is too large: max {max_bytes} bytes"));
    }
    Ok((payload.to_vec(), final_url))
}

async fn discover_refs(
    client: &reqwest::Client,
    page_url: &url::Url,
    html: &str,
) -> Result<(Vec<WebIconRef>, Vec<String>), String> {
    let mut refs: Vec<WebIconRef> = Vec::new();
    let mut warnings: Vec<String> = Vec::new();
    let mut base_url = page_url.clone();
    let mut base_seen = false;
    let mut order = 0usize;

    for tag in scan_html_tags(html) {
        match tag.name.as_str() {
            "base" => {
                if base_seen {
                    continue;
                }
                if let Some(href) = attr(&tag, "href") {
                    if let Some(resolved) = resolve_web_icon_url(&base_url, &href) {
                        if !resolved.to_ascii_lowercase().starts_with("data:")
                            && (resolved.starts_with("http://") || resolved.starts_with("https://"))
                        {
                            if let Ok(next_base) = url::Url::parse(&resolved) {
                                base_url = next_base;
                                base_seen = true;
                            }
                        }
                    }
                }
            }
            "link" => {
                let (link_refs, manifest_url) = web_icon_refs_from_link_tag(&base_url, &tag, order);
                order += link_refs.len();
                refs.extend(link_refs);
                if let Some(manifest_url) = manifest_url {
                    let (manifest_refs, manifest_warnings) =
                        discover_manifest_icon_refs(client, &manifest_url, order).await;
                    order += manifest_refs.len();
                    refs.extend(manifest_refs);
                    warnings.extend(manifest_warnings);
                }
            }
            "meta" => {
                let meta_refs = web_icon_refs_from_meta_tag(&base_url, &tag, order);
                order += meta_refs.len();
                refs.extend(meta_refs);
            }
            "img" | "source" => {
                let image_refs = web_icon_refs_from_image_tag(&base_url, &tag, order);
                order += image_refs.len();
                refs.extend(image_refs);
            }
            _ => {}
        }
    }

    let inline_svg_refs = web_icon_refs_from_inline_svg(html, order);
    refs.extend(inline_svg_refs);
    Ok((refs, warnings))
}

fn web_icon_refs_from_link_tag(
    base_url: &url::Url,
    tag: &HtmlTag,
    order: usize,
) -> (Vec<WebIconRef>, Option<String>) {
    let rel = attr(tag, "rel").unwrap_or_default();
    let Some(href) = attr(tag, "href") else {
        return (Vec::new(), None);
    };
    if rel.is_empty() || href.is_empty() {
        return (Vec::new(), None);
    }
    let Some(resolved) = resolve_web_icon_url(base_url, &href) else {
        return (Vec::new(), None);
    };
    let tokens = rel_tokens(&rel);
    if has_rel_token(&tokens, "manifest") {
        return (Vec::new(), Some(resolved));
    }
    let Some((label, source, priority)) = classify_link_icon_rel(&tokens) else {
        return (Vec::new(), None);
    };
    (
        vec![WebIconRef {
            url: resolved,
            label: label.to_string(),
            source: source.to_string(),
            media_type: attr(tag, "type").unwrap_or_default(),
            sizes: attr(tag, "sizes").unwrap_or_default(),
            priority,
            order,
        }],
        None,
    )
}

fn web_icon_refs_from_meta_tag(base_url: &url::Url, tag: &HtmlTag, order: usize) -> Vec<WebIconRef> {
    let name = attr(tag, "name")
        .or_else(|| attr(tag, "property"))
        .unwrap_or_default()
        .to_ascii_lowercase();
    let Some(content) = attr(tag, "content") else {
        return Vec::new();
    };
    if name.is_empty() || content.is_empty() {
        return Vec::new();
    }
    let Some(resolved) = resolve_web_icon_url(base_url, &content) else {
        return Vec::new();
    };
    if name.starts_with("msapplication-")
        && (name.contains("image") || name.contains("logo") || name.contains("tileimage"))
    {
        return vec![WebIconRef {
            url: resolved,
            label: "Windows 磁贴图标".to_string(),
            source: "meta".to_string(),
            media_type: String::new(),
            sizes: String::new(),
            priority: 42,
            order,
        }];
    }
    let avatar_names = [
        "avatar",
        "author:image",
        "profile:image",
        "profile:avatar",
        "twitter:creator:image",
        "twitter:site:image",
    ];
    if avatar_names.contains(&name.as_str()) {
        return vec![WebIconRef {
            url: resolved,
            label: "作者头像".to_string(),
            source: "avatar".to_string(),
            media_type: String::new(),
            sizes: String::new(),
            priority: 13,
            order,
        }];
    }
    Vec::new()
}

fn web_icon_refs_from_image_tag(
    base_url: &url::Url,
    tag: &HtmlTag,
    order: usize,
) -> Vec<WebIconRef> {
    let semantic = html_tag_semantic_text(tag);
    let (label, source, priority) = if has_logo_semantic(&semantic) {
        ("网站 Logo", "brand-logo", 12)
    } else if has_avatar_semantic(&semantic) {
        ("作者头像", "avatar", 13)
    } else {
        return Vec::new();
    };
    let Some(image_url) = image_url_from_tag(tag) else {
        return Vec::new();
    };
    let Some(resolved) = resolve_web_icon_url(base_url, &image_url) else {
        return Vec::new();
    };
    vec![WebIconRef {
        url: resolved,
        label: label.to_string(),
        source: source.to_string(),
        media_type: attr(tag, "type").unwrap_or_default(),
        sizes: image_tag_sizes(tag),
        priority,
        order,
    }]
}

fn image_tag_sizes(tag: &HtmlTag) -> String {
    let sizes = attr(tag, "sizes").unwrap_or_default();
    if !sizes.is_empty() {
        return sizes;
    }
    let width = attr(tag, "width").unwrap_or_default();
    let height = attr(tag, "height").unwrap_or_default();
    if width.is_empty() || height.is_empty() {
        return String::new();
    }
    format!("{width}x{height}")
}

fn web_icon_refs_from_inline_svg(html: &str, order: usize) -> Vec<WebIconRef> {
    let mut refs = Vec::new();
    let mut search_from = 0usize;
    let lower = html.to_ascii_lowercase();
    while search_from < html.len() {
        let Some(start_offset) = lower[search_from..].find("<svg") else {
            break;
        };
        let start = search_from + start_offset;
        let Some(start_end) = html_tag_end(html, start + 1) else {
            break;
        };
        let (name, attrs) = parse_html_tag_content(&html[start + 1..start_end]);
        if name != "svg" {
            search_from = start_end + 1;
            continue;
        }
        let Some(close_offset) = lower[start_end + 1..].find("</svg>") else {
            search_from = start_end + 1;
            continue;
        };
        let end = start_end + 1 + close_offset + "</svg>".len();
        let markup = &html[start..end];
        search_from = end;
        let tag = HtmlTag {
            name: "svg".to_string(),
            attrs,
        };
        if markup.len() > MAX_INLINE_SVG_BYTES || !has_logo_semantic(&html_tag_semantic_text(&tag)) {
            continue;
        }
        let data_url = format!(
            "data:image/svg+xml;base64,{}",
            general_purpose::STANDARD.encode(markup.as_bytes())
        );
        refs.push(WebIconRef {
            url: data_url,
            label: "内联 SVG Logo".to_string(),
            source: "inline-svg".to_string(),
            media_type: "image/svg+xml".to_string(),
            sizes: String::new(),
            priority: 11,
            order: order + refs.len(),
        });
    }
    refs
}

fn common_logo_path_refs(page_url: &url::Url, order: usize) -> Vec<WebIconRef> {
    let paths = [
        "/logo.svg",
        "/logo.png",
        "/brand.svg",
        "/brand.png",
        "/assets/logo.svg",
        "/assets/logo.png",
        "/static/logo.svg",
        "/static/logo.png",
    ];
    paths
        .iter()
        .enumerate()
        .map(|(index, path)| {
            let mut base = page_url.clone();
            base.set_path(path);
            base.set_query(None);
            base.set_fragment(None);
            WebIconRef {
                url: base.to_string(),
                label: "站点 Logo".to_string(),
                source: "site-logo".to_string(),
                media_type: String::new(),
                sizes: String::new(),
                priority: 64 + index as i64,
                order: order + index,
            }
        })
        .collect()
}

fn conventional_web_icon_refs(page_url: &url::Url, order: usize) -> Vec<WebIconRef> {
    let paths = [
        ("/favicon.ico", "约定 Favicon", 70),
        ("/favicon.png", "约定 PNG 图标", 72),
        ("/apple-touch-icon.png", "约定 Apple 图标", 74),
        ("/apple-touch-icon-precomposed.png", "约定 Apple 图标", 76),
    ];
    paths
        .iter()
        .enumerate()
        .map(|(index, (path, label, priority))| {
            let mut base = page_url.clone();
            base.set_path(path);
            base.set_query(None);
            base.set_fragment(None);
            WebIconRef {
                url: base.to_string(),
                label: label.to_string(),
                source: "conventional".to_string(),
                media_type: String::new(),
                sizes: String::new(),
                priority: *priority,
                order: order + index,
            }
        })
        .collect()
}

async fn discover_manifest_icon_refs(
    client: &reqwest::Client,
    manifest_url: &str,
    order: usize,
) -> (Vec<WebIconRef>, Vec<String>) {
    let fetched = fetch_resource(
        client,
        manifest_url,
        MAX_MANIFEST_BYTES,
        "application/manifest+json,application/json,*/*;q=0.6",
    )
    .await;
    let (payload, final_url) = match fetched {
        Ok(result) => result,
        Err(err) => return (Vec::new(), vec![format!("manifest {manifest_url}: {err}")]),
    };
    #[derive(serde::Deserialize)]
    struct Manifest {
        #[serde(default)]
        icons: Vec<ManifestIcon>,
    }
    #[derive(serde::Deserialize)]
    struct ManifestIcon {
        #[serde(default)]
        src: String,
        #[serde(default)]
        sizes: String,
        #[serde(default)]
        r#type: String,
    }
    let manifest: Manifest = match serde_json::from_slice(&payload) {
        Ok(manifest) => manifest,
        Err(err) => {
            return (
                Vec::new(),
                vec![format!("manifest {manifest_url}: parse failed: {err}")],
            )
        }
    };
    let mut refs = Vec::new();
    for (index, icon) in manifest.icons.iter().enumerate() {
        let Some(resolved) = resolve_web_icon_url(&final_url, &icon.src) else {
            continue;
        };
        refs.push(WebIconRef {
            url: resolved,
            label: "Manifest 图标".to_string(),
            source: "manifest".to_string(),
            media_type: icon.r#type.trim().to_string(),
            sizes: icon.sizes.trim().to_string(),
            priority: manifest_icon_priority(&icon.sizes),
            order: order + index,
        });
    }
    (refs, Vec::new())
}

fn manifest_icon_priority(sizes: &str) -> i64 {
    let max_size = max_declared_icon_size(sizes);
    if max_size >= 512 {
        8
    } else if max_size >= 192 {
        10
    } else if max_size >= 128 {
        18
    } else if max_size >= 64 {
        26
    } else {
        36
    }
}

pub(super) fn normalize_web_icon_refs(refs: Vec<WebIconRef>) -> Vec<WebIconRef> {
    let mut by_url: HashMap<String, WebIconRef> = HashMap::new();
    for mut reference in refs {
        let url = reference.url.trim().to_string();
        if url.is_empty() {
            continue;
        }
        let Some(key) = normalized_web_icon_ref_key(&url) else {
            continue;
        };
        let replace = by_url
            .get(&key)
            .map(|current| reference.priority < current.priority)
            .unwrap_or(true);
        if replace {
            reference.url = url;
            by_url.insert(key, reference);
        }
    }
    let mut next: Vec<WebIconRef> = by_url.into_values().collect();
    next.sort_by_key(|reference| (reference.priority, reference.order));
    next.truncate(MAX_FETCH_REFS);
    next
}

fn normalized_web_icon_ref_key(raw_url: &str) -> Option<String> {
    if raw_url.to_ascii_lowercase().starts_with("data:image/") {
        return Some(raw_url.to_string());
    }
    let parsed = url::Url::parse(raw_url).ok()?;
    if parsed.scheme() != "http" && parsed.scheme() != "https" {
        return None;
    }
    if parsed.host_str().map(|h| h.is_empty()).unwrap_or(true) {
        return None;
    }
    let mut parsed = parsed;
    parsed.set_fragment(None);
    Some(parsed.to_string())
}

// ── 候选抓取 ────────────────────────────────────────────────────────────────

struct FetchedCandidate {
    candidate: WebIconCandidate,
    payload_hash: String,
}

async fn fetch_web_icon_candidate(
    client: &reqwest::Client,
    reference: &WebIconRef,
) -> Result<FetchedCandidate, String> {
    let (payload, content_type, final_url) = fetch_web_icon_payload(client, &reference.url).await?;
    let (ext, media_type) = resolve_web_icon_image_type(reference, &content_type, &final_url, &payload)?;
    if payload.len() > 12 * 1024 * 1024 {
        return Err(format!(
            "web icon is too large: max {} bytes",
            12 * 1024 * 1024
        ));
    }
    assets::validate_image_content(&payload, &ext)?;

    let dimensions = assets::image_dimensions(&payload, &ext);
    let payload_hash = hex_lower(&Sha1::digest(&payload));
    let id_hash = hex_lower(&Sha1::digest(
        format!("{final_url}:{payload_hash}").as_bytes(),
    ));
    let data_url = format!(
        "data:{media_type};base64,{}",
        general_purpose::STANDARD.encode(&payload)
    );
    let (width, height) = match dimensions {
        Some((width, height)) => (Some(width), Some(height)),
        None => (None, None),
    };
    Ok(FetchedCandidate {
        candidate: WebIconCandidate {
            id: format!("web-icon:{}", &id_hash[..16]),
            label: web_icon_candidate_label(reference, width, height),
            source: reference.source.clone(),
            url: public_web_icon_url(&final_url),
            media_type,
            sizes: reference.sizes.trim().to_string(),
            width,
            height,
            asset_id: None,
            data_url: Some(data_url),
        },
        payload_hash,
    })
}

async fn fetch_web_icon_payload(
    client: &reqwest::Client,
    raw_url: &str,
) -> Result<(Vec<u8>, String, String), String> {
    let trimmed = raw_url.trim();
    if trimmed.to_ascii_lowercase().starts_with("data:image/") {
        let source = data_url_payload(trimmed)?;
        return Ok((source.bytes, source.media_type, "inline:data-url".to_string()));
    }
    let parsed = url::Url::parse(trimmed).map_err(|_| "valid icon url is required".to_string())?;
    let response = client
        .get(parsed)
        .header(reqwest::header::USER_AGENT, USER_AGENT)
        .header(
            reqwest::header::ACCEPT,
            "image/avif,image/webp,image/svg+xml,image/png,image/jpeg,image/gif,image/x-icon,*/*;q=0.6",
        )
        .send()
        .await
        .map_err(|e| e.to_string())?;
    if !response.status().is_success() {
        return Err(format!(
            "unexpected HTTP status {}",
            response.status().as_u16()
        ));
    }
    let content_type = response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .unwrap_or("")
        .to_string();
    let final_url = response.url().to_string();
    let payload = response.bytes().await.map_err(|e| e.to_string())?;
    if payload.len() > 12 * 1024 * 1024 {
        return Err(format!(
            "web icon is too large: max {} bytes",
            12 * 1024 * 1024
        ));
    }
    Ok((payload.to_vec(), content_type, final_url))
}
