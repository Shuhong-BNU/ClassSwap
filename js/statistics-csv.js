(function (app) {
  'use strict';

  function escapeCell(value) {
    var text = value === null || value === undefined ? '' : String(value);
    return '"' + text.replace(/"/g, '""') + '"';
  }

  function build(columns, rows) {
    var lines = [columns.map(function (column) { return escapeCell(column.label); }).join(',')];
    rows.forEach(function (row) {
      lines.push(columns.map(function (column) { return escapeCell(row[column.key]); }).join(','));
    });
    return '\ufeff' + lines.join('\r\n') + '\r\n';
  }

  function filename(filters, suffix) {
    return [filters.semester_id, filters.start_date, filters.end_date, suffix].join('_') + '.csv';
  }

  app.statisticsCsv = { build: build, filename: filename };
}(window.CourseScheduler));
