# 合成学期 ZIP Fixture

`classswap-semester-import-demo-2026-H1.zip` 与 `classswap-semester-import-demo-2026-H2.zip` 均由 `tools/build_h2_import_fixture.py` 从 `data/seed.json` 确定性生成。

每个 ZIP 根目录都有 `template_manifest.json` 加 10 个 CSV，其中 `leave_requests.csv` 是可选空文件，因此合计 11 个文件。H1 为基础学期；H2 含 168 条基础课程与 13 条完全合成的节假日、调休补课校历记录。

这些文件不含运行中的请假、草稿、版本、审计或 SQLite 内容。修改 seed 后，运行：

```bash
python3 tools/generate_demo_data.py
python3 tools/build_h2_import_fixture.py
```
