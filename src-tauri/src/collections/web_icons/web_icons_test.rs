use super::html_parse::{attr, resolve_web_icon_url, scan_html_tags, sniff_image_type};
use super::{normalize_web_icon_refs, WebIconRef};

#[test]
fn parses_html_tags_with_quotes() {
    let html = r#"<html><head><link rel="shortcut icon" href='/favicon.png'><meta name='msapplication-TileImage' content="https://x/tile.png"></head><!-- <link rel="icon" href="/ignored.png"> --></html>"#;
    let tags = scan_html_tags(html);
    let names: Vec<&str> = tags.iter().map(|tag| tag.name.as_str()).collect();
    assert!(names.contains(&"link"));
    assert!(names.contains(&"meta"));
    assert_eq!(tags.len(), 4);
    let link = tags.iter().find(|tag| tag.name == "link").expect("link");
    assert_eq!(attr(link, "href").as_deref(), Some("/favicon.png"));
}

#[test]
fn resolves_relative_urls() {
    let base = url::Url::parse("https://example.com/path/page").expect("base");
    assert_eq!(
        resolve_web_icon_url(&base, "/icon.png").as_deref(),
        Some("https://example.com/icon.png")
    );
    assert_eq!(
        resolve_web_icon_url(&base, "icon.png").as_deref(),
        Some("https://example.com/path/icon.png")
    );
    assert!(resolve_web_icon_url(&base, "ftp://example.com/icon.png").is_none());
}

#[test]
fn dedupes_refs_by_url_and_priority() {
    let refs = vec![
        WebIconRef {
            url: "https://example.com/a.png".to_string(),
            label: "low".to_string(),
            source: "html".to_string(),
            media_type: String::new(),
            sizes: String::new(),
            priority: 30,
            order: 1,
        },
        WebIconRef {
            url: "https://example.com/a.png".to_string(),
            label: "high".to_string(),
            source: "html".to_string(),
            media_type: String::new(),
            sizes: String::new(),
            priority: 10,
            order: 2,
        },
    ];
    let normalized = normalize_web_icon_refs(refs);
    assert_eq!(normalized.len(), 1);
    assert_eq!(normalized[0].label, "high");
}

#[test]
fn sniffs_svg_content() {
    let payload = b"  <svg xmlns=\"http://www.w3.org/2000/svg\"></svg>";
    assert_eq!(
        sniff_image_type(payload),
        Some(("svg".to_string(), "image/svg+xml".to_string()))
    );
}
