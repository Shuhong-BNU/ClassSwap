const root = new URL('../', import.meta.url);
const legacyText = await Deno.readTextFile(new URL('legacy/legacy-system-snapshot.html', root));
const marker = 'const teacherSchedules =';
const start = legacyText.indexOf(marker) + marker.length;
const end = legacyText.indexOf('// 教师空闲时间数据');
if (start < marker.length || end < 0) throw new Error('未找到原始课程数据');
const schedules = Function('return (' + legacyText.slice(start, end).trim().replace(/;$/, '') + ');')();
const oldRecords = [];
Object.keys(schedules).forEach((teacher) => Object.keys(schedules[teacher]).forEach((weekday) => Object.keys(schedules[teacher][weekday]).forEach((period) => {
  const match = schedules[teacher][weekday][period].match(/^(.*?) \((.*?)\)$/);
  if (!match) throw new Error('旧课程格式非法：' + schedules[teacher][weekday][period]);
  oldRecords.push({ teacher, weekday, period, subject: match[1], grade: match[2] });
})));
globalThis.window = globalThis;
for (const file of ['js/namespace.js', 'js/initial-data.js']) {
  (0, eval)(await Deno.readTextFile(new URL(file, root)));
}
const toKey = (record) => [record.teacher, record.weekday, record.period, record.subject, record.grade].join('|');
const newRecords = CourseScheduler.initialData.courses;
const oldKeys = oldRecords.map(toKey).sort();
const newKeys = newRecords.map(toKey).sort();
if (oldKeys.length !== 168 || newKeys.length !== 168 || oldKeys.join('\n') !== newKeys.join('\n')) {
  throw new Error('迁移不一致：旧数据 ' + oldKeys.length + ' 条，新数据 ' + newKeys.length + ' 条');
}
console.log('旧HTML与结构化课程数据逐条等价：通过（168/168）');
