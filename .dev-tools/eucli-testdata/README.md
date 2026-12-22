> 归属：[开发工具](../README.md)

# eucli-testdata：webview 测试数据生成器

开发期测试数据生成器：在独立目录里生成可重复、可核验的 `webview` 数据目录，覆盖空收藏引导态、展示态收藏、大规模书签、定向注入与冻结异常样本。纯 Node ESM 实现，零第三方依赖，不修改产品源码、`package.json` 或 `pnpm-lock.yaml`。

全部 5 颗主题原子（`base` + 4 主题）与 3 套自由叠层封装均已挂载：

- 预设：`fresh-empty`、`showcase`、`stress-collections`；
- 主题：`base`、`bulk-bookmarks`、`collections-showcase`、`corrupt-and-legacy`、`custom-inject`。

## 快速开始

在仓库根运行：

```powershell
node .dev-tools/eucli-testdata/cli.mjs list --json
node .dev-tools/eucli-testdata/cli.mjs generate --out "$env:TEMP\webview-demo" --preset showcase
node .dev-tools/eucli-testdata/cli.mjs generate --out "$env:TEMP\webview-demo" --append --topics custom-inject --custom-json '{"settings":{"message":"demo"}}'
node .dev-tools/eucli-testdata/cli.mjs clean --out "$env:TEMP\webview-demo" --json
```

`generate` 的常用参数：

| 参数 | 说明 |
| --- | --- |
| `--out <dir>` | 输出目录，必填；必须是仓库之外的安全目录 |
| `--root <dir>` | 仓库根，缺省时从工具所在位置向上定位 |
| `--preset <name>` | 预设名称；与 `--topics` 同时给出时先预设后显式去重合并 |
| `--topics <a,b>` | 主题名称列表，逗号分隔 |
| `--seed <int>` | 随机种子，默认 `20261211` |
| `--scale <int>` | 生成规模，默认 `1`，必须 `>= 1` |
| `--reset` | 清空并重建本工具生成的目录 |
| `--append` | 在已有生成目录追加批次 |
| `--custom-file <path>` | 读取自定义规格原文 |
| `--custom-json <json>` | 直接提供自定义规格原文 |
| `--json` | 以 JSON 输出结果 |

`--reset` 与 `--append` 互斥；`--custom-file` 与 `--custom-json` 互斥。退出码：成功 `0`，运行失败 `1`，参数错误 `2`。`clean --json` 额外返回 `removed`，表示目录是否真的从文件系统消失。

## 预设（自由叠层封装）

封装只声明主题组合与主题缺省值，不携带生成逻辑；`base` 由引擎自动前置，无需写入封装。

| 预设 | 主题组合 | 用途 |
| --- | --- | --- |
| `fresh-empty` | 仅引擎自动前置的 `base` | 空收藏 + 默认侧车配置 |
| `showcase` | `collections-showcase` | 多分组 / 容器 / 书签 / 壁纸与设置演示态 |
| `stress-collections` | `collections-showcase`、`bulk-bookmarks` | 展示态之上叠加大规模书签压力态 |

## 主题原子

| 主题 | 类别 | 落盘模式 | 职责 |
| --- | --- | --- | --- |
| `base` | base | 常规 | 双端契约版本核验：`_meta.json`、`_migrations.json`、`settings.json` 与合法默认 `collections.json`；`--append` 时只核验并复用 |
| `collections-showcase` | curated | 常规 | 多分组、Web URL 条目、收纳夹、桌面网格、`uiState`、壁纸与图片图标资产 |
| `bulk-bookmarks` | synthetic | 常规 | 由 `--scale` 线性放缩的确定性分组与 Web 收藏条目 |
| `custom-inject` | custom | 常规 | 按 JSON 规格定向注入自定义分组 / 书签条目 / `settings.message` |
| `corrupt-and-legacy` | legacy | standaloneRaw | 冻结损坏与高版本样本，独立成批，禁止 `--append` 或与常规主题混跑 |

`corrupt-and-legacy` 在 `<outDir>/` 下生成 4 个隔离变体目录：

- `future-collections/`：`collections.json` 的 `dataVersion = 999`，命中 Rust 高版本拒绝；
- `corrupt-collections/`：截断的 `collections.json`，命中 JSON 解析失败；
- `legacy-bookmarks/`：仅含旧版 `bookmarks.json`，匹配 `src-tauri/src/collections/migration.rs` 输入格式；
- `corrupt-settings/`：截断的 `settings.json`，命中 Go 侧车 JSON 解析失败。

可通过 `--custom-json '{"variant":"future-collections"}'` 只生成指定变体，`all-variants` 或空字符串生成全部。

## custom-inject 规格

```json
{
  "settings": { "message": "webview custom marker" },
  "collections": {
    "groups": [{ "id": "custom-group", "name": "自定义分组" }],
    "items": [
      {
        "id": "custom-item",
        "name": "自定义条目",
        "url": "https://example.com/custom",
        "groupId": "custom-group"
      }
    ]
  }
}
```

- `settings` 与 `collections` 至少提供一项；未知顶层 / 嵌套字段、空名称、非法网址、未知分组与收纳夹一律显式报错；
- `id` 省略时按批次派生；显式 `id` 已存在时按既有条目标识去重，重复 `--append` 不会制造重复条目；
- 条目未给 `groupId` 时落入规格内首个分组，否则落入当前首个分组。

## 输出结构

常规主题在 `fresh` / `reset` 批次写入：

```text
<outDir>/
  .testdata-manifest.json
  _meta.json
  _migrations.json
  settings.json
  collections.json
  assets/
    icons/          # collections-showcase 写入的图片图标（如有）
    wallpapers/     # collections-showcase 写入的壁纸
```

- `_meta.json`：`schemaVersion`、`dataVersion`、`updatedAt`；
- `_migrations.json`：`schemaVersion`、`dataVersion`、`applied: []`；
- `settings.json`：与 `backend-go/main.go` 的 `appSettings` 完全对齐；
- `collections.json`：与 `src-tauri/src/collections/model.rs` 的 `CollectionsDoc` 完全对齐（分组、条目、收纳夹、桌面状态与 `uiState`）；
- `assets/`：内容哈希寻址的 1×1 RGBA PNG，资产标识满足 `icons|wallpapers/<40 位小写十六进制>.png`。

`append` 批次的 `base` 只核验双端契约版本与既有基底文件，随后原样复用；其余主题按各自语义合并，批次前缀保证新增标识与名称互不冲突。

清单 `.testdata-manifest.json` 由本工具独占维护：

```json
{
  "tool": "webview-testdata",
  "schemaVersion": 1,
  "contract": {
    "go": { "schemaVersion": 1, "dataVersion": 1 },
    "collections": { "schemaVersion": 1, "dataVersion": 2 }
  },
  "batches": [
    {
      "batchIndex": 1,
      "batchPrefix": "b001",
      "mode": "fresh",
      "seed": 20261211,
      "scale": 1,
      "preset": "showcase",
      "topics": ["base", "collections-showcase"],
      "counts": { "base": { "meta": 1, "migrations": 1, "settings": 1, "collections": 1 } }
    }
  ]
}
```

清单采用同目录临时文件 + 原子重命名落盘，任何字段不合法都会立即抛错。

## 数据契约来源

所有文件名、字段名与版本数字均以本仓真实源码为准，生成器不硬编码版本整数：

- `backend-go/main.go`：`dataSchemaVersion`、`dataVersion`、`settings.json`（`appSettings`）、`_meta.json`、`_migrations.json`；
- `src-tauri/src/collections/model.rs`：`SCHEMA_VERSION`、`DATA_VERSION` 与 `CollectionsDoc` / `WorkspaceView` 字段（`#[serde(rename_all = "camelCase")]`）；
- `src-tauri/src/collections/store.rs`：`collections.json` 文件名、v1→v2 迁移与高版本拒绝语义；
- `src-tauri/src/collections/migration.rs`：旧版 `bookmarks.json` 迁移输入格式；
- `src-tauri/src/collections/assets.rs`：资产目录与内容哈希寻址命名规则。

`engine/paths.mjs` 在每次运行时解析 `backend-go/main.go` 的两个整数常量与 `model.rs` 的 `SCHEMA_VERSION` / `DATA_VERSION`；分支升级数据版本后生成器自动跟随。

## 确定性

- 批次基准时间固定为 `Date.UTC(2026, 0, 1) + batchIndex * 86400000`，绝不读取当前时钟；
- 每个主题的伪随机源由 `(seed, batchIndex, topicName)` 经 FNV-1a 与 mulberry32 派生，相同输入产出逐位一致的序列；
- 相同参数在两个独立目录生成的产物逐字节一致；
- PNG 资产按内容哈希寻址，跨批次相同内容复用同一文件。

## 安全守则

- 输出目录必须先消解已存在祖先目录的符号链接，并严格拒绝仓库根、仓库内任意子路径、仓库上级目录、当前工作目录、文件系统根目录与当前用户主目录；
- `fresh` 只接受不存在或为空的目录；
- `reset` 只接受空目录或带本工具合法清单的生成器目录；
- `append` 要求合法清单且双端数据契约版本与当前源码一致；
- `clean` 只删除带本工具合法清单的目录，普通目录与外来清单一律拒绝；
- `fresh` / `reset` 在新建目录后若主题失败，自动回滚删除，不留半成品。

## 目录与模块

```text
.dev-tools/eucli-testdata/
  cli.mjs                    CLI 入口：挂载全部主题与预设
  presets.mjs                新增 2 套自由叠层封装
  engine/
    errors.mjs               统一错误类型
    validation.mjs           共享值校验
    atomic-file.mjs          原子落盘
    paths.mjs                仓库根定位、双端契约版本读取、输出目录守卫
    prng.mjs                 确定性伪随机源
    manifest.mjs             清单结构与读写
    lifecycle.mjs            fresh / reset / append / clean 生命周期
    go-io.mjs                侧车契约文件读写与版本核验
    collections-io.mjs       收藏文档校验、资产寻址与领域工具
    png.mjs                  零依赖 PNG 二进制构造
    runner.mjs               批次上下文与主题编排
  topics/
    base.mjs                 必备基底主题
    collections-showcase.mjs 展示态收藏主题
    bulk-bookmarks.mjs       确定性批量书签主题
    custom-inject.mjs        定向注入主题
    corrupt-and-legacy.mjs   冻结损坏与历史迁移样本主题
  tests/                     node:test 单测
```

## 主题接口

```js
{
  name: 'topic-name',
  category: 'base' | 'curated' | 'synthetic' | 'custom' | 'legacy',
  description: '主题说明',
  standaloneRaw: false,
  generate(context) {
    return { counts: { metric: 1 }, notes: ['可选说明'] }
  },
}
```

- `context` 携带 `outDir`、`repoRoot`、`contract`、`seed`、`batchIndex`、`batchPrefix`、`scale`、`mode`、`baseTimeMs`、`baseTimeISO`、`rng`、`customSpecRaw` 与跨主题共享的 `state`；
- `generate` 返回对象可省略；`counts` 为可选的非负整数指标表，`notes` 为可选的字符串说明数组；
- `standaloneRaw: true` 的主题不前置 `base`，且禁止与常规主题混跑、禁止用于 `--append`；
- 预设对象为 `{ name, description, topics, defaults? }`，`defaults` 会以浅拷贝写入共享的 `context.state.presetDefaults`。

## 验证

```text
node .dev-tools/eucli-testdata/cli.mjs list --json
node --test ".dev-tools/eucli-testdata/tests/**/*.test.mjs" ".dev-tools/general-verification-tools/verify-testdata/**/*.test.mjs"
node .dev-tools/general-verification-tools/verify-testdata/run.mjs
```

单测覆盖受保护路径守卫、完整生命周期（`fresh` / `reset` / `append` / `clean` / 失败回滚）、逐字节确定性、非生成器目录拒绝、版本不匹配拒绝、`standaloneRaw` 约束、预设展开与叠加去重、各主题产物合法性（含 PNG 文件头）与 CLI 退出码（`0` / `1` / `2`）；`verify-testdata` 覆盖仓内自隔离会话、真实侧车 IPC、真实开发收藏桥接、冻结样本反证与 `clean` 安全回收。
