(function () {
  'use strict';

  var passed = 0; var failed = 0; var frame; var win; var doc; var secondFrame; var secondWin; var secondDoc;
  function sleep(ms) { return new Promise(function (resolve) { window.setTimeout(resolve, ms); }); }
  async function waitFor(predicate, message, timeout) {
    var started = Date.now();
    while (Date.now() - started < (timeout || 12000)) { if (predicate()) { return; } await sleep(40); }
    throw new Error(message || '等待页面状态超时');
  }
  function updateSummary() { document.getElementById('passed').textContent = '通过：' + passed; document.getElementById('failed').textContent = '失败：' + failed; }
  async function test(name, callback) {
    var item = document.createElement('li');
    try { await callback(); passed += 1; item.className = 'pass'; item.textContent = '通过：' + name; }
    catch (error) { failed += 1; item.className = 'fail'; item.textContent = '失败：' + name + ' - ' + error.message; }
    document.getElementById('results').appendChild(item); updateSummary();
  }
  function assert(value, message) { if (!value) { throw new Error(message || '断言失败'); } }
  function click(selector) { var element = doc.querySelector(selector); assert(element, '找不到控件：' + selector); element.click(); return element; }
  function value(selector, next) { var element = doc.querySelector(selector); assert(element, '找不到输入：' + selector); element.value = next; element.dispatchEvent(new win.Event('change', { bubbles: true })); }
  function show(section) { click('[data-section="' + section + '"]'); }
  function clickIn(targetDoc, selector) { var element = targetDoc.querySelector(selector); assert(element, '第二客户端找不到控件：' + selector); element.click(); return element; }
  function valueIn(targetWin, targetDoc, selector, next) { var element = targetDoc.querySelector(selector); assert(element, '第二客户端找不到输入：' + selector); element.value = next; element.dispatchEvent(new targetWin.Event('change', { bubbles: true })); }
  function showIn(targetDoc, section) { clickIn(targetDoc, '[data-section="' + section + '"]'); }
  async function renderScheduleIn(targetWin, targetDoc, mode, target) {
    showIn(targetDoc, 'schedulePanel');
    if (mode === 'grade') {
      valueIn(targetWin, targetDoc, '#scheduleGradeSelect', target);
      clickIn(targetDoc, '#queryGrade');
    } else {
      valueIn(targetWin, targetDoc, '#scheduleTeacherSelect', target);
      clickIn(targetDoc, '#queryTeacher');
    }
    var refresh = clickIn(targetDoc, '#refreshWeekBtn');
    await waitFor(function () { return !refresh.disabled; }, '实际课表刷新未完成');
    return targetDoc.querySelector('#weeklyScheduleResult').textContent;
  }
  async function renderDayScheduleIn(targetWin, targetDoc, date) {
    showIn(targetDoc, 'schedulePanel');
    clickIn(targetDoc, '#queryDay');
    valueIn(targetWin, targetDoc, '#dayInput', date);
    await waitFor(function () {
      return targetDoc.querySelector('#weeklyScheduleResult h3') &&
        targetDoc.querySelector('#weeklyScheduleResult h3').textContent.indexOf(date + ' · 全校日课表') !== -1;
    }, '全校日课表刷新未完成');
    return targetDoc.querySelector('#weeklyScheduleResult').textContent;
  }
  function assertUnresolvedProjection(targetDoc, message) {
    var cells = targetDoc.querySelectorAll('#weeklyScheduleResult .leave-unresolved-cell');
    var cell = cells.length === 1 ? cells[0] : null;
    assert(cell, message + '未显示请假未解决');
    assert(cell.textContent.indexOf('请假未解决') !== -1, message + '缺少请假未解决文案');
    assert(!cell.classList.contains('status-normal'), message + '错误显示为正常授课');
  }
  function runtime() { return win.CourseScheduler.runtime; }
  async function ensureSecondClient() {
    if (secondWin && secondWin.CourseScheduler && secondWin.CourseScheduler.runtime) { return; }
    secondFrame = document.createElement('iframe');
    secondFrame.hidden = true;
    secondFrame.title = '第二共享客户端';
    document.body.appendChild(secondFrame);
    var loaded = new Promise(function (resolve) { secondFrame.addEventListener('load', resolve, { once: true }); });
    secondFrame.src = '../index.html?integration-client=second';
    await loaded;
    secondWin = secondFrame.contentWindow;
    secondDoc = secondFrame.contentDocument;
    secondWin.confirm = function () { return true; };
    await waitFor(function () { return secondWin.CourseScheduler && secondWin.CourseScheduler.runtime; }, '第二客户端初始化失败');
  }
  async function clearBatch() {
    if (!runtime().getLeaveBatch().length) { return; }
    click('#clearLeaveBatchBtn');
    await waitFor(function () { return !doc.querySelector('#clearLeaveBatchBtn').disabled && runtime().getLeaveBatch().length === 0; }, '清空批次未完成');
  }
  function fillLeave(teacher, startDate, startPeriod, endDate, endPeriod) {
    value('#datedLeaveTeacherSelect', teacher); value('#leaveStartDate', startDate); value('#leaveStartPeriod', startPeriod); value('#leaveEndDate', endDate); value('#leaveEndPeriod', endPeriod);
  }
  async function addLeave(teacher, startDate, startPeriod, endDate, endPeriod) {
    show('leavePanel'); fillLeave(teacher, startDate, startPeriod, endDate, endPeriod); click('#addLeaveToBatchBtn');
    await waitFor(function () { return !doc.querySelector('#addLeaveToBatchBtn').disabled; }, '加入请假未完成');
  }
  async function solveAndSelect() {
    click('#solveLeaveBatchBtn');
    assert(doc.querySelector('#solveLeaveBatchBtn').disabled, '点击后未立即禁用求解按钮');
    assert(doc.querySelector('#solveLeaveBatchBtn').textContent.indexOf('正在生成，请稍候') !== -1, '未显示求解等待文案');
    assert(doc.querySelector('#formMessage').textContent.indexOf('请勿重复点击') !== -1, '未显示防重复点击提示');
    await waitFor(function () { return !doc.querySelector('#solveLeaveBatchBtn').disabled; }, '方案求解未完成', 20000);
    var cards = doc.querySelectorAll('.plan-card'); assert(cards.length > 0, '没有生成完整方案');
    assert(doc.querySelector('#formMessage').textContent.indexOf('实际耗时') !== -1, '未显示实际耗时');
    var text = cards[0].textContent; assert(text.indexOf('调整前') !== -1 && text.indexOf('调整后') !== -1 && text.indexOf('仍教授自己的') !== -1, '方案缺少move明细');
    cards[0].querySelector('.plan-select').click(); assert(!doc.querySelector('#saveDraftBtn').disabled, '方案未被选择');
  }
  async function saveAndConfirm() {
    click('#saveDraftBtn'); await waitFor(function () { return !doc.querySelector('#saveDraftBtn').disabled && runtime().getState().drafts.length === 1; }, '草稿保存失败');
    show('versionPanel'); click('[data-confirm-draft]'); await waitFor(function () { return runtime().getState().drafts.length === 0; }, '草稿确定失败');
    assert(runtime().getPlans().length === 0, '确定后仍保留旧候选方案');
    assert(runtime().getLeaveBatch().length === 0, '确定后仍保留旧请假批次');
  }
  async function setBusinessTime(date, time) {
    show('settingsPanel'); click('#businessTimeManual'); value('#businessTimeDate', date); value('#businessTimeClock', time); click('#saveBusinessTimeBtn');
    await waitFor(function () { return !doc.querySelector('#saveBusinessTimeBtn').disabled && runtime().getBusinessTime().mode === 'manual'; }, '手动业务时间保存失败');
  }
  async function setSystemBusinessTime() {
    show('settingsPanel'); click('#businessTimeSystem'); click('#saveBusinessTimeBtn'); await waitFor(function () { return !doc.querySelector('#saveBusinessTimeBtn').disabled && runtime().getBusinessTime().mode === 'system'; }, '本机业务时间保存失败');
  }
  async function reset() {
    show('settingsPanel'); click('#resetDataBtn'); await waitFor(function () { return !doc.querySelector('#resetDataBtn').disabled && runtime().getState().versions.length === 0; }, '恢复默认失败'); await setBusinessTime('2026-01-01', '08:00');
  }

  window.addEventListener('DOMContentLoaded', function () {
    frame = document.getElementById('appFrame');
    frame.addEventListener('load', async function () {
      win = frame.contentWindow; doc = frame.contentDocument; win.confirm = function () { return true; };
      if (!frame.getAttribute('data-clean')) {
        frame.setAttribute('data-clean', 'true');
        try { win.localStorage.clear(); win.sessionStorage.clear(); win.location.reload(); } catch (error) { document.getElementById('running').textContent = '初始化失败'; }
        return;
      }
      if (frame.getAttribute('data-running')) { return; }
      frame.setAttribute('data-running', 'true');
      await waitFor(function () { return win.CourseScheduler && win.CourseScheduler.runtime; }, '主客户端初始化失败');
      document.getElementById('results').innerHTML = '';

      await test('新浏览器会话需要确认身份和业务时间，刷新后不重复', async function () {
        var reloaded = new Promise(function (resolve) { frame.addEventListener('load', resolve, { once: true }); });
        win.sessionStorage.removeItem('classswap_public_demo_v1:session_confirmed');
        win.location.reload();
        await reloaded;
        win = frame.contentWindow;
        doc = frame.contentDocument;
        await waitFor(function () { return win.CourseScheduler && win.CourseScheduler.runtime; }, '新会话初始化失败');
        var dialog = doc.querySelector('#sessionOnboardingDialog');
        assert(dialog && !dialog.hidden, '新会话未显示启动确认');
        assert(doc.querySelector('#onboardingDeviceName').value === '本机浏览器', '首次设备名称未预填');
        assert(doc.querySelector('#onboardingOperatorName').value === '教务主任', '首次操作者未预填');
        click('#confirmSessionOnboardingBtn');
        await waitFor(function () { return dialog.hidden; }, '启动确认未完成');
        assert(doc.querySelector('#sessionOnboardingMessage').textContent === '', '启动确认不应留下保存错误');
        reloaded = new Promise(function (resolve) { frame.addEventListener('load', resolve, { once: true }); });
        win.location.reload();
        await reloaded;
        win = frame.contentWindow;
        doc = frame.contentDocument;
        await waitFor(function () { return win.CourseScheduler && win.CourseScheduler.runtime; }, '刷新后初始化失败');
        assert(doc.querySelector('#sessionOnboardingDialog').hidden, '普通刷新重复显示启动确认');
      });

      await test('两类学期模板通过真实 HTTP 下载并由页面触发 ZIP 下载', async function () {
        show('settingsPanel');
        var blankResponse = await win.fetch('/api/templates/blank', { cache: 'no-store' });
        assert(blankResponse.ok, '空白模板下载返回非成功状态');
        assert(blankResponse.headers.get('Content-Type').indexOf('application/zip') !== -1, '空白模板下载不是 ZIP 响应');
        assert(blankResponse.headers.get('Content-Disposition').indexOf('classswap-blank-semester-template-v1.zip') !== -1, '空白模板下载文件名不正确');
        var blankBytes = new Uint8Array(await blankResponse.arrayBuffer());
        assert(blankBytes.length > 4 && blankBytes[0] === 0x50 && blankBytes[1] === 0x4b, '空白模板下载内容不是 ZIP');
        var currentResponse = await win.fetch('/api/templates/current-semester', { cache: 'no-store' });
        assert(currentResponse.ok, '当前学期模板下载返回非成功状态');
        assert(currentResponse.headers.get('Content-Disposition').indexOf('classswap-current-semester-template-demo-2026-H1.zip') !== -1, '当前学期模板下载文件名不正确');
        var currentBytes = new Uint8Array(await currentResponse.arrayBuffer());
        assert(currentBytes.length > 4 && currentBytes[0] === 0x50 && currentBytes[1] === 0x4b, '当前学期模板下载内容不是 ZIP');
        var blankDownload = click('#downloadBlankSemesterTemplateBtn');
        await waitFor(function () { return !blankDownload.disabled; }, '空白模板下载按钮未恢复');
        assert(doc.querySelector('#semesterImportMessage').textContent === '空白标准模板已下载。', '页面未显示空白模板成功反馈');
        var currentDownload = click('#downloadCurrentSemesterTemplateBtn');
        await waitFor(function () { return !currentDownload.disabled; }, '当前学期模板下载按钮未恢复');
        assert(doc.querySelector('#semesterImportMessage').textContent.indexOf('不包含请假、草稿、调课版本和操作日志') !== -1, '页面未说明当前模板排除的运营数据');
      });

      await test('加入单个请假且HTTP权威状态不读写localStorage', async function () {
        await reset();
        var authoritativeName = runtime().getState().teachers[0].name;
        var conflicting = runtime().getState();
        conflicting.teachers[0].name = '仅存在于localStorage';
        conflicting.businessTime = { mode: 'manual', manualDate: '2026-05-01', manualTime: '07:00' };
        var raw = win.CourseScheduler.storage.exportJson(conflicting);
        win.localStorage.setItem(win.CourseScheduler.storage.key, raw);
        await runtime().reload();
        assert(runtime().getState().teachers[0].name === authoritativeName, 'HTTP状态被localStorage覆盖');
        assert(runtime().getState().businessTime.manualDate !== '2026-05-01', 'HTTP设置被localStorage覆盖');
        await setBusinessTime('2026-01-01', '08:00');
        assert(win.localStorage.getItem(win.CourseScheduler.storage.key) === raw, 'HTTP权威写回了localStorage');
        await addLeave('teacher-01', '2026-01-05', '第三节', '2026-01-05', '第三节');
        assert(runtime().getLeaveBatch().length === 1, '批次中不是1条请假');
      });
      await test('业务时间和教师维护跨客户端共享且按钮恢复', async function () {
        await setBusinessTime('2026-06-01', '09:00');
        assert(doc.querySelector('#businessTimeDisplay').textContent.indexOf('当前使用手动业务时间') !== -1, '顶部未显示手动业务时间警告');
        var saved = runtime().getState().businessTime;
        assert(saved.manualDate === '2026-06-01' && saved.manualTime === '09:00', '手动业务时间未持久化');
        await ensureSecondClient();
        await secondWin.CourseScheduler.runtime.reload();
        assert(secondWin.CourseScheduler.runtime.getBusinessTime().manualTime === '09:00', '第二客户端未读取共享业务时间');
        show('teacherPanel');
        value('#maintenanceTeacherSelect', 'teacher-01');
        value('#maintenanceTeacherName', 'teacher-01（共享测试）');
        var renameButton = click('#renameTeacherBtn');
        assert(renameButton.disabled, '教师保存按钮未立即禁用');
        await waitFor(function () { return !renameButton.disabled; }, '教师保存按钮未恢复');
        assert(renameButton.textContent === '修改姓名', '教师保存按钮文案未恢复');
        await secondWin.CourseScheduler.runtime.reload();
        assert(secondWin.CourseScheduler.runtime.getState().teachers.some(function (teacher) { return teacher.id === 'teacher-01' && teacher.name === 'teacher-01（共享测试）'; }), '第二客户端未读取共享教师修改');
        value('#maintenanceTeacherName', 'teacher-01');
        click('#renameTeacherBtn');
        await waitFor(function () { return !doc.querySelector('#renameTeacherBtn').disabled; }, '教师姓名恢复未完成');
        await setBusinessTime('2026-01-01', '08:00');
      });
      await test('生成方案和请假批次刷新后仍由第二客户端读取', async function () {
        await solveAndSelect();
        await secondWin.CourseScheduler.runtime.reload();
        assert(secondWin.CourseScheduler.runtime.getLeaveBatch().length === 1, '第二客户端未读取共享请假批次');
        assert(secondWin.CourseScheduler.runtime.getPlans().length > 0, '第二客户端刷新后未读取持久化生成方案');
      });
      await test('草稿、确定版本和实际状态跨客户端可见', async function () {
        click('#saveDraftBtn');
        await waitFor(function () { return !doc.querySelector('#saveDraftBtn').disabled && runtime().getState().drafts.length === 1; }, '草稿保存失败');
        await secondWin.CourseScheduler.runtime.reload();
        assert(secondWin.CourseScheduler.runtime.getState().drafts.length === 1, '第二客户端刷新后看不到草稿');
        showIn(secondDoc, 'versionPanel');
        var confirmButton = clickIn(secondDoc, '[data-confirm-draft]');
        await waitFor(function () { return secondWin.CourseScheduler.runtime.getState().drafts.length === 0; }, '第二客户端确定草稿失败');
        assert(secondWin.CourseScheduler.runtime.getPlans().length === 0, '第二客户端确定后仍保留旧候选方案');
        assert(secondWin.CourseScheduler.runtime.getLeaveBatch().length === 0, '第二客户端确定后仍保留旧请假批次');
        assert(!confirmButton.disabled && confirmButton.textContent === '确定草稿', '确定按钮完成后未恢复');
        await runtime().reload();
        assert(runtime().getState().versions.length === 1 && runtime().getState().confirmedPlans.length === 1, '第一客户端刷新后看不到确定版本');
      });
      await test('教师和年级实际课表跨客户端显示最终教师与学科', async function () {
        var activeMoves = win.CourseScheduler.versioning.activeMoves(runtime().getState());
        assert(activeMoves.length > 0, '确认后没有有效调课');
        var originalProjection = win.CourseScheduler.effectiveSchedule.getTeacherSlotProjection('teacher-01', '2026-01-05', '第三节', activeMoves);
        assert(originalProjection.status === 'original_slot_reassigned' && originalProjection.actual, '已确定方案没有形成教师原课最终投影');
        var finalTeacherName = win.CourseScheduler.model.getTeacher(originalProjection.actual.teacher).name;
        var finalCourseText = '实际：' + finalTeacherName + ' · ' + originalProjection.actual.subject + '（' + originalProjection.actual.grade + '）';
        var originalCourseText = '原课：teacher-01 · ' + win.CourseScheduler.model.subjectName(originalProjection.original.subject);
        var affectedGrade = originalProjection.original.grade;

        var firstTeacherText = await renderScheduleIn(win, doc, 'teacher', 'teacher-01');
        var secondTeacherText = await renderScheduleIn(secondWin, secondDoc, 'teacher', 'teacher-01');
        assert(firstTeacherText.indexOf('原课被调整') !== -1, '教师原请假时段未显示原课被调整');
        assert(firstTeacherText.indexOf('调入 / 补课') !== -1, '教师补课时段未显示 moved_in');
        assert(firstTeacherText.indexOf(finalCourseText) !== -1, '教师原时段未显示已确定方案的最终教师和学科');
        assert(firstTeacherText.indexOf(originalCourseText) !== -1, '教师原时段缺少原教师或原学科');
        assert(firstTeacherText.indexOf('请假未解决') === -1, '有效调课仍显示请假未解决');
        assert(firstTeacherText === secondTeacherText, '两个客户端教师实际课表显示不一致');

        var firstGradeText = await renderScheduleIn(win, doc, 'grade', affectedGrade);
        var secondGradeText = await renderScheduleIn(secondWin, secondDoc, 'grade', affectedGrade);
        assert(firstGradeText.indexOf('调整课程') !== -1, '年级课表未标识已调整课程');
        assert(firstGradeText.indexOf(originalProjection.actual.subject) !== -1, '年级课表未显示最终学科');
        assert(firstGradeText.indexOf('授课教师：' + finalTeacherName) !== -1, '年级课表未显示最终授课教师');
        assert(firstGradeText === secondGradeText, '两个客户端年级实际课表显示不一致');
      });
      await test('第二次请假读取最新实际课表', async function () { show('leavePanel'); fillLeave('teacher-01', '2026-01-05', '第三节', '2026-01-05', '第三节'); click('#addLeaveToBatchBtn'); await waitFor(function () { return !doc.querySelector('#addLeaveToBatchBtn').disabled; }); assert(doc.querySelector('#formMessage').textContent.indexOf('没有实际课程') !== -1, '仍按基础课表识别原第三节'); });
      await test('撤销创建新版本并在另一客户端恢复实际课表', async function () {
        show('versionPanel');
        var revertButton = click('[data-revert-version]');
        await waitFor(function () { return runtime().getState().versions.length === 2; }, '未生成revert版本');
        assert(!revertButton.disabled && revertButton.textContent === '撤销此版本', '撤销按钮完成后未恢复');
        await secondWin.CourseScheduler.runtime.reload();
        assert(secondWin.CourseScheduler.runtime.getState().versions.length === 2 && secondWin.CourseScheduler.runtime.getState().versions[1].actionType === 'revert', '第二客户端刷新后看不到撤销版本');
        assert(secondWin.CourseScheduler.versioning.activeMoves(secondWin.CourseScheduler.runtime.getState()).length === 0, '撤销后仍保留有效调课');
        var teacherText = await renderScheduleIn(secondWin, secondDoc, 'teacher', 'teacher-01');
        var restoredProjection = secondWin.CourseScheduler.effectiveSchedule.getTeacherSlotProjection('teacher-01', '2026-01-05', '第三节', []);
        var restoredCourseText = '第三节 · ' + secondWin.CourseScheduler.model.subjectName(restoredProjection.actual.subject) + '（' + secondWin.CourseScheduler.model.gradeName(restoredProjection.actual.grade) + '）';
        assert(teacherText.indexOf(restoredCourseText) !== -1, '第二客户端撤销后教师课表未恢复');
        assert(teacherText.indexOf('原课被调整') === -1 && teacherText.indexOf('调入 / 补课') === -1, '撤销后仍残留已撤销课程状态');
        assertUnresolvedProjection(secondDoc, '撤销后教师课表');
        var gradeText = await renderScheduleIn(secondWin, secondDoc, 'grade', restoredProjection.actual.grade);
        assert(gradeText.indexOf('授课教师：teacher-01') !== -1, '第二客户端撤销后年级课表未恢复原教师');
        assertUnresolvedProjection(secondDoc, '撤销后年级课表');
        var dayText = await renderDayScheduleIn(secondWin, secondDoc, '2026-01-05');
        assert(dayText.indexOf('请假未解决') !== -1, '撤销后全校日课表未显示请假未解决');
        assertUnresolvedProjection(secondDoc, '撤销后全校日课表');
      });

      await test('单人多节方案可选择保存并确定', async function () { show('leavePanel'); await clearBatch(); await addLeave('teacher-01', '2026-01-05', '第三节', '2026-01-06', '第二节'); await solveAndSelect(); await saveAndConfirm(); assert(runtime().getState().versions.length === 3, '多节方案未生成确定版本'); });
      await test('两位教师加入同一批次', async function () { await reset(); await addLeave('teacher-01', '2026-01-05', '第三节', '2026-01-05', '第三节'); await addLeave('teacher-04', '2026-01-06', '第一节', '2026-01-06', '第一节'); assert(runtime().getLeaveBatch().length === 2, '多人批次不是2条'); });
      await test('生成多人方案并验证普通失败、409回滚和按钮恢复', async function () {
        await solveAndSelect();
        await saveAndConfirm();
        assert(runtime().getState().confirmedPlans.length === 1, '多人方案未确定');

        var originalSave = win.CourseScheduler.apiClient.saveState;
        var originalName = runtime().getState().teachers[0].name;
        win.CourseScheduler.apiClient.saveState = async function () {
          var error = new Error('模拟普通保存失败');
          error.code = 'request_failed';
          throw error;
        };
        try {
          show('teacherPanel');
          value('#maintenanceTeacherSelect', runtime().getState().teachers[0].id);
          value('#maintenanceTeacherName', '不应保留的失败名称');
          var failedButton = click('#renameTeacherBtn');
          assert(failedButton.disabled, '普通失败写入按钮未立即禁用');
          await waitFor(function () { return !failedButton.disabled; }, '普通失败后按钮未恢复');
          assert(failedButton.textContent === '修改姓名', '普通失败后按钮文案未恢复');
          assert(doc.querySelector('#storageMessage').textContent === '模拟普通保存失败', '普通失败未显示服务错误');
          assert(runtime().getState().teachers[0].name === originalName, '普通失败后本地教师变更未回滚');
        } finally {
          win.CourseScheduler.apiClient.saveState = originalSave;
        }

        await secondWin.CourseScheduler.runtime.reload();
        showIn(secondDoc, 'settingsPanel');
        clickIn(secondDoc, '#businessTimeManual');
        valueIn(secondWin, secondDoc, '#businessTimeDate', '2026-06-02');
        valueIn(secondWin, secondDoc, '#businessTimeClock', '10:15');
        var secondSave = clickIn(secondDoc, '#saveBusinessTimeBtn');
        await waitFor(function () { return !secondSave.disabled && secondWin.CourseScheduler.runtime.getBusinessTime().manualTime === '10:15'; }, '第二客户端领先写入失败');

        var originalName = runtime().getState().teachers[0].name;
        show('teacherPanel');
        value('#maintenanceTeacherSelect', runtime().getState().teachers[0].id);
        value('#maintenanceTeacherName', '不应保留的陈旧名称');
        var staleButton = click('#renameTeacherBtn');
        assert(staleButton.disabled, '陈旧写入按钮未立即禁用');
        await waitFor(function () { return !staleButton.disabled; }, '409后按钮未恢复');
        assert(staleButton.textContent === '修改姓名', '409后按钮文案未恢复');
        assert(doc.querySelector('#storageMessage').textContent === '数据已被其他浏览器更新，请刷新后重试', '409未显示固定冲突提示');
        assert(runtime().getState().teachers[0].name === originalName, '409后本地教师变更未回滚');
        await runtime().reload();
      });
      await test('JSON导出、恢复默认、重新导入', async function () {
        var backup = win.CourseScheduler.storage.exportJson(runtime().getState());
        show('settingsPanel'); click('#exportDataBtn'); await waitFor(function () { return !doc.querySelector('#exportDataBtn').disabled; }, '导出未完成');
        click('#resetDataBtn'); await waitFor(function () { return runtime().getState().versions.length === 0; }, '恢复默认未完成');
        var input = doc.querySelector('#importDataInput'); var transfer = new win.DataTransfer(); transfer.items.add(new win.File([backup], 'backup.json', { type: 'application/json' })); input.files = transfer.files; input.dispatchEvent(new win.Event('change', { bubbles: true }));
        await waitFor(function () { return runtime().getState().versions.length === 1 && !input.disabled; }, 'JSON重新导入未恢复版本或输入未恢复');
        await secondWin.CourseScheduler.runtime.reload();
        assert(secondWin.CourseScheduler.runtime.getState().versions.length === 1, '第二客户端未读取迁移后的版本');
      });
      await test('新学期向导清理失效作业并显式确认警告', async function () {
        show('settingsPanel');
        var adapter = win.CourseScheduler.storageAdapter;
        var originalCopy = adapter.copyCurrentSemester;
        var originalPreview = adapter.previewSemesterImport;
        var originalCommit = adapter.commitSemesterImport;
        var originalConfirm = win.confirm;
        var copyCall = 0;
        var committedWithWarnings = null;
        var prompts = [];
        var validResult = {
          ok: true,
          valid: true,
          import_job_id: 'import-ui-warning-test',
          summary: { files: 10, rows: 1, errors: 0, warnings: 2 },
          issues: [
            { file: 'leave_requests.csv', row: null, field: '', message: '未包含可选文件。' },
            { file: 'school_calendar.csv', row: 2, field: 'notes', message: '请核对说明。' }
          ]
        };
        try {
          adapter.copyCurrentSemester = async function () {
            copyCall += 1;
            if (copyCall === 2) {
              return {
                ok: true,
                valid: false,
                summary: { files: 1, rows: 0, errors: 1, warnings: 0 },
                issues: [{ file: 'semesters.csv', row: 2, field: 'semester_id', message: '学期ID无效。' }]
              };
            }
            return validResult;
          };
          adapter.previewSemesterImport = async function () {
            return {
              ok: true,
              can_commit: true,
              semester: { semester_id: '2027-H1', semester_name: '2027年上半年', start_date: '2027-02-01', end_date: '2027-06-30' },
              summary: validResult.summary,
              issues: validResult.issues,
              counts: {},
              differences: {}
            };
          };
          adapter.commitSemesterImport = async function (jobId, confirmWarnings) {
            committedWithWarnings = confirmWarnings;
            return { ok: true, semester_id: '2027-H1', backup_id: 'backup-ui-test', data_revision: 999 };
          };
          value('#newSemesterId', '2027-H1'); value('#newSemesterName', '2027年上半年'); value('#newSemesterStart', '2027-02-01'); value('#newSemesterEnd', '2027-06-30');
          click('#copyCurrentSemesterBtn');
          await waitFor(function () { return !doc.querySelector('#copyCurrentSemesterBtn').disabled && !doc.querySelector('#previewSemesterImportBtn').disabled; }, '有效校验未开放预览');
          click('#copyCurrentSemesterBtn');
          await waitFor(function () { return !doc.querySelector('#copyCurrentSemesterBtn').disabled; }, '失败校验未结束');
          assert(doc.querySelector('#previewSemesterImportBtn').disabled, '失败校验后仍可预览旧作业');
          assert(doc.querySelector('#commitSemesterImportBtn').disabled, '失败校验后仍可提交旧作业');
          assert(doc.querySelector('#activateSemesterBtn').disabled, '失败校验后仍可激活旧目标');

          click('#copyCurrentSemesterBtn');
          await waitFor(function () { return !doc.querySelector('#previewSemesterImportBtn').disabled; }, '重新校验未开放预览');
          click('#previewSemesterImportBtn');
          await waitFor(function () { return !doc.querySelector('#commitSemesterImportBtn').disabled; }, '预览未开放提交');
          win.confirm = function (message) { prompts.push(message); return true; };
          click('#commitSemesterImportBtn');
          await waitFor(function () { return !doc.querySelector('#commitSemesterImportBtn').disabled && !doc.querySelector('#activateSemesterBtn').disabled; }, '警告确认后的导入未结束');
          assert(prompts.length === 2 && prompts[0].indexOf('2 条警告') !== -1, '提交前未明确提示警告数量');
          assert(prompts[1].indexOf('自动备份') !== -1, '警告确认后未继续显示导入前备份确认');
          assert(committedWithWarnings === true, '用户确认警告后未向服务端发送确认状态');
        } finally {
          adapter.copyCurrentSemester = originalCopy;
          adapter.previewSemesterImport = originalPreview;
          adapter.commitSemesterImport = originalCommit;
          win.confirm = originalConfirm;
        }
      });
      document.getElementById('running').textContent = failed ? '测试完成，有失败' : '全部完成';
      document.getElementById('running').className = failed ? 'fail' : 'pass';
    }, { once: false });
  });
}());
