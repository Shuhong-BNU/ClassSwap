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
    return dates.mondayOf(date);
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

    if (projection.status === 'leave_unresolved') {
      cell.className = 'course-cell leave-unresolved-cell status-leave-unresolved';
      slot.className = 'schedule-slot status-leave-unresolved';
      appendSlotText(slot, '请假未解决', 'slot-status');
      appendSlotText(slot, courseText(period, actual), 'slot-main');
      appendSlotText(slot, '原教师：' + teacherName(original.teacher) + '；当前无替代安排', 'slot-meta');
      cell.appendChild(slot);
      return;
    }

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
    if (projection.status === 'leave_unresolved') {
      var unresolvedSlot = document.createElement('div');
      cell.className = 'course-cell leave-unresolved-cell status-leave-unresolved';
      unresolvedSlot.className = 'schedule-slot status-leave-unresolved';
      appendSlotText(unresolvedSlot, '请假未解决', 'slot-status');
      appendSlotText(unresolvedSlot, period.id + ' · ' + model.subjectName(actual.subject), 'slot-main');
      appendSlotText(unresolvedSlot, '原教师：' + teacherName(actual.teacher) + '；当前无替代安排', 'slot-meta');
      cell.appendChild(unresolvedSlot);
      return;
    }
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

  function weekColumns(monday) {
    return [0, 1, 2, 3, 4, 5, 6].map(function (offset) {
      var date = dates.addDays(monday, offset);
      var info = effective.dateScheduleInfo(date);
      return { date: date, weekday: dates.weekdayOf(date), info: info };
    });
  }

  function calendarColumnKind(column) {
    if (!column.info.isInTerm) { return 'out-of-term'; }
    if (column.info.isCalendarClosure) { return 'closure'; }
    if (!column.info.isInstructional) { return 'weekend'; }
    return '';
  }

  function appendCalendarHeader(cell, column) {
    cell.textContent = column.weekday + ' ' + column.date;
    if (column.info.isCalendarClosure) {
      cell.className = 'calendar-holiday-header';
      appendSlotText(cell, column.info.label, 'calendar-header-note');
    } else if (column.info.isMakeupWorkday) {
      cell.className = 'calendar-makeup-header';
      appendSlotText(cell, '调休补课｜按' + column.info.weekday + '课表', 'calendar-header-note');
    } else if (!column.info.isInTerm) {
      cell.className = 'calendar-out-of-term-header';
      appendSlotText(cell, column.info.label, 'calendar-header-note');
    } else if (!column.info.isInstructional) {
      cell.className = 'calendar-weekend-header';
      appendSlotText(cell, column.info.label, 'calendar-header-note');
    }
  }

  function renderCalendarDayNotice(cell, column, moves, rowCount) {
    var kind = calendarColumnKind(column);
    cell.className = 'calendar-day-cell calendar-day-' + kind + ' status-blocked';
    cell.rowSpan = rowCount;
    var slot = document.createElement('div');
    slot.className = 'schedule-slot calendar-day-notice';
    appendSlotText(slot, column.info.label || '不排课', 'slot-main');
    if (kind === 'closure') {
      var conflicts = effective.calendarMoveConflictsOn(column.date, moves);
      if (conflicts.length) {
        appendSlotText(slot, '已确认调课与校历冲突，已按假期停课处理（' + conflicts.length + '条）', 'slot-meta');
      }
    }
    cell.appendChild(slot);
  }

  function renderWeeklySchedule(date, mode, target, moves, unresolvedOccurrenceIds) {
    var container = getElement('weeklyScheduleResult');
    if (!container) { return; }
    container.innerHTML = '';
    var monday = mondayOf(date);
    if (!monday) { container.textContent = '请选择有效日期。'; return; }
    var title = document.createElement('h3');
    var targetName = mode === 'teacher' ? teacherName(target) : target;
    title.textContent = monday + ' 这一周 · ' + (mode === 'grade' ? '年级：' : '教师：') + (targetName || '未选择');
    container.appendChild(title);
    var table = document.createElement('table');
    table.className = 'schedule-table';
    var head = document.createElement('thead');
    var headerRow = document.createElement('tr');
    appendCell(headerRow, '节次 / 时间', 'th');
    var columns = weekColumns(monday);
    columns.forEach(function (column) { appendCalendarHeader(appendCell(headerRow, '', 'th'), column); });
    head.appendChild(headerRow);
    table.appendChild(head);
    var body = document.createElement('tbody');
    data.periods.forEach(function (period, rowIndex) {
      var row = document.createElement('tr');
      appendCell(row, period.name + ' ' + period.startTime + '-' + period.endTime, 'td').className = 'time-cell';
      columns.forEach(function (column) {
        if (calendarColumnKind(column)) {
          if (rowIndex === 0) { renderCalendarDayNotice(appendCell(row, '', 'td'), column, moves, data.periods.length); }
          return;
        }
        var currentDate = column.date;
        var cell = appendCell(row, '', 'td');
        var projection = mode === 'grade' ? effective.getGradeSlotProjection(target, currentDate, period.id, moves, unresolvedOccurrenceIds) : effective.getTeacherSlotProjection(target, currentDate, period.id, moves, unresolvedOccurrenceIds);
        renderScheduleProjection(cell, projection, mode, period);
      });
      body.appendChild(row);
    });
    table.appendChild(body);
    container.appendChild(table);
  }

  function renderDailyProjection(cell, projection, period) {
    if (projection.status === 'blocked') {
      renderBlockedSlot(cell, projection.label);
      return;
    }
    if (!projection.actual) {
      renderEmptySlot(cell);
      return;
    }
    if (projection.status === 'leave_unresolved') {
      var unresolvedSlot = document.createElement('div');
      cell.className = 'course-cell leave-unresolved-cell status-leave-unresolved';
      unresolvedSlot.className = 'schedule-slot status-leave-unresolved';
      appendSlotText(unresolvedSlot, '请假未解决', 'slot-status');
      appendSlotText(unresolvedSlot, model.subjectName(projection.actual.subject), 'slot-main');
      appendSlotText(unresolvedSlot, '原教师：' + teacherName(projection.actual.teacher) + '；当前无替代安排', 'slot-meta');
      cell.appendChild(unresolvedSlot);
      return;
    }
    var adjusted = projection.status !== 'normal';
    cell.className = adjusted ? 'course-cell moved-cell status-moved-in' : 'course-cell normal-cell status-normal';
    var slot = document.createElement('div');
    slot.className = 'schedule-slot status-' + (adjusted ? 'moved-in' : 'normal');
    if (!adjusted) {
      appendSlotText(slot, model.subjectName(projection.actual.subject), 'slot-main');
      appendSlotText(slot, teacherName(projection.actual.teacher), 'slot-meta');
    } else {
      appendSlotText(slot, '已调整', 'slot-status');
      appendSlotText(slot, '现：' + model.subjectName(projection.actual.subject) + '｜' + teacherName(projection.actual.teacher), 'slot-main');
      if (projection.original) {
        appendSlotText(slot, '原：' + model.subjectName(projection.original.subject) + '｜' + teacherName(projection.original.teacher), 'slot-meta slot-original');
      } else {
        appendSlotText(slot, '原：该时段无基础课程', 'slot-meta slot-original');
      }
    }
    cell.appendChild(slot);
  }

  function renderDailySchedule(date, moves, unresolvedOccurrenceIds) {
    var container = getElement('weeklyScheduleResult');
    if (!container) { return; }
    container.innerHTML = '';
    var info = effective.dateScheduleInfo(date);
    var title = document.createElement('h3');
    title.textContent = date + ' · 全校日课表' + (info.label ? '｜' + info.label : '');
    container.appendChild(title);
    var table = document.createElement('table');
    table.className = 'schedule-table daily-schedule-table';
    var head = document.createElement('thead');
    var header = document.createElement('tr');
    appendCell(header, '节次 / 时间', 'th');
    data.grades.forEach(function (grade) { appendCell(header, model.gradeName(grade), 'th'); });
    head.appendChild(header);
    table.appendChild(head);
    var body = document.createElement('tbody');
    data.periods.forEach(function (period, rowIndex) {
      var row = document.createElement('tr');
      appendCell(row, period.name + ' ' + period.startTime + '-' + period.endTime, 'td').className = 'time-cell';
      if (!info.isInstructional) {
        if (rowIndex === 0) {
          var notice = appendCell(row, '', 'td');
          notice.colSpan = data.grades.length;
          notice.rowSpan = data.periods.length;
          notice.className = 'calendar-day-cell status-blocked';
          var slot = document.createElement('div');
          slot.className = 'schedule-slot calendar-day-notice';
          appendSlotText(slot, info.label || '不排课', 'slot-main');
          var conflicts = effective.calendarMoveConflictsOn(date, moves);
          if (conflicts.length) { appendSlotText(slot, '已确认调课与校历冲突，已按停课处理（' + conflicts.length + '条）', 'slot-meta'); }
          notice.appendChild(slot);
        }
      } else {
        data.grades.forEach(function (grade) {
          var cell = appendCell(row, '', 'td');
          renderDailyProjection(cell, effective.getGradeSlotProjection(grade, date, period.id, moves, unresolvedOccurrenceIds), period);
        });
      }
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
      var unresolved = (plan.unresolvedOccurrenceIds || []).slice();
      var affected = result.affected || [];
      var affectedById = {};
      affected.forEach(function (occurrence) { affectedById[occurrence.occurrenceId] = occurrence; });
      var covered = plan.scoreSummary && plan.scoreSummary.covered || 0;
      var total = plan.scoreSummary && plan.scoreSummary.affected || affected.length;
      var complete = unresolved.length === 0 && covered === total;
      card.className = 'plan-card' + (complete && index === 0 ? ' recommended' : '') + (complete ? '' : ' incomplete');
      card.setAttribute('data-plan-id', plan.id);
      var heading = document.createElement('div'); heading.className = 'plan-heading';
      heading.textContent = (complete ? (index === 0 ? '推荐方案' : '备选方案') : '部分候选') + ' · 覆盖：' + covered + '/' + total + ' · 未解决：' + unresolved.length + ' · 工作强度' + plan.scoreSummary.workload;
      card.appendChild(heading);
      var search = document.createElement('p'); search.className = 'technical-note';
      search.textContent = complete ? '搜索状态：已找到完整方案' : (plan.scoreSummary.searchReachedLimit ? '搜索状态：搜索达到上限；尚未覆盖全部请假课程，不可确认。' : '搜索状态：无完整方案；尚未覆盖全部请假课程，不可确认。');
      card.appendChild(search);
      if (unresolved.length) {
        var unresolvedList = document.createElement('ul'); unresolvedList.className = 'move-list unresolved-list';
        unresolved.forEach(function (id) {
          var occurrence = affectedById[id];
          var item = document.createElement('li');
          item.textContent = occurrence ? '未解决：' + teacherName(occurrence.teacher) + ' · ' + occurrence.date + ' ' + occurrence.period + ' · ' + model.gradeName(occurrence.grade) + ' · ' + model.subjectName(occurrence.subject) : '未解决课程：' + id;
          unresolvedList.appendChild(item);
        });
        card.appendChild(unresolvedList);
      }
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

  app.ui = { initializeSelects: initializeSelects, initializeDatedSelects: initializeDatedSelects, initializeLeaveDateSelects: initializeLeaveDateSelects, renderWeeklySchedule: renderWeeklySchedule, renderDailySchedule: renderDailySchedule, renderSchedule: renderSchedule, renderDatedSchedule: renderDatedSchedule, renderExchangePlans: renderExchangePlans, renderSelectedSlots: renderSelectedSlots, showMessage: showMessage };
}(window.CourseScheduler));
