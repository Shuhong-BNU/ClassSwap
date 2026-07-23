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

const math = course('四年级', scheduleDate, '第二节');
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

Deno.test('教师调入课程与原课程被调整具有不同状态和文字', function () {
  const originalSlot = effective.getTeacherSlotProjection(math.teacher, scheduleDate, math.period, twoWayMoves);
  const movedSlot = effective.getTeacherSlotProjection(math.teacher, scheduleDate, english.period, twoWayMoves);
  assertEquals(originalSlot.status, 'original_slot_reassigned', '原课状态错误');
  assertEquals(movedSlot.status, 'moved_in', '补课状态错误');
  assertEquals(movedSlot.actual.occurrenceId, math.occurrenceId, '补课时段不是查询教师自己的课程');

  render('teacher', math.teacher, twoWayMoves);
  const originalCell = renderedCell(scheduleDate, math.period);
  const movedCell = renderedCell(scheduleDate, english.period);
  assert(originalCell.textContent.includes('原课被调整'), '原课时段缺少独立标签');
  assert(movedCell.textContent.includes('调入 / 补课'), '补课时段缺少独立标签');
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
  const latestName = '示例学校超长姓名教师用于换行验收';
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
  const longTeacherName = 'ClassSwap｜学校请假调课与课表管理系统非常非常长的授课教师姓名';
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

Deno.test('七天课表统一呈现周末、节假日和调休补课', function () {
  const before = clone(model.data);
  try {
    const records = clone(model.data);
    records.calendarExceptions = [
      { date: '2026-01-07', dayType: 'holiday', weekdayOverride: null, description: '合成假期' },
      { date: '2026-01-10', dayType: 'makeup_workday', weekdayOverride: '星期三', description: '调休补课｜按星期三课表' }
    ];
    assert(model.hydrate(records), '校历测试数据装载失败');
    assertEquals(effective.dateScheduleInfo('2026-01-07').label, '合成假期', '节假日未优先覆盖基础课表');
    assertEquals(effective.getEffectiveOccurrencesOn('2026-01-07', []).length, 0, '节假日重新出现课程');
    assertEquals(effective.dateScheduleInfo('2026-01-10').weekday, '星期三', '周末调休未使用 weekday override');
    assert(effective.getEffectiveOccurrencesOn('2026-01-10', []).length > 0, '周末调休没有按指定课表生成课程');
    assertEquals(effective.dateScheduleInfo('2026-01-11').label, '周末无课', '普通周末显示错误');
    app.ui.renderWeeklySchedule('2026-01-05', 'grade', '三年级', []);
    const table = findTag(elements.weeklyScheduleResult, 'table');
    assertEquals(table.children[0].children[0].children.length, 8, '周课表不是固定七天列');
  } finally {
    model.hydrate(before);
  }
});
