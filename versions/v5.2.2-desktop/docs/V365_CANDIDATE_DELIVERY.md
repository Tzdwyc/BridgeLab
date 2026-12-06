# v3.6.5 桌面候选交付约束

正式基线固定为相邻的 v3.6.4-desktop。候选独立复制源码、配置、脚本、测试、文档、public 与 vendor，排除 node_modules、dist、release、artifacts、缓存及 .git。原正式全清单、AI/SL/叫牌/模型哈希与原交付包哈希保存在项目实验目录 integration-desktop/BASELINE_V364_SHA256.json。准备过程不改变正式目录或当前运行绑定。

当前 SOURCE_POLICY.json 的 integrationComplete 为 true，最终 v002 已按审查 SHA 集成并获准候选构建。集成仅更新本候选的 worker wrapper、新增 src/ai/long-suit-entry 选择器，并明确重封完整 sourceFiles；现有 public-planning 证书实现和原 SL 不改。界面源码严格等于 v364 字节内容中的版本号替换。已有证书优先；正式建议只调用一次，禁止为接入新选择器修改叫牌、模型或原打牌核心。

本候选全部证据位于 artifacts/v365-long-suit-entry。PLANNER_INTEGRATION.json 须声明 version 为 3.6.5、baselineVersion 为 3.6.4、status 为 reviewed-for-candidate-build、workerWrapperOnly 与 oldCertificatePriority 为 true、training 与 newMotherDeals 为 0、ddReferenceUsedForSelection 为 false。plannerSourceSHA256 绑定新选择器完整相对路径及 SHA；bundledWorkerMarkers 非空并列出实际打包可见的稳定标识；semanticFiles 可列出新增类型声明。此记录只批准候选构建，不代表牌力或最终验收。

`npm run build` 顺序运行修改文件限定检查和直接 Vite 构建。不调用全量 legacy tsc；App 与 Vite 元数据只做语法检查，其余限定集做语义检查。已有检查收据、dist 或构建记录拒绝覆盖。构建前只读核对 SOURCE_POLICY、原正式源码与模型、集成 SHA；构建后核对源与 public 未改、dist 全清单、所有 public 原哈希与唯一 bundled play worker。缓存仅在候选证据目录，Vite configLoader 使用 runner，不写共享 node_modules。

`npm run verify:source` 只读复核准备或集成后的源码。`npm run verify:build` 额外核对限定类型检查、集成及构建收据绑定。`npm run freeze:candidate` 独占创建 FINAL_SOURCE_FREEZE.json，只封存候选，不授予验收。`npm run verify:release` 需要负责人基于真实证据另行签发 FINAL_ACCEPTANCE.json。

FINAL_ACCEPTANCE 须为 version 3.6.5、accepted true、training 0、newMotherDeals 0、ddReferenceUsedForSelection false。checks 必须全部为 true：changedTypecheck、desktopBuild、bundledWorker、modelHashes、productionSelectionParity、paired96、browserPlayWorker、stepLimit、scopePreserved、oldCertificatePriority、longSuitEntryScope、attributableRescue、outcomeGatesPassed、newFailuresReviewed。receipts 至少绑定 SOURCE_POLICY、PLANNER_INTEGRATION、CHANGED_TYPECHECK、DESKTOP_BUILD、FINAL_SOURCE_FREEZE 及独立路径一致性、完整配对、浏览器与时限证据的 SHA。配对证据须符合本次实验已批准的实际门槛，不能仅填写布尔值替代审查。

`npm run package` 先执行只读完整验收，再独占创建 release/BridgeLab-v3.6.5-desktop.zip、.sha256 及 FINAL_DELIVERY.json。ZIP 包含冻结交付清单、已绑定验收收据和 FINAL_ACCEPTANCE；不含共享依赖、缓存、旧产物或交付回执自身。写入前后逐文件核对 SHA，写后核对 CRC、清单、逐文件大小与 SHA。缺 FINAL_ACCEPTANCE 立即拒绝，不构建、不训练、不自动接受。

`python scripts/verify-v365-delivery.py --archive release/BridgeLab-v3.6.5-desktop.zip` 可独立核对 ZIP 与旁置 SHA；包完整性不替代浏览器、牌力或物理设备验证。桌面同步与当前运行绑定切换必须等真实验收及交付完成，此准备步骤没有执行切换。

本次批准的结果门槛为相对 A/B 净成约增加、总 IMP 非负、至少 10 IMP 的大亏损为零、保护牌不失分；新增失败逐条审查，不能擅自增加零新增宕约的硬门槛。v002 完整同 96 对照尚未执行，候选构建不能授予正式验收。
