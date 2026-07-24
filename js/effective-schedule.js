(function (app) {
  'use strict';

  var data = app.model.data;
  var dateUtils = app.dateUtils;

  function isDateInTerm(date) {
    return Boolean(dateUtils.parseDate(date)) && dateUtils.compareDates(date, data.term.startDate) >= 0 && dateUtils.compareDates(date, data.term.endDate) <= 0;
  }

  function periodIndex(period) {
    return data.periods.map(function (item) { return item.id; }).indexOf(period);
  }

  function calendarException(date) {
    return (data.calendarExceptions || []).find(function (item) { return item.date === date; }) || null;
  }

  function dateScheduleInfo(date) {
    var exception = calendarException(date);
    var info = {
      date: date,
      exception: exception,
      isInTerm: isDateInTerm(date),
      isInstructional: false,
      weekday: null,
      label: '',
      isMakeupWorkday: Boolean(exception && exception.dayType === 'makeup_workday'),
      isCalendarClosure: Boolean(exception && ['holiday', 'no_class', 'exam', 'school_event'].indexOf(exception.dayType) !== -1)
    };
    if (!info.isInTerm) {
      info.label = '非本学期';
      return info;
    }
    if (info.isCalendarClosure) {
      info.label = exception.description || exception.dayType;
      return info;
    }
    if (exception && exception.weekdayOverride) {
      info.isInstructional = true;
      info.weekday = exception.weekdayOverride;
      info.label = exception.description || ('调休补课｜按' + exception.weekdayOverride + '课表');
      return info;
    }
    if (dateUtils.isWeekend(date)) {
      info.label = '周末无课';
      return info;
    }
    info.isInstructional = true;
    info.weekday = dateUtils.weekdayOf(date);
    return info;
  }

  function instructionalWeekday(date) {
    return dateScheduleInfo(date).weekday;
  }

  function isInstructionalDate(date) {
    return Boolean(instructionalWeekday(date));
  }

  function blockedForWeekday(weekday, period, grade) {
    return app.model.blockedSlot(weekday, period, grade);
  }

  function validateDatedRange(start, end) {
    if (!start || !end || !start.date || !start.period || !end.date || !end.period) {
      return { valid: false, message: '请选择完整的日期和节次。' };
    }
    if (!isDateInTerm(start.date) || !isDateInTerm(end.date) || periodIndex(start.period) === -1 || periodIndex(end.period) === -1) {
      return { valid: false, message: '日期或节次超出当前学期范围。' };
    }
    if (!isInstructionalDate(start.date) || !isInstructionalDate(end.date)) {
      return { valid: false, message: '开始或结束日期不是当前校历中的上课日。' };
    }
    if (dateUtils.compareDates(end.date, start.date) < 0 || (end.date === start.date && periodIndex(end.period) < periodIndex(start.period))) {
      return { valid: false, message: '结束日期和节次不能早于开始日期和节次。' };
    }
    return { valid: true };
  }

  function baseOccurrencesOn(date) {
    var weekday = instructionalWeekday(date);
    if (!weekday) { return []; }
    return data.courses.filter(function (course) {
      return course.weekday === weekday && !blockedForWeekday(weekday, course.period, course.grade);
    }).map(function (course) {
      return {
        occurrenceId: course.id + '@' + date,
        baseCourseId: course.id,
        date: date,
        weekday: weekday,
        period: course.period,
        teacher: course.teacher,
        subject: course.subject,
        grade: course.grade
      };
    });
  }

  function finalMoves(moves) {
    var latest = {};
    (moves || []).forEach(function (move) { latest[move.occurrenceId] = move; });
    return (moves || []).filter(function (move) { return latest[move.occurrenceId] === move; });
  }

  function applicableMoves(moves) {
    return finalMoves(moves).filter(function (move) { return isInstructionalDate(move.toDate); });
  }

  function calendarMoveConflictsOn(date, moves) {
    if (isInstructionalDate(date)) { return []; }
    return finalMoves(moves).filter(function (move) { return move.toDate === date; });
  }

  function occurrenceOrigin(occurrence) {
    if (!occurrence || !occurrence.occurrenceId) { return null; }
    var separator = occurrence.occurrenceId.lastIndexOf('@');
    var baseCourseId = occurrence.baseCourseId || (separator === -1 ? occurrence.occurrenceId : occurrence.occurrenceId.slice(0, separator));
    var baseCourse = data.courses.find(function (course) { return course.id === baseCourseId; });
    if (!baseCourse || separator === -1 || !occurrence.occurrenceId.slice(separator + 1)) { return null; }
    return { date: occurrence.occurrenceId.slice(separator + 1), period: baseCourse.period };
  }

  function isAtOriginalSlot(occurrence, date, period) {
    var origin = occurrenceOrigin(occurrence);
    return Boolean(origin && origin.date === date && origin.period === period);
  }

  function blockedSlotInfo(date, period, grade) {
    var exception = calendarException(date);
    if (!instructionalWeekday(date)) {
      return { blocked: true, label: exception && (exception.description || exception.dayType) || '非上课日' };
    }
    var weekday = instructionalWeekday(date);
    if (app.model.isFridayMeeting(weekday, period)) {
      return { blocked: true, label: '班会课' };
    }
    var periodRecord = data.periods.find(function (item) { return item.id === period; });
    if (!periodRecord || periodRecord.allowsOrdinaryCourse === false) {
      return { blocked: true, label: periodRecord && periodRecord.name || '禁用时段' };
    }
    var slot = (data.unavailableSlots || []).find(function (item) {
      return item.weekday === weekday && item.period === period &&
        (item.grade === 'ALL' || (grade && item.grade === grade));
    });
    return slot ? { blocked: true, label: slot.label || '禁用时段' } : { blocked: false, label: '' };
  }

  function isBlockedSlot(date, period, grade) {
    return blockedSlotInfo(date, period, grade).blocked;
  }

  function getEffectiveOccurrencesOn(date, moves) {
    if (!isInstructionalDate(date)) { return []; }
    var appliedMoves = applicableMoves(moves || []);
    var result = baseOccurrencesOn(date).filter(function (occurrence) {
      return !appliedMoves.some(function (move) { return move.occurrenceId === occurrence.occurrenceId; });
    });
    appliedMoves.filter(function (move) { return move.toDate === date; }).forEach(function (move) {
      result.push({ occurrenceId: move.occurrenceId, baseCourseId: move.baseCourseId, date: move.toDate, weekday: instructionalWeekday(move.toDate), period: move.toPeriod, teacher: move.teacher, subject: move.subject, grade: move.grade });
    });
    return result.sort(function (left, right) { return periodIndex(left.period) - periodIndex(right.period); });
  }

  function getOccurrence(occurrenceId, moves) {
    var parts = occurrenceId.split('@');
    var baseCourse = data.courses.find(function (course) { return course.id === parts[0]; });
    if (!baseCourse || !parts[1]) { return null; }
    var moved = applicableMoves(moves).find(function (move) { return move.occurrenceId === occurrenceId; });
    return {
      occurrenceId: occurrenceId, baseCourseId: baseCourse.id, date: moved ? moved.toDate : parts[1], weekday: instructionalWeekday(moved ? moved.toDate : parts[1]), period: moved ? moved.toPeriod : baseCourse.period,
      teacher: baseCourse.teacher, subject: baseCourse.subject, grade: baseCourse.grade
    };
  }

  function getTeacherOccurrences(teacher, date, moves) {
    return getEffectiveOccurrencesOn(date, moves).filter(function (item) { return item.teacher === teacher; });
  }

  function getGradeOccurrences(grade, date, moves) {
    return getEffectiveOccurrencesOn(date, moves).filter(function (item) { return item.grade === grade; });
  }

  function unresolvedMap(unresolvedOccurrenceIds) {
    var result = {};
    (unresolvedOccurrenceIds || []).forEach(function (id) { result[id] = true; });
    return result;
  }

  function getTeacherSlotProjection(teacherId, date, period, moves, unresolvedOccurrenceIds) {
    var weekday = instructionalWeekday(date);
    var planned = data.courses.find(function (course) {
      return course.weekday === weekday && course.period === period && course.teacher === teacherId;
    });
    if (isBlockedSlot(date, period, planned && planned.grade)) {
      return { status: 'blocked', actual: null, original: null, label: blockedSlotInfo(date, period, planned && planned.grade).label };
    }

    var appliedMoves = applicableMoves(moves);
    var original = baseOccurrencesOn(date).find(function (occurrence) {
      return occurrence.teacher === teacherId && occurrence.period === period;
    }) || null;

    if (original) {
      var originalEffective = getOccurrence(original.occurrenceId, appliedMoves);
      if (originalEffective && originalEffective.date === date && originalEffective.period === period) {
        if (unresolvedMap(unresolvedOccurrenceIds)[original.occurrenceId]) {
          return { status: 'leave_unresolved', actual: originalEffective, original: original };
        }
        return { status: 'normal', actual: originalEffective, original: original };
      }

      var replacementMove = appliedMoves.find(function (move) {
        if (move.occurrenceId === original.occurrenceId || move.toDate !== date || move.toPeriod !== period) { return false; }
        var replacement = getOccurrence(move.occurrenceId, appliedMoves);
        return Boolean(replacement && replacement.grade === original.grade);
      });
      var replacement = replacementMove ? getOccurrence(replacementMove.occurrenceId, appliedMoves) : null;
      if (replacement && replacement.teacher === teacherId) {
        return { status: isAtOriginalSlot(replacement, date, period) ? 'normal' : 'moved_in', actual: replacement, original: original };
      }
      return { status: 'original_slot_reassigned', actual: replacement, original: original };
    }

    var actual = getTeacherOccurrences(teacherId, date, appliedMoves).find(function (occurrence) {
      return occurrence.period === period;
    }) || null;
    if (!actual) {
      return { status: 'no_class', actual: null, original: null };
    }
    return { status: isAtOriginalSlot(actual, date, period) ? 'normal' : 'moved_in', actual: actual, original: null };
  }

  function getGradeSlotProjection(grade, date, period, moves, unresolvedOccurrenceIds) {
    if (isBlockedSlot(date, period, grade)) {
      return { status: 'blocked', actual: null, original: null, label: blockedSlotInfo(date, period, grade).label };
    }

    var original = baseOccurrencesOn(date).find(function (occurrence) {
      return occurrence.grade === grade && occurrence.period === period;
    }) || null;
    var actual = getGradeOccurrences(grade, date, moves).find(function (occurrence) {
      return occurrence.period === period;
    }) || null;
    if (!actual) {
      return { status: 'no_class', actual: null, original: original };
    }
    if (original && unresolvedMap(unresolvedOccurrenceIds)[original.occurrenceId]) {
      return { status: 'leave_unresolved', actual: actual, original: original };
    }
    return { status: isAtOriginalSlot(actual, date, period) ? 'normal' : 'moved_in', actual: actual, original: original };
  }

  function getOccurrenceAt(teacher, date, period, moves) {
    return getTeacherOccurrences(teacher, date, moves).find(function (item) { return item.period === period; }) || null;
  }

  function isTeacherFreeAt(teacher, date, period, moves, grade) {
    return isInstructionalDate(date) && !isBlockedSlot(date, period, grade) && !getOccurrenceAt(teacher, date, period, moves);
  }

  function getOccurrencesInRange(start, end, moves) {
    var validation = validateDatedRange(start, end);
    if (!validation.valid) { return validation; }
    var occurrences = [];
    var date = start.date;
    while (dateUtils.compareDates(date, end.date) <= 0) {
      if (isInstructionalDate(date)) {
        getEffectiveOccurrencesOn(date, moves).forEach(function (item) {
          if ((date !== start.date || periodIndex(item.period) >= periodIndex(start.period)) && (date !== end.date || periodIndex(item.period) <= periodIndex(end.period))) {
            occurrences.push(item);
          }
        });
      }
      date = dateUtils.addDays(date, 1);
    }
    return { valid: true, occurrences: occurrences };
  }

  app.effectiveSchedule = { isDateInTerm: isDateInTerm, periodIndex: periodIndex, calendarException: calendarException, dateScheduleInfo: dateScheduleInfo, instructionalWeekday: instructionalWeekday, isInstructionalDate: isInstructionalDate, blockedSlotInfo: blockedSlotInfo, isBlockedSlot: isBlockedSlot, validateDatedRange: validateDatedRange, baseOccurrencesOn: baseOccurrencesOn, applicableMoves: applicableMoves, calendarMoveConflictsOn: calendarMoveConflictsOn, getEffectiveOccurrencesOn: getEffectiveOccurrencesOn, getOccurrence: getOccurrence, getTeacherOccurrences: getTeacherOccurrences, getGradeOccurrences: getGradeOccurrences, getTeacherSlotProjection: getTeacherSlotProjection, getGradeSlotProjection: getGradeSlotProjection, getOccurrenceAt: getOccurrenceAt, isTeacherFreeAt: isTeacherFreeAt, getOccurrencesInRange: getOccurrencesInRange };
}(window.CourseScheduler));
