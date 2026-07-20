# 数据模板指南

## 1. 获取与格式

在“数据设置 > 新学期导入向导”可下载两类模板包。模板包版本为 `1`，类型为 `classswap-semester-import`：

- “下载空白模板”是 10 个 CSV 的表头包，manifest 的 `package_mode` 为 `blank`。
- “下载当前学期数据模板”只从活动学期 SQLite 导出参考基础数据，manifest 的 `package_mode` 为 `current_semester_reference`，并标明来源学期和生成时间。

当前学期数据模板包含教师、学科、年级、有效能力组合、基础周课表、节次、校历和禁用时段；不包含请假、草稿、调课版本、实际课表、操作日志或其他运营历史。它用于创建下一个学期，不是完整迁移包：上传前必须修改 `semesters.csv` 的学期 ID 和日期，并重新核对 `school_calendar.csv`。

要求：

- ZIP 最大 16 MiB；
- CSV 使用 UTF-8，可带或不带 BOM；
- 日期使用 `YYYY-MM-DD`；
- 时间使用 24 小时 `HH:MM`；
- 布尔值使用 `1` 或 `0`；
- 状态使用 `active` 或 `inactive`；
- ID 在其定义范围内唯一，关联字段必须引用已存在 ID；
- 不要改列名，不要加入目录层级，不要改 `template_manifest.json` 的模板类型和版本。

完整 ZIP 可直接上传。也可多次选择标准 CSV，页面会按文件名累积，最后点击“校验已选 CSV”。

## 2. 文件清单

| 文件 | 必需 | 主键 | 用途 |
| --- | --- | --- | --- |
| `template_manifest.json` | 是 | - | 模板类型、版本、编码和文件列清单 |
| `semesters.csv` | 是 | `semester_id` | 学期名称与日期范围 |
| `teachers.csv` | 是 | `teacher_id` | 教师主数据 |
| `subjects.csv` | 是 | `subject_id` | 学科主数据 |
| `grades.csv` | 是 | `grade_id` | 年级主数据与排序 |
| `teacher_capabilities.csv` | 是 | 学期+教师+学科+年级 | 本学期授课能力 |
| `weekly_schedule.csv` | 是 | 学期+课程 | 周基础课程 |
| `periods.csv` | 是 | 学期+节次 | 节次时间和连续课分组 |
| `school_calendar.csv` | 是 | 学期+日期 | 节假日、停课、考试、活动和调休 |
| `blocked_slots.csv` | 是 | 学期+星期+节次+年级 | 固定禁用时段 |
| `leave_requests.csv` | 否 | 学期+请假 | 可选批量请假 |

缺少可选 `leave_requests.csv` 会产生 warning，不会产生 error；导入前仍需明确确认。

## 3. 每个 CSV 字段

### `semesters.csv`

| 字段 | 必填 | 说明 |
| --- | --- | --- |
| `semester_id` | 是 | 稳定唯一 ID，例如 `2027-H1` |
| `semester_name` | 是 | 页面显示名称 |
| `start_date` | 是 | 学期开始日期 |
| `end_date` | 是 | 学期结束日期，不早于开始日期 |
| `notes` | 否 | 备注 |

每次导入必须且只能包含一个学期，且所有带 `semester_id` 的行必须一致。已存在学期不能被静默覆盖。

### `teachers.csv`

| 字段 | 必填 | 说明 |
| --- | --- | --- |
| `teacher_id` | 是 | 稳定 ID；不要把姓名当作可变 ID |
| `teacher_name` | 是 | 显示姓名 |
| `status` | 是 | `active` 或 `inactive` |
| `notes` | 否 | 备注 |

### `subjects.csv`

字段：`subject_id`、`subject_name`、`status`、`notes`。`status` 仅允许 `active`/`inactive`。

### `grades.csv`

字段：`grade_id`、`grade_name`、`sort_order`、`status`、`notes`。`sort_order` 是大于等于 1 的整数。

### `teacher_capabilities.csv`

| 字段 | 说明 |
| --- | --- |
| `semester_id` | 所属学期 |
| `teacher_id` | 引用教师 |
| `subject_id` | 引用学科 |
| `grade_id` | 引用年级 |
| `enabled` | `1` 启用，`0` 停用 |
| `notes` | 备注 |

每条 active 周课程必须有完全匹配且 enabled 的教师+学科+年级能力记录。

### `weekly_schedule.csv`

| 字段 | 说明 |
| --- | --- |
| `semester_id` | 所属学期 |
| `course_id` | 学期内稳定课程 ID |
| `weekday` | `星期一` 至 `星期日` |
| `period_id` | 引用本学期节次 |
| `grade_id` | 引用年级 |
| `teacher_id` | 引用教师 |
| `subject_id` | 引用学科 |
| `status` | `active` 或 `inactive` |
| `notes` | 备注 |

同一教师、同一周时段最多一课；同一年级、同一周时段最多一课。active 课程不能占用停用节次、禁用时段或星期五第五节。

### `periods.csv`

| 字段 | 说明 |
| --- | --- |
| `semester_id` | 所属学期 |
| `period_id` | 稳定节次 ID，例如 `P1` |
| `period_name` | 显示名称，例如“第一节” |
| `start_time` | 开始时间，参与业务时间过滤 |
| `end_time` | 结束时间，必须晚于开始时间 |
| `continuous_group` | 连续课分组，例如 `morning`、`afternoon`、`break` |
| `sort_order` | 大于等于 1 的整数 |
| `enabled` | `1` 或 `0` |

启用节次时间不能重叠。连续课只在相同 `continuous_group` 内计算；午休前后应使用不同分组。星期五第五节通过 `period_id`、`period_name` 或 `sort_order=5` 识别，不能通过改 ID 绕过。

### `school_calendar.csv`

| 字段 | 说明 |
| --- | --- |
| `semester_id` | 所属学期 |
| `date` | 学期范围内具体日期 |
| `day_type` | 日期类型 |
| `weekday_override` | 调休使用的周课表星期 |
| `description` | 页面显示说明 |
| `notes` | 备注 |

`day_type` 可用值：

- `normal`：普通日期；
- `holiday`：节假日，不产生普通课程；
- `no_class`：停课日；
- `exam`：考试日；
- `school_event`：学校活动日；
- `makeup_workday`：补班/调休上课日，必须填写 `weekday_override`。

`weekday_override` 例如 `星期一`，表示该日期按星期一周课表生成课程。

### `blocked_slots.csv`

字段：`semester_id`、`weekday`、`period_id`、`grade_id`、`reason`、`enabled`。

`grade_id` 可填具体年级或 `ALL`。enabled 禁用时段会同时影响实际课表、请假识别、候选生成和冲突检查。

### `leave_requests.csv`

字段：`semester_id`、`leave_id`、`teacher_id`、`start_date`、`start_period_id`、`end_date`、`end_period_id`、`reason`、`notes`。

请假日期必须位于学期内；同日结束节次不能早于开始节次；完全相同的教师和区间不能重复。导入只创建 pending 请假批次，后续仍由用户进入现有流程手动求解、选方案、保存草稿和确定。

## 4. 校验结果

每个 issue 包含：

- `file`；
- `row`；
- `field`；
- `error_code`；
- `message`；
- `value`；
- `suggestion`；
- `level`（`error` 或 `warning`）。

errors 未清零不能继续。warnings 会显示在页面，用户必须明确确认接受后才能提交；服务端也会再次验证该确认标志。

## 5. 推荐维护流程

1. 选择空白模板或当前学期数据模板，不复用来历不明的旧表头。
2. 先确定稳定 ID，再填写显示名称。
3. 先填主数据和 periods，再填能力、课表、校历和禁用时段。
4. 在导入前保留一份填写完成的原始模板包。
5. 上传后逐条处理 errors 和 warnings。
6. 核对差异摘要，尤其是修改/停用主数据、168 课程数量、能力、冲突和禁用时段。
7. 完成自动备份和 inactive 导入后，再安排人工激活窗口。
