const root = new URL('../', import.meta.url);

globalThis.window = globalThis;
(0, eval)(await Deno.readTextFile(new URL('js/namespace.js', root)));
(0, eval)(await Deno.readTextFile(new URL('js/statistics-csv.js', root)));

const csv = globalThis.CourseScheduler.statisticsCsv;

function assertEquals(actual, expected, message) {
  if (actual !== expected) {
    throw new Error((message || '值不相等') + '：期望 ' + JSON.stringify(expected) + '，实际 ' + JSON.stringify(actual));
  }
}

Deno.test('统计 CSV 使用 UTF-8 BOM、可见排序行和中文文件名', function () {
  const columns = [{ key: 'teacher_name', label: '教师' }, { key: 'count', label: '课时' }];
  const text = csv.build(columns, [{ teacher_name: 'teacher-03', count: 2 }, { teacher_name: 'teacher-02', count: 1 }]);
  assertEquals(text, '\ufeff"教师","课时"\r\n"teacher-03","2"\r\n"teacher-02","1"\r\n');
  assertEquals(csv.filename({ semester_id: 'demo-2026-H2', start_date: '2026-09-01', end_date: '2027-01-30' }, '请假与缺席统计'), 'demo-2026-H2_2026-09-01_2027-01-30_请假与缺席统计.csv');
});

Deno.test('统计 CSV 转义逗号、双引号、换行和空值', function () {
  const text = csv.build([{ key: 'value', label: '字段' }], [{ value: '甲,\"乙\"\n丙' }, { value: null }]);
  assertEquals(text, '\ufeff"字段"\r\n"甲,\"\"乙\"\"\n丙"\r\n""\r\n');
});

Deno.test('请假明细 CSV 保留当前可见行和备注字段', function () {
  const columns = [{ key: 'teacher_name', label: '教师' }, { key: 'notes', label: '备注' }, { key: 'processing_status_label', label: '当前处理状态' }];
  const text = csv.build(columns, [{ teacher_name: 'teacher-01', notes: '需协调,\"调课\"\n次日确认', processing_status_label: '草稿待确认' }]);
  assertEquals(text, '\ufeff"教师","备注","当前处理状态"\r\n"teacher-01","需协调,\"\"调课\"\"\n次日确认","草稿待确认"\r\n');
  assertEquals(csv.filename({ semester_id: 'demo-2026-H2', start_date: '2026-09-01', end_date: '2027-01-30' }, '请假明细记录'), 'demo-2026-H2_2026-09-01_2027-01-30_请假明细记录.csv');
});
