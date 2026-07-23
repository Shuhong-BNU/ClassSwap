(function () {
  'use strict';

  var passed = 0;
  var failed = 0;
  var errors = [];
  var frame = document.getElementById('appFrame');
  var parameters = new URLSearchParams(window.location.search);
  var expectedTerm = parameters.get('term') || 'demo-2026-H2';
  var expectedSemesters = Number(parameters.get('semesters') || '3');
  var checkCalendar = parameters.get('calendar') === '1';

  function sleep(milliseconds) {
    return new Promise(function (resolve) { window.setTimeout(resolve, milliseconds); });
  }

  async function waitFor(predicate, message) {
    var deadline = Date.now() + 12000;
    while (Date.now() < deadline) {
      if (predicate()) { return; }
      await sleep(30);
    }
    throw new Error(message);
  }

  function assert(value, message) {
    if (!value) { throw new Error(message); }
  }

  function appendResult(name, callback) {
    return Promise.resolve().then(callback).then(function () {
      passed += 1;
      append(name, 'pass');
    }, function (error) {
      failed += 1;
      append(name + ' - ' + error.message, 'fail');
    });
  }

  function append(text, className) {
    var item = document.createElement('li');
    item.className = className;
    item.textContent = (className === 'pass' ? '通过：' : '失败：') + text;
    document.getElementById('results').appendChild(item);
    document.getElementById('passed').textContent = '通过：' + passed;
    document.getElementById('failed').textContent = '失败：' + failed;
  }

  function isoShift(value, days) {
    var date = new Date(value + 'T00:00:00Z');
    date.setUTCDate(date.getUTCDate() + days);
    return date.toISOString().slice(0, 10);
  }

  function scheduleDocument() {
    return frame.contentDocument;
  }

  function scheduleText() {
    var result = scheduleDocument().getElementById('weeklyScheduleResult');
    return result ? result.textContent : '';
  }

  async function run() {
    frame.contentWindow.addEventListener('error', function (event) {
      errors.push(event.message || 'window.onerror');
    });
    frame.contentWindow.addEventListener('unhandledrejection', function (event) {
      errors.push('unhandledrejection: ' + (event.reason && event.reason.message || event.reason || 'unknown'));
    });
    frame.src = '../index.html?page-bootstrap-regression=1';
    await new Promise(function (resolve) { frame.addEventListener('load', resolve, { once: true }); });

    var win = frame.contentWindow;
    var doc = scheduleDocument();
    await waitFor(function () {
      return win.CourseScheduler && win.CourseScheduler.runtime;
    }, '页面没有在 /api/state 后完成初始化');
    await waitFor(function () {
      var catalog = doc.getElementById('existingSemestersList');
      return catalog && catalog.textContent.indexOf('正在读取已有学期。') === -1;
    }, '已导入学期列表仍处于加载状态');

    await appendResult('页面启动没有 window.onerror 或 unhandledrejection', function () {
      assert(errors.length === 0, errors.join('；'));
    });
    await appendResult('活动学期和已导入学期列表完成渲染', function () {
      var catalog = doc.getElementById('existingSemestersList');
      assert(win.CourseScheduler.model.data.term.id === expectedTerm, '活动学期不符合预期');
      assert(catalog.querySelectorAll('.existing-semester-row').length === expectedSemesters, '已导入学期数量不符合预期');
      assert(catalog.textContent.indexOf(expectedTerm) !== -1, '学期列表缺少活动学期');
    });
    await appendResult('教师课表固定渲染周一至周日七列', function () {
      var table = doc.querySelector('#weeklyScheduleResult table');
      assert(table, '没有课表 DOM');
      var headers = table.querySelectorAll('thead th');
      assert(headers.length === 8, '课表不是节次加七个自然日列');
      assert(headers[6].textContent.indexOf('星期六') !== -1 && headers[7].textContent.indexOf('星期日') !== -1, '周末列缺失');
    });
    await appendResult('年级课表可以渲染', async function () {
      var gradeMode = doc.getElementById('queryGrade');
      gradeMode.click();
      await waitFor(function () { return scheduleText().indexOf('年级：') !== -1; }, '年级课表没有完成渲染');
      assert(doc.querySelector('#weeklyScheduleResult table'), '年级课表缺少 DOM');
    });
    await appendResult('上一周和下一周各只移动七天', async function () {
      doc.getElementById('queryTeacher').click();
      var input = doc.getElementById('weekInput');
      var initial = input.value;
      doc.getElementById('previousWeekBtn').click();
      await waitFor(function () { return input.value === isoShift(initial, -7); }, '上一周未移动七天');
      doc.getElementById('nextWeekBtn').click();
      await waitFor(function () { return input.value === initial; }, '下一周未回到原周');
    });
    await appendResult('日课表渲染七个年级和五个节次', async function () {
      doc.getElementById('queryDay').click();
      await waitFor(function () {
        var table = doc.querySelector('#weeklyScheduleResult table.daily-schedule-table');
        return table && table.querySelectorAll('thead th').length === 8 && table.querySelectorAll('tbody tr').length === 5;
      }, '日课表没有完成渲染');
    });
    await appendResult('统计页面可以读取当前学期的 SQLite 数据', async function () {
      doc.querySelector('button[data-section="statisticsPanel"]').click();
      await waitFor(function () {
        return doc.getElementById('statisticsStatus').textContent.indexOf('2026') !== -1 &&
          (doc.querySelector('#leaveStatisticsTable table') || doc.getElementById('leaveStatisticsTable').textContent.indexOf('没有统计记录') !== -1);
      }, '统计页面没有完成读取');
    });
    await appendResult('请假明细台账与 CSV 操作已渲染', function () {
      assert(doc.getElementById('leaveLedgerTable'), '缺少请假明细台账容器');
      assert(doc.getElementById('downloadLeaveLedgerCsvBtn'), '缺少请假明细 CSV 按钮');
    });
    if (checkCalendar) {
      await appendResult('H2 国庆假期与星期六调休列可渲染', async function () {
        doc.getElementById('queryTeacher').click();
        await waitFor(function () {
          return doc.querySelector('#weeklyScheduleResult table') &&
            !doc.querySelector('#weeklyScheduleResult table.daily-schedule-table');
        }, '没有切回教师周课表');
        var input = doc.getElementById('weekInput');
        input.value = '2026-10-05';
        input.dispatchEvent(new win.Event('change', { bubbles: true }));
        doc.getElementById('refreshWeekBtn').click();
        await waitFor(function () {
          return input.value === '2026-10-05' && scheduleText().indexOf('国庆节假期') !== -1 && scheduleText().indexOf('调休补课｜按星期三课表') !== -1;
        }, '国庆假期或星期六调休列没有渲染');
      });
    }
    document.getElementById('running').textContent = failed ? '验证失败' : '验证通过';
    document.body.dataset.complete = 'true';
    document.body.dataset.failures = String(failed);
  }

  window.addEventListener('DOMContentLoaded', function () {
    run().catch(function (error) {
      failed += 1;
      append('回归 runner 启动失败 - ' + error.message, 'fail');
      document.getElementById('running').textContent = '验证失败';
      document.body.dataset.complete = 'true';
      document.body.dataset.failures = String(failed);
    });
  });
}());
