# v3.5.0 交付冻结字段

本文是交付脚本的字段契约，不是已通过验收的声明。冻结后请勿改动源文件、测试、脚本、文档或已纳入收据的证据；如需改动，重新构建、验证并冻结。

证据目录为 `artifacts/v350-tutorial-signals-20261110`。

`FINAL_SOURCE_FREEZE.json` 必需字段：

- `version` 为 `3.5.0`。
- `files` 是全部 `src/` 和 `public/` 文件的相对路径到 SHA-256 的映射。
- `distFiles` 是全部 `dist/` 文件以 dist 为根的相对路径到 SHA-256 的映射。

`FINAL_ACCEPTANCE.json` 必需字段：

- `version` 为 `3.5.0`，`accepted` 为 true。
- `training` 为 0；`newMotherDeals` 为 0，专指新增研究、训练、评估母牌。
- `teachingPracticeBoards` 为 40，专指教学练习牌局实例，不声称 40 副独立牌。
- `signalsAdopted` 和 `signals96Run` 均为 false，`aiRuntimeUnchanged` 为 true。
- `checks` 中 `tutorialTests`、`courseReview`、`signalsDisposition`、`changedTypecheck`、`desktopBuild`、`desktopUI`、`mobileAssets` 均为 true，且应基于实际验证结果填写。`mobileAssets` 是移动端内置网页资源检查，不是实体手机验收。
- `receipts` 是证据目录内相对路径到 SHA-256 的映射，至少七项，包含 `FINAL_SOURCE_FREEZE.json` 与实际课程测试、独立复核、信号结论、类型检查、构建、界面及移动资源证据；一份收据可以覆盖多项检查。

最终验收先于打包，不包含 ZIP 哈希、桌面包哈希或 `FINAL_DELIVERY.json`，也不引用验收本身。脚本仅接受既有源文件 `src/ui/App.tsx`、`src/ui/App.module.css`、`src/ui/MatchPages.tsx` 的变化，以及新增 `src/tutorial/**`、`src/ui/TutorialPage.tsx`、`src/ui/TutorialPage.module.css`、`src/ui/TutorialBoundary.tsx`。其余源文件及所有 public 资源必须与封存的 v3.4.0 基线逐字节相同。

`npm run verify:release -- --source-only` 只检查基线、旧安装包、版本与源文件范围，不要求移动端验收，也不声称已可发布。完整验证还检查最终冻结、验收收据、dist 哈希与构建时序。

`npm run package` 先执行完整只读验证，再生成桌面 ZIP、SHA-256 文件和外部 `FINAL_DELIVERY.json`。已有同名输出会导致停止，避免覆盖。外部交付收据不进入 ZIP 或最终验收，以免哈希循环。打包和验证的终端重定向日志应写在证据目录之外；打包会收录该目录内已有的合适证据文件，不能把正在写入的日志作为输入。
