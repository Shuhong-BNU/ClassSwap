(function (app) {
  'use strict';

  function pad(value) { return String(value).padStart(2, '0'); }

  function invalidValue() { return '时间未知'; }

  function toDate(timestamp) {
    if (timestamp instanceof Date) {
      return Number.isNaN(timestamp.getTime()) ? null : new Date(timestamp.getTime());
    }
    if (typeof timestamp !== 'string' && typeof timestamp !== 'number') { return null; }
    var date = new Date(timestamp);
    return Number.isNaN(date.getTime()) ? null : date;
  }

  function formatBeijingDateTime(timestamp) {
    var date = toDate(timestamp);
    if (!date) { return invalidValue(); }
    try {
      var parts = new Intl.DateTimeFormat('zh-CN', {
        timeZone: 'Asia/Shanghai',
        year: 'numeric', month: '2-digit', day: '2-digit',
        hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'
      }).formatToParts(date);
      var values = {};
      parts.forEach(function (part) { values[part.type] = part.value; });
      if (values.year && values.month && values.day && values.hour && values.minute && values.second) {
        return values.year + '-' + values.month + '-' + values.day + ' ' + values.hour + ':' + values.minute + ':' + values.second;
      }
    } catch (_error) {
      // Older runtimes can still safely format a UTC instant by applying UTC+08:00.
    }
    var beijing = new Date(date.getTime() + 8 * 60 * 60 * 1000);
    return beijing.getUTCFullYear() + '-' + pad(beijing.getUTCMonth() + 1) + '-' + pad(beijing.getUTCDate()) + ' ' + pad(beijing.getUTCHours()) + ':' + pad(beijing.getUTCMinutes()) + ':' + pad(beijing.getUTCSeconds());
  }

  app.displayTime = { formatBeijingDateTime: formatBeijingDateTime };
}(window.CourseScheduler));
