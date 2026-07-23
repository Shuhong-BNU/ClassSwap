(function (app) {
  'use strict';

  var data = app.model.data;
  var effective = app.effectiveSchedule;
  var dates = app.dateUtils;

  var leaveReasons = {
    personal: { sick: '病假', personal: '事假', other: '其他' },
    official: { business_trip: '公差', training: '培训', team_competition: '比赛带队', teaching_research: '教研活动', other: '其他' }
  };

  function leaveReasonLabel(leaveType, reasonCode) {
    return leaveReasons[leaveType] && leaveReasons[leaveType][reasonCode] || '';
  }

  function continuityGroup(period) {
    return period.continuousGroup || (period.startTime < '12:00' ? 'morning' : 'afternoon');
  }

  function occurrenceMove(occurrence, toDate, toPeriod) {
    return { occurrenceId: occurrence.occurrenceId, baseCourseId: occurrence.baseCourseId, teacher: occurrence.teacher, subject: occurrence.subject, grade: occurrence.grade, fromDate: occurrence.date, fromPeriod: occurrence.period, toDate: toDate, toPeriod: toPeriod };
  }

  function isWithinLeave(leave, date, period) {
    if (leave.teacher !== leave.teacher || !leave.startDate) { return false; }
    var start = { date: leave.startDate, period: leave.startPeriod };
    var end = { date: leave.endDate, period: leave.endPeriod };
    return effective.validateDatedRange(start, end).valid && (dates.compareDates(date, start.date) > 0 || (date === start.date && effective.periodIndex(period) >= effective.periodIndex(start.period))) && (dates.compareDates(date, end.date) < 0 || (date === end.date && effective.periodIndex(period) <= effective.periodIndex(end.period)));
  }

  function createLeaveRequest(input, moves) {
    var validation = effective.validateDatedRange({ date: input.startDate, period: input.startPeriod }, { date: input.endDate, period: input.endPeriod });
    if (!validation.valid || !app.model.getTeacher(input.teacher)) {
      return { valid: false, message: validation.message || '请选择有效的请假教师。' };
    }
    var leaveType = input.leaveType || 'unclassified';
    var reasonCode = input.reasonCode || '';
    if (leaveType !== 'unclassified' && !leaveReasonLabel(leaveType, reasonCode)) {
      return { valid: false, message: '请选择请假性质及对应原因。' };
    }
    var range = effective.getOccurrencesInRange({ date: input.startDate, period: input.startPeriod }, { date: input.endDate, period: input.endPeriod }, moves);
    var affected = range.occurrences.filter(function (item) { return item.teacher === input.teacher; });
    if (!affected.length) { return { valid: false, message: '请假范围内没有实际课程。' }; }
    return { valid: true, leaveRequest: { id: input.id || 'leave-' + Date.now(), teacher: input.teacher, startDate: input.startDate, startPeriod: input.startPeriod, endDate: input.endDate, endPeriod: input.endPeriod, leaveType: leaveType, reasonCode: reasonCode, reason: leaveReasonLabel(leaveType, reasonCode) || input.reason || '', notes: input.notes || '', affectedOccurrenceIds: affected.map(function (item) { return item.occurrenceId; }), createdAt: input.createdAt || new Date().toISOString(), updatedAt: new Date().toISOString() }, affected: affected };
  }

  function maxConsecutive(teacher, date, moves) {
    var longest = 0;
    var current = 0;
    var previousGroup = null;
    data.periods.filter(function (period) { return period.allowsOrdinaryCourse !== false; }).forEach(function (period) {
      if (previousGroup !== continuityGroup(period)) { current = 0; }
      current = effective.getOccurrenceAt(teacher, date, period.id, moves) ? current + 1 : 0;
      longest = Math.max(longest, current);
      previousGroup = continuityGroup(period);
    });
    return longest;
  }

  function noConflicts(datesToCheck, moves) {
    var latest = {};
    (moves || []).forEach(function (move) { latest[move.occurrenceId] = move; });
    var appliedMoves = (moves || []).filter(function (move) { return latest[move.occurrenceId] === move; });
    var targetSlots = {};
    if (!appliedMoves.every(function (move) {
      var key = move.toDate + '|' + move.toPeriod;
      if (targetSlots[key]) { return false; }
      targetSlots[key] = true;
      return true;
    })) { return false; }
    return datesToCheck.every(function (date) {
      var occurrences = effective.getEffectiveOccurrencesOn(date, moves);
      var instructionalWeekday = effective.instructionalWeekday(date);
      var teacherSlots = {};
      var gradeSlots = {};
      var valid = occurrences.every(function (item) {
        var teacherKey = item.teacher + '|' + item.period;
        var gradeKey = item.grade + '|' + item.period;
        if (teacherSlots[teacherKey] || gradeSlots[gradeKey]) { return false; }
        teacherSlots[teacherKey] = true; gradeSlots[gradeKey] = true;
        return !app.model.blockedSlot(instructionalWeekday, item.period, item.grade);
      });
      return valid && data.teachers.every(function (teacher) { return maxConsecutive(teacher.id, date, moves) <= 3; });
    });
  }

  function isAllowedByBusinessTime(occurrence, businessTime) {
    return !businessTime || app.businessTime.isOccurrenceStartAllowed(occurrence, businessTime, data.periods);
  }

  function getWindowOccurrences(grade, date, moves, businessTime) {
    var result = [];
    for (var offset = -14; offset <= 14; offset += 1) {
      var currentDate = dates.addDays(date, offset);
      if (effective.isInstructionalDate(currentDate)) {
        result = result.concat(effective.getGradeOccurrences(grade, currentDate, moves).filter(function (occurrence) {
          return isAllowedByBusinessTime(occurrence, businessTime);
        }));
      }
    }
    return result;
  }

  function solveSingle(leaveRequest, occurrence, confirmedMoves, allLeaves, options) {
    var currentMoves = confirmedMoves || [];
    var leaves = allLeaves || [leaveRequest];
    var candidates = [];
    if (!isAllowedByBusinessTime(occurrence, options && options.businessTime)) { return candidates; }
    getWindowOccurrences(occurrence.grade, occurrence.date, currentMoves, options && options.businessTime).forEach(function (exchangeOccurrence) {
      if (exchangeOccurrence.occurrenceId === occurrence.occurrenceId || exchangeOccurrence.teacher === occurrence.teacher) { return; }
      if (leaves.some(function (leave) { return leave.teacher === exchangeOccurrence.teacher; })) { return; }
      if (!app.model.teachesGradeThisTerm(exchangeOccurrence.teacher, occurrence.grade)) { return; }
      if (!effective.isTeacherFreeAt(exchangeOccurrence.teacher, occurrence.date, occurrence.period, currentMoves, occurrence.grade)) { return; }
      if (leaves.some(function (leave) { return leave.teacher === exchangeOccurrence.teacher && isWithinLeave(leave, occurrence.date, occurrence.period); })) { return; }
      if (leaves.some(function (leave) { return leave.teacher === exchangeOccurrence.teacher && isWithinLeave(leave, exchangeOccurrence.date, exchangeOccurrence.period); })) { return; }
      if (isWithinLeave(leaveRequest, exchangeOccurrence.date, exchangeOccurrence.period)) { return; }
      if (!effective.isTeacherFreeAt(occurrence.teacher, exchangeOccurrence.date, exchangeOccurrence.period, currentMoves, occurrence.grade)) { return; }
      var moves = currentMoves.concat([occurrenceMove(occurrence, exchangeOccurrence.date, exchangeOccurrence.period), occurrenceMove(exchangeOccurrence, occurrence.date, occurrence.period)]);
      if (!noConflicts([occurrence.date, exchangeOccurrence.date], moves)) { return; }
      var distance = Math.abs(dates.daysBetween(occurrence.date, exchangeOccurrence.date));
      candidates.push({ id: 'plan-' + occurrence.occurrenceId + '-' + exchangeOccurrence.occurrenceId, status: 'draft', leaveRequestIds: [leaveRequest.id], moves: moves.slice(currentMoves.length), unresolvedOccurrenceIds: [], scoreSummary: { covered: 1, workload: app.scoring.calculateWorkloadScore(exchangeOccurrence.teacher, occurrence.weekday, occurrence.period), distance: distance, sameWeek: dates.isSameWeek(occurrence.date, exchangeOccurrence.date) }, explanation: { leaveOccurrence: occurrence, exchangeOccurrence: exchangeOccurrence } });
    });
    return candidates.sort(function (left, right) { return left.scoreSummary.workload - right.scoreSummary.workload || left.scoreSummary.distance - right.scoreSummary.distance; }).slice(0, 3);
  }

  function solveCycles(leaveRequest, occurrence, confirmedMoves, allLeaves, options) {
    var currentMoves = confirmedMoves || [];
    var leaves = allLeaves || [leaveRequest];
    var candidates = [];
    if (!isAllowedByBusinessTime(occurrence, options && options.businessTime)) { return candidates; }
    var windowOccurrences = getWindowOccurrences(occurrence.grade, occurrence.date, currentMoves, options && options.businessTime);
    windowOccurrences.forEach(function (middle) {
      if (middle.occurrenceId === occurrence.occurrenceId || middle.teacher === occurrence.teacher || !effective.isTeacherFreeAt(middle.teacher, occurrence.date, occurrence.period, currentMoves, occurrence.grade)) { return; }
      if (leaves.some(function (leave) { return leave.teacher === middle.teacher; })) { return; }
      windowOccurrences.forEach(function (last) {
        if (last.occurrenceId === occurrence.occurrenceId || last.occurrenceId === middle.occurrenceId || last.teacher === occurrence.teacher || last.teacher === middle.teacher) { return; }
        if (leaves.some(function (leave) { return leave.teacher === last.teacher; })) { return; }
        if (isWithinLeave(leaveRequest, middle.date, middle.period) || isWithinLeave(leaveRequest, last.date, last.period)) { return; }
        if (leaves.some(function (leave) { return (leave.teacher === middle.teacher && isWithinLeave(leave, occurrence.date, occurrence.period)) || (leave.teacher === last.teacher && isWithinLeave(leave, middle.date, middle.period)); })) { return; }
        if (!effective.isTeacherFreeAt(last.teacher, middle.date, middle.period, currentMoves, occurrence.grade) || !effective.isTeacherFreeAt(occurrence.teacher, last.date, last.period, currentMoves, occurrence.grade)) { return; }
        var moves = currentMoves.concat([occurrenceMove(occurrence, last.date, last.period), occurrenceMove(middle, occurrence.date, occurrence.period), occurrenceMove(last, middle.date, middle.period)]);
        if (!noConflicts([occurrence.date, middle.date, last.date], moves)) { return; }
        candidates.push({ id: 'cycle-' + occurrence.occurrenceId + '-' + middle.occurrenceId + '-' + last.occurrenceId, status: 'draft', leaveRequestIds: [leaveRequest.id], moves: moves.slice(currentMoves.length), unresolvedOccurrenceIds: [], scoreSummary: { covered: 1, workload: app.scoring.calculateWorkloadScore(middle.teacher, occurrence.weekday, occurrence.period), distance: Math.abs(dates.daysBetween(occurrence.date, middle.date)) + Math.abs(dates.daysBetween(occurrence.date, last.date)), sameWeek: dates.isSameWeek(occurrence.date, middle.date) && dates.isSameWeek(occurrence.date, last.date) }, explanation: { leaveOccurrence: occurrence, cycle: [occurrence, middle, last] } });
      });
    });
    return candidates.slice(0, 6);
  }

  function planDates(plan) {
    return plan.moves.reduce(function (result, move) { if (result.indexOf(move.fromDate) === -1) { result.push(move.fromDate); } if (result.indexOf(move.toDate) === -1) { result.push(move.toDate); } return result; }, []);
  }

  function summarize(covered, moves, unresolved, reachedLimit, exploredNodes) {
    var teachers = {};
    moves.forEach(function (move) { teachers[move.teacher] = true; });
    return { covered: covered.length, workload: moves.reduce(function (total, move) { return total + app.scoring.calculateWorkloadScore(move.teacher, dates.weekdayOf(move.toDate), move.toPeriod); }, 0), participants: Object.keys(teachers).length, distance: moves.reduce(function (total, move) { return total + Math.abs(dates.daysBetween(move.fromDate, move.toDate)); }, 0), sameWeek: moves.filter(function (move) { return dates.isSameWeek(move.fromDate, move.toDate); }).length, searchReachedLimit: reachedLimit, exploredNodes: exploredNodes };
  }

  function compareBatch(left, right) {
    var a = left.scoreSummary; var b = right.scoreSummary;
    return b.covered - a.covered || a.workload - b.workload || a.participants - b.participants || a.distance - b.distance || b.sameWeek - a.sameWeek;
  }

  function finalizeSearchResults(results, reachedLimit, explored) {
    var output = results.sort(compareBatch).slice(0, 3);
    output.searchReachedLimit = reachedLimit;
    output.exploredNodes = explored;
    output.forEach(function (result) { result.scoreSummary.searchReachedLimit = reachedLimit; result.scoreSummary.exploredNodes = explored; });
    return output;
  }

  function solveBatch(leaveRequest, affectedOccurrences, confirmedMoves, allLeaves, options) {
    var limit = (options && options.searchLimit) || 600;
    var explored = 0;
    var reachedLimit = false;
    var affected = affectedOccurrences.slice();
    if (options && options.businessTime && affected.some(function (occurrence) { return !isAllowedByBusinessTime(occurrence, options.businessTime); })) { return []; }
    var candidateMap = {};
    affected.forEach(function (occurrence) { candidateMap[occurrence.occurrenceId] = solveSingle(leaveRequest, occurrence, confirmedMoves, allLeaves, options).concat(solveCycles(leaveRequest, occurrence, confirmedMoves, allLeaves, options)); });
    affected.sort(function (left, right) { return candidateMap[left.occurrenceId].length - candidateMap[right.occurrenceId].length || dates.compareDates(left.date, right.date); });
    var results = [];
    function search(index, chosen, unresolved, usedOccurrences) {
      explored += 1;
      if (explored > limit) { reachedLimit = true; return; }
      if (index === affected.length) {
        var moves = chosen.reduce(function (all, plan) { return all.concat(plan.moves); }, []);
        results.push({ id: 'batch-' + leaveRequest.id + '-' + results.length, status: 'draft', leaveRequestIds: [leaveRequest.id], moves: moves, unresolvedOccurrenceIds: unresolved.map(function (item) { return item.occurrenceId; }), scoreSummary: summarize(chosen.map(function (plan) { return plan.id; }), moves, unresolved, reachedLimit, explored), explanation: { plans: chosen } });
        return;
      }
      var occurrence = affected[index];
      candidateMap[occurrence.occurrenceId].forEach(function (plan) {
        var ids = plan.moves.map(function (move) { return move.occurrenceId; });
        var combined = (confirmedMoves || []).concat(chosen.reduce(function (all, selected) { return all.concat(selected.moves); }, []), plan.moves);
        if (!ids.some(function (id) { return usedOccurrences[id]; }) && noConflicts(planDates({ moves: combined }), combined)) {
          var nextUsed = Object.assign({}, usedOccurrences); ids.forEach(function (id) { nextUsed[id] = true; });
          search(index + 1, chosen.concat([plan]), unresolved, nextUsed);
        }
      });
      search(index + 1, chosen, unresolved.concat([occurrence]), usedOccurrences);
    }
    search(0, [], [], {});
    return finalizeSearchResults(results, reachedLimit, explored);
  }

  function solveConcurrent(leaveEntries, confirmedMoves, options) {
    var leaves = leaveEntries.map(function (entry) { return entry.leaveRequest; });
    var affected = leaveEntries.reduce(function (items, entry) {
      return items.concat(entry.affected.map(function (occurrence) { return { occurrence: occurrence, leave: entry.leaveRequest }; }));
    }, []);
    var limit = (options && options.searchLimit) || 900;
    var explored = 0;
    var reachedLimit = false;
    var candidates = {};
    if (options && options.businessTime && affected.some(function (item) { return !isAllowedByBusinessTime(item.occurrence, options.businessTime); })) { return []; }
    affected.forEach(function (item) { candidates[item.occurrence.occurrenceId] = solveSingle(item.leave, item.occurrence, confirmedMoves, leaves, options).concat(solveCycles(item.leave, item.occurrence, confirmedMoves, leaves, options)); });
    affected.sort(function (left, right) { return candidates[left.occurrence.occurrenceId].length - candidates[right.occurrence.occurrenceId].length || dates.compareDates(left.occurrence.date, right.occurrence.date); });
    var results = [];
    function search(index, chosen, unresolved, used) {
      explored += 1;
      if (explored > limit) { reachedLimit = true; return; }
      if (index === affected.length) {
        var moves = chosen.reduce(function (all, plan) { return all.concat(plan.moves); }, []);
        results.push({ id: 'concurrent-' + Date.now() + '-' + results.length, status: 'draft', leaveRequestIds: leaves.map(function (leave) { return leave.id; }), moves: moves, unresolvedOccurrenceIds: unresolved.map(function (item) { return item.occurrence.occurrenceId; }), scoreSummary: summarize(chosen, moves, unresolved, reachedLimit, explored), explanation: { plans: chosen, leaveEntries: leaveEntries } });
        return;
      }
      var item = affected[index];
      candidates[item.occurrence.occurrenceId].forEach(function (plan) {
        var ids = plan.moves.map(function (move) { return move.occurrenceId; });
        var selected = chosen.reduce(function (all, plan) { return all.concat(plan.moves); }, []);
        var moves = (confirmedMoves || []).concat(selected, plan.moves);
        if (!ids.some(function (id) { return used[id]; }) && noConflicts(planDates({ moves: moves }), moves)) {
          var nextUsed = Object.assign({}, used); ids.forEach(function (id) { nextUsed[id] = true; });
          search(index + 1, chosen.concat([plan]), unresolved, nextUsed);
        }
      });
      search(index + 1, chosen, unresolved.concat([item]), used);
    }
    search(0, [], [], {});
    return finalizeSearchResults(results, reachedLimit, explored);
  }

  app.exchangeSolver = { createLeaveRequest: createLeaveRequest, leaveReasonLabel: leaveReasonLabel, solveSingle: solveSingle, solveCycles: solveCycles, solveBatch: solveBatch, solveConcurrent: solveConcurrent, noConflicts: noConflicts, maxConsecutive: maxConsecutive, occurrenceMove: occurrenceMove };
}(window.CourseScheduler));
