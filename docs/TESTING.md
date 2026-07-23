# 测试

```bash
python3 -m compileall -q server server_tests
python3 -m unittest discover -s server_tests -v
deno check js/*.js tests/*.js
deno test --allow-read tests/effective-timetable-tests.js tests/display-time-tests.js
git diff --check
```

服务端测试使用临时目录和临时 SQLite。覆盖 schema 迁移、公开演示重置、版本生效语义、校历、时间格式、数据库文件兼容与 API；不得使用或修改真实运行数据。

浏览器回归从 `http://127.0.0.1:8766/` 进行，检查启动无 console error、身份和存储命名空间正确、网络请求只发往同源公开服务。
