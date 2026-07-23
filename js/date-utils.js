(function (app) {
  'use strict';

  var weekdayNames = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'];

  function parseDate(value) {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
      return null;
    }
    var parts = value.split('-').map(Number);
    var date = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2]));
    return date.getUTCFullYear() === parts[0] && date.getUTCMonth() === parts[1] - 1 && date.getUTCDate() === parts[2] ? date : null;
  }

  function formatDate(date) {
    return date.getUTCFullYear() + '-' + String(date.getUTCMonth() + 1).padStart(2, '0') + '-' + String(date.getUTCDate()).padStart(2, '0');
  }

  function weekdayOf(dateValue) {
    var date = typeof dateValue === 'string' ? parseDate(dateValue) : dateValue;
    return date ? weekdayNames[date.getUTCDay()] : null;
  }

  function compareDates(left, right) {
    return left < right ? -1 : left > right ? 1 : 0;
  }

  function addDays(dateValue, days) {
    var date = parseDate(dateValue);
    if (!date) { return null; }
    date.setUTCDate(date.getUTCDate() + days);
    return formatDate(date);
  }

  function daysBetween(left, right) {
    var start = parseDate(left);
    var end = parseDate(right);
    return !start || !end ? null : Math.round((end.getTime() - start.getTime()) / 86400000);
  }

  function isWeekend(dateValue) {
    var weekday = weekdayOf(dateValue);
    return weekday === '星期六' || weekday === '星期日';
  }

  function isSameWeek(left, right) {
    var leftDate = parseDate(left);
    var rightDate = parseDate(right);
    if (!leftDate || !rightDate) { return false; }
    var mondayOffset = (leftDate.getUTCDay() + 6) % 7;
    leftDate.setUTCDate(leftDate.getUTCDate() - mondayOffset);
    var rightOffset = (rightDate.getUTCDay() + 6) % 7;
    rightDate.setUTCDate(rightDate.getUTCDate() - rightOffset);
    return formatDate(leftDate) === formatDate(rightDate);
  }

  function mondayOf(value) {
    var date = parseDate(value);
    if (!date) { return null; }
    date.setUTCDate(date.getUTCDate() - ((date.getUTCDay() + 6) % 7));
    return formatDate(date);
  }

  app.dateUtils = { parseDate: parseDate, formatDate: formatDate, weekdayOf: weekdayOf, compareDates: compareDates, addDays: addDays, daysBetween: daysBetween, isWeekend: isWeekend, isSameWeek: isSameWeek, mondayOf: mondayOf };
}(window.CourseScheduler));
