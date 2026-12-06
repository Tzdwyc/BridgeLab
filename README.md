# BridgeLab

BridgeLab 是一款支持单机、联机、课程练习、历史牌局和分析复盘的桥牌软件，提供标准（SAYC）、自然（Natural）和精确（Precise）叫牌体系。桌面端和 Android 共用同一套牌桌界面与桥牌逻辑。

## 当前版本 v5.2.2

v5.2.2 延续 v5.2.1 的 OpenAI 兼容接口及千问模型支持。双桌 IMP 比赛可以让主桌使用本地机器人，并在参考桌选择本地机器人或已通过连接测试的 AI 模型。Android 版本为构建 100，可覆盖升级同签名的构建 99。

- [Windows 安装包](versions/v5.2.2-desktop/release/BridgeLab-v5.2.2-desktop.zip)，解压后运行“启动BridgeLab-v5.2.2.cmd”。
- [Android 安装包](versions/v5.2.2-mobile/release/BridgeLab-v5.2.2-mobile-android.apk)。
- [v5.2.2 验收记录](artifacts/v522-qwen/FINAL_DELIVERY.json)。

## 主要功能

- 单机桥牌、同一 Wi-Fi 联机和设备间异地直连。
- 20 课叫牌教程和 20 课打牌教程，支持历史牌局、牌例录入和分析复盘。
- SAYC、Natural 和 Precise 叫牌体系，含竞叫处理及惩罚性加倍。
- 可选 AI 叫牌、打牌和提示，支持 OpenAI 兼容的 HTTPS 接口；用户可在设备上配置接口、模型和 API Key。
- 双桌 IMP 比赛、叫牌解释、打牌信号、声称与牌局恢复。

## 使用与开发说明

- [桥牌入门与软件使用指南](docs/桥牌入门与软件使用指南.md)
- [版本目录与保留说明](versions/README.md)
- [MIT 许可证](LICENSE)
