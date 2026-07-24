# 数据库结构

公开演示数据库默认为 `runtime/classswap_demo.sqlite3`。当前代码的最新 schema 为 **5**；启动时按编号迁移顺序事务化升级。数据库版本高于当前代码支持范围、或遇到未知既有表且缺少迁移元数据时，服务拒绝重建或降级。

每个连接启用外键、WAL 和 busy timeout；写入使用 `BEGIN IMMEDIATE`，并由进程内锁串行化事务、备份和文件替换。

## 迁移

| 版本 | 当前作用 |
| --- | --- |
| 1 | 初始 SQLite 结构：主数据、学期、周课程、校历、请假、方案、版本、审计、备份和导入作业 |
| 2 | 请假/方案兼容字段、计划与请假关联、版本关联和 move 唯一约束 |
| 3 | `semester_activation_history`，记录激活、撤回、保护备份和 revision |
| 4 | `leave_items.leave_type`、`reason_code` 及分类索引，支持请假台账和统计 |
| 5 | 在方案/版本父对象内按教师与年级资源约束目标时段，保留 occurrence 唯一约束 |

Schema 5 的教师/年级索引均包含 `plan_id` 或 `version_id`。不同草稿和不同历史版本之间允许出现相同目标资源；同一方案或同一版本内部仍拒绝教师、年级或课程实例重复占用。

`schema_meta` 保存已应用版本和标准时间；`app_meta` 保存 `data_revision`、应用/种子元数据和星期配置。每次写入以 `expected_revision` 校验，并在成功后递增全库 revision。

## 表与事实边界

| 组 | 表 | 语义 |
| --- | --- | --- |
| 会话与元数据 | `schema_meta`, `app_meta`, `settings`, `operators`, `devices` | schema、共享设置、操作者和设备；浏览器 localStorage 不是业务副本 |
| 学期与主数据 | `semesters`, `teachers`, `subjects`, `grades` | 学期及全局稳定 ID；`semesters` 通过部分唯一索引保证最多一个 active |
| 学期课表 | `periods`, `teacher_capabilities`, `teacher_subject_overrides`, `teacher_grade_overrides`, `weekly_courses`, `calendar_exceptions`, `blocked_slots` | 节次、能力、168 基础课程、具体日期校历和禁用时段 |
| 请假与方案 | `leave_batches`, `leave_items`, `plans`, `plan_leave_items`, `plan_moves` | 批次、分类请假、草稿/确定方案和结构化 moves |
| 版本 | `schedule_versions`, `schedule_version_moves` | `initial`、`confirm`、`revert` 追加式版本及不可变 move 快照 |
| 审计与生命周期 | `audit_events`, `backups`, `import_jobs`, `import_files`, `semester_activation_history` | 操作日志、完整迁移包、ZIP 作业和学期激活/撤回历史 |

`weekly_courses` 对 active 教师时段和 active 年级时段设唯一索引。`calendar_exceptions` 以学期+日期唯一，支持 `holiday`、`makeup_workday`、`no_class`、`exam`、`school_event` 和 `weekday_override`。`blocked_slots` 可指定年级或 `ALL`。

## 版本、JSON 与统计

课程、学期、节次、校历、moves、版本和审计主体保存在关系表中。JSON 仅用于可扩展快照和元数据，例如设置、评分摘要、受影响课程、当前有效 `activeMoves`、说明和审计 metadata。

请假台账与统计在读取时基于 SQLite 事实和当前有效版本推导，不写入另一套汇总表。草稿不计入确认解决；撤销改变当前有效状态但保留版本证据。

所有用户可见时间由前端明确转换为 `Asia/Shanghai`；数据库历史标准时间和无时区兼容字段不会因显示而批量改写。

## 维护边界

`data/seed.json` 是初始 H1 的规范静态种子，含 17 名教师、14 个学科、7 个年级和 168 条基础课程。不要同时手工维护种子与 SQLite，也不要在运行服务时绕过 API 直接写库。诊断优先使用 `/api/health` 和 `/api/meta`；恢复、导入和完整性检查遵循[备份与恢复](BACKUP_AND_RECOVERY.md)。
