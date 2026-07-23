(function (app) {
  'use strict';

  var model = app.model;
  var data = model.data;
  var effective = app.effectiveSchedule;
  var dates = app.dateUtils;

  function getElement(id) { return document.getElementById(id); }

  function appendOption(select, value, text) {
    if (!select) { return; }
    var option = document.createElement('option');
    option.value = value;
    option.textContent = text;
    select.appendChild(option);
  }

  function populateTeacherSelect(select) {
    if (!select) { return; }
    data.teachers.filter(function (teacher) { return teacher.active; }).forEach(function (teacher) { appendOption(select, teacher.id, teacher.name); });
  }

  function populateGradeSelect(select) {
    if (!select) { return; }
    data.grades.forEach(function (grade) { appendOption(select, grade, grade); });
  }

  function populatePeriodSelect(select) {
    if (!select) { return; }
    appendOption(select, '', '-- 选择节次 --');
    data.periods.forEach(function (period) { appendOption(select, period.id, period.id); });
  }

  function initializeSelects() {
    populateTeacherSelect(getElement('teacherSelect'));
    populateTeacherSelect(getElement('leaveTeacherSelect'));
    populateTeacherSelect(getElement('scheduleTeacherSelect'));
    populateTeacherSelect(getElement('maintenanceTeacherSelect'));
    ['startDaySelect', 'endDaySelect'].forEach(function (id) {
      var select = getElement(id);
      if (!select) { return; }
      appendOption(select, '', '-- 选择星期 --');
      data.weekdays.forEach(function (weekday) { appendOption(select, weekday, weekday); });
    });
    ['startPeriodSelect', 'endPeriodSelect'].forEach(function (id) { populatePeriodSelect(getElement(id)); });
    populateGradeSelect(getElement('scheduleGradeSelect'));
  }

  function initializeDatedSelects() {
    populateTeacherSelect(getElement('datedTeacherSelect'));
    populateGradeSelect(getElement('datedGradeSelect'));
  }

  function initializeLeaveDateSelects() {
    populateTeacherSelect(getElement('datedLeaveTeacherSelect'));
    populatePeriodSelect(getElement('leaveStartPeriod'));
    populatePeriodSelect(getElement('leaveEndPeriod'));
  }

  function mondayOf(date) {
    var parsed = dates.parseDate(date);
    if (!parsed) { return date; }
    return dates.addDays(date, -((parsed.getUTCDay() + 6) % 7));
  }

  function teacherName(teacherId) {
    var teacher = model.getTeacher(teacherId);
    return teacher && teacher.name || teacherId || '';
  }

  function appendSlotText(slot, text, className) {
    var line = document.createElement('span');
    line.className = className;
    line.textContent = text;
    slot.appendChild(line);
    return line;
  }

  function courseText(period, occurrence) {
    return period.id + ' · ' + model.subjectName(occurrence.subject) + '（' + model.gradeName(occurrence.grade) + '）';
  }

  function renderBlockedSlot(cell, label) {
    cell.className = 'meeting-cell status-blocked';
    var slot = document.createElement('div');
    slot.className = 'schedule-slot status-blocked';
    appendSlotText(slot, label || '禁用时段', 'slot-main');
    cell.appendChild(slot);
  }

  function renderEmptySlot(cell) {
    cell.className = 'empty-cell status-no-class';
    var slot = document.createElement('div');
    slot.className = 'schedule-slot status-no-class';
    appendSlotText(slot, '无课', 'slot-main');
    cell.appendChild(slot);
  }

  function renderTeacherProjection(cell, projection, period) {
    var actual = projection.actual;
    var original = projection.original;
    var slot = document.createElement('div');

    if (projection.status === 'original_slot_reassigned') {
      cell.className = 'course-cell reassigned-cell status-original-slot-reassigned';
      slot.className = 'schedule-slot status-original-slot-reassigned';
      appendSlotText(slot, '原课被调整', 'slot-status');
      appendSlotText(slot, actual ? '实际：' + teacherName(actual.teacher) + ' · ' + model.subjectName(actual.subject) + '（' + model.gradeName(actual.grade) + '）' : '实际课程信息待核对', 'slot-main');
      if (original) {
        appendSlotText(slot, '原课：' + teacherName(original.teacher) + ' · ' + model.subjectName(original.subject), 'slot-meta slot-original');
      }
      cell.appendChild(slot);
      return;
    }

    cell.className = projection.status === 'moved_in' ? 'course-cell moved-cell status-moved-in' : 'course-cell normal-cell status-normal';
    slot.className = 'schedule-slot status-' + (projection.status === 'moved_in' ? 'moved-in' : 'normal');
    appendSlotText(slot, projection.status === 'moved_in' ? '调入 / 补课' : '正常授课', 'slot-status');
    appendSlotText(slot, courseText(period, actual), 'slot-main');
    appendSlotText(slot, '实际教师：' + teacherName(actual.teacher), 'slot-meta');
    cell.appendChild(slot);
  }

  function renderGradeProjection(cell, projection, period) {
    var actual = projection.actual;
    var adjusted = projection.status !== 'normal';
    var slot = document.createElement('div');
    cell.className = adjusted ? 'course-cell moved-cell status-moved-in' : 'course-cell normal-cell status-normal';
    slot.className = 'schedule-slot status-' + (adjusted ? 'moved-in' : 'normal');
    appendSlotText(slot, adjusted ? '调整课程' : '正常课程', 'slot-status');
    appendSlotText(slot, period.id + ' · ' + model.subjectName(actual.subject), 'slot-main');
    appendSlotText(slot, '授课教师：' + teacherName(actual.teacher), 'slot-meta');
    cell.appendChild(slot);
  }

  function renderScheduleProjection(cell, projection, mode, period) {
    if (projection && projection.status === 'blocked') {
      renderBlockedSlot(cell, projection.label);
      return;
    }
    if (!projection || projection.status === 'no_class' || (!projection.actual && projection.status !== 'original_slot_reassigned')) {
      renderEmptySlot(cell);
      return;
    }
    if (mode === 'grade') {
      renderGradeProjection(cell, projection, period);
      return;
    }
    renderTeacherProjection(cell, projection, period);
  }

  function renderWeeklySchedule(date, mode, target, moves) {
    var container = getElement('weeklyScheduleResult');
    if (!container) { return; }
    container.innerHTML = '';
    var monday = mondayOf(date);
    var title = document.createElement('h3');
    var targetName = mode === 'teacher' ? teacherName(target) : target;
    title.textContent = monday + ' 这一周 · ' + (mode === 'grade' ? '年级：' : '教师：') + (targetName || '未选择');
    container.appendChild(title);
    var table = document.createElement('table');
    table.className = 'schedule-table';
    var head = document.createElement('thead');
    var headerRow = document.createElement('tr');
    appendCell(headerRow, '节次 / 时间', 'th');
    var week = [0, 1, 2, 3, 4, 5, 6].map(function (index) { return dates.addDays(monday, index); });
    week.forEach(function (currentDate) {
      var info = effective.dateScheduleInfo(currentDate);
      var cell = appendCell(headerRow, app.dateUtils.weekdayOf(currentDate) + '<br>' + currentDate, 'th');
      cell.innerHTML = app.dateUtils.weekdayOf(currentDate) + '<br>' + currentDate + (info.label ? '<br><small>' + info.label + '</small>' : '');
      if (app.dateUtils.isWeekend(currentDate)) { cell.className = 'weekend-header'; }
    });
    head.appendChild(headerRow);
    table.appendChild(head);
    var body = document.createElement('tbody');
    data.periods.forEach(function (period) {
      var row = document.createElement('tr');
      appendCell(row, period.name + ' ' + period.startTime + '-' + period.endTime, 'td').className = 'time-cell';
      week.forEach(function (currentDate) {
        var cell = appendCell(row, '', 'td');
        var info = effective.dateScheduleInfo(currentDate);
        if (!info.isInstructional) {
          if (period === data.periods[0]) { cell.textContent = info.label || '不排课'; cell.className = 'calendar-status-cell'; }
          else { cell.className = 'calendar-status-cell'; }
          return;
        }
        var projection = mode === 'grade' ? effective.getGradeSlotProjection(target, currentDate, period.id, moves) : effective.getTeacherSlotProjection(target, currentDate, period.id, moves);
        renderScheduleProjection(cell, projection, mode, period);
      });
      body.appendChild(row);
    });
    table.appendChild(body);
    container.appendChild(table);
  }

  function appendCell(row, text, tag) {
    var cell = document.createElement(tag || 'td');
    cell.textContent = text;
    row.appendChild(cell);
    return cell;
  }

  function moveRelation(move, moves) {
    var counterpart = moves.find(function (candidate) { return candidate.fromDate === move.toDate && candidate.fromPeriod === move.toPeriod; });
    return counterpart ? '与 ' + counterpart.fromDate + ' ' + counterpart.fromPeriod + ' 的课程交换' : '交换链中的空位';
  }

  function renderMove(move, moves) {
    var item = document.createElement('li');
    item.className = 'move-item';
    item.textContent = '调整前：' + move.fromDate + ' ' + move.fromPeriod + ' · ' + model.gradeName(move.grade) + ' · ' + model.subjectName(move.subject) + ' · ' + teacherName(move.teacher) + '；调整后：' + move.toDate + ' ' + move.toPeriod + '；' + teacherName(move.teacher) + '仍教授自己的' + model.subjectName(move.subject) + '；' + moveRelation(move, moves) + '。';
    return item;
  }

  function renderExchangePlans(result) {
    var container = getElement('datedLeaveResult');
    var count = getElement('planCount');
    if (!container) { return; }
    container.innerHTML = '';
    var plans = result && result.plans || [];
    if (count) { count.textContent = plans.length + '套'; }
    if (!result || !result.valid) {
      var error = document.createElement('p'); error.className = 'empty-state'; error.textContent = result && result.message || '请先录入有效请假。'; container.appendChild(error); return;
    }
    if (!plans.length) {
      var empty = document.createElement('p'); empty.className = 'empty-state'; empty.textContent = result.message || '没有满足约束的整体方案。'; container.appendChild(empty); return;
    }
    plans.forEach(function (plan, index) {
      var card = document.createElement('article');
      card.className = 'plan-card' + (index === 0 ? ' recommended' : '');
      card.setAttribute('data-plan-id', plan.id);
      var heading = document.createElement('div'); heading.className = 'plan-heading';
      heading.textContent = (index === 0 ? '推荐方案' : '备选方案') + ' · 覆盖' + plan.scoreSummary.covered + '节 · 工作强度' + plan.scoreSummary.workload + (plan.scoreSummary.searchReachedLimit ? ' · 搜索达到上限' : '');
      card.appendChild(heading);
      var sequence = document.createElement('p'); sequence.className = 'plan-sequence'; sequence.textContent = '完整交换顺序：' + plan.moves.map(function (move) { return move.fromDate + ' ' + move.fromPeriod + ' → ' + move.toDate + ' ' + move.toPeriod; }).join('；'); card.appendChild(sequence);
      var list = document.createElement('ul'); list.className = 'move-list';
      plan.moves.forEach(function (move) { list.appendChild(renderMove(move, plan.moves)); });
      card.appendChild(list);
      var select = document.createElement('button'); select.type = 'button'; select.className = 'btn btn-small plan-select'; select.setAttribute('data-plan-id', plan.id); select.textContent = '选择此方案'; card.appendChild(select);
      container.appendChild(card);
    });
  }

  function renderSchedule(teacherId) {
    if (getElement('weeklyScheduleResult')) { renderWeeklySchedule('2026-01-05', 'teacher', teacherId, []); }
  }

  function renderDatedSchedule(date, teacher, grade, moves) {
    var result = getElement('datedScheduleResult');
    if (!result) { return; }
    result.textContent = teacher || grade ? '请使用实际课表中的周查询。' : '请选择教师或年级。';
  }

  function renderSelectedSlots() {}
  function showMessage(message, success) {
    var element = getElement('formMessage');
    if (element) { element.textContent = message || ''; element.className = success ? 'form-message success' : 'form-message'; }
  }

  app.ui = { initializeSelects: initializeSelects, initializeDatedSelects: initializeDatedSelects, initializeLeaveDateSelects: initializeLeaveDateSelects, renderWeeklySchedule: renderWeeklySchedule, renderSchedule: renderSchedule, renderDatedSchedule: renderDatedSchedule, renderExchangePlans: renderExchangePlans, renderSelectedSlots: renderSelectedSlots, showMessage: showMessage };
}(window.CourseScheduler));
