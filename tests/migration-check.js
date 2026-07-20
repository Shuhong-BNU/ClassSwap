const root = new URL('../', import.meta.url);
const seed = JSON.parse(await Deno.readTextFile(new URL('data/seed.json', root)));

globalThis.window = globalThis;
(0, eval)(await Deno.readTextFile(new URL('js/namespace.js', root)));
(0, eval)(await Deno.readTextFile(new URL('js/initial-data.js', root)));

const fail = (message) => { throw new Error(message); };
const expectedTeachers = Array.from({ length: 17 }, (_, index) => `teacher-${String(index + 1).padStart(2, '0')}`);
const teacherNames = Array.from({ length: 17 }, (_, index) => `教师${String(index + 1).padStart(2, '0')}`);

if (seed.term.id !== 'demo-2026-H1' || seed.term.name !== '2026 演示学期') fail('演示学期标识不正确');
if (seed.teachers.length !== 17 || seed.subjects.length !== 14 || seed.grades.length !== 7 || seed.courses.length !== 168) fail('演示数据规模不符合 17/14/7/168');
if (seed.teachers.map((teacher) => teacher.id).join('|') !== expectedTeachers.join('|')) fail('演示教师 ID 不符合约定');
if (seed.teachers.map((teacher) => teacher.name).join('|') !== teacherNames.join('|')) fail('演示教师名称不符合约定');
if (JSON.stringify(seed) !== JSON.stringify(CourseScheduler.initialData)) fail('initial-data.js 与规范 seed 不一致');

const teachers = new Set(seed.teachers.map((teacher) => teacher.id));
const subjects = new Set(seed.subjects);
const grades = new Set(seed.grades);
const teacherSlots = new Set();
const gradeSlots = new Set();
const courseIds = new Set();
for (const course of seed.courses) {
  if (!course.id || courseIds.has(course.id)) fail(`课程 ID 重复或缺失：${course.id}`);
  courseIds.add(course.id);
  if (!teachers.has(course.teacher) || !subjects.has(course.subject) || !grades.has(course.grade)) fail(`课程引用无效：${course.id}`);
  const teacherSlot = [course.teacher, course.weekday, course.period].join('|');
  const gradeSlot = [course.grade, course.weekday, course.period].join('|');
  if (teacherSlots.has(teacherSlot) || gradeSlots.has(gradeSlot)) fail(`演示课程存在时段冲突：${course.id}`);
  teacherSlots.add(teacherSlot);
  gradeSlots.add(gradeSlot);
  if (course.weekday === '星期五' && course.period === '第五节') fail('星期五第五节不得包含普通课程');
}
if (!seed.unavailableSlots.some((slot) => slot.weekday === '星期五' && slot.period === '第五节' && slot.label === '班会课')) fail('星期五第五节班会约束缺失');

console.log('合成演示课程与生成文件一致，结构和约束校验通过（168/168）。');
