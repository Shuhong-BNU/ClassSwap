# ClassSwap

A local-first school timetable adjustment and semester management system.

ClassSwap is a local-first scheduling application for handling teacher leave, constraint-based course exchanges, effective timetable projection, audit trails, portable backups, and transactional semester imports.

ClassSwap 是一个本机运行的学校请假调课与课表管理系统。仓库仅提供可重复生成的合成演示数据，不包含真实学校、教师、请假、课表、操作日志或备份。

## 文档索引

- [用户手册](docs/USER_GUIDE.md)
- [数据模板指南](docs/DATA_TEMPLATE_GUIDE.md)
- [本地部署](docs/LOCAL_DEPLOYMENT.md)
- [备份与恢复](docs/BACKUP_AND_RECOVERY.md)
- [维护指南](docs/MAINTENANCE.md)
- [业务规则](docs/BUSINESS_RULES.md)
- [数据库结构](docs/DATABASE_SCHEMA.md)
- [API](docs/API.md)
- [测试指南](docs/TESTING.md)

## 功能概览

- 多教师请假批次与约束求解。
- 草稿、确定和撤销，以及最终实际课表投影。
- SQLite 共享存储与 revision 冲突保护。
- 操作审计、便携式完整备份和恢复。
- 空白学期模板、当前演示学期参考模板与事务化导入。

## 架构

```text
Browser UI
  -> JavaScript storage adapter / API client
  -> Python HTTP server
  -> SQLite
```

## 快速启动

需要 Python 3.9+，无需安装第三方 Python 包或前端依赖。

macOS：

```bash
./start.command
```

Windows：

```bat
start.bat
```

打开 [http://127.0.0.1:8766/](http://127.0.0.1:8766/)。这是脱敏演示服务，只绑定本机回环地址；不要直接暴露到公网。

## 测试

```bash
python3 -m compileall -q server server_tests
python3 -m unittest discover -s server_tests -v
deno check js/*.js tests/*.js
deno run --allow-read tests/command-runner.js
deno run --allow-read tests/shared-storage-tests.js
deno test --allow-read tests/effective-timetable-tests.js tests/session-context-tests.js tests/semester-runtime-tests.js
deno run --allow-read tests/migration-check.js
deno run --allow-read tests/school-name-scan.js
```

页面集成测试使用脱敏演示服务和浏览器打开 `http://127.0.0.1:8766/tests/integration-runner.html`。完整测试矩阵见 [测试指南](docs/TESTING.md)。

## 项目结构

```text
data/           Canonical synthetic demonstration seed
docs/           User, operation, API, and testing documentation
js/             Browser application and scheduling logic
server/         Python HTTP service, SQLite, backup, and import code
server_tests/   Python, SQLite, and API tests
tests/          JavaScript and page integration tests
tools/          Deterministic seed generation tools
```

## 数据隐私

公开仓库使用 17 位合成教师、14 个通用学科、7 个通用年级和 168 条合成基础课程。运行产生的 SQLite、WAL/SHM、备份、导出、日志和导入文件均被 Git 忽略。

## 已知限制

- 服务默认仅监听 `127.0.0.1`。
- 没有认证、权限隔离或审批流，操作者字段仅用于追踪。
- 不提供公网、局域网远程或移动端访问。
- 仅接受版本化 CSV/ZIP 模板，不识别任意 Excel 文件。

## License

[MIT](LICENSE), Copyright (c) 2026 Shuhong.
