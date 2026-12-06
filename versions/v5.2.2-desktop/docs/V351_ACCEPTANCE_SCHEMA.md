# v3.5.1 验收字段约定

证据目录为 `artifacts/v351-course-card-display-20261110`。`ACCEPTANCE_SCHEMA_DRAFT.json` 仅为待填写模板，`accepted` 为 `false`，不表示已通过。不得用模板替代真实检查结果。

`BASELINE.json` 必须包含 `version: 3.5.1`、`baseVersion: 3.5.0`、149 条 `files` 路径到 SHA-256 的映射，以及旧桌面 ZIP 和移动 APK 的 `desktopPackageSHA256`、`mobilePackageSHA256`。脚本检查旧源码与两份安装包未变化，当前路径集合精确相同，且仅 App.tsx 与 TutorialPage.module.css 有变化；CSS 必须精确等于原文件四处通用按钮选择器的限定替换。

`FINAL_SOURCE_FREEZE.json` 必须包含 `version: 3.5.1`、`files`（当前 149 条源码与公开资源 SHA-256）及 `distFiles`（相对 dist 的全部产物 SHA-256）。在源码和桌面构建冻结后生成。所有 public 资源必须与 dist 内对应文件哈希一致。

`FINAL_ACCEPTANCE.json` 必须包含以下字段：

- `version`：字符串 `3.5.1`。
- `accepted`：所有检查通过后才设为 `true`。
- `training` 与 `newMotherDeals`：均为数值 `0`。
- `lessonContentUnchanged` 与 `aiRuntimeUnchanged`：均为 `true`。
- `checks`：`visualRegression`、`cardStyleStates`、`normalTable`、`changedTypecheck`、`desktopBuild`、`mobileAssets` 六项均为 `true`。
- `receipts`：至少六条相对证据目录的文件路径到 SHA-256 的映射，必须包含 `FINAL_SOURCE_FREEZE.json`，其余收据必须对应实际执行的质量检查。截图可作为收据或由检查收据列出。

建议视觉收据记录：修复前与修复后实际课程入口、截图路径及哈希、红黑花色计算字色与背景、正常及禁用牌透明度、明手、全程教学练习与第四张牌停留、普通牌桌。改动相关类型检查和桌面构建应记录真实命令、退出码与日志；移动端应记录冻结后实际入口及其资源哈希比对。不得把 v3.5.0 历史检查标记为本次重跑。

验收不得包含 `archive`、`archiveSHA256`、`zipSHA256`、`desktopPackageSHA256` 或 `FINAL_DELIVERY.json` 顶层字段；`receipts` 不得引用 FINAL_ACCEPTANCE.json 或 FINAL_DELIVERY.json。验收必须在打包前完成。打包后由脚本单独生成外置 FINAL_DELIVERY.json，包含 ZIP 哈希、CRC 与逐文件哈希验证结果、验收哈希及清单哈希。

`npm run verify:release -- --source-only` 只检查源码范围与旧版本保留，不执行构建、测试或完整验收；`npm run verify:release` 检查全部门禁；`npm run package` 仅在全部门禁通过后打包。控制台输出应重定向至证据目录以外，避免正在生成的日志被打入 ZIP。
