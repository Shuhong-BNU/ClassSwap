(function (app) {
  'use strict';
  function cell(value) { return '"' + String(value == null ? '' : value).replace(/"/g, '""') + '"'; }
  function build(columns, rows) {
    var lines = [columns.map(function (column) { return cell(column.label); }).join(',')];
    rows.forEach(function (row) { lines.push(columns.map(function (column) { return cell(row[column.key]); }).join(',')); });
    return '\ufeff' + lines.join('\r\n') + '\r\n';
  }
  app.statisticsCsv = { build: build };
}(window.CourseScheduler));
