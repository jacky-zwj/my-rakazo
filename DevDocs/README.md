# Android 手机操作改造文档

本目录是基于现有 Rakazo 的 v0.1 改造设计，不表示功能已经实现，也不修改产品发行版本。

阅读顺序：

1. [领域词汇表](GLOSSARY.md)：手机操作子域的术语与已确认规则。
2. [v0.1 产品规格](product_design_v0.1.md)：目标、范围、页面行为和 AC01–AC18 验收标准。
3. [v0.1 技术方案与实施计划](tech_design_v0.1.md)：代码现状、架构、接口、恢复、分阶段切片及验证命令。
4. [P0 基线记录](phone_p0_baseline_v0.1.md)：开发环境检查、实机验证条件和首轮任务集。
5. [USB 真机接入方案](phone_real_device_plan.md)：让手机网关直接驱动 USB 连接的 Android 真机。方案，未实现。

全局产品约束继续以 [AGENTS.md](../AGENTS.md) 和 [PRODUCT.md](../PRODUCT.md) 为准。修改产品行为时先更新相应产品条目，再调整技术方案；实现进度与设计决策分别记录，不能用“已设计”代替“已验证”。
