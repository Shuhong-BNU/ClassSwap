# 学期 ZIP 模板指南

“上传标准模板”是新学期的标准输入路径。下载当前学期参考模板和复制当前基础数据仅用于辅助建档，不能取代对独立标准 ZIP 的校验。

## 包格式与限制

标准 ZIP 根目录必须直接包含 11 个文件：`template_manifest.json` 和 10 个 CSV。其中 9 个 CSV 必需，`leave_requests.csv` 可选；缺少可选文件会产生 warning，不是 error。

| 文件 | 必需 | 用途 |
| --- | --- | --- |
| `template_manifest.json` | 是 | 模板类型 `classswap-semester-import`、版本、编码和文件清单 |
| `semesters.csv` | 是 | 单一目标学期的 ID、名称、日期和备注 |
| `teachers.csv` | 是 | 教师主数据 |
| `subjects.csv` | 是 | 学科主数据 |
| `grades.csv` | 是 | 年级及排序 |
| `teacher_capabilities.csv` | 是 | 本学期教师、学科、年级能力组合 |
| `weekly_schedule.csv` | 是 | 基础周课程 |
| `periods.csv` | 是 | 节次时间、连续课分组和启用状态 |
| `school_calendar.csv` | 是 | 节假日、停课、活动、考试和调休 |
| `blocked_slots.csv` | 是 | 固定禁用时段 |
| `leave_requests.csv` | 否 | 可选批量请假导入 |

ZIP 最大 16 MiB。CSV 使用 UTF-8（可带 BOM），日期为 `YYYY-MM-DD`，时间为 `HH:MM`，布尔值为 `1`/`0`，状态为 `active`/`inactive`。不改变文件名、列名、模板类型或根目录结构。

## 字段参考

| 文件 | 字段 |
| --- | --- |
| `semesters.csv` | `semester_id`, `semester_name`, `start_date`, `end_date`, `notes` |
| `teachers.csv` | `teacher_id`, `teacher_name`, `status`, `notes` |
| `subjects.csv` | `subject_id`, `subject_name`, `status`, `notes` |
| `grades.csv` | `grade_id`, `grade_name`, `sort_order`, `status`, `notes` |
| `teacher_capabilities.csv` | `semester_id`, `teacher_id`, `subject_id`, `grade_id`, `enabled`, `notes` |
| `weekly_schedule.csv` | `semester_id`, `course_id`, `weekday`, `period_id`, `grade_id`, `teacher_id`, `subject_id`, `status`, `notes` |
| `periods.csv` | `semester_id`, `period_id`, `period_name`, `start_time`, `end_time`, `continuous_group`, `sort_order`, `enabled` |
| `school_calendar.csv` | `semester_id`, `date`, `day_type`, `weekday_override`, `description`, `notes` |
| `blocked_slots.csv` | `semester_id`, `weekday`, `period_id`, `grade_id`, `reason`, `enabled` |
| `leave_requests.csv` | `semester_id`, `leave_id`, `teacher_id`, `start_date`, `start_period_id`, `end_date`, `end_period_id`, `reason`, `notes` |

`semester_id` 必须在所有相关行一致，且每次导入只包含一个学期。已存在的学期 ID 会被拒绝，系统不会静默覆盖。

## 校历与基础课程

`weekday` 和 `weekday_override` 使用 `星期一` 至 `星期日`。`school_calendar.csv` 的 `day_type` 可为 `normal`、`holiday`、`no_class`、`exam`、`school_event` 或 `makeup_workday`。调休补课必须填写 `weekday_override`；holiday、停课、考试和学校活动日不产生普通课程。

每条 active 基础周课程必须匹配 enabled 的教师能力，不能与同教师/同年级的周时段冲突，不能占用停用节次、禁用时段或星期五第五节班会。`continuous_group` 决定连续课边界；午休前后应使用不同分组。

可选 `leave_requests.csv` 只创建 pending 请假批次；它不会自动生成、保存或确认调课方案。

## 导入流程

1. 准备独立 ZIP，并检查目标学期 ID、日期、校历和基础数据。
2. 在“新学期 ZIP 导入”上传 ZIP，修复所有 errors；warnings 必须逐项核对并确认。
3. 查看差异预览，特别核对主数据、能力、基础课、节次、校历和禁用时段。
4. 点击“备份并导入”。系统先创建完整迁移包，再在单一事务中导入 inactive 学期并执行完整性和外键校验。
5. 核对导入结果。旧活动学期在此之前保持不变。
6. 在安排好的窗口点击“激活新学期”。必要时使用“撤回本次激活 / 恢复上一学期”；撤回不删除新学期。

当前参考模板只含可复用基础数据，不含请假、草稿、方案、版本、有效调课和审计历史。完整数据库迁移请使用[备份与恢复](BACKUP_AND_RECOVERY.md)中的迁移包。
