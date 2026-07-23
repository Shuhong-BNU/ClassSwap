# 部署与运行

## 运行边界

本系统仅供当前电脑使用，服务默认监听 `127.0.0.1`。没有局域网、公网、云、Tailscale、手机远程访问、登录认证、权限隔离或 TLS。不要通过端口转发、代理或隧道暴露本地服务。

需要 Python 3.9 或更高版本、现代桌面浏览器和项目目录读写权限。系统没有第三方 Python 依赖，不需要 Node.js 或联网安装。

```bash
python3 --version
```

## 公开演示环境

本仓库只提供一个本机 `public-demo` 环境：`./start.command` 默认打开
`http://127.0.0.1:8766/`，数据库为 `runtime/classswap_demo.sqlite3`。它只包含合成
资料，运行身份为 `classswap-public-demo`，浏览器存储前缀为
`classswap_public_demo_v1`。端口占用会明确报错，不会静默换端口；关闭启动终端或按
`Ctrl+C` 会停止服务。

当前仓库仅提供 macOS `.command` 启动脚本。维护人员如需直接启动可使用：

```bash
python3 -m server.app --host 127.0.0.1 --port 8766 --data-dir runtime
```

需要隔离试验时可显式指定临时数据目录和端口：

```bash
python3 -m server.app --host 127.0.0.1 --port 8877 --data-dir /tmp/classswap-demo-test --runtime-profile public-demo
```

恢复合成空白基线或完整演示现场的入口见[公开合成演示](PUBLIC_DEMO.md)。不要把
`runtime/` 的任何文件提交到 Git。

## 健康检查与运行文件

浏览器可打开：

```text
http://127.0.0.1:8766/api/health
http://127.0.0.1:8766/api/meta
```

运行目录可能出现数据库、`-wal`、`-shm`、`backups/` 和 `imports/`。服务运行时不要手工复制单个 SQLite 文件；应使用页面的完整迁移包。`runtime/` 不进入 Git。

浏览器刷新只重新加载页面；后端重启需要停止后重新运行启动命令。多个浏览器应使用完全相同的 HTTP URL，不能用 `file://` 打开 `index.html` 作为服务入口。

## 常见故障

- **端口被占用**：停止占用进程后重试；不要让操作人员同时连接不明端口或数据目录。
- **无法连接**：确认启动终端仍在、URL 正确，并检查 `/api/health`。
- **HTTP 409**：页面基于旧 revision；刷新并核对新状态后重做。
- **schema 高于代码支持版本**：保留数据库，使用匹配代码或在副本上完成迁移；不要删除 `schema_meta` 或降级。
- **怀疑损坏**：停止服务、保留现场，在新临时目录验证最近的完整迁移包。不要反复覆盖当前库。

安全升级和恢复流程见[维护指南](MAINTENANCE.md)与[备份与恢复](BACKUP_AND_RECOVERY.md)。
