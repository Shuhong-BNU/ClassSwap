globalThis.window = globalThis;
globalThis.CourseScheduler = {};
const source = await Deno.readTextFile(new URL('../js/display-time.js', import.meta.url));
(0, eval)(source);

const formatBeijingDateTime = globalThis.CourseScheduler.displayTime.formatBeijingDateTime;
function assertEquals(actual, expected) {
  if (actual !== expected) { throw new Error('期望 ' + expected + '，实际 ' + actual); }
}

Deno.test('北京时间格式化处理跨日 UTC', () => {
  assertEquals(formatBeijingDateTime('2026-01-01T16:00:01Z'), '2026-01-02 00:00:01');
});

Deno.test('北京时间格式化支持版本和审计时间戳', () => {
  assertEquals(formatBeijingDateTime('2026-06-30T15:59:59.000Z'), '2026-06-30 23:59:59');
  assertEquals(globalThis.CourseScheduler.displayTime.formatBeijingMinute('2026-07-23T04:06:06.377Z'), '2026-07-23 12:06');
  assertEquals(globalThis.CourseScheduler.displayTime.formatVersionLabel('V2', '2026-07-23T04:06:06.377Z'), '2026-07-23 12:06（V2）');
  assertEquals(globalThis.CourseScheduler.displayTime.formatBeijingMinute('2026-07-23T12:06:06+08:00'), '2026-07-23 12:06');
  assertEquals(globalThis.CourseScheduler.displayTime.formatBeijingMinute('2026-07-23T12:06:06'), '2026-07-23 12:06');
});

Deno.test('北京时间格式化对空值和非法值安全降级', () => {
  assertEquals(formatBeijingDateTime(''), '时间未知');
  assertEquals(formatBeijingDateTime('invalid'), '时间未知');
  assertEquals(formatBeijingDateTime(null), '时间未知');
});
