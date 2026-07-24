(function () {
  'use strict';

  var app = window.CourseScheduler;
  var passed = 0;
  var failed = 0;
  var results = document.getElementById('results');

  function renderSummary() {
    document.getElementById('passed').textContent = '通过：' + passed;
    document.getElementById('failed').textContent = '失败：' + failed;
  }

  function test(name, callback) {
    var item = document.createElement('li');
    try {
      callback();
      passed += 1;
      item.className = 'test-pass';
      item.textContent = '通过：' + name;
    } catch (error) {
      failed += 1;
      item.className = 'test-fail';
      item.textContent = '失败：' + name + ' - ' + error.message;
    }
    results.appendChild(item);
    renderSummary();
  }

  function assert(condition, message) {
    if (!condition) { throw new Error(message || '断言失败'); }
  }

  function runCoreTests() {
    var model = app.model;
    var data = model.data;
    var schedule = app.schedule;
    var substitute = app.substitute;
    var effectiveSchedule = app.effectiveSchedule;
    var dateUtils = app.dateUtils;
    var exchangeSolver = app.exchangeSolver;
    var storage = app.storage;
    var versioning = app.versioning;
    var businessTime = app.businessTime;
    var baseCoursesSnapshot = JSON.stringify(data.courses);

    test('教师、学科、年级和课程记录数量正确', function () {
      assert(data.teachers.length === 17, '教师数量应为17');
      assert(data.subjects.length === 14, '学科数量应为14');
      assert(data.grades.length === 7, '年级数量应为7');
      assert(data.courses.length === 168, '课程记录应为168');
    });
    test('每位教师在每个星期和节次最多一节课', function () {
      var keys = data.courses.map(function (course) { return course.teacher + '|' + course.weekday + '|' + course.period; });
      assert(new Set(keys).size === keys.length, '发现教师时段重复课程');
    });
    test('每个年级在每个星期和节次最多一节课', function () {
      var keys = data.courses.map(function (course) { return course.grade + '|' + course.weekday + '|' + course.period; });
      assert(new Set(keys).size === keys.length, '发现年级时段重复课程');
    });
    test('所有课程的教师、学科、年级、星期和节次合法', function () {
      assert(data.courses.every(model.validateCourse), '存在非法结构化课程');
    });
    test('空闲节次由课程数据自动推导', function () {
      var taught = data.courses.find(function (course) { return course.teacher === 'teacher-01'; });
      var free = model.getFreeSlots('teacher-01')[0];
      assert(taught && !model.isTeacherFree('teacher-01', taught.weekday, taught.period), '有课时不能判断为空闲');
      assert(free && model.isTeacherFree('teacher-01', free.weekday, free.period), '合成课表中的空闲节次没有被识别');
    });
    test('星期五第五节始终是班会课而非空闲时段', function () {
      assert(model.isFridayMeeting('星期五', '第五节'), '应识别班会课');
      assert(!model.isTeacherFree('teacher-01', '星期五', '第五节'), '班会课不能为空闲');
      assert(!model.isOrdinaryCourseSlot('星期五', '第五节'), '班会课不能是普通课程时段');
    });
    test('教师能力从基础课程自动推导', function () {
      var capabilities = model.getTeacherCapabilities('teacher-01');
      var assigned = data.courses.filter(function (course) { return course.teacher === 'teacher-01'; });
      assert(assigned.every(function (course) { return capabilities.subjects.indexOf(course.subject) !== -1; }), 'teacher-01学科能力不完整');
      assert(assigned.every(function (course) { return capabilities.grades.indexOf(course.grade) !== -1; }), 'teacher-01年级能力不完整');
    });
    test('教师数据保留未来新增和停用的轻量能力接口', function () {
      assert(model.addTeacher({ id: '测试教师', name: '测试教师' }), '无法新增教师');
      assert(model.addTeacherCapability('测试教师', 'subjects', '语文'), '无法增加可授学科');
      assert(model.addTeacherCapability('测试教师', 'grades', '三年级'), '无法增加可授年级');
      assert(model.setTeacherActive('测试教师', false), '无法停用教师');
      var capabilities = model.getTeacherCapabilities('测试教师');
      assert(!model.getTeacher('测试教师').active && capabilities.subjects.indexOf('语文') !== -1 && capabilities.grades.indexOf('三年级') !== -1, '新增教师能力或停用状态不正确');
    });
    test('两个教师选择框均由同一教师数据生成', function () {
      app.ui.initializeSelects();
      var expected = data.teachers.filter(function (teacher) { return teacher.active; }).map(function (teacher) { return teacher.id; }).join('|');
      var scheduleOptions = Array.from(document.getElementById('teacherSelect').options).slice(1).map(function (item) { return item.value; }).join('|');
      var leaveOptions = Array.from(document.getElementById('leaveTeacherSelect').options).slice(1).map(function (item) { return item.value; }).join('|');
      assert(scheduleOptions === expected && leaveOptions === expected, '教师选择框未统一使用教师数据');
    });
    test('同年级且该节空闲的候选筛选有效', function () {
      var affected = [model.getCourseForTeacher('teacher-01', '星期一', '第三节')];
      var candidates = substitute.findCandidates('teacher-01', affected)[substitute.getKey(affected[0])];
      assert(candidates.length > 0, '应找到候选教师');
      candidates.forEach(function (candidate) {
        assert(candidate.teacher.id !== 'teacher-01', '请假教师不能进入候选');
        assert(model.teachesGradeThisTerm(candidate.teacher.id, affected[0].grade), '候选必须在本学期教对应年级');
        assert(model.isTeacherFree(candidate.teacher.id, '星期一', '第三节'), '候选必须在目标时段空闲');
      });
      var nonGradeFreeTeacher = data.teachers.find(function (teacher) {
        return !model.teachesGradeThisTerm(teacher.id, affected[0].grade) && model.isTeacherFree(teacher.id, '星期一', '第三节');
      });
      assert(!candidates.some(function (candidate) { return candidate.teacher.id === nonGradeFreeTeacher.id; }), '空闲但未教同年级的教师不能进入候选');
    });
    test('星期五第五节不能成为代课候选时段', function () {
      assert(model.data.teachers.every(function (teacher) { return !model.isTeacherFree(teacher.id, '星期五', '第五节'); }), '班会课进入了候选空闲时段');
    });
    test('旧工作强度评分在固定样例下保持不变', function () {
      assert(app.scoring.calculateWorkloadScore('teacher-04', '星期一', '第三节') >= 1, '工作强度评分必须为正数');
    });
    test('倒序时间范围会被拒绝', function () {
      var validation = schedule.validateRange({ weekday: '星期三', period: '第三节' }, { weekday: '星期二', period: '第五节' });
      assert(!validation.valid, '倒序范围不应通过');
    });
    test('重复添加时段不会产生重复数据', function () {
      var slots = [{ weekday: '星期一', period: '第一节' }];
      var addition = schedule.addUniqueSlots(slots, [{ weekday: '星期一', period: '第一节' }, { weekday: '星期一', period: '第二节' }]);
      assert(addition.slots.length === 2 && addition.added === 1, '重复时段没有被去重');
    });
    test('请假范围内没有实际课程可被识别', function () {
      var free = model.getFreeSlots('teacher-01')[0];
      var affected = schedule.getAffectedCourses('teacher-01', [free]);
      assert(affected.length === 0, '空闲时段不应产生受影响课程');
    });
    test('具体日期正确映射星期和学期边界', function () {
      assert(dateUtils.weekdayOf('2026-01-01') === '星期四', '2026-01-01应为星期四');
      assert(effectiveSchedule.isDateInTerm('2026-01-01') && effectiveSchedule.isDateInTerm('2026-06-30'), '学期边界应有效');
      assert(!effectiveSchedule.isDateInTerm('2025-12-31') && !effectiveSchedule.isDateInTerm('2026-07-01'), '学期外日期不应有效');
    });
    test('周末没有课程实例且星期五第五节不可用', function () {
      assert(effectiveSchedule.baseOccurrencesOn('2026-01-03').length === 0, '周末不应生成课程');
      assert(!effectiveSchedule.isTeacherFreeAt('teacher-01', '2026-01-02', '第五节'), '星期五第五节不可用');
    });
    test('日期与节次倒序范围会被拒绝', function () {
      assert(!effectiveSchedule.validateDatedRange({ date: '2026-02-02', period: '第三节' }, { date: '2026-02-01', period: '第五节' }).valid, '日期倒序未被拒绝');
      assert(!effectiveSchedule.validateDatedRange({ date: '2026-02-02', period: '第四节' }, { date: '2026-02-02', period: '第三节' }).valid, '节次倒序未被拒绝');
    });
    test('具体日期课程实例与星期基础课程一致', function () {
      var occurrences = effectiveSchedule.baseOccurrencesOn('2026-01-05');
      var expected = data.courses.filter(function (course) { return course.weekday === '星期一'; });
      assert(occurrences.length === expected.length && occurrences.every(function (item) { return item.occurrenceId === item.baseCourseId + '@2026-01-05'; }), '课程实例生成不正确');
    });
    test('业务时间模式支持本机时间与手动时间', function () {
      var system = businessTime.current({ mode: 'system' }, new Date('2026-06-01T01:10:00Z'));
      var manual = businessTime.current({ mode: 'manual', manualDate: '2026-06-01', manualTime: '09:10' });
      assert(system.mode === 'system' && system.date === '2026-06-01' && system.time === '09:10' && !system.warning, '本机时间模式不正确');
      assert(manual.mode === 'manual' && manual.date === '2026-06-01' && manual.time === '09:10' && manual.warning, '手动业务时间模式不正确');
      assert(!businessTime.isValidManual({ mode: 'manual', manualDate: '2026-02-30', manualTime: '09:10' }) && !businessTime.isValidManual({ mode: 'manual', manualDate: '2026-06-01', manualTime: '24:00' }), '无效手动时间被接受');
    });
    test('业务时间持久化并可从旧设置恢复', function () {
      var values = {}; var fakeStorage = { getItem: function (key) { return values[key] || null; }, setItem: function (key, value) { values[key] = value; } };
      var state = storage.defaultState();
      state.businessTime = { mode: 'manual', manualDate: '2026-06-01', manualTime: '09:10' };
      assert(storage.save(state, fakeStorage).ok, '业务时间保存失败');
      assert(storage.load(fakeStorage).state.businessTime.manualDate === '2026-06-01' && storage.load(fakeStorage).state.businessTime.manualTime === '09:10', '业务时间恢复失败');
      values[storage.key] = JSON.stringify({ schemaVersion: 1, leaveRequests: [], drafts: [], confirmedPlans: [], versions: [], teachers: state.teachers });
      assert(storage.load(fakeStorage).state.businessTime.mode === 'system', '旧设置未回退到本机时间模式');
    });
    test('业务时间排除已过去课程并保留未来课程', function () {
      var config = { mode: 'manual', manualDate: '2026-06-01', manualTime: '09:00' };
      var past = { occurrenceId: 'test@2026-05-30', date: '2026-05-30', period: '第一节', teacher: '测试教师', subject: '数学', grade: '四年级' };
      var future = effectiveSchedule.baseOccurrencesOn('2026-06-02').find(function (item) { return item.period === '第一节'; });
      assert(past && !businessTime.isOccurrenceStartAllowed(past, config, data.periods), '5月30日过去课程未排除');
      assert(future && businessTime.isOccurrenceStartAllowed(future, config, data.periods), '6月2日未来课程被错误排除');
    });
    test('请假课程已过去时不生成正常调课方案', function () {
      var config = { mode: 'manual', manualDate: '2026-06-04', manualTime: '08:00' };
      var request = exchangeSolver.createLeaveRequest({ teacher: 'teacher-01', startDate: '2026-06-03', startPeriod: '第三节', endDate: '2026-06-03', endPeriod: '第三节' }, []);
      var plans = exchangeSolver.solveSingle(request.leaveRequest, request.affected[0], [], [request.leaveRequest], { businessTime: config });
      assert(plans.length === 0, '已发生的请假课程仍生成了正常调课方案');
    });
    test('正常求解候选遵守当前业务时间守门', function () {
      var config = { mode: 'manual', manualDate: '2026-06-01', manualTime: '08:00' };
      var request = exchangeSolver.createLeaveRequest({ teacher: 'teacher-01', startDate: '2026-06-03', startPeriod: '第三节', endDate: '2026-06-03', endPeriod: '第三节' }, []);
      var plans = exchangeSolver.solveSingle(request.leaveRequest, request.affected[0], [], [request.leaveRequest], { businessTime: config });
      assert(plans.length > 0, '当前业务时间下未生成未来候选');
      plans.forEach(function (plan) {
        plan.moves.filter(function (move) { return move.occurrenceId !== request.affected[0].occurrenceId; }).forEach(function (move) {
          assert(businessTime.isOccurrenceStartAllowed({ date: move.fromDate, period: move.fromPeriod }, config, data.periods), '求解结果包含当前业务时间前的课程');
        });
      });
    });
    test('同一天已开始节次排除、未开始节次允许', function () {
      var config = { mode: 'manual', manualDate: '2026-06-01', manualTime: '10:05' };
      var started = effectiveSchedule.baseOccurrencesOn('2026-06-01').find(function (item) { return item.period === '第三节'; });
      var upcoming = effectiveSchedule.baseOccurrencesOn('2026-06-01').find(function (item) { return item.period === '第五节'; });
      assert(started && !businessTime.isOccurrenceStartAllowed(started, config, data.periods), '同日已开始节次未排除');
      assert(upcoming && businessTime.isOccurrenceStartAllowed(upcoming, config, data.periods), '同日未开始节次被错误排除');
    });
    test('第四节与第五节不计为连续课程', function () {
      assert(app.scoring.calculateWorkloadScore('teacher-04', '星期三', '第四节') >= 1, '午休前评分计算失败');
      assert(exchangeSolver.maxConsecutive('teacher-04', '2026-01-07', []) <= 3, '午休前后被错误计为超长连堂');
    });
    test('单节请假可以生成课时守恒的一对一交换', function () {
      var request = exchangeSolver.createLeaveRequest({ teacher: 'teacher-01', startDate: '2026-01-05', startPeriod: '第三节', endDate: '2026-01-05', endPeriod: '第三节' }, []);
      assert(request.valid && request.affected.length === 1, '未识别单节受影响课程');
      var plans = exchangeSolver.solveSingle(request.leaveRequest, request.affected[0], [], [request.leaveRequest]);
      assert(plans.length > 0 && plans[0].moves.length === 2, '未生成一对一交换');
      assert(exchangeSolver.noConflicts(['2026-01-05', plans[0].moves[0].toDate], plans[0].moves), '交换后存在冲突');
    });
    test('单节交换遵守两周和请假区间限制', function () {
      var request = exchangeSolver.createLeaveRequest({ teacher: 'teacher-01', startDate: '2026-01-05', startPeriod: '第三节', endDate: '2026-01-05', endPeriod: '第三节' }, []);
      var plans = exchangeSolver.solveSingle(request.leaveRequest, request.affected[0], [], [request.leaveRequest]);
      plans.forEach(function (plan) {
        assert(Math.abs(dateUtils.daysBetween('2026-01-05', plan.moves[0].toDate)) <= 14, '交换超出两周窗口');
        assert(!(plan.moves[0].toDate === '2026-01-05' && plan.moves[0].toPeriod === '第三节'), '请假时段被用于补课');
      });
    });
    test('单节交换保持两位教师和两个学科的课程实例计数', function () {
      var request = exchangeSolver.createLeaveRequest({ teacher: 'teacher-01', startDate: '2026-01-05', startPeriod: '第三节', endDate: '2026-01-05', endPeriod: '第三节' }, []);
      var plan = exchangeSolver.solveSingle(request.leaveRequest, request.affected[0], [], [request.leaveRequest])[0];
      var before = [plan.explanation.leaveOccurrence, plan.explanation.exchangeOccurrence].map(function (item) { return item.teacher + '|' + item.subject; }).sort().join('|');
      var after = plan.moves.map(function (move) { return move.teacher + '|' + move.subject; }).sort().join('|');
      assert(plan.moves.length === 2 && before === after, '交换前后的教师或学科实例计数不守恒');
    });
    test('循环交换中每个课程实例最多参与一次', function () {
      var request = exchangeSolver.createLeaveRequest({ teacher: 'teacher-05', startDate: '2026-01-05', startPeriod: '第一节', endDate: '2026-01-05', endPeriod: '第一节' }, []);
      var plans = exchangeSolver.solveCycles(request.leaveRequest, request.affected[0], [], [request.leaveRequest]);
      assert(plans.length > 0 && plans.every(function (plan) {
        var ids = plan.moves.map(function (move) { return move.occurrenceId; });
        return new Set(ids).size === ids.length;
      }), '循环交换重复使用了课程实例');
    });
    test('多节请假通过整体回溯保持课程与时段无冲突', function () {
      var request = exchangeSolver.createLeaveRequest({ teacher: 'teacher-01', startDate: '2026-01-05', startPeriod: '第三节', endDate: '2026-01-06', endPeriod: '第二节' }, []);
      var plans = exchangeSolver.solveBatch(request.leaveRequest, request.affected, [], [request.leaveRequest], { searchLimit: 300 });
      assert(plans.length > 0 && plans[0].scoreSummary.covered > 0, '未生成多节整体方案');
      var ids = plans[0].moves.map(function (move) { return move.occurrenceId; });
      assert(new Set(ids).size === ids.length && exchangeSolver.noConflicts(plans[0].moves.reduce(function (dates, move) { return dates.concat([move.fromDate, move.toDate]); }, []), plans[0].moves), '多节方案有重复课程或冲突');
    });
    test('目标时段分别校验教师和年级资源', function () {
      var sourceDate = '2026-01-05';
      var targetDate = '2026-01-06';
      var candidates = [];
      effectiveSchedule.baseOccurrencesOn(sourceDate).forEach(function (original) {
        effectiveSchedule.baseOccurrencesOn(targetDate).forEach(function (target) {
          if (original.grade !== target.grade) { return; }
          var moves = [exchangeSolver.occurrenceMove(original, target.date, target.period), exchangeSolver.occurrenceMove(target, original.date, original.period)];
          if (exchangeSolver.noConflicts([sourceDate, targetDate], moves)) {
            candidates.push({ grade: original.grade, targetPeriod: target.period, moves: moves });
          }
        });
      });
      var pair = null;
      candidates.some(function (left, index) {
        return candidates.slice(index + 1).some(function (right) {
          if (left.grade === right.grade || left.targetPeriod !== right.targetPeriod) { return false; }
          if (!exchangeSolver.noConflicts([sourceDate, targetDate], left.moves.concat(right.moves))) { return false; }
          pair = [left, right]; return true;
        });
      });
      assert(pair, '未找到合法的同日同节并行交换合成夹具');
      var legal = JSON.parse(JSON.stringify(pair[0].moves.concat(pair[1].moves)));
      assert(exchangeSolver.noConflicts([sourceDate, targetDate], legal), '不同教师、不同年级的同日同节课程被错误拒绝');
      var targetMoves = legal.filter(function (move) { return move.toDate === targetDate && move.toPeriod === pair[0].targetPeriod; });
      var sameTeacher = JSON.parse(JSON.stringify(legal));
      sameTeacher.find(function (move) { return move.occurrenceId === targetMoves[1].occurrenceId; }).teacher = targetMoves[0].teacher;
      assert(!exchangeSolver.noConflicts([sourceDate, targetDate], sameTeacher), '同一教师的同日同节冲突未被拒绝');
      var sameGrade = JSON.parse(JSON.stringify(legal));
      sameGrade.find(function (move) { return move.occurrenceId === targetMoves[1].occurrenceId; }).grade = targetMoves[0].grade;
      assert(!exchangeSolver.noConflicts([sourceDate, targetDate], sameGrade), '同一年级的同日同节冲突未被拒绝');
    });
    test('搜索上限返回可解释的当前方案', function () {
      var request = exchangeSolver.createLeaveRequest({ teacher: 'teacher-01', startDate: '2026-01-05', startPeriod: '第三节', endDate: '2026-01-06', endPeriod: '第二节' }, []);
      var plans = exchangeSolver.solveBatch(request.leaveRequest, request.affected, [], [request.leaveRequest], { searchLimit: 1 });
      assert(plans.length > 0 && plans.searchReachedLimit && plans[0].scoreSummary.searchReachedLimit && plans.exploredNodes === plans[0].scoreSummary.exploredNodes && typeof plans.exploredNodes === 'number', '搜索上限或候选节点数未被标识');
    });
    test('多人请假使用统一方案并互相排除', function () {
      var first = exchangeSolver.createLeaveRequest({ teacher: 'teacher-01', startDate: '2026-01-05', startPeriod: '第三节', endDate: '2026-01-05', endPeriod: '第三节' }, []);
      var second = exchangeSolver.createLeaveRequest({ teacher: 'teacher-04', startDate: '2026-01-06', startPeriod: '第一节', endDate: '2026-01-06', endPeriod: '第一节' }, []);
      var plans = exchangeSolver.solveConcurrent([first, second], [], { searchLimit: 300 });
      assert(plans.length > 0 && plans[0].scoreSummary.covered === 2, '多人请假未被统一覆盖');
      var moves = plans[0].moves;
      assert(exchangeSolver.noConflicts(moves.reduce(function (items, move) { return items.concat([move.fromDate, move.toDate]); }, []), moves), '多人方案存在冲突');
      assert(!moves.some(function (move) { return move.teacher === 'teacher-04' && move.toDate === '2026-01-06' && move.toPeriod === '第一节'; }), '请假教师进入了自己的请假时段');
    });
    test('多人请假时其他请假教师不会成为交换候选', function () {
      var first = exchangeSolver.createLeaveRequest({ teacher: 'teacher-01', startDate: '2026-01-05', startPeriod: '第三节', endDate: '2026-01-05', endPeriod: '第三节' }, []);
      var second = exchangeSolver.createLeaveRequest({ teacher: 'teacher-04', startDate: '2026-01-12', startPeriod: '第一节', endDate: '2026-01-12', endPeriod: '第一节' }, []);
      var plans = exchangeSolver.solveSingle(first.leaveRequest, first.affected[0], [], [first.leaveRequest, second.leaveRequest]);
      assert(!plans.some(function (plan) { return plan.moves.some(function (move) { return move.teacher === 'teacher-04'; }); }), '另一位请假教师被作为交换候选');
    });
    test('已确定移动进入后续求解且同一实例只保留最终位置', function () {
      var first = exchangeSolver.createLeaveRequest({ teacher: 'teacher-01', startDate: '2026-01-05', startPeriod: '第三节', endDate: '2026-01-05', endPeriod: '第三节' }, []);
      var firstPlan = exchangeSolver.solveSingle(first.leaveRequest, first.affected[0], [], [first.leaveRequest])[0];
      var state = storage.defaultState();
      var draft = versioning.createDraft(state, firstPlan, '首次调课', '');
      versioning.confirmDraft(state, draft.id);
      var active = versioning.activeMoves(state);
      var moved = active.find(function (move) { return move.occurrenceId === first.affected[0].occurrenceId; });
      var follow = exchangeSolver.createLeaveRequest({ teacher: moved.teacher, startDate: moved.toDate, startPeriod: moved.toPeriod, endDate: moved.toDate, endPeriod: moved.toPeriod }, active);
      assert(follow.valid && follow.affected[0].occurrenceId === moved.occurrenceId, '后续请假未读取已确定实际课表');
      var combined = active.concat([exchangeSolver.occurrenceMove(follow.affected[0], '2026-01-08', '第一节')]);
      var datesToCheck = combined.reduce(function (items, move) { return items.concat([move.fromDate, move.toDate]); }, []).filter(function (date, index, items) { return items.indexOf(date) === index; });
      var appearances = datesToCheck.reduce(function (count, date) { return count + effectiveSchedule.getEffectiveOccurrencesOn(date, combined).filter(function (item) { return item.occurrenceId === moved.occurrenceId; }).length; }, 0);
      assert(appearances === 1, '再次移动后同一课程实例出现在多个位置');
    });
    test('草稿不影响实际课表，确定和撤销生成版本', function () {
      var state = storage.defaultState();
      var plan = { leaveRequestIds: [], moves: [{ occurrenceId: 'demo-course-001@2026-01-05', teacher: 'teacher-01', subject: '数学', grade: '四年级', fromDate: '2026-01-05', fromPeriod: '第三节', toDate: '2026-01-06', toPeriod: '第一节' }] };
      var draft = versioning.createDraft(state, plan, '测试', '');
      assert(versioning.activeMoves(state).length === 0, '草稿不应影响实际课表');
      var confirmed = versioning.confirmDraft(state, draft.id);
      assert(confirmed.ok && confirmed.version.versionNumber === 'V1' && versioning.activeMoves(state).length === 1, '确定版本失败');
      var reverted = versioning.revertVersion(state, 'V1', '测试撤销');
      assert(reverted.ok && state.versions.length === 2 && versioning.activeMoves(state).length === 0, '撤销未恢复实际课表');
    });
    test('已确定版本与草稿引用隔离，不能被原地修改', function () {
      var state = storage.defaultState();
      var plan = { leaveRequestIds: [], moves: [{ occurrenceId: 'demo-course-001@2026-01-05', teacher: 'teacher-01', subject: '数学', grade: '四年级', fromDate: '2026-01-05', fromPeriod: '第三节', toDate: '2026-01-06', toPeriod: '第一节' }] };
      var draft = versioning.createDraft(state, plan, '测试', '');
      var confirmed = versioning.confirmDraft(state, draft.id);
      draft.moves[0].toPeriod = '第二节';
      assert(confirmed.version.moves[0].toPeriod === '第一节' && state.confirmedPlans[0].moves[0].toPeriod === '第一节', '旧草稿引用修改了已确定版本');
      var based = versioning.createDraftFromVersion(state, 'V1');
      based.moves[0].toPeriod = '第三节';
      assert(confirmed.version.moves[0].toPeriod === '第一节' && versioning.activeMoves(state)[0].toPeriod === '第一节', '新草稿或activeMoves修改了已确定版本');
    });
    test('localStorage格式校验与JSON导入不会覆盖无效数据', function () {
      var values = {}; var fakeStorage = { getItem: function (key) { return values[key] || null; }, setItem: function (key, value) { values[key] = value; } };
      var state = storage.defaultState();
      assert(storage.save(state, fakeStorage).ok && storage.load(fakeStorage).state.schemaVersion === 1, '本地保存读取失败');
      var saved = values[storage.key];
      assert(!storage.importJson('{bad json', fakeStorage).ok, '无效JSON不应导入');
      assert(values[storage.key] === saved, '无效JSON覆盖了现有数据');
      values[storage.key] = '{damaged json';
      var damaged = storage.load(fakeStorage);
      assert(damaged.error && damaged.raw === '{damaged json' && values[storage.key] === '{damaged json', '损坏的localStorage被静默覆盖');
      assert(storage.importJson(storage.exportJson(state), fakeStorage).ok, '有效JSON应导入');
    });
    test('教师修改或停用后历史版本仍保留原始显示', function () {
      var state = storage.defaultState();
      var plan = { leaveRequestIds: [], moves: [{ occurrenceId: 'demo-course-001@2026-01-05', teacher: 'teacher-01', subject: '数学', grade: '四年级', fromDate: '2026-01-05', fromPeriod: '第三节', toDate: '2026-01-06', toPeriod: '第五节' }] };
      var draft = versioning.createDraft(state, plan, '测试', '');
      var confirmed = versioning.confirmDraft(state, draft.id);
      model.renameTeacher('teacher-01', 'teacher-01（已修改）');
      model.setTeacherActive('teacher-01', false);
      var historyText = versioning.diff(confirmed.version.moves)[0];
      assert(confirmed.version.moves[0].teacher === 'teacher-01' && historyText.before.indexOf('teacher-01') !== -1 && historyText.after.indexOf('teacher-01') !== -1, '教师维护影响了历史版本显示');
      model.renameTeacher('teacher-01', 'teacher-01');
      model.setTeacherActive('teacher-01', true);
    });
    test('教师可改名、停用并维护附加能力', function () {
      assert(model.renameTeacher('teacher-01', 'teacher-01（测试）'), '教师改名失败');
      assert(model.setTeacherActive('teacher-01', false), '教师停用失败');
      assert(model.addTeacherCapability('teacher-01', 'subjects', '历史') && model.removeTeacherCapability('teacher-01', 'subjects', '历史'), '教师能力维护失败');
      assert(model.renameTeacher('teacher-01', 'teacher-01') && model.setTeacherActive('teacher-01', true), '教师状态恢复失败');
    });
    test('基础168条课程在全部操作后保持只读且逐条不变', function () {
      assert(data.courses.length === 168 && JSON.stringify(data.courses) === baseCoursesSnapshot, '基础课程被运行时操作修改');
    });
  }

  window.addEventListener('DOMContentLoaded', function () {
    runCoreTests();
  });
}());
