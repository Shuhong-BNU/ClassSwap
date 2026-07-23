# 演示数据结构

公开演示当前 schema version 为 **3**。SQLite 仅保存公开合成状态。

- 基础数据：`semesters`、`teachers`、`subjects`、`grades`、`periods`、`weekly_courses`、能力关系、禁用时段和 `calendar_exceptions`。
- 请假与方案：`leave_batches`、`leave_items`、`plans`、moves、`schedule_versions` 和版本 moves。
- `leave_items.leave_type` 为 `personal`、`official` 或历史 `unclassified`；`reason_code` 保存受控原因代码。
- 审计：`audit_events` 记录公开演示内的本地操作，用户界面固定转换为北京时间。

统计与台账不存储重复汇总，而从请假事实、版本快照和当前有效 moves 读取时计算。运行数据库及其旁路文件不属于源代码。
