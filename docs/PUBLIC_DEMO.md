# 公开合成演示

ClassSwap 只提供一个 `public-demo` profile：<http://127.0.0.1:8766/>，运行身份为 `classswap-public-demo`，浏览器存储前缀为 `classswap_public_demo_v1`。

默认数据库是 `runtime/classswap_demo.sqlite3`。该文件以及 WAL/SHM、导入暂存、自动备份和 reset 产生的备份均为本机运行产物，不进入 Git。

## 恢复现场

页面“公开合成演示数据”区域有两个明确操作：

- **恢复合成空白基线**：重新建立唯一活动的 `demo-2026-H1`，含 17 名匿名教师、14 个通用学科、7 个年级和 168 条基础课程，不保留请假、方案、版本或审计历史。
- **恢复合成演示数据**：先建立上述基线，再导入并激活 `demo-2026-H2`，写入完全合成的校历、因私/因公请假、草稿、确认版本和撤销版本。

恢复前如已有演示数据库，系统先在运行目录创建完整迁移包。命令行等价入口为：

```bash
python3 tools/reset_public_demo.py
python3 tools/reset_public_demo.py --demo
```

重置逻辑事务化地使用本仓库 `data/seed.json` 和 `fixtures/`，不读取外部服务、数据库或目录。

## 边界

此公开演示可以展示完整产品流程，但不提供远程访问、账号认证、学校部署运维或真实数据迁移。演示数据可重复恢复，适合功能浏览和本地测试，不应被当作生产数据。
