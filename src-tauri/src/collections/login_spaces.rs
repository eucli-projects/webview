//! 图标绑定规则只在保存时生效，不拦截浏览器中的导航。
use std::path::Path;

use crate::browser_data::{self, IdentityMeta, IdentityScope};
use crate::collections::model::{now_ms, trim_max, CollectionItem};

const NAME_LIMIT: usize = 80;
const DESCRIPTION_LIMIT: usize = 200;

#[derive(Debug, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateSpace {
    pub scope: IdentityScope,
    pub name: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub url: String,
}

impl CreateSpace {
    pub fn site(name: &str, url: &str) -> Self {
        Self {
            scope: IdentityScope::Site,
            name: name.to_string(),
            description: String::new(),
            url: url.to_string(),
        }
    }

    fn metadata(self) -> Result<IdentityMeta, String> {
        let url = match self.scope {
            IdentityScope::Global => String::new(),
            // 只需站点来源，避免把页面路径和查询参数带入新空间资料。
            IdentityScope::Site => site_url(&self.url)?.origin().ascii_serialization(),
        };
        let (name, description) = details(&self.name, &self.description)?;
        Ok(IdentityMeta {
            scope: self.scope,
            name,
            description,
            url,
            created_at_ms: now_ms(),
        })
    }
}

pub fn details(name: &str, description: &str) -> Result<(String, String), String> {
    let name = trim_max(name, NAME_LIMIT);
    if name.is_empty() {
        return Err("登录空间名称不能为空".into());
    }
    Ok((name, trim_max(description, DESCRIPTION_LIMIT)))
}

fn site_url(value: &str) -> Result<url::Url, String> {
    url::Url::parse(value.trim())
        .ok()
        .filter(|url| matches!(url.scheme(), "http" | "https") && url.has_host())
        .ok_or_else(|| "站点空间需要有效的 HTTP 或 HTTPS 网址".into())
}

/// 与前端 URL.host 一致：主机名及非默认端口，不比较路径或协议。
fn same_site(a: &str, b: &str) -> bool {
    let (Ok(a), Ok(b)) = (site_url(a), site_url(b)) else {
        return false;
    };
    a.host() == b.host() && a.port() == b.port()
}

/// 在收藏写锁下分配。未被图标引用的目录、只有旧图标引用的标识均不可复用。
pub fn create(
    data_dir: &Path,
    items: &[CollectionItem],
    input: CreateSpace,
) -> Result<String, String> {
    let meta = input.metadata()?;
    let mut ms = meta.created_at_ms;
    loop {
        let id = format!("space-{ms}");
        let dir = browser_data::identity_dir(data_dir, &id)?;
        if !items.iter().any(|item| item.browser_space_id == id)
            && !dir
                .try_exists()
                .map_err(|e| format!("检查登录空间失败: {e}"))?
        {
            browser_data::write_identity_meta(data_dir, &id, &meta)?;
            return Ok(id);
        }
        ms += 1;
    }
}

/// 旧版允许清空站点数据后继续保留图标身份，原图标重新打开时重建站点资料。
pub fn ensure_item_space(data_dir: &Path, item: &CollectionItem) -> Result<(), String> {
    let id = &item.browser_space_id;
    if !id.is_empty() && browser_data::read_identity_meta(data_dir, id)?.is_none() {
        let meta = CreateSpace::site(&item.name, &item.target.url).metadata()?;
        browser_data::write_identity_meta(data_dir, id, &meta)?;
    }
    Ok(())
}

pub fn validate_binding(
    data_dir: &Path,
    id: &str,
    url: &str,
    previous: Option<&CollectionItem>,
) -> Result<(), String> {
    if id.is_empty() {
        return Ok(());
    }
    // 旧图标原站点、原绑定可原样保存；改网址换站或换绑时必须按当前范围判断。
    if previous.is_some_and(|item| item.browser_space_id == id && same_site(&item.target.url, url))
    {
        return Ok(());
    }
    let meta = browser_data::read_identity_meta(data_dir, id)?
        .ok_or_else(|| "登录空间不存在，请重新选择".to_string())?;
    if meta.scope == IdentityScope::Site && !same_site(&meta.url, url) {
        return Err("所选站点空间与网址不匹配，请重新选择登录空间".into());
    }
    Ok(())
}
