# 数据库结构

## 1. 总体架构

正式数据库默认位于 `runtime/course_scheduler.sqlite3`。应用版本为 `2.0.0-local`，当前 schema version 为 `2`。

每个连接启用：

- `PRAGMA foreign_keys=ON`；
- `busy_timeout=5000`；
- WAL journal mode。

普通写事务使用 `BEGIN IMMEDIATE`。数据库对象通过进程内可重入锁串行化事务、快照、备份和文件替换。

## 2. schema 迁移

`schema_meta` 记录已应用版本和 UTC 时间。`server/migrations.py` 按版本顺序运行迁移，每个版本在单独事务中执行；失败回滚。

行为约束：

- 空数据库从 0 迁移到最新版本，再写入规范种子；
- 重复启动是幂等的；
- 未知现有表但没有 `schema_meta` 时拒绝重建；
- 数据库版本高于代码支持版本时拒绝启动；
- 不自动降级或删除数据。

## 3. 元数据与身份

| 表 | 用途 |
| --- | --- |
| `schema_meta` | schema 版本和应用时间 |
| `app_meta` | `data_revision`、应用版本、种子版本、星期 JSON |
| `settings` | 当前业务时间等共享设置 JSON |
| `operators` | 稳定操作者 ID、姓名、状态和时间 |
| `devices` | 稳定设备 ID、名称、User-Agent 和时间 |

`data_revision` 是全库正式业务并发版本。读取快照返回当前值；写入事务比较 `expected_revision`，成功后加 1。

## 4. 学期主数据

| 表 | 主键/约束 | 用途 |
| --- | --- | --- |
| `semesters` | `semester_id`；最多一个 `is_active=1` | 学期日期和活动状态 |
| `teachers` | `teacher_id` | 全局稳定教师主数据 |
| `subjects` | `subject_id` | 全局稳定学科主数据 |
| `grades` | `grade_id` | 全局稳定年级主数据 |
| `periods` | 学期+节次 | 开始/结束、连续分组、排序、启用 |
| `teacher_capabilities` | 学期+教师+学科+年级 | 本学期授课能力 |
| `teacher_subject_overrides` | 学期+教师+学科 | 兼容附加学科能力 |
| `teacher_grade_overrides` | 学期+教师+年级 | 兼容附加年级能力 |
| `weekly_courses` | 学期+课程 | 周基础课程 |
| `calendar_exceptions` | 学期+日期 | 校历例外和 weekday override |
| `blocked_slots` | 学期+星期+节次+年级 | 禁用时段，年级可为 `ALL` |

`weekly_courses` 有 active 教师时段和 active 年级时段唯一索引，并通过复合外键引用本学期节次。

## 5. 请假、方案和版本

| 表 | 用途 |
| --- | --- |
| `leave_batches` | 学期内请假批次和状态 |
| `leave_items` | 教师区间、受影响 occurrence ID/快照、顺序 |
| `plans` | 草稿/确定方案、分数、未解决实例、说明 |
| `plan_leave_items` | 方案与请假项多对多关联 |
| `plan_moves` | 方案 moves 的结构化明细 |
| `schedule_versions` | `initial`、`confirm`、`revert` 追加式版本 |
| `schedule_version_moves` | 版本内不可变 move 快照 |

每个 plan/version 内 `occurrence_id` 唯一，目标 `to_date + to_period` 唯一。撤销通过新版本表达，不删除历史。

## 6. 审计、备份和导入

| 表 | 用途 |
| --- | --- |
| `audit_events` | 追加式成功/失败操作日志 |
| `backups` | 迁移包文件、hash、schema、应用版本、原因和时间 |
| `import_jobs` | 模板版本、学期、状态、warning 确认、摘要、backup ID |
| `import_files` | 每个导入文件的 SHA-256 和行数 |

`audit_events` 主要字段：

- `event_id`、`server_time_utc`、`display_timezone`；
- `operator_id`、`operator_name_snapshot`；
- `device_id`、`device_name_snapshot`、`browser_user_agent`；
- `action_type`、`object_type`、`object_id`；
- `success`、`previous_revision`、`new_revision`；
- `change_summary`、`request_id`、`error_code`、`metadata_json`。

名称快照在追加时从主数据解析，后续改名不改变历史。

## 7. JSON 字段边界

JSON 只用于兼容和扩展结构，例如设置、分数、未解决 occurrence、说明、受影响课程快照和审计 metadata。教师、课程、学期、节次、校历、moves、版本和审计主体均为可查询关系表。

## 8. 种子与只读基础课

`data/seed.json` 是初次初始化的规范合成演示种子，包含 `demo-2026-H1`、17 位教师、14 个学科、7 个年级、5 个节次和 168 条课程。`tests/migration-check.js` 校验课程逐条结构、教师和年级时段唯一性、班会禁用规则，以及生成的浏览器 seed 一致性。

不要手工同时维护数据库与种子。种子变更必须更新确定性生成器并通过一致性核验；公开演示用的 168 条课程不应在运行时被修改。

## 9. 运维查询

健康和元数据优先通过 API 查询：

```text
GET /api/health
GET /api/meta
```

不要在服务运行时用 SQLite 客户端直接写库。只读诊断也应先备份，并避免与恢复或导入同时进行。
