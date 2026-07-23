# HTTP API

本 API 是本地应用内部契约，不是对第三方的公开远程 API。唯一 base URL 为 `http://127.0.0.1:8766`，运行身份为 `classswap-public-demo` / `public-demo`。

JSON 写请求需要匹配 `expected_revision`，不匹配返回 409 和最新 revision。浏览器请求可携带 request、设备、操作者、客户端时间和 User-Agent 上下文；服务端记录审计。用户界面显示北京时间，原始时间字段保持其既有语义。

## 读取接口

| 方法与路径 | 用途 |
| --- | --- |
| `GET /api/health` | 服务、数据库和 schema 健康状态 |
| `GET /api/runtime-identity` | public-demo 的运行身份和浏览器存储前缀 |
| `GET /api/meta` | 应用版本、schema、revision、活动学期和存储类型 |
| `GET /api/state` | 当前活动学期的业务状态、主数据、课程、校历、禁用时段、版本和生成方案 |
| `GET /api/semester-import/activation-status` | 最近可撤回的学期激活状态 |
| `GET /api/statistics` | 按学期、日期、性质、原因、教师、处理状态和批次筛选的台账及统计 |
| `GET /api/export/business` | 兼容业务 JSON，不是完整迁移包 |
| `GET /api/audit?limit=&offset=` | 追加式操作日志分页 |
| `GET /api/templates/blank` | 空白标准 ZIP |
| `GET /api/templates/current-semester` | 活动学期基础参考 ZIP |
| `GET /api/templates/download` | 空白模板的兼容路径 |

`/api/state` 的活动学期 `model_data` 包含教师、学科、年级、节次、基础课程、`school_calendar` 和禁用时段投影。统计结果含请假明细、课程细节、汇总表、关联版本时间和当前筛选条件。

## 写入、身份与备份

| 方法与路径 | 用途 |
| --- | --- |
| `PUT /api/state` | 保存结构化业务状态、revision 和允许的审计动作 |
| `POST /api/reset` | 恢复规范默认业务状态，不删除审计历史 |
| `POST /api/operators` | 登记或更新稳定操作者 |
| `POST /api/devices` | 登记或更新稳定设备 |
| `POST /api/backups/export` | 下载完整 SQLite 迁移包并记录审计 |
| `POST /api/backups/restore` | 校验 ZIP、自动备份当前库并原子恢复 |
| `POST /api/legacy/import/preview` | 只读预览兼容业务 JSON |
| `POST /api/legacy/import/commit` | 经明确覆盖确认后导入兼容业务 JSON |

`POST /api/public-demo/reset-baseline` 与 `POST /api/public-demo/reset-demo` 均要求
`{ "confirm_reset": true }`，分别恢复合成 H1 空白基线和完整 H2 演示现场。它们只存在于
public-demo，且会先备份当前本机演示库。

## 学期 ZIP 生命周期

| 方法与路径 | 用途 |
| --- | --- |
| `POST /api/semester-import/validate` | 上传 ZIP 并生成校验作业，不改变当前 revision |
| `POST /api/semester-import/validate-files` | 将逐文件文本按同一规则校验 |
| `POST /api/semester-import/copy-current` | 复制活动学期基础数据为辅助导入作业 |
| `POST /api/semester-import/preview` | 返回目标学期、差异、冲突、计数和是否可提交 |
| `POST /api/semester-import/commit` | 重新校验、确认 warnings、自动备份并事务化导入 inactive 学期 |
| `POST /api/semester-import/activate` | 显式切换唯一 active 学期，记录保护备份和审计 |
| `POST /api/semester-import/rollback-activation` | 撤回最近一次可撤回激活并恢复上一学期，保留目标学期 |
| `POST /api/semester-import/delete` | 仅在安全条件满足时删除非活动学期；有业务关联的数据不能静默删除 |

目标 `semester_id` 已存在时，校验/提交拒绝覆盖。模板 ZIP 的结构和字段见[学期 ZIP 模板指南](DATA_TEMPLATE_GUIDE.md)。

## 错误约定

错误响应使用稳定 `error_code` 和中文 `message`。常见情况：400 为请求或校验错误、403 为非允许 origin、404 为对象/路径不存在、409 为 revision 或已存在数据冲突、413 为主体过大、500 为内部错误。写入失败时保留错误、request ID 和现有数据，避免重复提交。
