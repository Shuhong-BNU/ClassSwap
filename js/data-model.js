(function (app) {
  'use strict';

  var data = app.initialData;
  var initialSnapshot = JSON.parse(JSON.stringify(app.initialData));
  var teacherById = {};
  var courseByTeacherSlot = {};
  var courseByGradeSlot = {};
  var capabilityByTeacher = {};
  var periodById = {};
  var blockedAllBySlot = {};
  var blockedGradeBySlot = {};

  function slotKey(first, weekday, period) {
    return first + '|' + weekday + '|' + period;
  }

  function isFridayMeeting(weekday, period) {
    var record = periodById[period];
    return weekday === '星期五' && Boolean(period === '第五节' || (record && (record.name === '第五节' || Number(record.order) === 5)));
  }

  function periodAllowsOrdinaryCourse(period) {
    var record = periodById[period];
    return Boolean(record && record.allowsOrdinaryCourse !== false);
  }

  function blockedSlot(weekday, period, grade) {
    if (isFridayMeeting(weekday, period) || !periodAllowsOrdinaryCourse(period)) { return true; }
    var key = weekday + '|' + period;
    return Boolean(blockedAllBySlot[key] || (grade && blockedGradeBySlot[key + '|' + grade]));
  }

  function hasWeekday(weekday) {
    return data.weekdays.indexOf(weekday) !== -1;
  }

  function hasPeriod(period) {
    return data.periods.some(function (item) { return item.id === period; });
  }

  function buildIndexes() {
    teacherById = {};
    courseByTeacherSlot = {};
    courseByGradeSlot = {};
    capabilityByTeacher = {};
    periodById = {};
    blockedAllBySlot = {};
    blockedGradeBySlot = {};
    data.periods.forEach(function (period) { periodById[period.id] = period; });
    (data.unavailableSlots || []).forEach(function (slot) {
      var key = slot.weekday + '|' + slot.period;
      if (slot.grade === 'ALL') { blockedAllBySlot[key] = slot; }
      else { blockedGradeBySlot[key + '|' + slot.grade] = slot; }
    });
    data.teachers.forEach(function (teacher) {
      teacherById[teacher.id] = teacher;
      capabilityByTeacher[teacher.id] = { subjects: [], grades: [] };
    });

    data.courses.forEach(function (item) {
      var teacherKey = slotKey(item.teacher, item.weekday, item.period);
      var gradeKey = slotKey(item.grade, item.weekday, item.period);
      courseByTeacherSlot[teacherKey] = item;
      courseByGradeSlot[gradeKey] = item;
      addUnique(capabilityByTeacher[item.teacher].subjects, item.subject);
      addUnique(capabilityByTeacher[item.teacher].grades, item.grade);
    });

  }

  function addUnique(items, value) {
    if (items.indexOf(value) === -1) {
      items.push(value);
    }
  }

  function getTeacher(teacherId) {
    return teacherById[teacherId] || null;
  }

  function subjectName(subjectId) {
    return data.subjectNames && data.subjectNames[subjectId] || subjectId;
  }

  function gradeName(gradeId) {
    return data.gradeNames && data.gradeNames[gradeId] || gradeId;
  }

  function getCourseForTeacher(teacherId, weekday, period) {
    return courseByTeacherSlot[slotKey(teacherId, weekday, period)] || null;
  }

  function getCourseForGrade(grade, weekday, period) {
    return courseByGradeSlot[slotKey(grade, weekday, period)] || null;
  }

  function getTeacherCourses(teacherId) {
    return data.courses.filter(function (item) { return item.teacher === teacherId; });
  }

  function getTeacherCapabilities(teacherId) {
    var capabilities = capabilityByTeacher[teacherId];
    var teacher = getTeacher(teacherId);
    if (!capabilities || !teacher) {
      return null;
    }
    return {
      subjects: capabilities.subjects.concat(teacher.additionalCapabilities.subjects.filter(function (subject) {
        return capabilities.subjects.indexOf(subject) === -1;
      })),
      grades: capabilities.grades.concat(teacher.additionalCapabilities.grades.filter(function (grade) {
        return capabilities.grades.indexOf(grade) === -1;
      }))
    };
  }

  function addTeacher(teacher) {
    if (!teacher || !teacher.id || !teacher.name || getTeacher(teacher.id)) {
      return false;
    }
    var record = {
      id: teacher.id,
      name: teacher.name,
      active: teacher.active !== false,
      additionalCapabilities: {
        subjects: (teacher.additionalCapabilities && teacher.additionalCapabilities.subjects || []).slice(),
        grades: (teacher.additionalCapabilities && teacher.additionalCapabilities.grades || []).slice()
      }
    };
    data.teachers.push(record);
    teacherById[record.id] = record;
    capabilityByTeacher[record.id] = { subjects: [], grades: [] };
    return true;
  }

  function setTeacherActive(teacherId, active) {
    var teacher = getTeacher(teacherId);
    if (!teacher) {
      return false;
    }
    teacher.active = Boolean(active);
    return true;
  }

  function addTeacherCapability(teacherId, type, value) {
    var teacher = getTeacher(teacherId);
    if (!teacher || (type !== 'subjects' && type !== 'grades') || !value) {
      return false;
    }
    addUnique(teacher.additionalCapabilities[type], value);
    return true;
  }

  function removeTeacherCapability(teacherId, type, value) {
    var teacher = getTeacher(teacherId);
    if (!teacher || (type !== 'subjects' && type !== 'grades')) { return false; }
    teacher.additionalCapabilities[type] = teacher.additionalCapabilities[type].filter(function (item) { return item !== value; });
    return true;
  }

  function renameTeacher(teacherId, name) {
    var teacher = getTeacher(teacherId);
    if (!teacher || !name) { return false; }
    teacher.name = name;
    return true;
  }

  function applyTeacherState(records) {
    if (!Array.isArray(records)) { return false; }
    records.forEach(function (record) {
      var teacher = getTeacher(record.id);
      if (teacher) {
        teacher.name = record.name || teacher.name;
        teacher.active = record.active !== false;
        teacher.additionalCapabilities = {
          subjects: (record.additionalCapabilities && record.additionalCapabilities.subjects || []).slice(),
          grades: (record.additionalCapabilities && record.additionalCapabilities.grades || []).slice()
        };
      } else if (record.id && record.name) {
        addTeacher(record);
      }
    });
    return true;
  }

  function hydrate(records) {
    if (!records || !Array.isArray(records.teachers) || !Array.isArray(records.courses) ||
        !Array.isArray(records.weekdays) || !Array.isArray(records.periods) ||
        !Array.isArray(records.subjects) || !Array.isArray(records.grades)) { return false; }
    var teacherIds = {};
    if (!records.teachers.every(function (teacher) {
      if (!teacher || !teacher.id || !teacher.name || teacherIds[teacher.id]) { return false; }
      teacherIds[teacher.id] = true;
      return true;
    }) || !records.courses.every(function (course) {
      return course && teacherIds[course.teacher];
    })) { return false; }
    Object.keys(data).forEach(function (key) { delete data[key]; });
    Object.keys(records).forEach(function (key) {
      data[key] = JSON.parse(JSON.stringify(records[key]));
    });
    data.teachers.forEach(function (teacher) {
      teacher.additionalCapabilities = teacher.additionalCapabilities || { subjects: [], grades: [] };
    });
    buildIndexes();
    return true;
  }

  function getInitialData() {
    return JSON.parse(JSON.stringify(initialSnapshot));
  }

  function teachesGradeThisTerm(teacherId, grade) {
    var capabilities = capabilityByTeacher[teacherId];
    return Boolean(capabilities && capabilities.grades.indexOf(grade) !== -1);
  }

  function isOrdinaryCourseSlot(weekday, period, grade) {
    return hasWeekday(weekday) && hasPeriod(period) && !blockedSlot(weekday, period, grade);
  }

  function isTeacherFree(teacherId, weekday, period) {
    return Boolean(getTeacher(teacherId)) && isOrdinaryCourseSlot(weekday, period) && !getCourseForTeacher(teacherId, weekday, period);
  }

  function getFreeSlots(teacherId) {
    var slots = [];
    data.weekdays.forEach(function (weekday) {
      data.periods.forEach(function (period) {
        if (isTeacherFree(teacherId, weekday, period.id)) {
          slots.push({ weekday: weekday, period: period.id });
        }
      });
    });
    return slots;
  }

  function validateCourse(item) {
    return Boolean(
      item && getTeacher(item.teacher) && data.subjects.indexOf(item.subject) !== -1 &&
      data.grades.indexOf(item.grade) !== -1 && hasWeekday(item.weekday) && hasPeriod(item.period) &&
      isOrdinaryCourseSlot(item.weekday, item.period, item.grade)
    );
  }

  buildIndexes();

  app.model = {
    data: data,
    getTeacher: getTeacher,
    subjectName: subjectName,
    gradeName: gradeName,
    getCourseForTeacher: getCourseForTeacher,
    getCourseForGrade: getCourseForGrade,
    getTeacherCourses: getTeacherCourses,
    getTeacherCapabilities: getTeacherCapabilities,
    addTeacher: addTeacher,
    setTeacherActive: setTeacherActive,
    addTeacherCapability: addTeacherCapability,
    removeTeacherCapability: removeTeacherCapability,
    renameTeacher: renameTeacher,
    applyTeacherState: applyTeacherState,
    hydrate: hydrate,
    getInitialData: getInitialData,
    teachesGradeThisTerm: teachesGradeThisTerm,
    isFridayMeeting: isFridayMeeting,
    blockedSlot: blockedSlot,
    isOrdinaryCourseSlot: isOrdinaryCourseSlot,
    isTeacherFree: isTeacherFree,
    getFreeSlots: getFreeSlots,
    validateCourse: validateCourse,
    slotKey: slotKey
  };
}(window.CourseScheduler));
