globalThis.window = globalThis;
globalThis.CourseScheduler = {};
const source = await Deno.readTextFile(new URL('../js/display-time.js', import.meta.url));
(0, eval)(source);
(0, eval)(await Deno.readTextFile(new URL('../js/business-time.js', import.meta.url)));

const formatBeijingDateTime = globalThis.CourseScheduler.displayTime.formatBeijingDateTime;
const formatBeijingMinute = globalThis.CourseScheduler.displayTime.formatBeijingMinute;
const formatVersionLabel = globalThis.CourseScheduler.displayTime.formatVersionLabel;
function assertEquals(actual, expected) {
  if (actual !== expected) { throw new Error('期望 ' + expected + '，实际 ' + actual); }
}

Deno.test('北京时间格式化处理跨日 UTC', () => {
  assertEquals(formatBeijingDateTime('2026-01-01T16:00:01Z'), '2026-01-02 00:00:01');
});

Deno.test('北京时间格式化支持版本和审计时间戳', () => {
  assertEquals(formatBeijingDateTime('2026-06-30T15:59:59.000Z'), '2026-06-30 23:59:59');
});

Deno.test('北京时间分钟格式不暴露 UTC 标记或毫秒', () => {
  assertEquals(formatBeijingMinute('2026-07-23T04:06:06.377Z'), '2026-07-23 12:06');
  assertEquals(formatBeijingMinute('2026-07-23T12:06:06+08:00'), '2026-07-23 12:06');
});

Deno.test('无时区历史时间按既有墙上时间显示且版本名称稳定', () => {
  assertEquals(formatBeijingMinute('2026-07-23T12:06:06'), '2026-07-23 12:06');
  assertEquals(formatVersionLabel('V2', '2026-07-23T04:06:44Z'), '2026-07-23 12:06（V2）');
  assertEquals(formatVersionLabel('V3', '2026-07-23T04:06:55Z'), '2026-07-23 12:06（V3）');
});

Deno.test('系统业务时间固定按北京时间读取 instant', () => {
  const current = globalThis.CourseScheduler.businessTime.current({}, new Date('2026-07-23T16:06:06Z'));
  assertEquals(current.date, '2026-07-24');
  assertEquals(current.time, '00:06');
});

Deno.test('北京时间格式化对空值和非法值安全降级', () => {
  assertEquals(formatBeijingDateTime(''), '时间未知');
  assertEquals(formatBeijingDateTime('invalid'), '时间未知');
  assertEquals(formatBeijingDateTime(null), '时间未知');
});
