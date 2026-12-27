use super::*;

fn sample_page(label: &str, name: &str, rate: f64, space_id: &str) -> BrowserPage {
    BrowserPage {
        label: label.to_string(),
        name: name.to_string(),
        icon: Some(BrowserPageIcon {
            kind: "color".to_string(),
            color: "#8FA99B".to_string(),
            asset_id: String::new(),
        }),
        rate,
        space_id: space_id.to_string(),
    }
}

#[test]
fn reorders_pages_by_exact_label_permutation_preserving_metadata() {
    let mut pages = vec![
        sample_page("browser-1", "哔哩哔哩", 1.5, ""),
        sample_page("browser-2", "抖音", 2.0, "space-a"),
        sample_page("browser-3", "GitHub", 1.0, "space-b"),
    ];
    let labels = vec![
        "browser-3".to_string(),
        "browser-1".to_string(),
        "browser-2".to_string(),
    ];

    let changed = reorder_pages_by_labels(&mut pages, &labels).expect("valid reorder");
    assert!(changed);
    let order: Vec<&str> = pages.iter().map(|p| p.label.as_str()).collect();
    assert_eq!(order, ["browser-3", "browser-1", "browser-2"]);
    assert_eq!(pages[0].name, "GitHub");
    assert_eq!(pages[0].space_id, "space-b");
    assert_eq!(pages[1].rate, 1.5);
    assert_eq!(pages[2].space_id, "space-a");
}

#[test]
fn noop_when_label_order_is_unchanged() {
    let mut pages = vec![
        sample_page("browser-1", "A", 1.0, ""),
        sample_page("browser-2", "B", 1.25, ""),
    ];
    let labels = vec!["browser-1".to_string(), "browser-2".to_string()];

    let changed = reorder_pages_by_labels(&mut pages, &labels).expect("unchanged ok");
    assert!(!changed);
    assert_eq!(pages[0].label, "browser-1");
    assert_eq!(pages[1].label, "browser-2");
}

#[test]
fn rejects_invalid_reorder_permutations_without_mutating() {
    let initial = vec![
        sample_page("browser-1", "A", 1.0, ""),
        sample_page("browser-2", "B", 1.25, ""),
        sample_page("browser-3", "C", 2.0, ""),
    ];
    let invalid_cases = vec![
        vec!["browser-1".to_string(), "browser-2".to_string()],
        vec![
            "browser-1".to_string(),
            "browser-1".to_string(),
            "browser-2".to_string(),
        ],
        vec![
            "browser-1".to_string(),
            "browser-2".to_string(),
            "browser-99".to_string(),
        ],
        vec![
            "browser-1".to_string(),
            " ".to_string(),
            "browser-3".to_string(),
        ],
    ];

    for labels in invalid_cases {
        let mut pages = initial.clone();
        assert!(
            reorder_pages_by_labels(&mut pages, &labels).is_err(),
            "should reject invalid permutation: {labels:?}"
        );
        let order: Vec<&str> = pages.iter().map(|p| p.label.as_str()).collect();
        assert_eq!(order, ["browser-1", "browser-2", "browser-3"]);
    }
}
