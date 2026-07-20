(function (app) {
  'use strict';

  var model = app.model;
  var data = model.data;

  function continuityGroup(period) {
    return period.continuousGroup || (period.startTime < '12:00' ? 'morning' : 'afternoon');
  }

  function calculateWorkloadScore(teacherId, weekday, period) {
    if (!model.getTeacher(teacherId)) {
      return 100;
    }
    var dayCourses = data.periods.filter(function (item) {
      return Boolean(model.getCourseForTeacher(teacherId, weekday, item.id));
    }).length;
    var score = dayCourses * 2;
    var periodIndex = data.periods.map(function (item) { return item.id; }).indexOf(period);

    var currentPeriod = data.periods[periodIndex];
    var previousPeriod = periodIndex > 0 ? data.periods[periodIndex - 1] : null;
    var nextPeriod = periodIndex >= 0 && periodIndex < data.periods.length - 1 ? data.periods[periodIndex + 1] : null;
    if (previousPeriod && continuityGroup(previousPeriod) === continuityGroup(currentPeriod) && model.getCourseForTeacher(teacherId, weekday, previousPeriod.id)) {
      score += 5;
    }
    if (nextPeriod && continuityGroup(nextPeriod) === continuityGroup(currentPeriod) && model.getCourseForTeacher(teacherId, weekday, nextPeriod.id)) {
      score += 5;
    }
    score -= model.getFreeSlots(teacherId).filter(function (slot) { return slot.weekday === weekday; }).length;
    return Math.max(1, score);
  }

  function getWorkloadDescription(teacherId, weekday, targetPeriod) {
    var rows = data.periods.map(function (period) {
      var course = model.getCourseForTeacher(teacherId, weekday, period.id);
      var status = course ? course.subject + '（' + course.grade + '）' : (model.isFridayMeeting(weekday, period.id) ? '班会课' : '空闲');
      return { period: period.id, status: status, selected: period.id === targetPeriod };
    });
    return rows;
  }

  app.scoring = { calculateWorkloadScore: calculateWorkloadScore, getWorkloadDescription: getWorkloadDescription };
}(window.CourseScheduler));
