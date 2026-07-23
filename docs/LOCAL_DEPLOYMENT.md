# 本地运行

ClassSwap 是公开、脱敏的本机演示，不是任何学校的正式部署包。

```bash
./start.command
```

服务只监听 `127.0.0.1:8766`。默认运行数据库为 `runtime/classswap_demo.sqlite3`，只保存合成演示状态；不要将运行目录、导出文件、日志或环境变量提交到 Git。

页面健康检查为 `http://127.0.0.1:8766/api/health`，其中必须返回 `classswap-public-demo` 和 `public-demo`。恢复演示时，使用“数据设置”中的“恢复合成演示现场”。

公开演示不提供公网部署、真实数据迁移、真实备份恢复或多环境运维流程。
