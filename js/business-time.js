(function (app) {
  'use strict';

  function pad(value) { return String(value).padStart(2, '0'); }

  function systemValue(now) {
    var date = now || new Date();
    var formatted = app.displayTime && app.displayTime.formatBeijingMinute(date);
    if (formatted && formatted !== '时间未知') {
      return { mode: 'system', date: formatted.slice(0, 10), time: formatted.slice(11), warning: false };
    }
    return {
      mode: 'system',
      date: date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate()),
      time: pad(date.getHours()) + ':' + pad(date.getMinutes()),
      warning: false
    };
  }

  function isValidDate(value) {
    var match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value || '');
    if (!match) { return false; }
    var year = Number(match[1]); var month = Number(match[2]); var day = Number(match[3]);
    if (year < 1000 || month < 1 || month > 12 || day < 1) { return false; }
    var date = new Date(year, month - 1, day);
    return date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day;
  }

  function isValidTime(value) {
    var match = /^(\d{2}):(\d{2})$/.exec(value || '');
    if (!match) { return false; }
    return Number(match[1]) <= 23 && Number(match[2]) <= 59;
  }

  function isValidManualParts(date, time) {
    return isValidDate(date) && isValidTime(time);
  }

  function normalize(config) {
    var value = config || {};
    return { mode: value.mode === 'manual' && isValidManualParts(value.manualDate, value.manualTime) ? 'manual' : 'system', manualDate: value.manualDate || '', manualTime: value.manualTime || '' };
  }

  function isValidManual(config) {
    var value = config || {};
    return value.mode === 'manual' && isValidManualParts(value.manualDate, value.manualTime);
  }

  function current(config, now) {
    var value = normalize(config);
    if (value.mode === 'manual') { return { mode: 'manual', date: value.manualDate, time: value.manualTime, warning: true }; }
    return systemValue(now);
  }

  function occurrenceStart(occurrence, periods) {
    var period = (periods || []).find(function (item) { return item.id === occurrence.period; });
    return period && period.startTime ? occurrence.date + 'T' + period.startTime : null;
  }

  function isOccurrenceStartAllowed(occurrence, config, periods, now) {
    var start = occurrenceStart(occurrence, periods);
    if (!start) { return false; }
    var value = current(config, now);
    return start > value.date + 'T' + value.time;
  }

  app.businessTime = { normalize: normalize, current: current, isValidManual: isValidManual, occurrenceStart: occurrenceStart, isOccurrenceStartAllowed: isOccurrenceStartAllowed };
}(window.CourseScheduler));
