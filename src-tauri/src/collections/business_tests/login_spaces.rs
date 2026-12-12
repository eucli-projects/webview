use super::{identities, item_input, items, temp_dir, DEFAULT_GROUP_ID};
use crate::browser_data::{identity_dir, read_identity_meta, IdentityScope};
use crate::collections::store::workspace_view;

fn binding(id: &str, url: &str, space: &str) -> items::ItemInput {
    let mut item = item_input(id, url, DEFAULT_GROUP_ID);
    item.id = id.into();
    item.browser_space_id = Some(space.into());
    item
}

#[test]
fn global_spaces_are_standalone_and_survive_the_last_icon() {
    let dir = temp_dir("global-spaces");
    let create = |name: &str| {
        identities::create(
            &dir,
            identities::IdentityCreatePayload {
                scope: IdentityScope::Global,
                name: name.into(),
                description: String::new(),
                url: String::new(),
            },
        )
        .expect("create global space")
    };
    let work = create("工作");
    let home = create("个人");
    assert_ne!(
        identity_dir(&dir, &work).unwrap(),
        identity_dir(&dir, &home).unwrap()
    );
    assert!(workspace_view(&dir).unwrap().items.is_empty());
    items::add(&dir, binding("a", "https://a.example", &work)).unwrap();
    items::add(&dir, binding("b", "https://b.example", &work)).unwrap();
    items::add(&dir, binding("c", "https://a.example", &home)).unwrap();
    assert!(identities::remove_space(&dir, &work).is_err());
    assert!(identities::remove_space(&dir, "").is_err());
    identities::save(
        &dir,
        identities::IdentitySavePayload {
            space_id: work.clone(),
            name: "新名称".into(),
            description: "备注".into(),
        },
    )
    .unwrap();
    let list = identities::list(&dir).unwrap();
    let entry = list.iter().find(|entry| entry.space_id == work).unwrap();
    assert_eq!(entry.used_by.len(), 2);
    assert_eq!(entry.scope, IdentityScope::Global);
    assert!(entry.url.is_empty());
    assert_eq!(entry.name, "新名称");
    items::update(&dir, binding("b", "https://b.example", "")).unwrap();
    items::remove(&dir, "a", true).unwrap();
    let list = identities::list(&dir).unwrap();
    let entry = list.iter().find(|entry| entry.space_id == work).unwrap();
    assert!(entry.used_by.is_empty());
    assert_eq!(entry.description, "备注");
    items::update(&dir, binding("b", "https://b.example", &work)).unwrap();
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn site_reuse_checks_host_on_both_add_and_update() {
    let dir = temp_dir("site-scope");
    let site = identities::create(
        &dir,
        identities::IdentityCreatePayload::site("本站", "https://SITE.example:443/path?q=x"),
    )
    .unwrap();
    items::add(&dir, binding("a", "http://site.example/page", &site)).unwrap();
    for url in [
        "https://other.example",
        "https://sub.site.example",
        "https://site.example:8443",
    ] {
        assert!(items::add(&dir, binding("b", url, &site)).is_err());
        assert!(items::update(&dir, binding("a", url, &site)).is_err());
    }
    assert!(items::add(&dir, binding("d", "https://site.example", "missing")).is_err());
    assert!(
        identities::create(&dir, identities::IdentityCreatePayload::site("无网址", "")).is_err()
    );
    let view = workspace_view(&dir).unwrap();
    assert_eq!(view.items.len(), 1);
    assert_eq!(view.items[0].target.url, "http://site.example/page");
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn legacy_profiles_stay_site_scoped_and_invalid_metadata_is_not_overwritten() {
    let dir = temp_dir("legacy-scope");
    let legacy = identity_dir(&dir, "old").unwrap();
    std::fs::create_dir_all(&legacy).unwrap();
    let path = legacy.join("identity.json");
    std::fs::write(
        &path,
        r#"{"name":"旧空间","url":"https://site.example/old"}"#,
    )
    .unwrap();
    let listed = identities::list(&dir).unwrap();
    assert_eq!(listed[0].scope, IdentityScope::Site);
    items::add(&dir, binding("a", "https://site.example/new", "old")).unwrap();
    assert!(items::add(&dir, binding("b", "https://other.example", "old")).is_err());
    std::fs::write(&path, "invalid").unwrap();
    assert!(read_identity_meta(&dir, "old").is_err());
    assert!(items::remove(&dir, "a", true).is_err());
    assert_eq!(std::fs::read_to_string(&path).unwrap(), "invalid");
    let _ = std::fs::remove_dir_all(&dir);
}
