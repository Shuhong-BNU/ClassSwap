const root = new URL('../', import.meta.url);
const seed = JSON.parse(await Deno.readTextFile(new URL('data/seed.json', root)));
globalThis.window = globalThis;
for (const file of ['js/namespace.js', 'js/initial-data.js']) {
  (0, eval)(await Deno.readTextFile(new URL(file, root)));
}
const toKey = (record) => [record.teacher, record.weekday, record.period, record.subject, record.grade].join('|');
const seedKeys = seed.courses.map(toKey).sort();
const browserKeys = CourseScheduler.initialData.courses.map(toKey).sort();
if (seedKeys.length !== 168 || browserKeys.length !== 168 || seedKeys.join('\n') !== browserKeys.join('\n')) {
  throw new Error('公开合成种子不一致：JSON ' + seedKeys.length + ' 条，JavaScript ' + browserKeys.length + ' 条');
}
console.log('公开合成 JSON 与 file-mode JavaScript 课程数据逐条等价：通过（168/168）');
