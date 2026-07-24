(function () {
  'use strict';

  var passed = 0; var failed = 0; var frame; var win; var doc; var secondFrame; var secondWin; var secondDoc;
  var records = []; var fixtureDetails = null;
  function sleep(ms) { return new Promise(function (resolve) { window.setTimeout(resolve, ms); }); }
  async function waitFor(predicate, message, timeout) {
    var started = Date.now();
    while (Date.now() - started < (timeout || 15000)) { if (predicate()) { return; } await sleep(40); }
    throw new Error(message || '等待页面状态超时');
  }
  function assert(value, message) { if (!value) { throw new Error(message || '断言失败'); } }
  function clone(value) { return JSON.parse(JSON.stringify(value)); }
  function runtime() { return win.CourseScheduler.runtime; }
  function activeMoves(targetWin) { var client = targetWin || win; return client.CourseScheduler.versioning.activeMoves(client.CourseScheduler.runtime.getState()); }
  function text(selector, targetDoc) { var element = (targetDoc || doc).querySelector(selector); return element ? element.textContent : ''; }
  function snapshot(targetWin, targetDoc) {
    var client = targetWin || win; var clientDoc = targetDoc || doc; var state = client.CourseScheduler.runtime.getState();
    return {
      revision: client.CourseScheduler.runtime.getRevision(), businessTime: client.CourseScheduler.runtime.getBusinessTime(),
      activeMoves: activeMoves(client).map(function (move) { return move.occurrenceId; }),
      leaveBatch: client.CourseScheduler.runtime.getLeaveBatch(), plans: client.CourseScheduler.runtime.getPlans(),
      drafts: state.drafts || [], confirmedPlans: state.confirmedPlans || [], versions: state.versions || [],
      messages: { form: text('#formMessage', clientDoc), storage: text('#storageMessage', clientDoc), semesterImport: text('#semesterImportMessage', clientDoc), session: text('#sessionOnboardingMessage', clientDoc), schedule: text('#scheduleStatus', clientDoc) }
    };
  }
  function renderRecord(record) {
    var item = document.createElement('li'); item.className = record.status === 'pass' ? 'pass' : 'fail';
    var title = document.createElement('strong'); title.textContent = (record.status === 'pass' ? '通过：' : '失败：') + record.name; item.appendChild(title);
    if (record.error) { var error = document.createElement('p'); error.textContent = record.error.message; item.appendChild(error); }
    var detail = document.createElement('details'); var summary = document.createElement('summary'); summary.textContent = '查看状态快照与原始错误'; detail.appendChild(summary);
    var pre = document.createElement('pre'); pre.textContent = JSON.stringify(record, null, 2); detail.appendChild(pre); item.appendChild(detail);
    document.getElementById('results').appendChild(item);
  }
  function updateSummary() { document.getElementById('passed').textContent = '通过：' + passed; document.getElementById('failed').textContent = '失败：' + failed; }
  async function test(name, callback) {
    fixtureDetails = null;
    var record = { name: name, startedAt: new Date().toISOString(), status: 'fail', pre: snapshot(), fixture: null };
    try { await callback(); passed += 1; record.status = 'pass'; }
    catch (error) { failed += 1; record.error = { message: error && error.message || String(error), stack: error && error.stack || '' }; }
    record.fixture = fixtureDetails; record.post = snapshot(); record.finishedAt = new Date().toISOString(); records.push(record); renderRecord(record); updateSummary();
  }
  function downloadReport() {
    var blob = new Blob([JSON.stringify({ generatedAt: new Date().toISOString(), passed: passed, failed: failed, records: records }, null, 2)], { type: 'application/json' });
    var link = document.createElement('a'); link.href = URL.createObjectURL(blob); link.download = 'classswap-integration-report.json'; link.click(); window.setTimeout(function () { URL.revokeObjectURL(link.href); }, 0);
  }
  function click(selector) { var element = doc.querySelector(selector); assert(element, '找不到控件：' + selector); element.click(); return element; }
  function value(selector, next) { var element = doc.querySelector(selector); assert(element, '找不到输入：' + selector); element.value = next; element.dispatchEvent(new win.Event('change', { bubbles: true })); }
  function show(section) { click('[data-section="' + section + '"]'); }
  function clickIn(targetDoc, selector) { var element = targetDoc.querySelector(selector); assert(element, '第二客户端找不到控件：' + selector); element.click(); return element; }
  function valueIn(targetWin, targetDoc, selector, next) { var element = targetDoc.querySelector(selector); assert(element, '第二客户端找不到输入：' + selector); element.value = next; element.dispatchEvent(new targetWin.Event('change', { bubbles: true })); }
  function showIn(targetDoc, section) { clickIn(targetDoc, '[data-section="' + section + '"]'); }
  async function ensureSecondClient() {
    if (secondWin && secondWin.CourseScheduler && secondWin.CourseScheduler.runtime) { return; }
    secondFrame = document.createElement('iframe'); secondFrame.hidden = true; secondFrame.title = '第二共享客户端'; document.body.appendChild(secondFrame);
    var loaded = new Promise(function (resolve) { secondFrame.addEventListener('load', resolve, { once: true }); }); secondFrame.src = '../index.html?integration-client=second'; await loaded;
    secondWin = secondFrame.contentWindow; secondDoc = secondFrame.contentDocument; secondWin.confirm = function () { return true; };
    await waitFor(function () { return secondWin.CourseScheduler && secondWin.CourseScheduler.runtime; }, '第二客户端初始化失败');
  }
  function cleanState(state) { return state.leaveRequests.length === 0 && state.drafts.length === 0 && state.confirmedPlans.length === 0 && state.versions.length === 0; }
  async function setBusinessTime(date, time) {
    show('settingsPanel'); click('#businessTimeManual'); value('#businessTimeDate', date); value('#businessTimeClock', time); var button = click('#saveBusinessTimeBtn');
    await waitFor(function () { return !button.disabled && runtime().getBusinessTime().mode === 'manual' && runtime().getBusinessTime().manualDate === date && runtime().getBusinessTime().manualTime === time; }, '手动业务时间保存失败');
  }
  async function resetScenario() {
    async function resetOnce() {
      show('settingsPanel'); var before = runtime().getRevision(); var button = click('#resetDataBtn');
      await waitFor(function () { return !button.disabled; }, '恢复默认按钮未恢复');
      if (text('#storageMessage').indexOf('其他浏览器更新') !== -1) { await runtime().reload(); return false; }
      await waitFor(function () { return cleanState(runtime().getState()) && runtime().getLeaveBatch().length === 0 && runtime().getPlans().length === 0; }, '恢复默认后仍有业务状态');
      assert(runtime().getRevision() > before, '恢复默认没有推进数据版本'); return true;
    }
    if (!await resetOnce()) { assert(await resetOnce(), '刷新后的恢复默认仍发生版本冲突'); }
    await runtime().reload(); assert(cleanState(runtime().getState()), '主客户端重载后默认状态不一致');
    await ensureSecondClient(); await secondWin.CourseScheduler.runtime.reload(); assert(secondWin.CourseScheduler.runtime.getRevision() === runtime().getRevision(), '恢复默认后两个客户端数据版本不一致');
    await setBusinessTime('2026-01-01', '08:00'); await secondWin.CourseScheduler.runtime.reload(); assert(secondWin.CourseScheduler.runtime.getRevision() === runtime().getRevision(), '业务时间保存后两个客户端数据版本不一致');
  }
  function fillLeave(input) {
    show('leavePanel'); value('#datedLeaveTeacherSelect', input.teacher); value('#leaveStartDate', input.startDate); value('#leaveStartPeriod', input.startPeriod); value('#leaveEndDate', input.endDate); value('#leaveEndPeriod', input.endPeriod);
    value('#leaveType', input.leaveType || 'personal'); value('#leaveReason', input.reasonCode || 'sick'); value('#leaveNotes', input.notes || 'integration');
  }
  async function addLeave(input) { fillLeave(input); var button = click('#addLeaveToBatchBtn'); await waitFor(function () { return !button.disabled; }, '加入请假未完成'); assert(text('#formMessage').indexOf('已加入') !== -1, '请假未成功加入当前批次'); }
  function complete(plan) { return plan && (!plan.unresolvedOccurrenceIds || plan.unresolvedOccurrenceIds.length === 0); }
  async function solveAndSelect() {
    var button = click('#solveLeaveBatchBtn'); assert(button.disabled, '点击后未立即禁用求解按钮'); assert(text('#formMessage').indexOf('请勿重复点击') !== -1, '未显示防重复点击提示');
    await waitFor(function () { return !button.disabled; }, '方案求解未完成', 30000); var plans = runtime().getPlans(); var plan = plans.find(complete); assert(plan, '未生成可确认的完整方案');
    var select = doc.querySelector('.plan-card[data-plan-id="' + plan.id + '"] .plan-select'); assert(select, '完整方案未渲染选择按钮'); select.click(); assert(!doc.querySelector('#saveDraftBtn').disabled, '完整方案未被选择'); return plan;
  }
  async function saveAndConfirm() {
    var before = runtime().getState().versions.length; var save = click('#saveDraftBtn'); await waitFor(function () { return !save.disabled && runtime().getState().drafts.length === 1; }, '草稿保存失败');
    show('versionPanel'); var confirm = click('[data-confirm-draft]'); await waitFor(function () { return !confirm.disabled && runtime().getState().drafts.length === 0; }, '草稿确定失败');
    assert(runtime().getState().versions.length === before + 1, '确定没有新增唯一版本'); assert(runtime().getPlans().length === 0, '确定后仍保留旧候选方案'); assert(runtime().getLeaveBatch().length === 0, '确定后仍保留旧请假批次');
    return runtime().getState().versions[runtime().getState().versions.length - 1];
  }
  function allOccurrences() {
    var effective = win.CourseScheduler.effectiveSchedule; var dates = win.CourseScheduler.dateUtils; var term = win.CourseScheduler.model.data.term; var output = []; var day = term.startDate;
    while (dates.compareDates(day, term.endDate) <= 0) { if (effective.isInstructionalDate(day)) { output = output.concat(effective.getEffectiveOccurrencesOn(day, [])); } day = dates.addDays(day, 1); }
    return output.sort(function (left, right) { return left.date.localeCompare(right.date) || left.period.localeCompare(right.period) || left.occurrenceId.localeCompare(right.occurrenceId); });
  }
  function leaveInput(occurrence, end) { return { teacher: occurrence.teacher, startDate: occurrence.date, startPeriod: occurrence.period, endDate: (end || occurrence).date, endPeriod: (end || occurrence).period, leaveType: 'personal', reasonCode: 'sick', notes: 'integration' }; }
  function createLeave(input) { return win.CourseScheduler.exchangeSolver.createLeaveRequest(input, []); }
  function fixtureFailure(label, diagnostics) { fixtureDetails = { label: label, diagnostics: diagnostics }; throw new Error(label + '；solver diagnostics：' + JSON.stringify(diagnostics)); }
  function findSingleFixture() {
    var solver = win.CourseScheduler.exchangeSolver; var business = runtime().getBusinessTime(); var tried = [];
    for (var index = 0, occurrences = allOccurrences(); index < occurrences.length && index < 240; index += 1) {
      var occurrence = occurrences[index]; var input = leaveInput(occurrence); var result = createLeave(input); if (!result.valid) { continue; }
      var plans = solver.solveSingle(result.leaveRequest, result.affected[0], [], [result.leaveRequest], { businessTime: business }); tried.push({ occurrenceId: occurrence.occurrenceId, plans: plans.length });
      if (plans.some(complete)) { fixtureDetails = { type: 'single', input: input, occurrence: occurrence, candidates: plans.length }; return { input: input, occurrence: occurrence, leave: result.leaveRequest, plans: plans }; }
    }
    fixtureFailure('没有可确认的单节合成请假夹具', { tried: tried });
  }
  function findMultiFixture() {
    var solver = win.CourseScheduler.exchangeSolver; var business = runtime().getBusinessTime(); var occurrences = allOccurrences(); var byTeacher = {};
    occurrences.forEach(function (occurrence) { (byTeacher[occurrence.teacher] = byTeacher[occurrence.teacher] || []).push(occurrence); }); var diagnostics = [];
    var teachers = Object.keys(byTeacher).sort();
    for (var teacherIndex = 0; teacherIndex < teachers.length; teacherIndex += 1) {
      var values = byTeacher[teachers[teacherIndex]];
      for (var index = 0; index < values.length - 1 && diagnostics.length < 120; index += 1) {
        var input = leaveInput(values[index], values[index + 1]); var result = createLeave(input); if (!result.valid || result.affected.length < 2 || result.affected.length > 5) { continue; }
        var plans = solver.solveBatch(result.leaveRequest, result.affected, [], [result.leaveRequest], { searchLimit: 600, businessTime: business }); var full = plans.filter(complete).length;
        diagnostics.push({ input: input, affected: result.affected.map(function (item) { return item.occurrenceId; }), plans: plans.length, complete: full, searchReachedLimit: Boolean(plans.searchReachedLimit), solver: plans.diagnostics || null });
        if (full) { fixtureDetails = { type: 'multi', input: input, affected: result.affected.map(function (item) { return item.occurrenceId; }), candidates: plans.length, complete: full, diagnostics: plans.diagnostics || null }; return { input: input, result: result, plans: plans }; }
      }
    }
    fixtureFailure('没有至少两节且可完整求解的合成请假夹具', diagnostics);
  }
  function findConcurrentFixture() {
    var solver = win.CourseScheduler.exchangeSolver; var business = runtime().getBusinessTime(); var singles = []; var occurrences = allOccurrences();
    for (var index = 0; index < occurrences.length && singles.length < 12; index += 1) {
      var input = leaveInput(occurrences[index]); var result = createLeave(input); if (!result.valid) { continue; }
      var plans = solver.solveSingle(result.leaveRequest, result.affected[0], [], [result.leaveRequest], { businessTime: business }); if (plans.some(complete)) { singles.push({ input: input, result: result }); }
    }
    var diagnostics = [];
    for (var left = 0; left < singles.length; left += 1) { for (var right = left + 1; right < singles.length; right += 1) {
      if (singles[left].input.teacher === singles[right].input.teacher) { continue; }
      var plans = solver.solveConcurrent([{ leaveRequest: singles[left].result.leaveRequest, affected: singles[left].result.affected }, { leaveRequest: singles[right].result.leaveRequest, affected: singles[right].result.affected }], [], { searchLimit: 900, businessTime: business }); var full = plans.filter(complete).length;
      diagnostics.push({ inputs: [singles[left].input, singles[right].input], plans: plans.length, complete: full, searchReachedLimit: Boolean(plans.searchReachedLimit), solver: plans.diagnostics || null });
      if (full) { fixtureDetails = { type: 'concurrent', inputs: [singles[left].input, singles[right].input], candidates: plans.length, complete: full, diagnostics: plans.diagnostics || null }; return { inputs: [singles[left].input, singles[right].input], plans: plans }; }
    } }
    fixtureFailure('没有可完整求解的两位教师合成请假夹具', diagnostics);
  }
  async function renderScheduleIn(targetWin, targetDoc, mode, target, date) {
    showIn(targetDoc, 'schedulePanel'); if (mode === 'grade') { valueIn(targetWin, targetDoc, '#scheduleGradeSelect', target); clickIn(targetDoc, '#queryGrade'); } else { valueIn(targetWin, targetDoc, '#scheduleTeacherSelect', target); clickIn(targetDoc, '#queryTeacher'); }
    if (date) { valueIn(targetWin, targetDoc, '#weekInput', targetWin.CourseScheduler.dateUtils.mondayOf(date)); }
    var button = clickIn(targetDoc, '#refreshWeekBtn'); await waitFor(function () { return !button.disabled; }, '实际课表刷新未完成'); return text('#weeklyScheduleResult', targetDoc);
  }
  async function renderDayScheduleIn(targetWin, targetDoc, date) { showIn(targetDoc, 'schedulePanel'); clickIn(targetDoc, '#queryDay'); valueIn(targetWin, targetDoc, '#dayInput', date); await waitFor(function () { return text('#weeklyScheduleResult h3', targetDoc).indexOf(date + ' · 全校日课表') !== -1; }, '全校日课表刷新未完成'); return text('#weeklyScheduleResult', targetDoc); }
  function assertUnresolvedProjection(targetDoc, message) { var cells = targetDoc.querySelectorAll('#weeklyScheduleResult .leave-unresolved-cell'); assert(cells.length === 1 && cells[0].textContent.indexOf('请假未解决') !== -1 && !cells[0].classList.contains('status-normal'), message + '未正确显示请假未解决'); }
  async function confirmSingleFixture() { var fixture = findSingleFixture(); await addLeave(fixture.input); await solveAndSelect(); await saveAndConfirm(); return fixture; }

  window.addEventListener('DOMContentLoaded', function () {
    document.getElementById('downloadReport').addEventListener('click', downloadReport); frame = document.getElementById('appFrame');
    frame.addEventListener('load', async function () {
      win = frame.contentWindow; doc = frame.contentDocument; win.confirm = function () { return true; };
      if (!frame.getAttribute('data-clean')) { frame.setAttribute('data-clean', 'true'); try { win.localStorage.clear(); win.sessionStorage.clear(); win.location.reload(); } catch (error) { document.getElementById('running').textContent = '初始化失败'; } return; }
      if (frame.getAttribute('data-running')) { return; } frame.setAttribute('data-running', 'true');
      try {
        await waitFor(function () { return win.CourseScheduler && win.CourseScheduler.runtime; }, '主客户端初始化失败'); document.getElementById('results').innerHTML = '';
        await test('新浏览器会话需要确认身份和业务时间，刷新后不重复', async function () {
          var loaded = new Promise(function (resolve) { frame.addEventListener('load', resolve, { once: true }); }); win.sessionStorage.removeItem('classswap_public_demo_v1:session_confirmed'); win.location.reload(); await loaded; win = frame.contentWindow; doc = frame.contentDocument; await waitFor(function () { return win.CourseScheduler && win.CourseScheduler.runtime; }, '新会话初始化失败');
          var dialog = doc.querySelector('#sessionOnboardingDialog'); assert(dialog && !dialog.hidden, '新会话未显示启动确认'); click('#confirmSessionOnboardingBtn'); await waitFor(function () { return dialog.hidden; }, '启动确认未完成');
          loaded = new Promise(function (resolve) { frame.addEventListener('load', resolve, { once: true }); }); win.location.reload(); await loaded; win = frame.contentWindow; doc = frame.contentDocument; await waitFor(function () { return win.CourseScheduler && win.CourseScheduler.runtime; }, '刷新后初始化失败'); assert(doc.querySelector('#sessionOnboardingDialog').hidden, '普通刷新重复显示启动确认');
        });
        await test('两类学期模板通过真实 HTTP 下载并由页面触发 ZIP 下载', async function () {
          show('settingsPanel'); var blank = await win.fetch('/api/templates/blank', { cache: 'no-store' }); assert(blank.ok && blank.headers.get('Content-Type').indexOf('application/zip') !== -1 && blank.headers.get('Content-Disposition').indexOf('classswap-blank-semester-template-v1.zip') !== -1, '空白模板 HTTP 元数据错误'); var blankBytes = new Uint8Array(await blank.arrayBuffer()); assert(blankBytes[0] === 0x50 && blankBytes[1] === 0x4b, '空白模板不是 ZIP');
          var current = await win.fetch('/api/templates/current-semester', { cache: 'no-store' }); assert(current.ok && current.headers.get('Content-Type').indexOf('application/zip') !== -1 && current.headers.get('Content-Disposition').indexOf('classswap-current-semester-template-demo-2026-H1.zip') !== -1, '当前学期模板 HTTP 元数据错误'); var currentBytes = new Uint8Array(await current.arrayBuffer()); assert(currentBytes[0] === 0x50 && currentBytes[1] === 0x4b, '当前学期模板不是 ZIP');
          var blankButton = click('#downloadBlankSemesterTemplateBtn'); await waitFor(function () { return !blankButton.disabled; }, '空白模板下载按钮未恢复'); assert(text('#semesterImportMessage') === '空白标准模板已下载。', '页面未显示空白模板成功反馈'); var currentButton = click('#downloadCurrentSemesterTemplateBtn'); await waitFor(function () { return !currentButton.disabled; }, '当前模板下载按钮未恢复'); assert(text('#semesterImportMessage').indexOf('不是正式导入验收路径') !== -1 && text('#semesterImportMessage').indexOf('标准模板 ZIP') !== -1, '当前模板提示未明确其运营数据边界');
        });
        await test('加入单个请假且 HTTP 权威状态不读写 localStorage', async function () { await resetScenario(); var fixture = findSingleFixture(); var original = runtime().getState().teachers[0].name; var conflicting = runtime().getState(); conflicting.teachers[0].name = '仅存在于localStorage'; win.localStorage.setItem(win.CourseScheduler.storage.key, win.CourseScheduler.storage.exportJson(conflicting)); await runtime().reload(); assert(runtime().getState().teachers[0].name === original, 'HTTP状态被localStorage覆盖'); await addLeave(fixture.input); assert(runtime().getLeaveBatch().length === 1, '批次中不是1条请假'); });
        await test('业务时间和教师维护跨客户端共享且按钮恢复', async function () { await resetScenario(); await setBusinessTime('2026-06-01', '09:00'); await secondWin.CourseScheduler.runtime.reload(); assert(secondWin.CourseScheduler.runtime.getBusinessTime().manualTime === '09:00', '第二客户端未读取共享业务时间'); var teacher = runtime().getState().teachers[0]; show('teacherPanel'); value('#maintenanceTeacherSelect', teacher.id); value('#maintenanceTeacherName', teacher.name + '（共享测试）'); var button = click('#renameTeacherBtn'); assert(button.disabled, '教师保存按钮未立即禁用'); await waitFor(function () { return !button.disabled; }, '教师保存按钮未恢复'); await secondWin.CourseScheduler.runtime.reload(); assert(secondWin.CourseScheduler.runtime.getState().teachers.some(function (item) { return item.id === teacher.id && item.name.indexOf('共享测试') !== -1; }), '第二客户端未读取共享教师修改'); });
        await test('生成方案和请假批次刷新后仍由第二客户端读取', async function () { await resetScenario(); var fixture = findSingleFixture(); await addLeave(fixture.input); await solveAndSelect(); await secondWin.CourseScheduler.runtime.reload(); assert(secondWin.CourseScheduler.runtime.getLeaveBatch().length === 1 && secondWin.CourseScheduler.runtime.getPlans().some(complete), '第二客户端未读取共享请假批次或完整方案'); });
        await test('草稿、确定版本和实际状态跨客户端可见', async function () { await resetScenario(); await confirmSingleFixture(); await secondWin.CourseScheduler.runtime.reload(); assert(secondWin.CourseScheduler.runtime.getState().drafts.length === 0 && secondWin.CourseScheduler.runtime.getState().confirmedPlans.length === 1 && secondWin.CourseScheduler.runtime.getPlans().length === 0 && secondWin.CourseScheduler.runtime.getLeaveBatch().length === 0, '第二客户端未读取确定后清理状态'); });
        await test('教师和年级实际课表跨客户端显示最终教师与学科', async function () { await resetScenario(); var fixture = await confirmSingleFixture(); await secondWin.CourseScheduler.runtime.reload(); var moves = activeMoves(); var projection = win.CourseScheduler.effectiveSchedule.getTeacherSlotProjection(fixture.occurrence.teacher, fixture.occurrence.date, fixture.occurrence.period, moves); assert(projection.status === 'original_slot_reassigned' && projection.actual, '已确定方案没有形成教师原课最终投影'); var teacherText = await renderScheduleIn(win, doc, 'teacher', fixture.occurrence.teacher, fixture.occurrence.date); var secondText = await renderScheduleIn(secondWin, secondDoc, 'teacher', fixture.occurrence.teacher, fixture.occurrence.date); assert(teacherText.indexOf('原课被调整') !== -1 && teacherText.indexOf('请假未解决') === -1 && teacherText === secondText, '教师实际课表未显示一致的最终投影'); var gradeText = await renderScheduleIn(win, doc, 'grade', fixture.occurrence.grade, fixture.occurrence.date); assert(gradeText.indexOf('调整课程') !== -1 && gradeText.indexOf('请假未解决') === -1, '年级实际课表未显示最终投影'); });
        await test('第二次请假读取最新实际课表', async function () { await resetScenario(); var fixture = await confirmSingleFixture(); fillLeave(fixture.input); var button = click('#addLeaveToBatchBtn'); await waitFor(function () { return !button.disabled; }, '第二次请假提交未结束'); assert(text('#formMessage').indexOf('没有实际课程') !== -1 && runtime().getLeaveBatch().length === 0, '第二次请假仍按基础课表识别已调整原课'); });
        await test('撤销创建新版本并在另一客户端恢复实际课表', async function () { await resetScenario(); var fixture = await confirmSingleFixture(); show('versionPanel'); var before = runtime().getState().versions.length; var button = click('[data-revert-version]'); await waitFor(function () { return !button.disabled && runtime().getState().versions.length === before + 1; }, '未生成撤销版本'); await secondWin.CourseScheduler.runtime.reload(); assert(activeMoves(secondWin).length === 0, '撤销后仍保留有效调课'); var teacherText = await renderScheduleIn(secondWin, secondDoc, 'teacher', fixture.occurrence.teacher, fixture.occurrence.date); assert(teacherText.indexOf('原课被调整') === -1 && teacherText.indexOf('调入 / 补课') === -1, '撤销后仍残留已撤销课程状态'); assertUnresolvedProjection(secondDoc, '撤销后教师课表'); var gradeText = await renderScheduleIn(secondWin, secondDoc, 'grade', fixture.occurrence.grade, fixture.occurrence.date); assert(gradeText.indexOf('请假未解决') !== -1, '撤销后年级课表未显示请假未解决'); assertUnresolvedProjection(secondDoc, '撤销后年级课表'); var dayText = await renderDayScheduleIn(secondWin, secondDoc, fixture.occurrence.date); assert(dayText.indexOf('请假未解决') !== -1, '撤销后全校日课表未显示请假未解决'); assertUnresolvedProjection(secondDoc, '撤销后全校日课表'); });
        await test('单人多节方案可选择保存并确定', async function () { await resetScenario(); var fixture = findMultiFixture(); await addLeave(fixture.input); var plan = await solveAndSelect(); assert(complete(plan), '多节场景选择了部分方案'); var version = await saveAndConfirm(); assert(version.moves.some(function (move) { return move.occurrenceId === fixture.result.affected[0].occurrenceId; }), '多节方案未保存具体受影响课程移动'); });
        await test('两位教师加入同一批次', async function () { await resetScenario(); var fixture = findConcurrentFixture(); await addLeave(fixture.inputs[0]); await addLeave(fixture.inputs[1]); assert(runtime().getLeaveBatch().length === 2, '多人批次不是2条'); });
        await test('生成多人方案并验证普通失败、409回滚和按钮恢复', async function () { await resetScenario(); var fixture = findConcurrentFixture(); await addLeave(fixture.inputs[0]); await addLeave(fixture.inputs[1]); await solveAndSelect(); await saveAndConfirm(); assert(runtime().getState().confirmedPlans.length === 1, '多人方案未确定'); var originalSave = win.CourseScheduler.apiClient.saveState; var teacher = runtime().getState().teachers[0]; try { win.CourseScheduler.apiClient.saveState = async function () { var error = new Error('模拟普通保存失败'); error.code = 'request_failed'; throw error; }; show('teacherPanel'); value('#maintenanceTeacherSelect', teacher.id); value('#maintenanceTeacherName', '不应保留的失败名称'); var failedButton = click('#renameTeacherBtn'); await waitFor(function () { return !failedButton.disabled; }, '普通失败后按钮未恢复'); assert(text('#storageMessage') === '模拟普通保存失败' && runtime().getState().teachers[0].name === teacher.name, '普通失败未显示错误或回滚'); } finally { win.CourseScheduler.apiClient.saveState = originalSave; }
          await secondWin.CourseScheduler.runtime.reload(); showIn(secondDoc, 'settingsPanel'); clickIn(secondDoc, '#businessTimeManual'); valueIn(secondWin, secondDoc, '#businessTimeDate', '2026-06-02'); valueIn(secondWin, secondDoc, '#businessTimeClock', '10:15'); var secondSave = clickIn(secondDoc, '#saveBusinessTimeBtn'); await waitFor(function () { return !secondSave.disabled; }, '第二客户端领先写入失败'); show('teacherPanel'); value('#maintenanceTeacherSelect', teacher.id); value('#maintenanceTeacherName', '不应保留的陈旧名称'); var stale = click('#renameTeacherBtn'); await waitFor(function () { return !stale.disabled; }, '409后按钮未恢复'); assert(text('#storageMessage') === '数据已被其他浏览器更新，请刷新后重试' && runtime().getState().teachers[0].name === teacher.name, '409未显示固定提示或回滚'); });
        await test('JSON导出、恢复默认、重新导入', async function () { await resetScenario(); var fixture = await confirmSingleFixture(); var before = snapshot(); var backup = win.CourseScheduler.storage.exportJson(runtime().getState()); show('settingsPanel'); var exportButton = click('#exportDataBtn'); await waitFor(function () { return !exportButton.disabled; }, '导出未完成'); var resetButton = click('#resetDataBtn'); await waitFor(function () { return !resetButton.disabled && cleanState(runtime().getState()); }, '恢复默认未完成'); var input = doc.querySelector('#importDataInput'); var transfer = new win.DataTransfer(); transfer.items.add(new win.File([backup], 'backup.json', { type: 'application/json' })); input.files = transfer.files; input.dispatchEvent(new win.Event('change', { bubbles: true })); await waitFor(function () { return !input.disabled && runtime().getState().versions.some(function (version) { return version.id === before.versions[0].id; }); }, 'JSON重新导入未恢复原版本'); assert(activeMoves().map(function (move) { return move.occurrenceId; }).indexOf(fixture.occurrence.occurrenceId) !== -1, 'JSON重新导入未恢复有效移动'); await secondWin.CourseScheduler.runtime.reload(); assert(secondWin.CourseScheduler.runtime.getRevision() === runtime().getRevision() && secondWin.CourseScheduler.runtime.getState().versions.some(function (version) { return version.id === before.versions[0].id; }), '第二客户端未读取重新导入的具体版本'); });
        await test('新学期向导清理失效作业并显式确认警告', async function () { await resetScenario(); show('settingsPanel'); var adapter = win.CourseScheduler.storageAdapter; var originalCopy = adapter.copyCurrentSemester; var originalPreview = adapter.previewSemesterImport; var originalCommit = adapter.commitSemesterImport; var originalConfirm = win.confirm; var copyCall = 0; var committedWithWarnings = null; var prompts = []; var valid = { ok: true, valid: true, import_job_id: 'import-ui-warning-test', summary: { files: 10, rows: 1, errors: 0, warnings: 2 }, issues: [{ file: 'leave_requests.csv', row: null, field: '', message: '未包含可选文件。' }, { file: 'school_calendar.csv', row: 2, field: 'notes', message: '请核对说明。' }] };
          try { adapter.copyCurrentSemester = async function () { copyCall += 1; return copyCall === 2 ? { ok: true, valid: false, summary: { files: 1, rows: 0, errors: 1, warnings: 0 }, issues: [{ file: 'semesters.csv', row: 2, field: 'semester_id', message: '学期ID无效。' }] } : valid; }; adapter.previewSemesterImport = async function () { return { ok: true, can_commit: true, semester: { semester_id: '2027-H1', semester_name: '2027年上半年', start_date: '2027-02-01', end_date: '2027-06-30' }, summary: valid.summary, issues: valid.issues, counts: {}, differences: {} }; }; adapter.commitSemesterImport = async function (jobId, confirmWarnings) { committedWithWarnings = confirmWarnings; return { ok: true, semester_id: '2027-H1', backup_id: 'backup-ui-test', data_revision: 999 }; }; value('#newSemesterId', '2027-H1'); value('#newSemesterName', '2027年上半年'); value('#newSemesterStart', '2027-02-01'); value('#newSemesterEnd', '2027-06-30'); click('#copyCurrentSemesterBtn'); await waitFor(function () { return !doc.querySelector('#previewSemesterImportBtn').disabled; }, '有效校验未开放预览'); click('#copyCurrentSemesterBtn'); await waitFor(function () { return !doc.querySelector('#copyCurrentSemesterBtn').disabled; }, '失败校验未结束'); assert(doc.querySelector('#previewSemesterImportBtn').disabled && doc.querySelector('#commitSemesterImportBtn').disabled, '失败校验后仍可使用旧作业'); click('#copyCurrentSemesterBtn'); await waitFor(function () { return !doc.querySelector('#previewSemesterImportBtn').disabled; }, '重新校验未开放预览'); click('#previewSemesterImportBtn'); await waitFor(function () { return !doc.querySelector('#commitSemesterImportBtn').disabled; }, '预览未开放提交'); win.confirm = function (message) { prompts.push(message); return true; }; click('#commitSemesterImportBtn'); await waitFor(function () { return !doc.querySelector('#commitSemesterImportBtn').disabled && !doc.querySelector('#activateSemesterBtn').disabled; }, '警告确认后的导入未结束'); assert(prompts.length === 2 && prompts[0].indexOf('2 条警告') !== -1 && prompts[1].indexOf('自动备份') !== -1 && committedWithWarnings === true, '新学期警告确认行为错误'); } finally { adapter.copyCurrentSemester = originalCopy; adapter.previewSemesterImport = originalPreview; adapter.commitSemesterImport = originalCommit; win.confirm = originalConfirm; }
        });
        document.getElementById('running').textContent = failed ? '测试完成，有失败' : '全部完成'; document.getElementById('running').className = failed ? 'fail' : 'pass'; document.body.dataset.complete = 'true'; document.body.dataset.failures = String(failed);
      } catch (error) { failed += 1; records.push({ name: 'runner 启动', status: 'fail', error: { message: error.message || String(error), stack: error.stack || '' }, post: snapshot() }); renderRecord(records[records.length - 1]); updateSummary(); document.getElementById('running').textContent = '初始化失败'; document.body.dataset.complete = 'true'; }
    }, { once: false });
  });
}());
