# ClassSwap

ClassSwap 是一个本机运行的学校请假调课作品集演示。所有学校、教师、课程、请假、版本、日志和校历均为可重复生成的合成数据，不包含任何真实学校业务数据。

## 启动

需要 Python 3.9+，无需第三方依赖。

```bash
./start.command
```

打开 `http://127.0.0.1:8766/`。服务只监听本机回环地址，运行身份为 `classswap-public-demo`，浏览器存储前缀为 `classswap_public_demo_v1`。

## 演示内容

- 因私、因公请假与原因分类；多教师批次求解、草稿、确认和撤销。
- 当前有效版本叠加的教师、年级七天实际课表，以及原课程/现课程对照的全校日课表。
- 节假日、停课、考试、活动和周末调休补课的具体日期课表。
- 请假明细台账、课程明细、请假与缺席统计、协同调课统计及三类 CSV。
- 统一按 `Asia/Shanghai` 显示用户可见时间；版本格式为 `YYYY-MM-DD HH:mm（Vn）`。
- 数据设置中的“恢复合成演示现场”可确定性地恢复匿名示例，便于重复演示。

## 数据与隐私

默认运行数据为 `runtime/classswap_demo.sqlite3`，仅由本公开项目生成。运行产生的数据库、WAL/SHM、导出、日志、环境变量和临时文件均不得提交。公开版不包含任何真实部署、运行演练、备份现场或真实人员信息。

## 测试

```bash
python3 -m compileall -q server server_tests
python3 -m unittest discover -s server_tests -v
deno check js/*.js tests/*.js
deno test --allow-read tests/effective-timetable-tests.js tests/display-time-tests.js
```

更多说明见 [用户指南](docs/USER_GUIDE.md)、[业务规则](docs/BUSINESS_RULES.md)、[API](docs/API.md) 和 [测试说明](docs/TESTING.md)。

## 限制

该仓库是脱敏演示，不提供身份认证、远程访问、真实学校部署、数据恢复服务或生产级权限审批。

[MIT](LICENSE)
