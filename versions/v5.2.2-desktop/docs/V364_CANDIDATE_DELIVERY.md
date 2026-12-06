# v3.6.4 候选构建与桌面交付

本流程仅适用于独立候选目录，不修改正式 v3.6.2，不训练、不新增母牌、不调用 DD reference 选择实际出牌。构建通过不等于最终验收或牌力收益成立。所有命令在候选根目录执行。

## 构建与保全

`npm run build` 顺序执行修改文件限定检查与 Vite 构建。语义检查只针对 client、worker、新 wrapper、资格判定及选择器声明；App 与 Vite 的版本改动只做语法检查和原字节替换核对。没有执行全量 TypeScript 诊断。构建复用既有 node_modules 和既有 DDS loader，不安装依赖，不重写源码。config runner 与候选自己的缓存路径避免写入共享依赖。

检查和构建收据分别为 `artifacts/v364-public-planning/CHANGED_TYPECHECK.json`、`DESKTOP_BUILD.json`。已有收据或 dist 会拒绝覆盖；如需新一代结果，应先由负责人明确保全并安排新的验收世代，不能删除旧证据后伪作首次构建。

本次首次构建曾在启动工具子进程时遇到 spawn EPERM，未生成 dist；随后在已授权候选范围内获准执行，实际构建通过。Vite 报告原 DDS 的 module 浏览器外置、既有动态导入与较大 chunk 提示；这些提示不是浏览器实测通过的证据。浏览器 compiled worker 另由独立收据确认。

## 只读核对与候选封存

`npm run verify:source`：依据 `SOURCE_POLICY.json` 比较候选 src/public 的完整哈希，确认正式基线未变、public 模型和正式核心保留。

`npm run verify:build`：在上述核对外验证限定类型检查与构建收据、全部 dist 哈希、public 资产逐字节一致及 bundled worker 的静态接入。输出中的 accepted 仍为 false。

`npm run freeze:candidate`：通过 build-only 后，以独占创建方式写 `FINAL_SOURCE_FREEZE.json`，封存 src/public/dist/scripts/tests/docs/vendor、必要配置、README 与启动文件。此步骤只封候选，不创建 FINAL_ACCEPTANCE，不宣称收益。

## 最终验收门槛

负责人单独审查实际结果后，才可创建 `artifacts/v364-public-planning/FINAL_ACCEPTANCE.json`。顶层须有以下字段：version 为 3.6.4，accepted 为 true，training 与 newMotherDeals 为 0，ddReferenceUsedForSelection 为 false。checks 中以下项目全部为 true：changedTypecheck、desktopBuild、bundledWorker、modelHashes、productionSelectionParity、paired96、browserPlayWorker、stepLimit、scopePreserved。

receipts 是相对候选根目录的规范路径到 SHA-256 的映射；文件必须保存在本候选 `artifacts/v364-public-planning/` 内，可有子目录。不得引用 FINAL_ACCEPTANCE 自身或 FINAL_DELIVERY，避免循环哈希。至少 7 份证据，且必须包括 SOURCE_POLICY.json、CHANGED_TYPECHECK.json、DESKTOP_BUILD.json、FINAL_SOURCE_FREEZE.json；另须绑定独立的生产路径一致性、完整配对对比、浏览器 worker、客户端恢复及时限等实际收据。仅字段存在不能代替负责人的证据审查。

## 桌面打包与包验证

`npm run verify:release`：只读复核源码、构建、封存与 accepted 门槛。任何绑定失效、文件变化或结论缺失即拒绝，不运行训练、牌局或构建。

`npm run package`：先调用上述完整验证，随后创建 `release/BridgeLab-v3.6.4-desktop.zip`、同名 `.sha256` 及证据目录的 FINAL_DELIVERY.json。压缩包包含封存交付内容、实际验收收据、FINAL_ACCEPTANCE 和 release-manifest.json；不含 node_modules、缓存、用户数据、旧构建目录或交付回执自身。写入前后比对全部源哈希，写入后核对 CRC、包内清单和逐文件 SHA-256。已有包、旁置校验和或交付记录会拒绝覆盖。

`python scripts/verify-v364-delivery.py --archive release/BridgeLab-v3.6.4-desktop.zip`：无需相邻正式源码，也不运行游戏，即可复核 ZIP、清单、文件哈希、验收收据绑定与旁置 SHA-256。此模式确认包完整性，不能代替源保全、浏览器运行或牌力验收。

本桌面脚本不构建或验证 Android，不操作 AVD。移动交付应使用自己的编译、资源同源、签名与安装验收证据。
