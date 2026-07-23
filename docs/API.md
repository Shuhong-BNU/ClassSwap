# API

公开演示 API 仅由同源 `http://127.0.0.1:8766` 调用，写请求要求 `X-App-Identity: classswap-public-demo`。

- `GET /api/health`：运行身份、环境和 schema。
- `GET /api/state`、`PUT /api/state`：共享状态快照与 revision 并发保护。
- `GET /api/statistics`：按日期、教师、请假性质、原因和处理状态过滤的台账及统计。
- `POST /api/demo/reset`：按预期 revision 恢复确定性的匿名演示场景。
- `POST /api/reset`：恢复空白合成业务状态。
- `GET /api/audit`：公开演示的本地审计记录。

时间字段保留标准 API 语义；页面与 CSV 统一显示北京时间。该 API 不接受真实学校数据，也不是远程服务接口。
