const root = new URL('../', import.meta.url);

class FakeNode {
  constructor(tagName) {
    this.tagName = tagName.toUpperCase();
    this.children = [];
    this.className = '';
    this.attributes = {};
    this._text = '';
    this._html = '';
  }

  appendChild(child) {
    this.children.push(child);
    return child;
  }

  setAttribute(name, value) {
    this.attributes[name] = String(value);
  }

  getAttribute(name) {
    return this.attributes[name] || null;
  }

  set textContent(value) {
    this._text = String(value || '');
    this._html = '';
    this.children = [];
  }

  get textContent() {
    return this._text + this.children.map(function (child) { return child.textContent; }).join('');
  }

  set innerHTML(value) {
    this._html = String(value || '');
    this._text = this._html.replace(/<[^>]+>/g, ' ');
    this.children = [];
  }

  get innerHTML() {
    return this._html;
  }
}

const elements = { weeklyScheduleResult: new FakeNode('div') };
globalThis.window = globalThis;
globalThis.localStorage = { getItem() { return null; }, setItem() {} };
globalThis.document = {
  getElementById(id) { return elements[id] || null; },
  createElement(tagName) { return new FakeNode(tagName); }
};

for (const file of [
  'js/namespace.js',
  'js/initial-data.js',
  'js/data-model.js',
  'js/date-utils.js',
  'js/business-time.js',
  'js/effective-schedule.js',
  'js/scoring.js',
  'js/exchange-solver.js',
  'js/storage.js',
  'js/versioning.js',
  'js/ui.js'
]) {
  (0, eval)(await Deno.readTextFile(new URL(file, root)));
}

const app = globalThis.CourseScheduler;
const model = app.model;
const effective = app.effectiveSchedule;
const versioning = app.versioning;
const exchangeSolver = app.exchangeSolver;
const scheduleDate = '2026-01-05';

function assert(condition, message) {
  if (!condition) { throw new Error(message || '断言失败'); }
}

function assertEquals(actual, expected, message) {
  if (actual !== expected) {
    throw new Error((message || '值不相等') + '：期望 ' + JSON.stringify(expected) + '，实际 ' + JSON.stringify(actual));
  }
}

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function course(grade, date, period) {
  const occurrence = effective.baseOccurrencesOn(date).find(function (item) {
    return item.grade === grade && item.period === period;
  });
  assert(occurrence, '测试夹具课程不存在：' + grade + ' ' + date + ' ' + period);
  return occurrence;
}

function move(occurrence, toDate, toPeriod) {
  return {
    occurrenceId: occurrence.occurrenceId,
    baseCourseId: occurrence.baseCourseId,
    teacher: occurrence.teacher,
    subject: occurrence.subject,
    grade: occurrence.grade,
    fromDate: occurrence.date,
    fromPeriod: occurrence.period,
    toDate: toDate,
    toPeriod: toPeriod
  };
}

function swap(first, second) {
  return [
    move(first, second.date, second.period),
    move(second, first.date, first.period)
  ];
}

function confirmedState(moves) {
  const state = app.storage.defaultState();
  const draft = versioning.createDraft(state, { leaveRequestIds: [], moves: moves }, '显示测试', '');
  const result = versioning.confirmDraft(state, draft.id);
  assert(result.ok, '测试夹具确定失败');
  return state;
}

function findTag(node, tagName) {
  if (node.tagName === tagName.toUpperCase()) { return node; }
  for (const child of node.children) {
    const found = findTag(child, tagName);
    if (found) { return found; }
  }
  return null;
}

function findClass(node, className) {
  if (node.className && node.className.split(' ').includes(className)) { return node; }
  for (const child of node.children) {
    const found = findClass(child, className);
    if (found) { return found; }
  }
  return null;
}

function findClasses(node, className, matches) {
  matches = matches || [];
  if (node.className && node.className.split(' ').includes(className)) { matches.push(node); }
  node.children.forEach(function (child) { findClasses(child, className, matches); });
  return matches;
}

function renderedHeader() {
  const table = findTag(elements.weeklyScheduleResult, 'table');
  const head = table && table.children.find(function (child) { return child.tagName === 'THEAD'; });
  assert(head && head.children.length === 1, '实际周课表未生成表头');
  return head.children[0];
}

function renderedCell(date, period) {
  const table = findTag(elements.weeklyScheduleResult, 'table');
  assert(table, '实际周课表未生成 table');
  const body = table.children.find(function (child) { return child.tagName === 'TBODY'; });
  const rowIndex = model.data.periods.findIndex(function (item) { return item.id === period; });
  const weekdayIndex = model.data.weekdays.indexOf(app.dateUtils.weekdayOf(date));
  assert(body && rowIndex >= 0 && weekdayIndex >= 0, '无法定位周课表单元格');
  return body.children[rowIndex].children[weekdayIndex + 1];
}

function render(mode, target, moves) {
  app.ui.renderWeeklySchedule(scheduleDate, mode, target, moves || []);
  return elements.weeklyScheduleResult;
}

const math = course('四年级', scheduleDate, '第三节');
const english = course('四年级', scheduleDate, '第五节');
const chinese = course('四年级', scheduleDate, '第一节');
const twoWayMoves = swap(math, english);

Deno.test('年级普通课程投影和单元格显示正确学科与教师', function () {
  const projection = effective.getGradeSlotProjection('四年级', scheduleDate, math.period, []);
  assertEquals(projection.status, 'normal', '未调整课程状态错误');
  assertEquals(projection.actual.subject, math.subject, '未调整课程学科错误');
  assertEquals(projection.actual.teacher, math.teacher, '未调整课程教师错误');

  render('grade', '四年级', []);
  const cell = renderedCell(scheduleDate, math.period);
  assert(cell.className.includes('status-normal'), '普通年级课程缺少 normal 状态类');
  assert(cell.textContent.includes(math.subject), '普通年级课程未显示学科');
  assert(cell.textContent.includes(model.getTeacher(math.teacher).name), '普通年级课程未显示教师姓名');
});

Deno.test('年级已调整课程显示最终教师和最终学科', function () {
  const projection = effective.getGradeSlotProjection('四年级', scheduleDate, math.period, twoWayMoves);
  assertEquals(projection.status, 'moved_in', '交换后的年级课程状态错误');
  assertEquals(projection.actual.occurrenceId, english.occurrenceId, '原时段没有读取最终占用课程');
  assertEquals(projection.actual.teacher, english.teacher, '交换后仍显示原教师');
  assertEquals(projection.actual.subject, english.subject, '交换后仍显示原学科');

  render('grade', '四年级', twoWayMoves);
  const cell = renderedCell(scheduleDate, math.period);
  assert(cell.className.includes('status-moved-in'), '调整后的年级课程缺少 moved-in 状态类');
  assert(cell.textContent.includes(english.subject), '调整后的年级课程未显示最终学科');
  assert(cell.textContent.includes(model.getTeacher(english.teacher).name), '调整后的年级课程未显示最终教师');
  assert(!cell.textContent.includes(model.getTeacher(math.teacher).name), '调整后的年级课程仍显示原教师');
});

Deno.test('教师原课时段完整显示实际人、学科、年级和原课', function () {
  const projection = effective.getTeacherSlotProjection(math.teacher, scheduleDate, math.period, twoWayMoves);
  assertEquals(projection.status, 'original_slot_reassigned', '教师原课程未标识为原课被调整');
  assertEquals(projection.actual.occurrenceId, english.occurrenceId, '教师原时段没有读取最终课程');
  assertEquals(projection.original.occurrenceId, math.occurrenceId, '教师原课引用错误');

  render('teacher', math.teacher, twoWayMoves);
  const cell = renderedCell(scheduleDate, math.period);
  const text = cell.textContent;
  assert(cell.className.includes('status-original-slot-reassigned'), '教师原时段缺少 reassigned 状态类');
  assert(text.includes('原课被调整'), '教师原时段缺少文字状态');
  assert(text.includes(model.getTeacher(english.teacher).name), '教师原时段未显示实际教师');
  assert(text.includes(english.subject) && text.includes(english.grade), '教师原时段未显示实际学科或年级');
  assert(text.includes(model.getTeacher(math.teacher).name) && text.includes(math.subject), '教师原时段未说明原教师和原学科');
  assert(!text.includes('无课'), '教师原课程被调整后错误显示为无课');
});

Deno.test('教师原课程被调整时保留独立状态和原课说明', function () {
  const originalSlot = effective.getTeacherSlotProjection(math.teacher, scheduleDate, math.period, twoWayMoves);
  const movedSlot = effective.getTeacherSlotProjection(math.teacher, scheduleDate, english.period, twoWayMoves);
  assertEquals(originalSlot.status, 'original_slot_reassigned', '原课状态错误');
  assertEquals(movedSlot.status, 'normal', '合成课表的原占用时段状态错误');

  render('teacher', math.teacher, twoWayMoves);
  const originalCell = renderedCell(scheduleDate, math.period);
  const movedCell = renderedCell(scheduleDate, english.period);
  assert(originalCell.textContent.includes('原课被调整'), '原课时段缺少独立标签');
  assert(!movedCell.textContent.includes('原课被调整'), '相邻原占用时段错误复用了原课标签');
  assert(originalCell.className !== movedCell.className, '两类单元格没有视觉状态区分');
});

Deno.test('草稿不影响实际投影，确定后使用 active moves 更新', function () {
  const state = app.storage.defaultState();
  const draft = versioning.createDraft(state, { leaveRequestIds: [], moves: twoWayMoves }, '草稿隔离', '');
  assertEquals(versioning.activeMoves(state).length, 0, '草稿提前进入实际课表');
  assertEquals(effective.getGradeSlotProjection('四年级', scheduleDate, math.period, versioning.activeMoves(state)).actual.occurrenceId, math.occurrenceId, '草稿改变了年级实际课表');
  assertEquals(effective.getTeacherSlotProjection(math.teacher, scheduleDate, math.period, versioning.activeMoves(state)).status, 'normal', '草稿改变了教师实际课表');

  const confirmed = versioning.confirmDraft(state, draft.id);
  assert(confirmed.ok, '确定草稿失败');
  const refreshedMoves = versioning.activeMoves(clone(state));
  assertEquals(refreshedMoves.length, twoWayMoves.length, '刷新后的已确定 moves 不完整');
  assertEquals(effective.getGradeSlotProjection('四年级', scheduleDate, math.period, refreshedMoves).actual.occurrenceId, english.occurrenceId, '确定后年级实际课表未更新');
  assertEquals(effective.getTeacherSlotProjection(math.teacher, scheduleDate, math.period, refreshedMoves).status, 'original_slot_reassigned', '确定后教师实际课表未更新');
});

Deno.test('撤销创建新版本并恢复教师和年级实际投影', function () {
  const state = confirmedState(twoWayMoves);
  const reverted = versioning.revertVersion(state, 'V1', '恢复显示');
  assert(reverted.ok, '撤销失败');
  assertEquals(state.versions.length, 2, '撤销没有创建新版本');
  assertEquals(state.versions[1].actionType, 'revert', '撤销版本类型错误');
  assertEquals(versioning.activeMoves(state).length, 0, '撤销后仍有活动 moves');
  assertEquals(effective.getGradeSlotProjection('四年级', scheduleDate, math.period, versioning.activeMoves(state)).actual.occurrenceId, math.occurrenceId, '撤销后年级课程未恢复');
  assertEquals(effective.getTeacherSlotProjection(math.teacher, scheduleDate, math.period, versioning.activeMoves(state)).status, 'normal', '撤销后教师课程未恢复');

  render('grade', '四年级', versioning.activeMoves(state));
  const cell = renderedCell(scheduleDate, math.period);
  assert(cell.textContent.includes(model.getTeacher(math.teacher).name), '撤销后没有恢复原教师姓名');
  assert(!cell.textContent.includes(model.getTeacher(english.teacher).name), '撤销后残留已撤销教师姓名');
});

Deno.test('多人批次的每个受影响原时段都显示各自最终课程', function () {
  const secondDate = '2026-01-06';
  const secondFirst = course('三年级', secondDate, '第五节');
  const secondOther = course('三年级', secondDate, '第二节');
  const moves = twoWayMoves.concat(swap(secondFirst, secondOther));
  const cases = [
    { original: math, replacement: english },
    { original: secondFirst, replacement: secondOther }
  ];

  cases.forEach(function (entry) {
    const projection = effective.getTeacherSlotProjection(entry.original.teacher, entry.original.date, entry.original.period, moves);
    assertEquals(projection.status, 'original_slot_reassigned', '多人批次原课状态错误');
    assertEquals(projection.actual.occurrenceId, entry.replacement.occurrenceId, '多人批次只显示了汇总或错误课程');
    assertEquals(projection.actual.teacher, entry.replacement.teacher, '多人批次实际教师错误');
    assertEquals(projection.actual.subject, entry.replacement.subject, '多人批次实际学科错误');
  });
});

Deno.test('三教师环交换按完整方案计算每个时段的最终占用', function () {
  const ringMoves = [
    move(math, english.date, english.period),
    move(english, chinese.date, chinese.period),
    move(chinese, math.date, math.period)
  ];
  const expected = [
    { slot: math, actual: chinese },
    { slot: english, actual: math },
    { slot: chinese, actual: english }
  ];

  expected.forEach(function (entry) {
    const gradeProjection = effective.getGradeSlotProjection('四年级', entry.slot.date, entry.slot.period, ringMoves);
    const teacherProjection = effective.getTeacherSlotProjection(entry.slot.teacher, entry.slot.date, entry.slot.period, ringMoves);
    assertEquals(gradeProjection.status, 'moved_in', '环交换年级状态错误');
    assertEquals(gradeProjection.actual.occurrenceId, entry.actual.occurrenceId, '环交换显示了中间课程');
    assertEquals(gradeProjection.actual.teacher, entry.actual.teacher, '环交换最终教师错位');
    assertEquals(gradeProjection.actual.subject, entry.actual.subject, '环交换最终学科错位');
    assertEquals(teacherProjection.status, 'original_slot_reassigned', '环交换教师原时段状态错误');
    assertEquals(teacherProjection.actual.occurrenceId, entry.actual.occurrenceId, '环交换教师视图不是最终课程');
  });

  const finalGradeOccurrences = effective.getGradeOccurrences('四年级', scheduleDate, ringMoves);
  const ids = finalGradeOccurrences.map(function (item) { return item.occurrenceId; });
  assertEquals(new Set(ids).size, ids.length, '环交换产生重复课程实例');
  expected.forEach(function (entry) {
    assertEquals(ids.filter(function (id) { return id === entry.actual.occurrenceId; }).length, 1, '环交换课程实例没有且仅有一个最终位置');
  });
});

Deno.test('教师改名后投影保持教师 ID，显示从主数据读取最新姓名', function () {
  const teacherId = english.teacher;
  const originalName = model.getTeacher(teacherId).name;
  const latestName = '公开演示超长姓名教师用于换行验收';
  try {
    assert(model.renameTeacher(teacherId, latestName), '测试教师改名失败');
    const projection = effective.getGradeSlotProjection('四年级', scheduleDate, math.period, twoWayMoves);
    assertEquals(projection.actual.teacher, teacherId, '教师改名破坏了 plan move 使用的稳定 ID');
    assertEquals(projection.actual.occurrenceId, english.occurrenceId, '教师改名后已确定 move 的课程关联丢失');
    render('grade', '四年级', twoWayMoves);
    const cell = renderedCell(scheduleDate, math.period);
    assert(cell.textContent.includes(latestName), '实际课表没有读取教师主数据的最新姓名');
    assert(!cell.textContent.includes('授课教师：' + originalName), '实际课表仍显示旧教师姓名');
  } finally {
    model.renameTeacher(teacherId, originalName);
  }
});

Deno.test('班会和无课投影不伪造普通任课教师', function () {
  const friday = '2026-01-09';
  const gradeBlocked = effective.getGradeSlotProjection('四年级', friday, '第五节', twoWayMoves);
  const teacherBlocked = effective.getTeacherSlotProjection(math.teacher, friday, '第五节', twoWayMoves);
  assertEquals(gradeBlocked.status, 'blocked', '年级星期五第五节未阻断');
  assertEquals(teacherBlocked.status, 'blocked', '教师星期五第五节未阻断');
  assert(gradeBlocked.actual === null && gradeBlocked.original === null, '班会投影伪造了普通课程');
  assert(teacherBlocked.actual === null && teacherBlocked.original === null, '班会投影伪造了任课教师');

  render('grade', '四年级', twoWayMoves);
  const blockedCell = renderedCell(friday, '第五节');
  assert(blockedCell.className.includes('status-blocked') && blockedCell.textContent.includes('班会课'), '班会单元格显示错误');
  assert(!blockedCell.textContent.includes('老师'), '班会单元格显示了虚假教师');

  const freeProjection = effective.getTeacherSlotProjection(math.teacher, scheduleDate, '第一节', []);
  assertEquals(freeProjection.status, 'no_class', '教师空闲时段未标识为无课');
  render('teacher', math.teacher, []);
  const emptyCell = renderedCell(scheduleDate, '第一节');
  assert(emptyCell.className.includes('status-no-class') && emptyCell.textContent.includes('无课'), '无课单元格显示错误');
  assert(!emptyCell.textContent.includes('老师'), '无课单元格显示了虚假教师');
});

Deno.test('普通周教师和年级视图固定显示周一至周日，周末整列无课', function () {
  render('teacher', math.teacher, []);
  let header = renderedHeader();
  assertEquals(header.children.length, 8, '教师视图未固定显示七天');
  assert(header.textContent.includes('星期六 2026-01-10') && header.textContent.includes('星期日 2026-01-11'), '教师视图缺少周末日期');
  let weekends = findClasses(elements.weeklyScheduleResult, 'calendar-day-weekend');
  assertEquals(weekends.length, 2, '教师视图普通周末不是两列');
  assert(weekends.every(function (cell) { return cell.textContent.includes('周末无课') && cell.rowSpan === model.data.periods.length; }), '教师视图普通周末显示错误');

  render('grade', '四年级', []);
  header = renderedHeader();
  assertEquals(header.children.length, 8, '年级视图未固定显示七天');
  weekends = findClasses(elements.weeklyScheduleResult, 'calendar-day-weekend');
  assertEquals(weekends.length, 2, '年级视图普通周末不是两列');
});

Deno.test('法定假日整列停课，周末调休按覆盖星期显示', function () {
  const before = clone(model.data);
  try {
    const h2 = clone(model.data);
    h2.term = { id: 'demo-2026-H2', name: '2026年下半年', startDate: '2026-09-01', endDate: '2027-01-30', isTechnicalDefault: false };
    h2.calendarExceptions = [
      { date: '2026-09-20', dayType: 'makeup_workday', weekdayOverride: '星期五', description: '国庆节调休补课' },
      { date: '2026-10-01', dayType: 'holiday', weekdayOverride: null, description: '国庆节假期' },
      { date: '2026-10-02', dayType: 'holiday', weekdayOverride: null, description: '国庆节假期' },
      { date: '2026-10-05', dayType: 'holiday', weekdayOverride: null, description: '国庆节假期' },
      { date: '2026-10-06', dayType: 'holiday', weekdayOverride: null, description: '国庆节假期' },
      { date: '2026-10-07', dayType: 'holiday', weekdayOverride: null, description: '国庆节假期' },
      { date: '2026-10-10', dayType: 'makeup_workday', weekdayOverride: '星期三', description: '国庆节调休补课' },
      { date: '2027-01-01', dayType: 'holiday', weekdayOverride: null, description: '元旦假期' }
    ];
    assert(model.hydrate(h2), '法定校历测试数据装载失败');

    app.ui.renderWeeklySchedule('2026-10-05', 'teacher', math.teacher, []);
    let header = renderedHeader();
    assertEquals(header.children.length, 8, '国庆周没有固定显示七天');
    assert(header.textContent.includes('星期六 2026-10-10') && header.textContent.includes('调休补课｜按星期三课表'), '星期六调休没有显示星期三覆盖课表');
    const holidayCell = findClass(elements.weeklyScheduleResult, 'calendar-day-cell');
    assert(holidayCell && holidayCell.textContent.includes('国庆节假期'), '节假日没有以整列显示假期名称');
    assertEquals(holidayCell.rowSpan, model.data.periods.length, '节假日列没有覆盖所有节次');
    assertEquals(findClasses(elements.weeklyScheduleResult, 'calendar-day-closure').length, 3, '国庆周 5 日至 7 日没有全部停课');
    assert(effective.getEffectiveOccurrencesOn('2026-10-08', []).length > 0 && effective.getEffectiveOccurrencesOn('2026-10-09', []).length > 0, '国庆后的工作日没有恢复正常课表');
    const saturdayCourseIds = effective.baseOccurrencesOn('2026-10-10').map(function (item) { return item.baseCourseId; });
    assertEquals(JSON.stringify(saturdayCourseIds), JSON.stringify(effective.baseOccurrencesOn('2026-09-30').map(function (item) { return item.baseCourseId; })), '星期六调休不是按星期三基础课表投影');
    app.ui.renderWeeklySchedule('2026-10-05', 'grade', '四年级', []);
    assert(findClass(elements.weeklyScheduleResult, 'calendar-day-cell').textContent.includes('国庆节假期'), '年级视图没有应用节假日列');

    app.ui.renderWeeklySchedule('2026-09-20', 'teacher', math.teacher, []);
    const makeupHeader = findClass(elements.weeklyScheduleResult, 'calendar-makeup-header');
    assert(makeupHeader && makeupHeader.textContent.includes('调休补课｜按星期五课表'), '周末调休没有显示覆盖星期说明');
    assertEquals(renderedHeader().children.length, 8, '星期日调休周没有固定显示七天');
    assertEquals(effective.getGradeSlotProjection('四年级', '2026-09-20', '第五节', []).status, 'blocked', '星期日调休没有保持星期五班会规则');

    app.ui.renderWeeklySchedule('2027-02-01', 'teacher', math.teacher, []);
    assertEquals(renderedHeader().children.length, 8, '学期外自然周没有显示七天');
    assertEquals(findClasses(elements.weeklyScheduleResult, 'calendar-day-out-of-term').length, 7, '学期外日期没有全部显示非本学期');
  } finally {
    model.hydrate(before);
  }
});

Deno.test('自然周归一和七天步进准确', function () {
  assertEquals(app.dateUtils.mondayOf('2026-10-10'), '2026-10-05', '星期六没有归一到周一');
  assertEquals(app.dateUtils.mondayOf('2026-09-20'), '2026-09-14', '星期日没有归一到周一');
  assertEquals(app.dateUtils.addDays('2026-10-05', -7), '2026-09-28', '上一周没有准确减七天');
  assertEquals(app.dateUtils.addDays('2026-10-05', 7), '2026-10-12', '下一周没有准确加七天');
  assertEquals(app.dateUtils.addDays(app.dateUtils.addDays('2026-10-05', -7), 7), '2026-10-05', '连续周切换不能回到原周');
  assertEquals(app.dateUtils.mondayOf('invalid'), null, '非法日期不应产生自然周');
});

Deno.test('全校日课表复用实际日期投影并显示调整前后课程', function () {
  app.ui.renderDailySchedule(scheduleDate, twoWayMoves);
  const table = findTag(elements.weeklyScheduleResult, 'table');
  const head = table.children.find(function (child) { return child.tagName === 'THEAD'; });
  const body = table.children.find(function (child) { return child.tagName === 'TBODY'; });
  assertEquals(head.children[0].children.length, model.data.grades.length + 1, '日课表没有七个年级列');
  assertEquals(body.children.length, model.data.periods.length, '日课表没有完整节次行');
  const gradeIndex = model.data.grades.indexOf('四年级') + 1;
  const periodIndex = model.data.periods.findIndex(function (item) { return item.id === math.period; });
  const adjusted = body.children[periodIndex].children[gradeIndex];
  assert(adjusted.textContent.includes('已调整'), '日课表没有显示调整标识');
  assert(adjusted.textContent.includes('现：' + model.subjectName(english.subject)), '日课表没有显示最终课程');
  assert(adjusted.textContent.includes('原：' + model.subjectName(math.subject)), '日课表没有显示原课程');
});

Deno.test('全校日课表对节假日、调休、周末与学期外保持统一校历规则', function () {
  const before = clone(model.data);
  try {
    const h2 = clone(model.data);
    h2.term = { id: 'demo-2026-H2', name: '2026年下半年', startDate: '2026-09-01', endDate: '2027-01-30', isTechnicalDefault: false };
    h2.calendarExceptions = [
      { date: '2026-10-01', dayType: 'holiday', weekdayOverride: null, description: '国庆节假期' },
      { date: '2026-10-10', dayType: 'makeup_workday', weekdayOverride: '星期三', description: '调休补课' }
    ];
    assert(model.hydrate(h2), '日课表校历测试数据装载失败');
    app.ui.renderDailySchedule('2026-10-01', []);
    assert(elements.weeklyScheduleResult.textContent.includes('国庆节假期'), '日课表节假日没有显示校历名称');
    assertEquals(findClasses(elements.weeklyScheduleResult, 'course-cell').length, 0, '节假日错误显示普通课程');

    app.ui.renderDailySchedule('2026-10-10', []);
    assert(elements.weeklyScheduleResult.textContent.includes('调休补课'), '调休日没有显示校历说明');
    assert(findClasses(elements.weeklyScheduleResult, 'course-cell').length > 0, '调休补课没有投影课程');
    assertEquals(
      effective.baseOccurrencesOn('2026-10-10').map(function (item) { return item.baseCourseId; }).join(','),
      effective.baseOccurrencesOn('2026-09-30').map(function (item) { return item.baseCourseId; }).join(','),
      '日课表调休没有按星期三基础课表投影'
    );

    app.ui.renderDailySchedule('2026-10-11', []);
    assert(elements.weeklyScheduleResult.textContent.includes('周末无课'), '普通周末没有显示周末无课');
    app.ui.renderDailySchedule('2027-02-01', []);
    assert(elements.weeklyScheduleResult.textContent.includes('非本学期'), '学期外日期没有显示非本学期');
  } finally {
    model.hydrate(before);
  }
});

Deno.test('阶段 2.5 投影不改变既有业务时间过滤规则', function () {
  const config = { mode: 'manual', manualDate: '2026-06-01', manualTime: '10:05' };
  const past = { date: '2026-05-30', period: '第一节' };
  const future = { date: '2026-06-02', period: '第一节' };
  const started = { date: '2026-06-01', period: '第三节' };
  const upcoming = { date: '2026-06-01', period: '第五节' };
  assert(!app.businessTime.isOccurrenceStartAllowed(past, config, model.data.periods), '5月30日过去课程重新进入候选');
  assert(app.businessTime.isOccurrenceStartAllowed(future, config, model.data.periods), '6月2日未来课程被排除');
  assert(!app.businessTime.isOccurrenceStartAllowed(started, config, model.data.periods), '同日已开始节次重新进入候选');
  assert(app.businessTime.isOccurrenceStartAllowed(upcoming, config, model.data.periods), '同日尚未开始节次被排除');
});

Deno.test('长教师名和长学科完整显示且课表样式允许换行', async function () {
  const before = clone(model.data);
  const longTeacherName = 'ClassSwap非常非常长的授课教师姓名';
  const longSubject = '跨学科综合体能训练与文化素养融合实践课程';
  try {
    const records = clone(model.data);
    const teacher = records.teachers.find(function (item) { return item.id === math.teacher; });
    const baseCourse = records.courses.find(function (item) { return item.id === math.baseCourseId; });
    teacher.name = longTeacherName;
    baseCourse.subject = longSubject;
    if (records.subjects.indexOf(longSubject) === -1) { records.subjects.push(longSubject); }
    assert(model.hydrate(records), '长文本测试数据装载失败');

    render('grade', '四年级', []);
    const cell = renderedCell(scheduleDate, math.period);
    assert(cell.textContent.includes(longTeacherName), '长教师名被截断或遗漏');
    assert(cell.textContent.includes(longSubject), '长学科名被截断或遗漏');

    const css = await Deno.readTextFile(new URL('styles/main.css', root));
    const wrappingRule = css.match(/\.schedule-slot\s+span\s*\{([^}]*)\}/);
    assert(wrappingRule, '缺少课表文字内容样式');
    assert(/overflow-wrap\s*:\s*(anywhere|break-word)/.test(wrappingRule[1]), '课表长文本未允许断行');
    assert(/white-space\s*:\s*normal/.test(wrappingRule[1]), '课表长文本被强制单行');
  } finally {
    model.hydrate(before);
  }
});

Deno.test('未解决请假覆盖教师、年级和全校日课表，不伪装为正常授课', function () {
  const unresolved = [math.occurrenceId];
  assertEquals(effective.getTeacherSlotProjection(math.teacher, scheduleDate, math.period, [], unresolved).status, 'leave_unresolved', '教师投影未显示请假未解决');
  assertEquals(effective.getGradeSlotProjection(math.grade, scheduleDate, math.period, [], unresolved).status, 'leave_unresolved', '年级投影未显示请假未解决');
  app.ui.renderDailySchedule(scheduleDate, [], unresolved);
  assert(elements.weeklyScheduleResult.textContent.includes('请假未解决'), '全校日课表未显示请假未解决');
});

Deno.test('不同年级同一目标日期节次不被全局目标时段键错误合并', function () {
  const nextDate = '2026-01-06';
  const originals = effective.baseOccurrencesOn(scheduleDate);
  const targets = effective.baseOccurrencesOn(nextDate);
  const candidates = [];
  originals.forEach(function (original) {
    targets.forEach(function (target) {
      if (original.grade !== target.grade) { return; }
      const moves = [move(original, target.date, target.period), move(target, original.date, original.period)];
      if (exchangeSolver.noConflicts([scheduleDate, nextDate], moves)) {
        candidates.push({ grade: original.grade, targetPeriod: target.period, moves: moves });
      }
    });
  });
  let pair = null;
  candidates.some(function (left, index) {
    return candidates.slice(index + 1).some(function (right) {
      if (left.grade === right.grade || left.targetPeriod !== right.targetPeriod) { return false; }
      if (!exchangeSolver.noConflicts([scheduleDate, nextDate], left.moves.concat(right.moves))) { return false; }
      pair = [left, right];
      return true;
    });
  });
  assert(pair, '测试夹具未找到合法的跨年级同目标时段交换链');
  assert(exchangeSolver.noConflicts([scheduleDate, nextDate], pair[0].moves.concat(pair[1].moves)), '不同年级的同一目标节次被错误视为全校冲突');
});

Deno.test('多人求解的覆盖集合完整且输入顺序不改变最大覆盖结论', function () {
  const first = math;
  const second = effective.baseOccurrencesOn(scheduleDate).find(function (item) {
    return item.teacher !== first.teacher;
  });
  const firstLeave = exchangeSolver.createLeaveRequest({ id: 'synthetic-a', teacher: first.teacher, startDate: scheduleDate, startPeriod: first.period, endDate: scheduleDate, endPeriod: first.period }, []);
  const secondLeave = exchangeSolver.createLeaveRequest({ id: 'synthetic-b', teacher: second.teacher, startDate: scheduleDate, startPeriod: second.period, endDate: scheduleDate, endPeriod: second.period }, []);
  const forward = exchangeSolver.solveConcurrent([firstLeave, secondLeave], [], { searchLimit: 900 });
  const reversed = exchangeSolver.solveConcurrent([
    { leaveRequest: secondLeave.leaveRequest, affected: secondLeave.affected.slice().reverse() },
    { leaveRequest: firstLeave.leaveRequest, affected: firstLeave.affected.slice().reverse() }
  ], [], { searchLimit: 900 });
  const expected = new Set(firstLeave.affected.concat(secondLeave.affected).map(function (item) { return item.occurrenceId; }));
  [forward, reversed].forEach(function (plans) {
    const best = plans[0];
    const covered = new Set(best.moves.map(function (move) { return move.occurrenceId; }).filter(function (id) { return expected.has(id); }));
    const unresolved = new Set(best.unresolvedOccurrenceIds);
    assertEquals(covered.size + unresolved.size, expected.size, '覆盖与未解决集合没有完整划分 affected');
    expected.forEach(function (id) { assert(covered.has(id) || unresolved.has(id), 'affected 课程被静默丢失：' + id); });
    assertEquals(best.scoreSummary.covered, covered.size, 'coverage 数字与实际 move 覆盖不一致');
  });
  assertEquals(forward[0].scoreSummary.covered, reversed[0].scoreSummary.covered, '输入顺序改变了最大覆盖结论');
});

Deno.test('部分方案可保存草稿但不能确认或生成 active moves', function () {
  const state = app.storage.defaultState();
  const draft = versioning.createDraft(state, { leaveRequestIds: [], affectedOccurrenceIds: [math.occurrenceId], moves: [], unresolvedOccurrenceIds: [math.occurrenceId] }, '', '');
  const result = versioning.confirmDraft(state, draft.id);
  assert(!result.ok, '部分方案仍被确认');
  assertEquals(versioning.activeMoves(state).length, 0, '部分方案生成了 active moves');
});
