# ClassSwap 文档

本文档集面向公开合成演示版。所有示例教师、课程、请假、版本和审计均为合成资料；运行数据库、备份和其他产物不属于 Git 内容。

## 首次使用者

- [根 README](../README.md)：项目定位、典型业务场景、快速启动和能力概览。
- [公开演示体验路线](DEMO_WALKTHROUGH.md)：从恢复演示数据到确认、撤销、台账和统计的一条完整路线。
- [公开合成演示](PUBLIC_DEMO.md)：8766、H1 空白基线、完整 H2 演示现场和恢复边界。
- [项目全景规格、设计逻辑与复现手册](PROJECT_SPECIFICATION_AND_REPRODUCTION.md)：完整领域模型、冻结规则、架构、验证与复现。

## 教务操作人员

- [用户操作手册](USER_GUIDE.md)：请假批次、方案、草稿、确认、撤销、日志和日常安全操作。
- [实际课表](ACTUAL_TIMETABLE.md)：教师、年级和全校日课表；七天、校历、调休和调课投影。
- [请假台账与统计](LEAVE_LEDGER_AND_STATISTICS.md)：处理状态、课程明细、统计口径、筛选排序和 CSV。
- [学期 ZIP 模板指南](DATA_TEMPLATE_GUIDE.md)：11 文件标准包、校验、导入、激活和撤回。
- [合成学期 ZIP Fixture](../fixtures/README.md)：H1/H2 合成 fixture 的用途和生成方式。

## 部署与维护人员

- [版本历史](VERSION_HISTORY.md)：统一产品版本语义与各 edition 的共同核心版本。
- [部署与运行](LOCAL_DEPLOYMENT.md)：Python 3.9+、本机服务、数据目录、健康检查和故障排查。
- [备份、恢复与迁移](BACKUP_AND_RECOVERY.md)：完整迁移包、恢复保护和公开演示 reset 边界。
- [维护指南](MAINTENANCE.md)：日常检查、学期维护、安全升级和发版前门禁。
- [隐私与 Git 边界](PRIVACY_AND_GIT.md)：合成资料、忽略的运行文件和本机运行限制。
- [测试与验收](TESTING.md)：临时数据库、自动检查和人工验收范围。

## 开发者和项目评审者

- [架构说明](ARCHITECTURE.md)：浏览器、HTTP、SQLite、版本、统计和 public-demo 边界。
- [业务规则](BUSINESS_RULES.md)：冻结的请假、调课、校历、版本和并发规则。
- [数据库结构](DATABASE_SCHEMA.md)：schema 5、迁移、关系表、版本快照和统计事实源。
- [HTTP API](API.md)：本地 API 契约、revision、身份、备份和学期生命周期。
- [项目全景规格与复现手册](PROJECT_SPECIFICATION_AND_REPRODUCTION.md)：需求追踪矩阵、目录地图和从合成数据复现。
- [测试与验收](TESTING.md)：Python、Deno、页面 bootstrap 和完整性检查。
- [脱敏映射清单](SANITIZATION_MAPPING.md)：源快照到公开发行版的保留、适配、替换和排除边界。
- [变更日志](CHANGELOG.md)：当前公开发行版的冻结兼容基线和限制。

## 专题参考

- [学期 ZIP 模板指南](DATA_TEMPLATE_GUIDE.md)、[备份与恢复](BACKUP_AND_RECOVERY.md)、[数据库结构](DATABASE_SCHEMA.md)和[HTTP API](API.md)适合按具体任务查阅。
- 文档中的时间示例均按北京时间表达；版本显示使用 `YYYY-MM-DD HH:mm（Vn）`。
