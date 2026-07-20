# 本地部署

## 1. 适用范围

当前部署方式仅供一台电脑本地使用。服务默认监听 `127.0.0.1`，不提供局域网、公网、云服务器、Tailscale 或手机远程访问。

## 2. 环境要求

- Python 3.9 或更高版本；
- 现代桌面浏览器；
- 对项目目录和数据目录具有读写权限；
- 不需要第三方 Python 包、Node.js 构建或联网安装。

检查版本：

```bash
python3 --version
```

Windows 也可使用：

```bat
py -3 --version
```

## 3. macOS 启动

Finder 中双击 `start.command`，或在终端进入项目目录后运行：

```bash
./start.command
```

若脚本没有执行权限：

```bash
chmod +x start.command
./start.command
```

## 4. Windows 启动

资源管理器中双击 `start.bat`，或在命令提示符进入项目目录后运行：

```bat
start.bat
```

脚本优先使用 `py -3`，再尝试 `python`，并检查版本不低于 3.9。

## 5. 地址与停止

默认地址：

```text
http://127.0.0.1:8765/
```

停止：回到启动窗口按 `Ctrl+C`，等待“正在停止本地服务”。正常停止有助于完成 SQLite 连接和 WAL 收尾。

## 6. 自定义端口和数据目录

macOS：

```bash
./start.command --port 8877 --data-dir /absolute/path/to/scheduler-data
```

Windows：

```bat
start.bat --port 8877 --data-dir D:\scheduler-data
```

然后访问 `http://127.0.0.1:8877/`。数据目录必须是明确、可备份且当前用户可写的目录。

直接运行模块的等价命令：

```bash
python3 -m server.app --host 127.0.0.1 --port 8765 --data-dir runtime
```

不要为了远程访问把 `--host` 改为公开地址。当前版本没有认证、权限控制或 TLS。

## 7. 数据文件

默认正式数据库：

```text
runtime/course_scheduler.sqlite3
```

运行时可能同时存在：

- `course_scheduler.sqlite3-wal`；
- `course_scheduler.sqlite3-shm`；
- `backups/` 自动备份；
- `imports/` 已校验导入源包。

服务运行时不要手工复制单个数据库文件。使用页面“导出完整迁移包”，或先正常停止服务后再进行受控维护。

## 8. 跨浏览器共享原理

所有浏览器访问同一个 HTTP 服务，正式读写进入同一个 SQLite。浏览器 localStorage 只保存稳定设备 ID 等本地会话元数据，不保存 HTTP 模式正式业务副本。

`file://` 与 `http://127.0.0.1` 的 origin 不同，HTTP 页面不能自动读取旧 file localStorage；不同浏览器的 file localStorage 也互不共享。旧数据必须显式导出 JSON 后导入。

## 9. 启动故障

端口占用时服务返回退出码 2，并明确提示端口。可停止占用程序，或换一个端口。

数据库 schema 高于当前代码支持版本时服务返回退出码 3，且不会删除、降级或重建数据库。先保留数据库与完整迁移包，再使用匹配代码版本处理。

健康检查：

```text
http://127.0.0.1:8765/api/health
```

元数据检查：

```text
http://127.0.0.1:8765/api/meta
```

## 10. 更新代码

1. 导出完整迁移包。
2. 正常停止服务。
3. 记录当前 Git commit 与 schema version。
4. 更新代码，不覆盖 `runtime/`。
5. 运行测试。
6. 启动服务；编号迁移会在事务中自动执行。
7. 检查 `/api/meta`、活动学期和实际课表。

迁移失败会回滚该次 schema 变更；未知数据库不自动重建。
