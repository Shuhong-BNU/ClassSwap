# 架构说明

## 组件边界

```text
浏览器 UI
  -> js/storage-adapter.js / js/api-client.js
  -> Python HTTP service (server/)
  -> SQLite
```

浏览器负责页面交互、日期展示、实际课表投影和本地会话 metadata；Python 服务负责 HTTP 边界、SQLite 事务、迁移、审计、备份、ZIP 校验/导入和统计推导。业务事实不在浏览器 localStorage 保存副本。

## 核心数据流

`GET /api/state` 返回活动学期的主数据、基础课程、校历、禁用时段、请假、方案和版本。前端的统一具体日期解析先应用学期范围和校历，再生成基础课程，最后叠加当前有效版本的 `activeMoves`。草稿和候选不进入实际投影。

写操作带 `expected_revision`。服务在 SQLite 事务中校验、写入、递增 revision 并追加审计；陈旧 revision 返回 409。迁移、备份、恢复、导入、激活和撤回使用额外锁与保护备份。

## 版本与统计

确认和撤销均产生追加式 `schedule_versions`；最新有效快照中的 `activeMoves` 是实际课表和统计的共同语义。统计服务直接读取 SQLite 的请假、课程和版本事实，避免持久化冗余汇总。

## 运行 profile

本仓库只保留 `public-demo`：服务监听 `127.0.0.1:8766`，使用
`runtime/classswap_demo.sqlite3`、`classswap-public-demo` 和
`classswap_public_demo_v1`。重置 API 与完整产品功能均在此单一公开合成边界内运行；
它不依赖其他目录、服务或运行数据。

## 时间与测试

显示层通过 `js/display-time.js` 明确使用 `Asia/Shanghai`；业务时间逻辑在 `js/business-time.js`，不依赖浏览器默认时区。Python `server/audit.py` 保存 display timezone 元数据。

测试分布在 `tests/`（Deno、页面 bootstrap、投影与 CSV）和 `server_tests/`（Python、SQLite、API、备份、导入、统计和 profile）。详细命令见[测试与验收](TESTING.md)。
