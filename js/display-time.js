(function (app) {
  'use strict';

  function pad(value) { return String(value).padStart(2, '0'); }

  function invalidValue() { return '时间未知'; }

  function localParts(timestamp) {
    if (typeof timestamp !== 'string') { return null; }
    var match = /^(\d{4})-(\d{2})-(\d{2})[T\s](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?$/.exec(timestamp);
    if (!match) { return null; }
    return { year: match[1], month: match[2], day: match[3], hour: match[4], minute: match[5], second: match[6] || '00' };
  }

  function instantDate(timestamp) {
    if (timestamp instanceof Date) {
      return Number.isNaN(timestamp.getTime()) ? null : new Date(timestamp.getTime());
    }
    if (typeof timestamp !== 'string' && typeof timestamp !== 'number') { return null; }
    if (typeof timestamp === 'string' && !/(?:Z|[+-]\d{2}:?\d{2})$/i.test(timestamp)) { return null; }
    var date = new Date(timestamp);
    return Number.isNaN(date.getTime()) ? null : date;
  }

  function formatParts(timestamp) {
    var legacy = localParts(timestamp);
    if (legacy) { return legacy; }
    var date = instantDate(timestamp);
    if (!date) { return null; }
    try {
      var parts = new Intl.DateTimeFormat('zh-CN', {
        timeZone: 'Asia/Shanghai',
        year: 'numeric', month: '2-digit', day: '2-digit',
        hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'
      }).formatToParts(date);
      var values = {};
      parts.forEach(function (part) { values[part.type] = part.value; });
      if (values.year && values.month && values.day && values.hour && values.minute && values.second) {
        return values;
      }
    } catch (_error) {
      // Older runtimes can still safely format a UTC instant by applying UTC+08:00.
    }
    var beijing = new Date(date.getTime() + 8 * 60 * 60 * 1000);
    return {
      year: String(beijing.getUTCFullYear()), month: pad(beijing.getUTCMonth() + 1), day: pad(beijing.getUTCDate()),
      hour: pad(beijing.getUTCHours()), minute: pad(beijing.getUTCMinutes()), second: pad(beijing.getUTCSeconds())
    };
  }

  function formatBeijingMinute(timestamp) {
    var parts = formatParts(timestamp);
    return parts ? parts.year + '-' + parts.month + '-' + parts.day + ' ' + parts.hour + ':' + parts.minute : invalidValue();
  }

  function formatBeijingDateTime(timestamp) {
    var parts = formatParts(timestamp);
    return parts ? formatBeijingMinute(timestamp) + ':' + parts.second : invalidValue();
  }

  function formatBeijingAuditTime(timestamp) {
    var value = formatBeijingDateTime(timestamp);
    return value === invalidValue() ? value : value + '（北京时间）';
  }

  function formatVersionLabel(versionNumber, timestamp) {
    var minute = formatBeijingMinute(timestamp);
    return minute === invalidValue() ? String(versionNumber || '版本未知') : minute + '（' + String(versionNumber || '版本未知') + '）';
  }

  app.displayTime = {
    formatBeijingMinute: formatBeijingMinute,
    formatBeijingDateTime: formatBeijingDateTime,
    formatBeijingAuditTime: formatBeijingAuditTime,
    formatVersionLabel: formatVersionLabel
  };
}(window.CourseScheduler));
