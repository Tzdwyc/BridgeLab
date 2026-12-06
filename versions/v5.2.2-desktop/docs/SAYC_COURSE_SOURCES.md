# SAYC 叫牌课程：来源与校核说明

核对日期：2026-11-10。对应 `src/tutorial/content/sayc.ts` 的 `b01`–`b20`，每课一个例题、四道练习与一副完整教学牌局。中文讲解、问题、选项反馈和牌局由本项目重新编写；没有复制来源的牌例或长段原文。

## 来源标识

| sourceId | 一手来源及链接 | 用途 |
| --- | --- | --- |
| `sayc-booklet` | ACBL，*SAYC System Booklet*，修订于 2006-01。[官方目录](https://www.acbl.org/club-corner/)，[官方原册地址](https://web2.acbl.org/documentLibrary/play/sayc_book.pdf)，[同一原册的可读 PDF 镜像](https://www.bridgewebs.com/columbiabridgeclub/SAYC%20Convention%20Booklet.pdf) | 全课程的体系依据；镜像仍为 ACBL 原文，不把镜像站解释当作体系来源。 |
| `acbl-scoring` | ACBL，[Law 77：复式桥牌计分表](https://web2.acbl.org/documentLibrary/laws/Law77.pdf)，[ACBL 规则 PDF 的 CDN 版本](https://cdn.acbl.org/wp-content/uploads/2014/01/Laws-of-Duplicate-Bridge.pdf) | b01 的目标墩数、定约墩分、成局与部分定约奖分。 |
| `acbl-stayman` | ACBL，*Commonly Used Conventions*，[Lesson 1：The Stayman Convention](https://cdn.acbl.org/assets/documents/teachers/Teacher-Manuals/Commonly-Used-Conventions-Lesson-1.pdf) | b10、b20 的四四高花询问及后续终局判断。 |
| `acbl-transfers` | ACBL，*Commonly Used Conventions*，[Lesson 2：Jacoby Transfers](https://cdn.acbl.org/assets/documents/teachers/Teacher-Manuals/Commonly-Used-Conventions-Lesson-2.pdf) | b11 的五张高花转移、接受后邀请与自然新套。 |
| `acbl-jacoby-2nt` | ACBL，[Major Suit Raises II 教师手册](https://cdn.acbl.org/assets/documents/teachers/Major-Suit-Raises-II-TM.pdf)，[Bidding Toolkit：Jacoby 2NT](https://web2.acbl.org/documentLibrary/play/Commonly_Used_Conventions/jacoby2nt.pdf) | b04 的四张强支持及短套信息；具体无短套回答范围以 SAYC 原册为准。 |
| `acbl-strong-two` | ACBL，*Commonly Used Conventions*，[Lesson 8：Strong 2♣ Opening](https://cdn.acbl.org/assets/documents/teachers/Teacher-Manuals/Commonly-Used-Conventions-Lesson-8.pdf) | b12 的强开叫、等待和强均型再叫。 |
| `acbl-weak-two` | ACBL，*Commonly Used Conventions*，[Lesson 7：Weak Two-Bids](https://cdn.acbl.org/assets/documents/teachers/Teacher-Manuals/Commonly-Used-Conventions-Lesson-7.pdf) | b13、b14 的长套阻击与 RONF、2NT 问特征；弱二范围以 SAYC 原册为准。 |
| `acbl-overcalls` | ACBL，*More Commonly Used Conventions*，[Lesson 3：Overcalls](https://cdn.acbl.org/assets/documents/teachers/Teacher-Manuals/More-Commonly-Used-Conventions-Lesson-3.pdf) | b15 的自然争叫、争叫人的同伴用扣叫作逼叫；只采用与原册一致的部分。 |
| `acbl-doubles` | ACBL，*More Commonly Used Conventions*，[Lesson 2：Other Doubles](https://cdn.acbl.org/assets/documents/teachers/Teacher-Manuals/More-Commonly-Used-Conventions-Lesson-2.pdf)，[Bidding Toolkit：Responding to a Takeout Double](https://web2.acbl.org/documentLibrary/play/Commonly_Used_Conventions/takeoutdouble.pdf) | b16 的技术性加倍和最低阶回应；不是把所有加倍统一为技术性。 |
| `acbl-negative-double` | ACBL，*More Commonly Used Conventions*，[Lesson 1：The Negative Double](https://cdn.acbl.org/assets/documents/teachers/Teacher-Manuals/More-Commonly-Used-Conventions-Lesson-1.pdf) | b17 的未叫高花信息；SAYC 使用上限按原册到 2♠。 |
| `acbl-two-suited` | ACBL，*More Commonly Used Conventions*，[Lesson 4：Two-Suited Overcalls](https://cdn.acbl.org/assets/documents/teachers/Teacher-Manuals/More-Commonly-Used-Conventions-Lesson-4.pdf) | b18 的 Michaels 和最低两门未叫套 2NT；不引入手册中的其他可选变式。 |
| `acbl-blackwood-gerber` | ACBL，*More Commonly Used Conventions*，[Lesson 5：Blackwood and Gerber](https://cdn.acbl.org/assets/documents/teachers/Teacher-Manuals/More-Commonly-Used-Conventions-Lesson-5.pdf) | b19 的标准问 A、无将定量邀请与使用问 A 前的条件。 |

官方目录可以正常读取；本次浏览器读取 `web2.acbl.org` 的若干 PDF 返回 HTTP 403。原册正文通过上述原样 PDF 镜像读取，单项约定通过 ACBL 官方 CDN 教师手册复核。未把网站无法抓取的状态写成已完整读取。ACBL [Document Library](https://www.acbl.org/document-library/) 与 [Teachers’ Lounge](https://www.acbl.org/teachers-lounge/) 可查官方文件目录。

## 采用的体系边界

本课程以 SAYC 原册为主；官方通用教学材料可能包含不同估值区间或变式，不能整份照搬。例如通用 Jacoby 2NT 文章有不同的无短套分档，负加倍教材也讨论更高上限。课程只保留与 SAYC 原册一致的结构：通常五张高花、15–17 的 1NT、非逼叫的 1M–1NT、非自动成局逼叫的二阶新花色、2♣ 强开叫与 2♦ 等待、弱二特征问叫、到 2♠ 的负加倍、标准 Blackwood 与 Gerber。

课程没有添加 2/1 GF、逼叫 1NT、Drury、倒低花、新低花逼叫、Ogust、关键张 1430 等协议。特别区分：

- 1m 后的 2NT 与 1M 后的 Jacoby 2NT，以及 1NT 后的自然 2NT 邀请。
- 1NT 开叫后使用转移，与 1NT 争叫后原册只保留 Stayman 的续叫。
- 未先 Pass 的二阶新花色首应叫承诺再次叫牌，与不自动逼叫到局。
- 标准问 A 数真实的四张 A，直接自然无将后的 4NT 是定量邀请。
- Michaels 扣叫的触发条件与特殊 2NT 的最低两门未叫套，不默认永远双低花。

“HCP”只表示 A4、K3、Q2、J1 的大牌点。涉及短套评价的高花加叫另写明手点。边缘判断不伪装为唯一数学答案；题目尽量采用明确牌型、明确点力和具体前序，题解解释本课推荐动作。

## 牌局和答案的性质

全部牌局为教学用途，不属于训练牌母、测试研究牌母或新研究数据。指定手牌完整保留，余牌用 `completeTeachingHands` 固定顺序补到每人十三张，不声称随机抽样、统计代表性或专家实战牌。对方的 Pass 与最终定约是教学预设，不代表全牌下唯一最优叫牌。

固定题目答案及逐项反馈直接保存在课程数据中，不调用叫牌机器人、自然叫牌引擎、DDS 或语言模型作为实时裁判。此处“校核”指本次实现中的来源核对、点数复算、牌张完整性与合法叫牌检查，不声称经过人类桥牌专家审定。

整副牌局用于把读懂定约与完整打牌联系起来。课程答案评价的是题设指定信息下的叫牌含义与决策，不以某次机器人防守、最终成败或分数倒推叫牌题对错。未运行 DDS，也未证明每副预设定约在最佳防守下一定完成。

## 本次验证

`tests/sayc-course-content.test.ts` 的三项检查通过：

- 20 个稳定课号 `b01`–`b20`、每课一例四练习、2 段阅读、1–2 道整副焦点题、选项 ID/正确答案/提示/逐项反馈完整，选项位置有固定轮转。
- 20 副牌各有 52 张唯一牌、每手 13 张；逐口调用实际 `core/auction.ts` 的 `legalCalls` 与 `sameCall`，全部合法且最终三个 Pass；定约庄家属于 `playerSide`。
- 对所有指定手牌复算 HCP，检查五三/四四、转移五张、弱二六张、三阶阻击七张、技术性加倍的敌套单张、Michaels 五五、问 A 数量等具体教学条件。

本文件只记录叫牌课程内容检查。真实界面操作、打完整副牌的运行检查及存档/进度功能由主任务分别验证；不将本测试报告当作这些功能已验收的证据。

## 独立复核后的修正

2026-11-10 的独立内容复核指出两项具体不一致，已作最小修正：

- `b03-e2` 可见手牌 `AQ74.KJ3.KQ5.842` 是 15 HCP（6+4+5+0），题干由 16 改为 15；推荐的 1NT 及手牌不变。内容测试新增该题 HCP 与题干一致性检查。
- `b18` 北家原手牌为 15 HCP 的 2–3–5–3 均型，却预设 1♦ 开叫。方块由 `KQJ65` 改为 `KQT65`，成为 14 HCP，符合本课自然 1♦ 起点；五张方块、东西指定手牌及原有 Michaels 叫牌顺序均保留，余牌按原规则重新补全。

复核同时把 `b12` 小结的五张要求限定为“自然花色正应叫”，避免误将五张套要求扩大到均型 2NT 正应叫；正文和题目未改变。

修正后的三项内容检查再次通过。该复核检查叫牌内容与牌张、点数一致性，没有审计生产叫牌 AI 或变更任何叫牌规则。
