//! 自定义登录空间：列表 / 创建 / 保存 / 删除。内置空间没有自定义目录。
//!
//! 登录信息的事实源是空间目录及其元数据文件；使用关系由工作区条目引用派生。

use std::collections::HashMap;
use std::path::Path;

use serde::Deserialize;

use crate::browser_data::{self, IdentityMeta, IdentityScope};
use crate::collections::login_spaces;
pub use crate::collections::login_spaces::CreateSpace as IdentityCreatePayload;
use crate::collections::store::workspace_view;

pub fn create(data_dir: &Path, payload: IdentityCreatePayload) -> Result<String, String> {
    login_spaces::create(data_dir, &workspace_view(data_dir)?.items, payload)
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IdentitySavePayload {
    pub space_id: String,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub description: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IdentitySpacePayload {
    pub space_id: String,
}

/// 使用某条登录信息的图标。
#[derive(Debug, serde::Serialize)]
pub struct IdentityUsage {
    pub id: String,
    pub name: String,
}

/// 一条自定义登录空间（含使用关系）。
#[derive(Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IdentityInfo {
    pub scope: IdentityScope,
    pub space_id: String,
    pub name: String,
    pub url: String,
    pub description: String,
    pub created_at_ms: i64,
    pub used_by: Vec<IdentityUsage>,
}

/// 早期空间目录可能缺少资料或创建时间。损坏的文件由读取层明确报错。
fn existing_meta(data_dir: &Path, id: &str) -> Result<IdentityMeta, String> {
    let mut meta = browser_data::read_identity_meta(data_dir, id)?.unwrap_or_default();
    if meta.created_at_ms <= 0 {
        meta.created_at_ms = browser_data::identity_dir_created_ms(data_dir, id);
    }
    Ok(meta)
}

pub fn list(data_dir: &Path) -> Result<Vec<IdentityInfo>, String> {
    let mut usage = HashMap::<String, Vec<IdentityUsage>>::new();
    for item in workspace_view(data_dir)?.items {
        if !item.browser_space_id.is_empty() {
            usage
                .entry(item.browser_space_id)
                .or_default()
                .push(IdentityUsage {
                    id: item.id,
                    name: item.name,
                });
        }
    }
    let mut identities = Vec::new();
    for space_id in browser_data::list_identity_spaces(data_dir)? {
        let meta = existing_meta(data_dir, &space_id)?;
        identities.push(IdentityInfo {
            used_by: usage.remove(&space_id).unwrap_or_default(),
            space_id,
            scope: meta.scope,
            name: meta.name,
            url: meta.url,
            description: meta.description,
            created_at_ms: meta.created_at_ms,
        });
    }
    Ok(identities)
}

/// 保存登录信息的名称与描述（保留来源网址与创建时间）。
pub fn save(data_dir: &Path, payload: IdentitySavePayload) -> Result<(), String> {
    let space_id = payload.space_id.trim();
    if !browser_data::is_safe_space_id(space_id) {
        return Err(format!("非法浏览器空间标识: {space_id}"));
    }
    let dir = browser_data::identity_dir(data_dir, space_id)?;
    if !dir.is_dir() {
        return Err(format!("登录空间不存在: {space_id}"));
    }
    let (name, description) = login_spaces::details(&payload.name, &payload.description)?;
    let mut meta = existing_meta(data_dir, space_id)?;
    meta.name = name;
    meta.description = description;
    browser_data::write_identity_meta(data_dir, space_id, &meta)
}

/// 清理登录空间需要关闭相关页面。
pub fn remove(
    app: &tauri::AppHandle,
    data_dir: &Path,
    payload: IdentitySpacePayload,
) -> Result<(), String> {
    let space_id = payload.space_id.trim().to_string();
    if !browser_data::is_safe_space_id(&space_id) {
        return Err(format!("非法浏览器空间标识: {space_id}"));
    }
    if crate::browser_stack::pages_payload(app)
        .pages
        .iter()
        .any(|page| page.space_id == space_id)
    {
        return Err("请关闭正在使用这个登录空间的网页后重试".to_string());
    }
    remove_space(data_dir, &space_id)
}

/// 站点沿用清空后保留图标身份的行为；全局空间须解绑后才能移除。
pub fn remove_space(data_dir: &Path, space_id: &str) -> Result<(), String> {
    let dir = browser_data::identity_dir(data_dir, space_id)?;
    if browser_data::read_identity_meta(data_dir, space_id)?
        .is_some_and(|m| m.scope == IdentityScope::Global)
        && workspace_view(data_dir)?
            .items
            .iter()
            .any(|item| item.browser_space_id == space_id)
    {
        return Err("仍有图标使用这个全局空间，请更改这些图标的登录空间后重试".into());
    }
    std::fs::remove_dir_all(&dir).map_err(|e| format!("删除登录空间失败: {e}"))
}
