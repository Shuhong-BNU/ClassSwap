# 测试与验收

自动测试必须使用临时目录和临时 SQLite，不能把持久化 `runtime/classswap_demo.sqlite3` 当作写测试对象。测试后应删除临时数据目录，并确认 Git 未出现运行产物。

## 自动检查

从仓库根目录运行与改动相关的检查：

```bash
python3 -m compileall -q server server_tests
python3 -m unittest discover -s server_tests -v
deno check js/*.js tests/*.js
deno run --allow-read tests/command-runner.js
deno test --allow-read tests/display-time-tests.js tests/effective-timetable-tests.js \
  tests/semester-runtime-tests.js tests/session-context-tests.js tests/runtime-mode-tests.js
deno test --allow-read tests/statistics-csv-tests.js
deno run --allow-read tests/migration-check.js
```

服务端测试覆盖 migration、SQLite 事务、API、模板与 ZIP、备份恢复、public-demo 隔离、请假分类和统计。前端测试覆盖业务规则、校历具体日期解析、固定七天周课表、日课表、北京时间、版本显示、bootstrap、CSV 和运行 profile。

页面集成测试应在全新临时 data-dir 和临时端口启动服务，例如：

```bash
python3 -m server.app --host 127.0.0.1 --port 8877 --data-dir /tmp/classswap-integration-test
```

然后打开 <http://127.0.0.1:8877/tests/page-bootstrap-runner.html>（可使用 `term=demo-2026-H1&semesters=1` 验证空白公开基线）或 <http://127.0.0.1:8877/tests/integration-runner.html>。页面 bootstrap runner 依赖浏览器 DOM，不作为 Deno test 执行。结束后停止临时服务。

完整 integration runner 在每个高层业务场景开始前恢复公开基线、重新加载两个共享客户端，并设置手动业务时间。它从当前合成课表动态选择可完整求解的单节、多节和多人请假夹具，不依赖固定教师、年级、课程或历史版本数量。每条结果都会在页面中展示原始错误、调用栈、前后状态快照、业务时间、有效 moves、批次、方案、草稿、版本和关键页面提示；完成后可通过“下载 JSON 报告”保存同一份证据。浏览器 bootstrap 与 integration runner 仍是手工验证，不纳入 Actions，因为它们需要可用的本地浏览器 DOM。

GitHub Actions 只运行可稳定复现的公开非浏览器门禁：Python 编译和单元测试、Deno 检查与核心套件、迁移检查和学校名称扫描。

## 核心人工验收

在 8766 的公开合成演示环境执行：

1. 录入单人与多人请假，分别选择因私/因公、原因和备注；生成方案、保存草稿、确认并撤销。
2. 在教师、年级、全校日课表核对确认 moves；检查普通周末、节假日、调休补课、班会、禁用时段和学期外日期。
3. 在周课表使用上一周/下一周，确认固定显示周一至周日；在日课表使用上一天/下一天。
4. 上传独立 H2 ZIP，核对校验、差异、自动备份、inactive 导入、激活和撤回；确认同 ID 不覆盖。
5. 查看操作日志、请假台账、课程明细、版本跳转、请假与协同统计，下载三类 CSV。
6. 检查用户可见时间均为北京时间，版本名称采用 `YYYY-MM-DD HH:mm（Vn）`。
7. 执行完整性检查与外键检查，并确认未写入持久化演示库。

需要恢复干净验收现场时运行 `python3 tools/reset_public_demo.py`；完整合成现场使用 `python3 tools/reset_public_demo.py --demo`。两者仅重置本机公开演示库。fixture 见[验收 fixture 说明](../fixtures/README.md)。

## 提交前门禁

```bash
git diff --check
git status --short
```

还应确认：临时服务已停止；未意外修改 `data/seed.json`、运行数据库或合成 fixture；本次变更的测试覆盖与变更风险相称。不要把一次运行的通过数量作为永久事实写入文档。
