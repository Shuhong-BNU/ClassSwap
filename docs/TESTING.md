# 测试指南

## 1. 环境

- Python 3.9+；
- Deno；
- 本地回环端口可用；
- 从仓库根目录运行命令。

测试使用临时目录和临时 SQLite，不应写入默认 `runtime/course_scheduler.sqlite3`。

## 2. Python 与 SQLite

语法：

```bash
python3 -m compileall -q server server_tests
```

全套服务端：

```bash
python3 -m unittest discover -s server_tests -v
```

覆盖：

- schema 首次初始化、幂等迁移、失败回滚、较新版本拒绝；
- 168 条种子逐条一致；
- 事务回滚、结构化状态投影和 move 唯一约束；
- health/meta、静态文件保护、Origin、端口占用；
- 两客户端共享和 revision 409；
- 操作者、设备、UTC/北京时间与追加式审计；
- 一致性备份、WAL、损坏包、hash、路径穿越、恢复和原子替换；
- 空白模板、当前学期 SQLite 数据模板、10 个表头、能力展开、168 条基础周课表、历史排除、缺列、空值、重复、引用、冲突、BOM、中文和版本；
- 新学期预览、warning 确认、自动备份、事务回滚、inactive/activate；
- 批量请假、文件 SHA-256 和阶段 5 API。

## 3. JavaScript

静态检查：

```bash
deno check js/*.js tests/*.js
```

核心业务：

```bash
deno run --allow-read tests/command-runner.js
```

共享存储适配：

```bash
deno run --allow-read tests/shared-storage-tests.js
```

实际课表、会话和活动学期运行时：

```bash
deno test --allow-read \
  tests/effective-timetable-tests.js \
  tests/session-context-tests.js \
  tests/semester-runtime-tests.js
```

覆盖教师/年级最终投影、草稿/确定/撤销、多人和环交换、教师改名、班会、业务时间、设备身份、损坏 local metadata、校历、调休、动态节次、午休和禁用时段。

## 4. 168 条合成演示数据核验

```bash
deno run --allow-read tests/migration-check.js
```

预期：

```text
合成演示课程与生成文件一致，结构和约束校验通过（168/168）。
```

并确认公开副本不包含受限名称，且演示 seed 仅包含合成教师和无运营历史的默认数据：

```bash
deno run --allow-read tests/school-name-scan.js
```

## 5. HTTP 页面集成

使用全新临时数据目录启动正式服务：

```bash
python3 -m server.app --port 8877 --data-dir /tmp/classswap-integration-test
```

浏览器打开：

```text
http://127.0.0.1:8877/tests/integration-runner.html
```

页面自动操作正式 iframe 和第二客户端，覆盖：

- HTTP 权威状态不读写业务 localStorage；
- 业务时间和教师跨客户端共享；
- 请假、求解、等待反馈和按钮恢复；
- 草稿、确定、实际课表和撤销；
- 多节、多人、普通失败和 409 回滚；
- JSON 导出/重置/导入；
- 新学期向导失效作业清理和 warning 明确确认。

以页面最终“失败：0”和“全部完成”为通过依据。

## 6. 新学期人工集成

自动测试之外至少演练一次真实 ZIP 或复制当前流程：

1. 分别下载空白模板和当前学期数据模板，确认文件名和 ZIP 内容。
2. 将当前学期数据模板改为新的学期 ID、日期和校历后重新上传。
3. 查看文件数、行数、errors/warnings。
4. 查看差异预览。
5. 完成自动备份和 inactive 导入。
6. 确认当前课表未提前切换。
7. 激活并在第二客户端刷新。
8. 核对教师/学科/年级显示、课程数、节次、校历和禁用原因。
9. 在日志中找到 `semester_imported` 和 `semester_activated`。

## 7. 最终门禁

```bash
git diff --check
git status --short
```

还要核对：

- 搜索上限、候选排序和冻结优先级未变；
- `data/seed.json` 与生成的 `js/initial-data.js` 一致；
- 公开副本不包含数据库、备份、日志或其他运行数据；
- 临时服务已停止；
- 测试数据库没有写入仓库；
- 工作树在最终提交后为空。

## 8. 手工失败保护

- 上传无效 ZIP 备份，确认现有 revision 和状态不变；
- 上传缺文件/错引用模板，确认不能提交；
- warning 未确认时确认服务拒绝提交；
- 两客户端用相同旧 revision 写入，确认仅一个成功；
- 导入中注入异常，确认学期、备份记录和 revision 回滚；
- 恢复后继续新增操作，确认数据库可写。
