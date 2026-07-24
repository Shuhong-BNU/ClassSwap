# ClassSwap

**ClassSwap 是一个本机运行的学校请假调课与课表管理系统。** 它以广东地区某义务教育阶段学校的典型教务流程为原型，帮助教务人员在教师请假后组织可核对的人工调课，并把课表、版本、台账和审计放在同一条可追溯链路中。

本公开演示版的教师、课程、请假、校历、版本、审计和学期 ZIP 均为确定性生成的**合成数据**。它用于理解产品设计、体验完整流程和评审实现，不是任何学校的运行数据、官方系统或多校部署证明。

## 为什么需要它

教师临时请假不是简单登记“谁代课”：课程的教师、学科、年级、日期、节次、校历、禁用时段和既有安排必须一起核对。手工协调容易遗漏冲突，也难以说明某次调整为何生效、后来为何撤销。

ClassSwap 将候选调课、人工确认、实际课表和统计建立在同一份 SQLite 业务事实之上。系统给出受约束的候选方案，最终是否采用始终由教务人员人工确认；搜索有边界，不承诺找到全局最优方案。

## 核心能力

**请假与方案**

- 单人或多人批次请假，区分因私/因公、原因和备注。
- 生成符合能力、时间、冲突、班会和校历约束的候选方案，支持交换与环交换。
- 保存草稿、确认版本、追加式撤销；只有确认后的当前有效 `activeMoves` 影响实际课表和统计。

**实际课表与校历**

- 按教师、按年级的固定周一至周日课表，以及全校日课表。
- 显示调整前/后的课程，支持节假日、停课、考试、活动日和周末调休补课。
- 统一使用 `Asia/Shanghai` 显示用户可见时间；版本名称形如 `2026-08-23 16:00（V1）`。

**学期、追溯与维护**

- 标准学期 ZIP 校验、差异预览、自动备份、inactive 导入、激活、撤回和安全删除。
- 请假明细台账、可展开课程明细、请假/缺席统计、协同调课统计、筛选排序和三类 UTF-8 BOM CSV。
- 完整 SQLite 迁移包、追加式操作日志、schema 迁移和完整性保护。

## 快速启动

需要 Python 3.9 或更高版本。macOS 可运行：

```bash
./start.command
```

打开 <http://127.0.0.1:8766/>。服务仅监听 `127.0.0.1`，运行身份为 `classswap-public-demo` / `public-demo`，浏览器存储前缀为 `classswap_public_demo_v1`，本机数据库路径为 `runtime/classswap_demo.sqlite3`。

服务不需要 Node.js、联网安装或其他项目目录。直接用 Python 启动、端口占用处理和健康检查见[部署与运行](docs/LOCAL_DEPLOYMENT.md)。

## 推荐体验路线

1. 在“数据设置”选择“恢复合成演示数据”，获得含 H2 校历、请假、草稿、确认与撤销历史的可重复现场。
2. 在“实际课表”切换教师、年级和日课表，查看七天列、节假日、调休补课及调整前后课程。
3. 在“请假调课”录入请假批次，生成候选并保存草稿；再在“草稿与版本”确认或撤销。
4. 回到实际课表核对当前有效版本，在“请假记录与统计”查看台账、课程明细、统计和 CSV。
5. 随时恢复完整演示现场或 H1 空白基线，开始下一轮体验。

完整的逐步操作、预期观察点和恢复方式见[公开演示体验路线](docs/DEMO_WALKTHROUGH.md)。两种重置入口和数据边界见[公开合成演示](docs/PUBLIC_DEMO.md)。

## 架构与验证

```text
浏览器 JavaScript UI
  -> 本机 HTTP API
  -> Python 服务（事务、导入、统计、审计、备份）
  -> SQLite（schema 5）
```

前端负责交互、具体日期课表投影和北京时间展示；Python 服务负责 HTTP 边界、SQLite 事务、学期 ZIP 生命周期、备份恢复和统计推导。草稿不改变实际课表，确认版本的 `activeMoves` 是实际课表和统计共同使用的当前事实。

当前公开发行版已覆盖 Python 服务端、Deno 核心逻辑、实际课表/校历、北京时间、统计 CSV、运行身份、页面 bootstrap、合成演示重置和 SQLite 完整性检查。详细架构和可复现验证见[项目全景规格与复现手册](docs/PROJECT_SPECIFICATION_AND_REPRODUCTION.md)与[测试与验收](docs/TESTING.md)。

## 公开版边界与隐私

- 仅用于本机公开合成演示，不提供远程访问、账号认证、权限审批、真实业务迁移或任意 Excel 识别。
- 不要将 SQLite、WAL/SHM、备份、导入导出文件、日志、环境变量、设备信息或真实业务资料加入仓库。
- 合成 fixture 可以留在 Git；运行产生的数据库和备份必须保持忽略。
- 公开发行版的功能映射和明确排除项见[脱敏映射清单](docs/SANITIZATION_MAPPING.md)，完整隐私边界见[隐私与 Git 边界](docs/PRIVACY_AND_GIT.md)。

## 文档导航

| 读者 | 从这里开始 |
| --- | --- |
| 首次使用者、招聘方和评审者 | [公开演示体验路线](docs/DEMO_WALKTHROUGH.md)、[项目全景规格与复现手册](docs/PROJECT_SPECIFICATION_AND_REPRODUCTION.md) |
| 教务操作人员 | [用户操作手册](docs/USER_GUIDE.md)、[实际课表](docs/ACTUAL_TIMETABLE.md)、[请假台账与统计](docs/LEAVE_LEDGER_AND_STATISTICS.md) |
| 模板制作者 | [学期 ZIP 模板指南](docs/DATA_TEMPLATE_GUIDE.md)、[合成 fixture 说明](fixtures/README.md) |
| 部署与维护人员 | [部署与运行](docs/LOCAL_DEPLOYMENT.md)、[备份与恢复](docs/BACKUP_AND_RECOVERY.md)、[维护指南](docs/MAINTENANCE.md) |
| 开发者 | [架构说明](docs/ARCHITECTURE.md)、[业务规则](docs/BUSINESS_RULES.md)、[数据库结构](docs/DATABASE_SCHEMA.md)、[HTTP API](docs/API.md) |

全部专题文档按角色组织在[文档索引](docs/README.md)。
