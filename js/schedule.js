(function (app) {
  'use strict';

  var model = app.model;
  var data = model.data;

  function getSlotOrder(weekday, period) {
    var dayIndex = data.weekdays.indexOf(weekday);
    var periodIndex = data.periods.map(function (item) { return item.id; }).indexOf(period);
    if (dayIndex === -1 || periodIndex === -1) {
      return -1;
    }
    return dayIndex * data.periods.length + periodIndex;
  }

  function validateRange(start, end) {
    if (!start || !end || !start.weekday || !start.period || !end.weekday || !end.period) {
      return { valid: false, message: '请选择完整的时间范围。' };
    }
    if (getSlotOrder(start.weekday, start.period) === -1 || getSlotOrder(end.weekday, end.period) === -1) {
      return { valid: false, message: '时间范围包含无效的星期或节次。' };
    }
    if (getSlotOrder(end.weekday, end.period) < getSlotOrder(start.weekday, start.period)) {
      return { valid: false, message: '结束时间不能早于开始时间。' };
    }
    return { valid: true };
  }

  function expandRange(start, end) {
    var validation = validateRange(start, end);
    if (!validation.valid) {
      return validation;
    }
    var slots = [];
    var startOrder = getSlotOrder(start.weekday, start.period);
    var endOrder = getSlotOrder(end.weekday, end.period);
    for (var order = startOrder; order <= endOrder; order += 1) {
      var weekday = data.weekdays[Math.floor(order / data.periods.length)];
      var period = data.periods[order % data.periods.length].id;
      slots.push({ weekday: weekday, period: period });
    }
    return { valid: true, slots: slots };
  }

  function addUniqueSlots(currentSlots, newSlots) {
    var result = currentSlots.slice();
    var added = 0;
    newSlots.forEach(function (slot) {
      var exists = result.some(function (item) {
        return item.weekday === slot.weekday && item.period === slot.period;
      });
      if (!exists) {
        result.push(slot);
        added += 1;
      }
    });
    result.sort(function (left, right) {
      return getSlotOrder(left.weekday, left.period) - getSlotOrder(right.weekday, right.period);
    });
    return { slots: result, added: added };
  }

  function getAffectedCourses(teacherId, slots) {
    return slots.map(function (slot) {
      return model.getCourseForTeacher(teacherId, slot.weekday, slot.period);
    }).filter(Boolean);
  }

  app.schedule = {
    getSlotOrder: getSlotOrder,
    validateRange: validateRange,
    expandRange: expandRange,
    addUniqueSlots: addUniqueSlots,
    getAffectedCourses: getAffectedCourses
  };
}(window.CourseScheduler));
