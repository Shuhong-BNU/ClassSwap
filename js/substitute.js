(function (app) {
  'use strict';

  var model = app.model;
  var scoring = app.scoring;

  function findCandidates(leaveTeacherId, affectedCourses) {
    var result = {};
    affectedCourses.forEach(function (course) {
      var key = model.slotKey(course.grade, course.weekday, course.period);
      result[key] = app.model.data.teachers.filter(function (teacher) {
        return teacher.id !== leaveTeacherId && teacher.active &&
          model.teachesGradeThisTerm(teacher.id, course.grade) &&
          model.isTeacherFree(teacher.id, course.weekday, course.period);
      }).map(function (teacher) {
        return {
          teacher: teacher,
          score: scoring.calculateWorkloadScore(teacher.id, course.weekday, course.period),
          daySchedule: scoring.getWorkloadDescription(teacher.id, course.weekday, course.period)
        };
      }).sort(function (left, right) { return left.score - right.score || left.teacher.name.localeCompare(right.teacher.name, 'zh-CN'); });
    });
    return result;
  }

  function getKey(course) {
    return model.slotKey(course.grade, course.weekday, course.period);
  }

  app.substitute = { findCandidates: findCandidates, getKey: getKey };
}(window.CourseScheduler));
