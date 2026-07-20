# HTTP API

## 1. 基本约定

默认 base URL：`http://127.0.0.1:8765`。

- 响应主体通常为 JSON；下载接口返回 ZIP/blob。
- 写接口只允许同源本机 Origin，或受控本机工具的无 Origin 请求。
- JSON 请求上限 8 MiB，完整备份上限 128 MiB，模板上限 16 MiB。
- 错误响应包含稳定 `error_code`、中文 `message`，冲突时包含最新 `data_revision`。
- 正式写入携带 `expected_revision`；不匹配返回 409。

浏览器请求上下文可包含：

- `X-Request-ID`；
- `X-Device-ID`、`X-Device-Name`；
- `X-Operator-ID`、`X-Operator-Name`；
- `X-Client-Time`、`X-Client-Timezone`；
- `User-Agent`。

服务端时间以 UTC 记录，页面按 `Asia/Shanghai` 显示。

## 2. 读取接口

### `GET /api/health`

返回服务、数据库状态和 `schema_version`。

### `GET /api/meta`

返回 `application_version`、`schema_version`、`data_revision`、`active_semester_id` 和 `storage=sqlite`。

### `GET /api/state`

返回：

- `data_revision`；
- `state`：教师业务状态、请假、草稿、确定方案、版本、业务时间；
- `model_data`：活动学期、教师、学科、年级、节次、课程、校历和禁用时段投影；
- `active_leave_batch`；
- `generated_plans`。

### `GET /api/export/business`

导出兼容业务 JSON 投影。它不是完整数据库迁移包。

### `GET /api/audit?limit=100&offset=0`

按最新优先分页返回审计事件。服务端限制分页参数范围。

### `GET /api/templates/blank`

下载空白标准模板 ZIP，10 个 CSV 都只有表头。

### `GET /api/templates/current-semester`

从 SQLite 的当前活动学期下载参考数据模板。包只含主数据、有效能力、基础周课表、节次、校历和禁用时段；不含请假、草稿、调课版本、操作日志或实际调课结果。文件名包含来源学期 ID。

### `GET /api/templates/download`

兼容旧调用，等同于空白模板下载。

## 3. 状态写入

### `PUT /api/state`

请求：

```json
{
  "expected_revision": 12,
  "state": {},
  "active_leave_batch": [],
  "generated_plans": [],
  "audit": {
    "action_type": "draft_saved",
    "object_type": "plan",
    "object_id": "draft-id",
    "change_summary": "保存调课草稿",
    "metadata": {}
  }
}
```

服务端校验 action 与路径允许列表，在一个事务中更新结构化状态、revision 和审计。客户端不能把普通状态写入伪装成备份恢复等其他动作。

### `POST /api/reset`

请求包含 `expected_revision` 和 audit 上下文。恢复规范默认业务状态，不删除审计历史。

## 4. 兼容业务 JSON 导入

### `POST /api/legacy/import/preview`

请求：`{"json":"..."}`。只读解析并返回摘要、源 SHA-256 和是否需要覆盖确认，不改变 revision。

### `POST /api/legacy/import/commit`

请求包含 `json`、`expected_revision` 和 `confirm_overwrite`。已有用户数据时禁止静默覆盖；失败保持当前数据。

## 5. 身份登记

### `POST /api/operators`

登记或更新稳定 `operator_id`、`name` 和 `active`。

### `POST /api/devices`

登记或更新稳定 `device_id`、`name` 和 `user_agent`。

登记是 upsert；历史审计名称快照不随主数据改名。

## 6. 完整备份

### `POST /api/backups/export`

请求可包含 `reason`。返回完整迁移包下载，并追加 `backup_exported` 审计。

### `POST /api/backups/restore`

主体为 ZIP 二进制，revision 通过请求头/上下文传递。服务先校验、自动恢复前备份，再原子替换；成功返回新的完整状态快照。

## 7. 新学期导入

### `POST /api/semester-import/validate`

主体为模板 ZIP。返回 `valid`、`import_job_id`、files、issues 和 summary。校验成功会保存源包、文件 SHA-256/行数和导入作业，但不改变正式业务 revision。

### `POST /api/semester-import/validate-files`

请求：`{"files":{"teachers.csv":"..."}}`。服务将标准文本文件组装为模板包并使用同一校验器。

### `POST /api/semester-import/copy-current`

请求：

```json
{
  "semester_id": "2027-H1",
  "semester_name": "2027年上半年",
  "start_date": "2027-02-01",
  "end_date": "2027-06-30"
}
```

复制当前活动学期的基础数据，生成可继续预览的导入作业。这是本机向导流程，不同于下载当前学期数据模板；两者都不复制请假、草稿、调课版本或操作日志。

### `POST /api/semester-import/preview`

请求：`{"import_job_id":"import-..."}`。返回目标学期、当前活动学期、数据计数、主数据差异、冲突数和 `can_commit`。

### `POST /api/semester-import/commit`

请求：

```json
{
  "import_job_id": "import-...",
  "expected_revision": 12,
  "confirm_warnings": true
}
```

服务重新校验源包，强制 warning 确认，先生成完整备份，再以单事务导入 inactive 学期并执行导入后验证。目标学期已存在时拒绝覆盖。

### `POST /api/semester-import/activate`

请求包含 `semester_id` 和 `expected_revision`。单独切换活动学期，为没有版本的学期创建 `V1 initial`，返回新状态快照并记录 `semester_activated`。

## 8. 常见错误

| HTTP | `error_code` 类别 | 处理 |
| --- | --- | --- |
| 400 | validation / invalid request | 修正请求、JSON、模板或迁移包 |
| 403 | forbidden origin | 使用服务自身页面，不跨 origin 写入 |
| 404 | not found | 核对路径和对象 ID |
| 409 | revision conflict / existing data | 刷新最新状态，核对后重做 |
| 413 | body too large | 缩小文件并使用规定上限 |
| 500 | internal error | 保留日志和备份，停止重复写入并排查 |

API 是本地应用内部契约，不提供远程认证或第三方公共 API 保证。
