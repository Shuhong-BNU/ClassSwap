# ClassSwap：项目全景规格、设计逻辑与复现手册

> 本文是 ClassSwap 公开合成演示版的项目级总纲，面向首次了解项目的人、接手维护的开发者、需要掌握完整规则的学校管理者，以及希望从零复现系统的技术人员。它以当前代码、自动测试和现行专题文档为事实源，不引用外部部署或历史运行资料。

## 1. 项目背景、目标与边界

学校日常需要处理教师临时请假、课时守恒、同一时段冲突和调课后的可追溯性。单纯记录“谁代课”不能解决问题：课程必须保持自己的教师、学科和年级属性，并在具体日期、节次和校历约束下通过交换或补回形成闭环。

系统服务于教务操作人员、学校管理者和维护人员。典型流程是：录入一位或多位教师的请假，生成候选调课方案，保存草稿、确认版本，在实际课表复核，再通过台账、统计和审计追溯结果。

目标包括：

- 用 SQLite 保存可核验的业务事实；
- 在确认前不改变实际课表，在撤销时不删除历史；
- 用统一的具体日期规则解释基础课程、校历和确认调课；
- 以标准 ZIP 维护学期并通过备份保护导入、激活与恢复；
- 在单一本机 `public-demo` 环境中提供完整、可重复的合成产品流程。

明确非目标：公网或局域网远程访问、登录认证、多角色审批、自动合并 HTTP 409、任意 Excel 智能识别、远程多机数据库同步，以及将统计自动作为绩效评价。

## 2. 领域模型与术语

| 术语 | 当前含义 |
| --- | --- |
| 学期 | 有稳定 `semester_id`、名称、开始/结束日期；全库最多一个 active 学期 |
| 教师、学科、年级 | 使用稳定 ID 关联；显示名称可以更新，审计保留操作时名称快照 |
| 节次 | 学期内的 `period`，含开始/结束时间、顺序、是否启用和 `continuous_group` |
| 基础周课程 | `weekly_courses` 中的学期周循环课程；当前基线每学期 168 条，不因调课直接改写 |
| 课程实例 | 某条基础课程在具体上课日期的展开结果，标识形如 `course_id@YYYY-MM-DD` |
| move | 将课程实例从 `from_date/from_period` 移至 `to_date/to_period` 的结构化记录；不改变其教师、学科、年级 |
| 请假批次 | 同一次整体求解的一组请假记录；批次内所有请假教师同时排除候选 |
| 草稿 | 已选但未确认的方案；可保存、可查看，但不进入实际课表 |
| 版本 | `initial`、`confirm` 或 `revert` 的追加式 schedule snapshot；名称显示为例如 `2026-07-23 12:06（V2）` |
| activeMoves | 最新有效版本快照中的 moves，是实际课表和统计共同采用的当前语义 |
| 校历例外 | `holiday`、`no_class`、`exam`、`school_event`、`makeup_workday` 等具体日期覆盖规则 |
| 调休补课 | `makeup_workday` 且提供 `weekday_override`；周末也可按指定星期的基础课表上课 |
| 禁用时段 | `blocked_slots` 指定的学期+星期+节次+年级限制，年级可为 `ALL` |
| revision | SQLite 共享数据版本；写入必须匹配 `expected_revision`，避免陈旧页面覆盖新状态 |

教师能力由教师、学科、年级和学期组合定义；候选教师必须满足当前学期同年级授课能力。课程实例是调课、请假、冲突和统计的最小业务单位，而不是单独的“代课人”记录。

## 3. 冻结业务规则

### 请假、交换与冲突

1. 请假教师在请假区间不能上课；校历停课日不产生请假课程。
2. 调课本质是课程实例交换时段。教师继续教授自己的学科，课时须通过交换/补回保持守恒。
3. 同一教师同一实际日期和节次不能重复上课；同一年级同一实际日期和节次不能重复排课。
4. 候选教师必须在该学期给该年级上课；多人批次会排除批次中全部请假教师。
5. 允许一对一交换、三课程环交换和同日同班交换；每个课程实例在一套方案中只能使用一次，目标日期+节次只能接收一个实例。
6. 正常搜索窗口为请假课程日期前后 14 个自然日，优先同周；已经发生或在当前业务时间已开始的课程不参与。
7. 星期五第五节固定为班会，不能成为普通课、请假课程、补课目标或候选；停用节次和固定禁用时段同样不可用。
8. 最多连续三节；连续性仅在相同 `continuous_group` 的相邻节次中计算。第四节与第五节之间为午休，不连续。

### 具体日期、校历与实际课表

具体日期解析统一由 `js/effective-schedule.js` 完成，供实际课表、请假识别、候选和冲突校验共用：

1. 日期在活动学期范围外：不生成课程，界面显示“非本学期”。
2. `holiday`、`no_class`、`exam`、`school_event`：校历优先，整日没有普通课程、请假课程或调课目标。
3. `makeup_workday`：按 `weekday_override` 展开基础课程，即使日期本身为周六/周日；班会、禁用时段和冲突按 override 后的星期判断。
4. 无例外的工作日：按日期自身星期展开；普通周六、周日不排课并显示“周末无课”。
5. 有效确认 move 只在目标仍为上课日时叠加。历史 move 的目标若与后来校历停课冲突，假期保持停课并显示冲突提示，不能静默生成课程。

教师和年级周课表固定显示周一至周日，并支持上一周/下一周；全校日课表支持上一天/下一天/今天。三种视图共享上述解析，不存在 UI 另写的一套校历规则。详情见[实际课表](ACTUAL_TIMETABLE.md)。

### 时间、版本与并发

数据库和 API 原始时间保持既有标准时间语义；用户界面和 CSV 明确使用 `Asia/Shanghai`。无时区历史 datetime 保持原墙上时间，不重复增加八小时。审计可显示到秒，例如 `2026-07-23 12:06:44（北京时间）`；普通列表显示到分钟。

草稿不会改变 `activeMoves`。确认新增版本，撤销新增恢复版本而不删除被撤销版本。版本排序使用原始时间和版本序号，不使用显示文本。每次写入通过 `expected_revision` 校验；冲突返回 HTTP 409，操作者应刷新并重新执行。

## 4. 候选、搜索与评分

候选生成从受影响课程实例开始。系统在前后 14 天内寻找同年级课程，过滤掉请假教师、未具备该年级能力的教师、业务时间已开始的课程、请假区间课程、无空闲目标、校历非上课日、班会和禁用时段。每次候选组合都重新验证教师/年级冲突、目标冲突和连续课上限。

- 单节一对一交换：交换两条课程实例的实际时段，按工作强度、距离排序，保留最多 3 个候选。
- 三课程环交换：通过中间课程和最后课程形成闭环，保留最多 6 个局部候选。
- 单人多节批量搜索：优先处理候选最少的课程，默认最多探索 600 个节点。
- 多人批次搜索：在同一搜索中处理全部请假教师，默认最多探索 900 个节点。
- 搜索到达上限时，结果会标记 `searchReachedLimit` 和 `exploredNodes`；这表示可解释的当前结果，并不承诺全局最优。
- 批量结果最多保留 3 套，排序依次比较：覆盖课程数降序、工作强度升序、参与教师数升序、日期距离升序、同周调整数降序。

当前工作强度评分为冻结逻辑：某教师该星期的基础日课数乘以 2；目标节次前后若有同一连续分组课程各加 5；减去该星期空闲时段数；最低为 1。评分用于候选/方案比较，不改变硬约束。实现位于 `js/scoring.js` 与 `js/exchange-solver.js`。

## 5. 请假与版本状态机

```mermaid
stateDiagram-v2
  [*] --> 待处理: 录入请假批次并识别影响课程
  待处理 --> 候选已生成: 整体求解
  候选已生成 --> 草稿: 选择并保存方案
  候选已生成 --> 待处理: 放弃候选
  草稿 --> 候选已生成: 重新选择或生成
  草稿 --> 已确认版本: 确认草稿
  已确认版本 --> 当前实际课表: 写入最新有效 activeMoves
  当前实际课表 --> 撤销恢复版本: 撤销已确认版本
  撤销恢复版本 --> 待处理: 当前有效课程恢复，历史仍保留
  撤销恢复版本 --> 当前实际课表: 之后确认的新版本
```

请假批次可包含多人。台账为每位教师保留独立记录，并显示批次人数。当前处理状态由有效版本和历史草稿/撤销记录推导为：待处理、草稿待确认、已确认部分解决、已确认全部解决或撤销后待处理。

## 6. 学期生命周期

标准 ZIP 导入不是数据库覆盖操作。上传包先校验，差异预览后才允许确认 warnings 和提交；提交前自动创建完整数据库迁移包，单事务导入目标学期为 inactive，并执行完整性/外键校验。已有 `semester_id` 被拒绝，不能静默覆盖。

```mermaid
stateDiagram-v2
  [*] --> 标准ZIP: 独立制作或下载模板
  标准ZIP --> 已校验: 上传并统一校验
  已校验 --> 差异预览: errors 为零且 warnings 已核对
  差异预览 --> 导入前备份: 提交确认
  导入前备份 --> 非活动学期: 单事务导入和完整性校验
  非活动学期 --> 活动学期: 显式激活
  活动学期 --> 撤回激活: 创建保护备份并恢复上一学期
  撤回激活 --> 非活动学期: 新学期保留，不删除
  非活动学期 --> 安全删除: 无受保护业务关联时
  安全删除 --> [*]
```

激活确保唯一 active 学期，并记录 `semester_activation_history`、保护备份、审计和 revision。撤回仅撤回最近可撤回激活，恢复上一学期；不删除新学期。安全删除只适用于满足业务保护条件的非活动学期。字段和流程见[学期 ZIP 模板指南](DATA_TEMPLATE_GUIDE.md)与[HTTP API](API.md)。

## 7. 台账、统计与 CSV 口径

统计服务按 SQLite 事实实时推导，不写入另一套汇总表：

- 请假明细台账逐教师展示批次、性质、原因、备注、时间、影响课程、当前处理状态、关联版本、录入时间和操作者；课程明细可展开。
- **影响课时**是校历、节次和有效课表解析后落入请假范围的课程实例数。
- **已确认解决课时**仅统计当前 `activeMoves` 中由该请假记录覆盖、且补课目标不在该教师请假区间内的实例。
- **未确认解决课时**为影响课时减当前已确认解决课时；草稿不计入已确认，撤销会恢复当前未解决语义。
- **协同调课教师**是本人不在该批次请假教师集合中、但自己的课程因该批次有效移动的教师。课程实例去重，并分别统计同日、跨日、跨周和撤销涉及次数。

页面可按学期、日期、性质、原因、教师、状态和关联批次筛选，支持排序与版本跳转。三类 CSV 为请假明细、请假与缺席统计、协同调课统计，采用 UTF-8 BOM，并以页面当前筛选/排序和北京时间时间文本导出。统计只作为管理事实，不自动等同绩效评价。详见[请假台账与统计](LEAVE_LEDGER_AND_STATISTICS.md)。

## 8. 架构、SQLite 与审计

```mermaid
flowchart LR
  Browser[浏览器 UI\nindex.html + js/] --> Adapter[storage-adapter.js / api-client.js]
  Adapter --> HTTP[Python HTTP 服务\nserver/app.py]
  HTTP --> Store[state_store.py / statistics.py]
  HTTP --> Lifecycle[semester_import.py / backup.py / audit.py]
  Store --> DB[(SQLite)]
  Lifecycle --> DB
  Demo[public-demo\n127.0.0.1:8766] --> DB
  Reset[合成基线/演示重置] --> DB
```

浏览器负责交互、日期投影、会话 metadata 和北京时间展示；Python HTTP 服务负责 origin 边界、事务、迁移、审计、备份、ZIP 校验、导入和统计。SQLite 是业务事实源，localStorage 不保存 HTTP 模式业务副本。

当前 schema 为 5：迁移 1 建立基础关系表，迁移 2 补充请假/方案兼容和 move 约束，迁移 3 加入 `semester_activation_history`，迁移 4 加入请假性质/原因分类，迁移 5 将方案和版本的目标时段唯一约束拆分为教师与年级资源索引。课程实例在方案或版本内仍由其自身标识唯一。`schedule_versions` 保存追加式状态快照，`schedule_version_moves` 保存不可变 move 快照，`audit_events` 保存成功/失败操作的追加式证据。完整表语义见[数据库结构](DATABASE_SCHEMA.md)。

## 9. 标准 ZIP、环境与数据边界

标准学期 ZIP 根目录有 11 个文件：`template_manifest.json`、9 个必需 CSV 和可选 `leave_requests.csv`。CSV 使用 UTF-8（可带 BOM），日期为 `YYYY-MM-DD`，时间为 `HH:MM`，状态为 `active`/`inactive`，布尔值为 `1`/`0`。`school_calendar.csv` 提供日期类型与 `weekday_override`；完整字段见[学期 ZIP 模板指南](DATA_TEMPLATE_GUIDE.md)。

| 环境 | 启动/地址 | 数据库与用途 |
| --- | --- | --- |
| public-demo | `./start.command`，`http://127.0.0.1:8766/` | `runtime/classswap_demo.sqlite3`，完整的本机合成演示 |
| 临时复现 | 显式 `--data-dir` 与临时端口 | 临时 SQLite，用于自动检查和导入验收，完成后删除 |

运行数据库、WAL/SHM、备份、导出 ZIP、导入源包、日志和 `.env` 不进入 Git。完整迁移包是备份/恢复/跨电脑迁移手段；Git 标签只用于代码定位，不能替代数据库备份。重置演示库前会创建本机备份；临时复现始终使用独立 data-dir。详见[隐私与 Git 边界](PRIVACY_AND_GIT.md)、[备份与恢复](BACKUP_AND_RECOVERY.md)和[公开合成演示](PUBLIC_DEMO.md)。

## 10. 测试、验收与安全复现

自动测试位于 `server_tests/` 和 `tests/`，覆盖 SQLite/迁移、备份恢复、HTTP API、模板导入、public-demo 隔离、实际课表、版本、校历、北京时间、页面 bootstrap 和 CSV。数据库检查使用 `PRAGMA integrity_check` 与 `PRAGMA foreign_key_check`，导入和恢复在暂存或保护流程中完成。

人工验收应在 8766 的完整合成演示现场检查：单人/多人请假、草稿/确认/撤销、教师/年级/日课表、普通周末/假期/调休、H2 ZIP 的 inactive 导入与激活撤回、台账统计 CSV、操作日志和北京时间。自动测试不得写入持久化演示库。

### 从干净代码与合成数据复现

以下步骤使用临时目录和端口，不触及持久化 public-demo：

1. 获取代码；安装 Python 3.9+ 和 Deno。
2. 在仓库根目录执行静态与核心检查：

   ```bash
   python3 -m compileall -q server server_tests
   python3 -m unittest discover -s server_tests -v
   deno check js/*.js tests/*.js
   deno run --allow-read tests/command-runner.js
   deno test --allow-read tests/effective-timetable-tests.js tests/display-time-tests.js tests/statistics-csv-tests.js
   ```

3. 以全新目录启动临时服务：

   ```bash
   mkdir -p /tmp/classswap-repro
   python3 -m server.app --host 127.0.0.1 --port 8877 --data-dir /tmp/classswap-repro
   ```

   初始服务会从静态 `data/seed.json` 建立合成 H1 基线。浏览器打开 `http://127.0.0.1:8877/`。

4. 上传 `fixtures/classswap-semester-import-demo-2026-H2.zip`，执行校验、差异预览、备份、inactive 导入、激活和撤回；确认 H1 恢复为唯一 active，H2 仍保留。
5. 在临时库检查完整性和外键，停止临时服务。不要复制其运行库到 `runtime/`，也不要把临时数据加入 Git。

更多测试命令和验收路径见[测试与验收](TESTING.md)。

## 11. 仓库与关键模块地图

| 目录/文件 | 职责 |
| --- | --- |
| `index.html`, `styles/` | 页面结构与样式 |
| `js/app.js`, `js/ui.js` | 页面事件、列表、课表和视图渲染 |
| `js/effective-schedule.js`, `js/date-utils.js` | 具体日期、校历、课程实例和周/日计算 |
| `js/exchange-solver.js`, `js/scoring.js` | 请假校验、候选、交换搜索与评分 |
| `js/versioning.js`, `js/storage-adapter.js`, `js/api-client.js` | 版本有效 moves、共享存储适配和 HTTP 调用 |
| `js/display-time.js`, `js/business-time.js` | 北京时间显示和业务时间限制 |
| `server/app.py`, `server/state_store.py` | HTTP 路由、状态投影、事务和 revision |
| `server/migrations.py`, `server/database.py` | schema、连接、迁移和种子 |
| `server/semester_templates.py`, `server/semester_import.py` | ZIP 规范、校验、预览、导入和学期生命周期 |
| `server/backup.py`, `server/audit.py`, `server/statistics.py` | 迁移包、审计和台账/统计推导 |
| `tests/`, `server_tests/` | Deno/页面与 Python/SQLite/API 回归测试 |
| `fixtures/`, `tools/` | 合成 H1/H2 ZIP、fixture 构建和公开演示重置工具 |
| `docs/` | 面向操作者、维护者和开发者的现行说明 |

## 12. 版本演进与已知限制

主要演进路径是：本地共享 SQLite 与版本/备份基础，随后形成标准模板与事务导入；当前公开发行版保留学期生命周期、校历与七天课表、请假分类与台账统计、北京时间与版本标签，并以完全合成的 fixture 和 reset 场景替换任何部署数据。发布变化见[变更日志](CHANGELOG.md)。

当前限制应保持清晰：系统只监听本机回环地址；没有认证、授权、审批、远程协作、自动 409 合并或任意 Excel 识别。未来若扩展远程使用，必须先独立设计身份、权限、TLS、备份保留、运维责任和威胁模型，不能直接暴露现有端口。

## 13. 需求-规则-实现-测试-文档追踪矩阵

| 关键需求 | 冻结规则/事实 | 主要实现 | 主要测试 | 专题文档 |
| --- | --- | --- | --- | --- |
| 请假与调课 | 请假不可上课、14 天窗口、交换守恒、多人统一求解 | `js/exchange-solver.js`, `js/effective-schedule.js` | `tests/tests.js`, `tests/command-runner.js` | [业务规则](BUSINESS_RULES.md), [用户手册](USER_GUIDE.md) |
| 实际课表与校历 | 日期优先、holiday 停课、调休 override、固定七天 | `js/effective-schedule.js`, `js/ui.js`, `js/app.js` | `tests/effective-timetable-tests.js`, `tests/semester-runtime-tests.js` | [实际课表](ACTUAL_TIMETABLE.md) |
| 版本与 activeMoves | 草稿不生效，确认追加，撤销恢复且保留历史 | `js/versioning.js`, `server/state_store.py` | `tests/effective-timetable-tests.js`, `server_tests/test_state_store.py` | [业务规则](BUSINESS_RULES.md), [数据库结构](DATABASE_SCHEMA.md) |
| 学期生命周期 | ZIP 校验、备份、inactive、激活、撤回、安全删除 | `server/semester_import.py`, `server/app.py` | `server_tests/test_stage5_api.py`, `server_tests/test_semester_import.py`, `server_tests/test_semester_import_fixture.py` | [ZIP 模板指南](DATA_TEMPLATE_GUIDE.md), [API](API.md) |
| 台账、统计与 CSV | 仅当前有效版本计已确认，协同教师排除请假者 | `server/statistics.py`, `js/statistics-csv.js`, `js/app.js` | `server_tests/test_statistics.py`, `tests/statistics-csv-tests.js` | [请假台账与统计](LEAVE_LEDGER_AND_STATISTICS.md) |
| SQLite、备份与审计 | schema 追加迁移、审计追加、恢复前备份和完整性检查 | `server/migrations.py`, `server/backup.py`, `server/audit.py` | `server_tests/test_database.py`, `server_tests/test_backup.py`, `server_tests/test_audit.py` | [数据库结构](DATABASE_SCHEMA.md), [备份与恢复](BACKUP_AND_RECOVERY.md) |
| 公开隔离与时间 | 单一 public-demo 身份与 namespace，显示固定北京时间 | `js/runtime-mode.js`, `js/display-time.js`, `server/app.py`, `tools/reset_public_demo.py` | `server_tests/test_public_demo_reset.py`, `tests/display-time-tests.js`, `tests/runtime-mode-tests.js` | [公开合成演示](PUBLIC_DEMO.md), [部署与运行](LOCAL_DEPLOYMENT.md), [隐私与 Git 边界](PRIVACY_AND_GIT.md) |

现行操作、维护和开发文档入口见[文档索引](README.md)。
