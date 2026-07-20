const root = new URL('../', import.meta.url);
globalThis.window = globalThis;
globalThis.localStorage = { getItem() { return null; }, setItem() {} };
globalThis.document = { getElementById() { return null; }, createElement() { return {}; } };

for (const file of [
  'js/namespace.js',
  'js/initial-data.js',
  'js/data-model.js',
  'js/date-utils.js',
  'js/business-time.js',
  'js/effective-schedule.js',
  'js/scoring.js',
  'js/exchange-solver.js'
]) {
  (0, eval)(await Deno.readTextFile(new URL(file, root)));
}

const app = globalThis.CourseScheduler;
const original = app.model.getInitialData();

function assert(value, message) {
  if (!value) { throw new Error(message || '断言失败'); }
}

Deno.test('活动学期校历、调休、动态节次、午休和禁用时段统一生效', function () {
  const imported = {
    term: { id: '2026-H2', name: '2026年下半年', startDate: '2026-09-01', endDate: '2027-01-31', isTechnicalDefault: false },
    weekdays: ['星期一', '星期二', '星期三', '星期四', '星期五'],
    periods: [
      { id: 'P1', name: '晨训', startTime: '08:00', endTime: '08:40', allowsOrdinaryCourse: true, order: 1, continuousGroup: 'morning' },
      { id: 'P2', name: '上午课', startTime: '09:00', endTime: '09:40', allowsOrdinaryCourse: true, order: 2, continuousGroup: 'morning' },
      { id: 'LUNCH', name: '午休', startTime: '12:00', endTime: '13:30', allowsOrdinaryCourse: false, order: 3, continuousGroup: 'break' },
      { id: 'P3', name: '下午课', startTime: '14:00', endTime: '14:40', allowsOrdinaryCourse: true, order: 4, continuousGroup: 'afternoon' }
    ],
    subjects: ['数学'],
    grades: ['G1', 'G2'],
    teachers: [
      { id: 'T1', name: '教师示例', active: true, additionalCapabilities: { subjects: [], grades: [] } },
      { id: 'T2', name: '教师示例', active: true, additionalCapabilities: { subjects: [], grades: [] } }
    ],
    courses: [
      { id: 'C1', teacher: 'T1', subject: '数学', grade: 'G1', weekday: '星期一', period: 'P1' },
      { id: 'C2', teacher: 'T1', subject: '数学', grade: 'G1', weekday: '星期一', period: 'P2' },
      { id: 'C3', teacher: 'T1', subject: '数学', grade: 'G1', weekday: '星期一', period: 'P3' },
      { id: 'C4', teacher: 'T2', subject: '数学', grade: 'G2', weekday: '星期一', period: 'P2' }
    ],
    unavailableSlots: [{ weekday: '星期一', period: 'P2', grade: 'G1', label: '场地维护' }],
    calendarExceptions: [
      { date: '2026-09-07', dayType: 'holiday', weekdayOverride: null, description: '节假日' },
      { date: '2026-09-08', dayType: 'school_event', weekdayOverride: null, description: '校级活动' },
      { date: '2026-09-12', dayType: 'makeup_workday', weekdayOverride: '星期一', description: '调休上课' }
    ]
  };
  try {
    assert(app.model.hydrate(imported), '导入活动学期模型失败');
    assert(app.effectiveSchedule.baseOccurrencesOn('2026-09-07').length === 0, '节假日仍生成普通课程');
    assert(app.effectiveSchedule.baseOccurrencesOn('2026-09-08').length === 0, '活动停课日仍生成普通课程');
    const makeup = app.effectiveSchedule.baseOccurrencesOn('2026-09-12');
    assert(makeup.length === 3 && makeup.every(function (item) { return item.weekday === '星期一'; }), '周末调休没有按 weekday_override 生成课程');
    assert(!makeup.some(function (item) { return item.grade === 'G1' && item.period === 'P2'; }), '年级禁用时段仍生成课程');
    assert(app.effectiveSchedule.isBlockedSlot('2026-09-12', 'LUNCH', 'G1'), '动态午休节次仍可参与调课');
    assert(!app.effectiveSchedule.isTeacherFreeAt('T2', '2026-09-12', 'P2', [], 'G1'), '年级禁用时段仍被视为可用');

    imported.unavailableSlots = [];
    assert(app.model.hydrate(imported), '重新载入动态节次模型失败');
    const morning = app.effectiveSchedule.baseOccurrencesOn('2026-09-12').find(function (item) { return item.period === 'P1'; });
    assert(app.businessTime.isOccurrenceStartAllowed(morning, { mode: 'manual', manualDate: '2026-09-12', manualTime: '07:59' }, imported.periods), '课程开始前被错误排除');
    assert(!app.businessTime.isOccurrenceStartAllowed(morning, { mode: 'manual', manualDate: '2026-09-12', manualTime: '08:00' }, imported.periods), '等于新学期课程开始时间时仍允许调课');
    assert(!app.businessTime.isOccurrenceStartAllowed(morning, { mode: 'manual', manualDate: '2026-09-12', manualTime: '08:01' }, imported.periods), '晚于新学期课程开始时间时仍允许调课');
    assert(app.exchangeSolver.maxConsecutive('T1', '2026-09-12', []) === 2, '午休前后课程被错误视为连续');
    assert(app.scoring.calculateWorkloadScore('T1', '星期一', 'P3') < app.scoring.calculateWorkloadScore('T1', '星期一', 'P2'), '评分仍把午休前后视为相邻课程');
  } finally {
    app.model.hydrate(original);
  }
});
