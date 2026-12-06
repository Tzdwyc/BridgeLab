# 打牌互动课程：资料与证据边界

中文讲解、选择题、反馈及固定牌例为本项目原创教学内容，不复制手册正文或整套示例牌。以下资料用于核对基础原则。资料日期为本次核查的 2026-11-10。

| sourceId | 一手资料 | 用途 |
| --- | --- | --- |
| acbl-play-1 | https://cdn.acbl.org/assets/documents/teachers/Teacher-Manuals/Play-of-the-Hand-in-the-21st-Century-Lesson-1.pdf | 定约目标、数赢墩、制订计划 |
| acbl-play-2 | https://cdn.acbl.org/assets/documents/teachers/Teacher-Manuals/Play-of-the-Hand-in-the-21st-Century-Lesson-2.pdf | 大牌提升、长套树立、短侧大牌 |
| acbl-play-3 | https://cdn.acbl.org/assets/documents/teachers/Teacher-Manuals/Play-of-the-Hand-in-the-21st-Century-Lesson-3.pdf | 飞牌方向及重复飞牌 |
| acbl-play-4 | https://cdn.acbl.org/assets/documents/teachers/Teacher-Manuals/Play-of-the-Hand-in-the-21st-Century-Lesson-4.pdf | 明手将吃、交叉将吃、副牌垫牌 |
| acbl-play-5 | https://cdn.acbl.org/assets/documents/teachers/Teacher-Manuals/Play-of-the-Hand-in-the-21st-Century-Lesson-5.pdf | 进手、短侧大牌、保留交通 |
| acbl-play-6 | https://cdn.acbl.org/assets/documents/teachers/Teacher-Manuals/Play-of-the-Hand-in-the-21st-Century-Lesson-6.pdf | 忍让、危险对手与节奏 |
| acbl-play-7 | https://cdn.acbl.org/assets/documents/teachers/Teacher-Manuals/Play-of-the-Hand-in-the-21st-Century-Lesson-7.pdf | 清将、延迟清将及将牌控制 |
| acbl-play-8 | https://cdn.acbl.org/assets/documents/teachers/Teacher-Manuals/Play-of-the-Hand-in-the-21st-Century-Lesson-8.pdf | 技巧整合、目标墩数与安全打法 |
| acbl-defense-1 | https://cdn.acbl.org/assets/documents/teachers/Teacher-Manuals/Defense-in-the-21st-Century-Lesson-1.pdf | 无将首攻花色与牌点 |
| acbl-defense-2 | https://cdn.acbl.org/assets/documents/teachers/Teacher-Manuals/Defense-in-the-21st-Century-Lesson-2.pdf | 有将首攻、短套及 A 下小牌风险 |
| acbl-defense-3 | https://cdn.acbl.org/assets/documents/teachers/Teacher-Manuals/Defense-in-the-21st-Century-Lesson-3.pdf | 第三家争赢、相邻大牌、解除阻塞 |
| acbl-defense-4 | https://cdn.acbl.org/assets/documents/teachers/Teacher-Manuals/Defense-in-the-21st-Century-Lesson-4.pdf | 第二家低及抢赢、盖荣誉等例外 |
| acbl-defense-5 | https://cdn.acbl.org/assets/documents/teachers/Teacher-Manuals/Defense-in-the-21st-Century-Lesson-5.pdf | 标准态度、张数、花色选择及信号适用条件 |
| acbl-defense-8 | https://cdn.acbl.org/assets/documents/teachers/Teacher-Manuals/Defense-in-the-21st-Century-Lesson-8.pdf | 防守目标与计划整合 |

信号口径：态度高鼓励、低不鼓励；张数高低示偶、低高示奇；花色选择在排除当前花色与将牌后，高牌偏向级别较高的剩余花色。高低均是相对可选牌，不是固定点数阈值。只有可自由选择且不牺牲必要赢张时才发信号。解释不得利用题目未公开的对手持牌。

练习牌由 `completeTeachingHands` 为已固定的教学持牌补齐，恰好 52 张且每家 13 张；不来源于研究、训练或比赛母牌。局部题的 `view.hands` 可只展示相关花色，均在文字中说明假设；它与可打满 13 墩的完整练习牌不同。

预设叫牌统一为目标定约加三次不叫，只负责合法进入教学定约，不作为 SAYC 开叫示范。固定校核答案按明确公开局面与教材原则判断；实际牌桌允许不同走向，简单陪练不会被用作最优打法或信号遵从性的裁判。测试证明结构、牌张完整、合法叫牌和能依规则打完，并用小规模具体牌序核对教学逻辑；不证明全课程双明手最优性或任意线路必然成约。

首批试点为 p01 跟牌与明手、p06 进手、p18 态度。六课基础门通过后，已按同一 schema 补齐 p01–p20：20 个目标、40 个短阅读段落、20 个例题、80 个练习题、20 个完整牌桌及各一个焦点题。每题均有三选一、逐项反馈、提示与解释。

| 课程 | 主题 | 主核对资料 |
| --- | --- | --- |
| p01–p02 | 跟牌、明手、赢墩与目标 | acbl-play-1 |
| p03–p04 | 解封与长套 | acbl-play-2、acbl-play-5 |
| p05–p07 | 飞牌、进手、忍让 | acbl-play-3、acbl-play-5、acbl-play-6 |
| p08–p12 | 输墩、清将、明手将吃、交叉将吃、垫牌 | acbl-play-1、acbl-play-4、acbl-play-7 |
| p13–p14 | 成约优先、整副做庄计划 | acbl-play-8、acbl-play-7 |
| p15–p17 | 首攻、第二第三家、公开记张 | acbl-defense-1/2/3/4/5/8 |
| p18–p20 | 态度、张数、花色选择及整合 | acbl-defense-5/8 |

全部内容为代理编写与代理校对，未声称经人类专家或人工审定。测试入口为 `tests/tutorial-play-content.test.ts`；未调用 DDS、未生成研究母牌、未训练模型、未进行总体牌力评测。
