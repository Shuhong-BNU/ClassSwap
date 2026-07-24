(function (app) {
  'use strict';

  function showBootstrapFailure(error) {
    var message = error && error.message || '页面初始化失败，请刷新页面后重试。';
    var banner = document.getElementById('runtimeModeBanner');
    if (banner) {
      banner.textContent = message;
      banner.className = 'runtime-banner error';
      banner.hidden = false;
    }
    ['weeklyScheduleResult', 'existingSemestersList'].forEach(function (id) {
      var container = document.getElementById(id);
      if (container) { container.textContent = '页面初始化失败，请刷新页面后重试。'; }
    });
    var storageMessage = document.getElementById('storageMessage');
    if (storageMessage) {
      storageMessage.textContent = message;
      storageMessage.className = 'status-chip status-error';
    }
    Array.from(document.querySelectorAll('button, input, select')).forEach(function (control) {
      control.disabled = true;
    });
  }

  async function bootstrap() {
    var ui = app.ui;
    var model = app.model;
    var adapter = app.storageAdapter;
    var state;
    var leaveBatch = [];
    var currentPlans = [];
    var selectedPlan = null;
    var committedSnapshot = null;
    var semesterImportJobId = null;
    var semesterImportTarget = null;
    var semesterImportWarningCount = 0;
    var semesterLooseFiles = {};
    var semesterActivation = null;
    var semesterCatalog = [];
    var hasActiveSemester = true;
    var statisticsData = null;
    var statisticsSort = { leave: { key: 'affected_periods', direction: -1 }, collaboration: { key: 'adjusted_periods', direction: -1 }, ledger: { key: 'created_at_utc', direction: -1 } };
    var ledgerBatchFilter = '';
    var ledgerFocusLeaveIds = [];
    var ledgerFocusPending = false;
    var expandedLedgerLeaveIds = {};
    var statisticsColumns = {
      ledger: [
        { key: 'batch_label', label: '批次' }, { key: 'teacher_name', label: '教师' }, { key: 'leave_type_label', label: '请假性质' }, { key: 'reason_label', label: '请假原因' }, { key: 'notes', label: '备注' }, { key: 'start_display', label: '开始时间' }, { key: 'end_display', label: '结束时间' }, { key: 'absence_days', label: '缺席天数' }, { key: 'affected_periods', label: '影响课时' }, { key: 'resolved_periods', label: '已确认解决课时' }, { key: 'unresolved_periods', label: '未确认解决课时' }, { key: 'processing_status_label', label: '当前处理状态' }, { key: 'related_version', label: '关联版本' }, { key: 'created_at_utc', label: '录入时间' }, { key: 'created_by', label: '操作者' }
      ],
      leave: [
        { key: 'teacher_name', label: '教师姓名' }, { key: 'personal_count', label: '因私次数' }, { key: 'official_count', label: '因公次数' }, { key: 'unclassified_count', label: '未分类次数' }, { key: 'absence_days', label: '缺席天数' }, { key: 'affected_periods', label: '影响课时' }, { key: 'resolved_periods', label: '已确认解决课时' }, { key: 'unresolved_periods', label: '未确认解决课时' }
      ],
      collaboration: [
        { key: 'teacher_name', label: '教师姓名' }, { key: 'batch_count', label: '参与调课批次' }, { key: 'adjusted_periods', label: '被调整课时' }, { key: 'same_day', label: '同日调整' }, { key: 'cross_day', label: '跨日调整' }, { key: 'cross_week', label: '跨周调整' }, { key: 'reverted_involvements', label: '撤销涉及次数' }
      ]
    };
    var statisticsCsvColumns = {
      ledger: [
        { key: 'batch_label', label: '批次' }, { key: 'teacher_name', label: '教师' }, { key: 'leave_type_label', label: '请假性质' }, { key: 'reason_label', label: '请假原因' }, { key: 'notes', label: '备注' }, { key: 'start_date', label: '开始日期' }, { key: 'start_period', label: '开始节次' }, { key: 'end_date', label: '结束日期' }, { key: 'end_period', label: '结束节次' }, { key: 'absence_days', label: '缺席天数' }, { key: 'affected_periods', label: '影响课时' }, { key: 'resolved_periods', label: '已确认解决课时' }, { key: 'unresolved_periods', label: '未确认解决课时' }, { key: 'processing_status_label', label: '当前处理状态' }, { key: 'created_at_utc', label: '录入时间' }, { key: 'created_by', label: '操作者' }
      ]
    };

    function byId(id) { return document.getElementById(id); }
    function clone(value) { return JSON.parse(JSON.stringify(value)); }

    function setMessage(message, success) {
      var element = byId('formMessage');
      if (!element) { return; }
      element.textContent = message || '';
      element.className = success ? 'form-message success' : 'form-message';
    }

    function setStorageMessage(message, success) {
      var element = byId('storageMessage');
      if (!element) { return; }
      element.textContent = message || '';
      element.className = success === false ? 'status-chip status-error' : 'status-chip';
    }

    function downloadBlob(result) {
      var url = URL.createObjectURL(result.blob);
      var link = document.createElement('a');
      link.href = url;
      link.download = result.filename;
      link.style.display = 'none';
      document.body.appendChild(link);
      link.click();
      window.setTimeout(function () {
        URL.revokeObjectURL(url);
        link.remove();
      }, 1000);
    }

    function showFatal(error) {
      showBootstrapFailure(error);
    }

    function adopt(snapshot) {
      var selectedId = selectedPlan && selectedPlan.id;
      state = clone(snapshot.state);
      state.businessTime = app.businessTime.normalize(state.businessTime);
      hasActiveSemester = snapshot.has_active_semester !== false;
      if (!model.hydrate(snapshot.model_data || model.data)) {
        throw new Error('共享服务返回的基础数据结构无效。');
      }
      leaveBatch = clone(snapshot.active_leave_batch || []);
      currentPlans = clone(snapshot.generated_plans || []);
      selectedPlan = currentPlans.find(function (plan) { return plan.id === selectedId; }) || null;
    }

    var loaded;
    try {
      var runtimeMode = app.runtimeReady ? await app.runtimeReady : app.runtimeMode;
      if (adapter.isShared && (!runtimeMode || !runtimeMode.shared)) {
        throw new Error((runtimeMode && runtimeMode.error) || '无法连接共享 SQLite 服务。');
      }
      loaded = await adapter.load();
      adopt(loaded);
      committedSnapshot = clone(loaded);
    } catch (error) {
      showFatal(error);
      return;
    }

    function renderBusinessTime(syncControls) {
      var value = app.businessTime.current(state.businessTime);
      var display = byId('businessTimeDisplay');
      var message = byId('businessTimeMessage');
      if (display) {
        display.textContent = value.warning ? '当前业务时间：' + value.date + ' ' + value.time + ' · 当前使用手动业务时间' : '当前业务时间：' + value.date + ' ' + value.time;
        display.className = value.warning ? 'business-time-display manual-warning' : 'business-time-display';
      }
      if (syncControls) {
        if (byId('businessTimeSystem')) { byId('businessTimeSystem').checked = state.businessTime.mode !== 'manual'; }
        if (byId('businessTimeManual')) { byId('businessTimeManual').checked = state.businessTime.mode === 'manual'; }
        if (byId('businessTimeDate')) { byId('businessTimeDate').value = state.businessTime.manualDate; }
        if (byId('businessTimeClock')) { byId('businessTimeClock').value = state.businessTime.manualTime; }
        if (byId('manualBusinessTimeFields')) { byId('manualBusinessTimeFields').hidden = state.businessTime.mode !== 'manual'; }
        if (message) {
          message.textContent = value.warning ? '当前使用手动业务时间。' : '';
          message.className = value.warning ? 'form-message manual-warning' : 'form-message';
        }
      }
    }

    function perform(button, label, action) {
      var original = button.textContent;
      button.disabled = true;
      button.textContent = label || '正在处理...';
      window.setTimeout(async function () {
        try {
          await action();
        } catch (error) {
          setMessage(error.message || '操作失败。');
          setStorageMessage(error.message || '操作失败。', false);
        } finally {
          button.disabled = false;
          button.textContent = original;
        }
      }, 0);
    }

    async function persist(message, audit) {
      var result = await adapter.save(state, {
        activeLeaveBatch: leaveBatch,
        generatedPlans: currentPlans,
        audit: audit || {
          action_type: 'state_updated',
          object_type: 'workspace',
          change_summary: message || '更新共享业务状态'
        }
      });
      if (!result.ok) {
        adopt(committedSnapshot);
        renderAll();
        var failure = result.conflict ? '数据已被其他浏览器更新，请刷新后重试' : result.error;
        setStorageMessage(failure, false);
        setMessage(failure);
        return false;
      }
      adopt(result);
      committedSnapshot = clone(result);
      setStorageMessage(message || (adapter.isShared ? '已保存到共享 SQLite。' : '已保存到本机浏览器。'), true);
      return true;
    }

    function resultError(result) {
      return result.conflict ? '数据已被其他浏览器更新，请刷新后重试' : result.error;
    }

    function activeMoves() { return app.versioning.activeMoves(state); }

    function unresolvedLeaveOccurrenceIds() {
      var resolved = {};
      activeMoves().forEach(function (move) { resolved[move.occurrenceId] = true; });
      var affected = {};
      (Array.isArray(state.leaveRequests) ? state.leaveRequests : []).forEach(function (leave) {
        (leave && Array.isArray(leave.affectedOccurrenceIds) ? leave.affectedOccurrenceIds : []).forEach(function (occurrenceId) {
          if (typeof occurrenceId === 'string' && occurrenceId) { affected[occurrenceId] = true; }
        });
      });
      (Array.isArray(leaveBatch) ? leaveBatch : []).forEach(function (entry) {
        (entry && Array.isArray(entry.affected) ? entry.affected : []).forEach(function (occurrence) {
          if (occurrence && typeof occurrence.occurrenceId === 'string' && occurrence.occurrenceId) {
            affected[occurrence.occurrenceId] = true;
          }
        });
      });
      return Object.keys(affected).filter(function (occurrenceId) { return !resolved[occurrenceId]; });
    }

    function showPanel(panelId) {
      Array.from(document.querySelectorAll('.panel')).forEach(function (panel) { panel.hidden = panel.id !== panelId; });
      Array.from(document.querySelectorAll('.tab')).forEach(function (tab) { tab.classList.toggle('is-active', tab.getAttribute('data-section') === panelId); });
      if (panelId === 'statisticsPanel') { refreshStatistics(); }
    }

    function populateStatisticsFilters() {
      var semesters = semesterCatalog.length ? semesterCatalog : [{ semester_id: model.data.term.id, semester_name: model.data.term.name, start_date: model.data.term.startDate, end_date: model.data.term.endDate, is_active: true }];
      replaceOptions('statisticsSemester', semesters.map(function (semester) {
        return { value: semester.semester_id, text: semester.semester_id + '｜' + semester.semester_name };
      }));
      var active = semesters.find(function (semester) { return semester.is_active; }) || semesters[0];
      if (active && !byId('statisticsSemester').value) { byId('statisticsSemester').value = active.semester_id; }
      replaceOptions('statisticsTeacher', [{ value: '', text: '全部教师' }].concat(model.data.teachers.map(function (teacher) {
        return { value: teacher.id, text: teacher.name };
      })));
      syncStatisticsDates();
    }

    function statisticsSemester() {
      return semesterCatalog.find(function (semester) { return semester.semester_id === byId('statisticsSemester').value; }) || {
        semester_id: model.data.term.id, start_date: model.data.term.startDate, end_date: model.data.term.endDate
      };
    }

    function syncStatisticsDates() {
      var semester = statisticsSemester();
      var start = byId('statisticsStartDate');
      var end = byId('statisticsEndDate');
      start.min = semester.start_date; start.max = semester.end_date;
      end.min = semester.start_date; end.max = semester.end_date;
      if (!start.value || start.value < semester.start_date || start.value > semester.end_date) { start.value = semester.start_date; }
      if (!end.value || end.value < semester.start_date || end.value > semester.end_date) { end.value = semester.end_date; }
    }

    function statisticsFilters() {
      return {
        semester_id: byId('statisticsSemester').value,
        start_date: byId('statisticsStartDate').value,
        end_date: byId('statisticsEndDate').value,
        leave_type: byId('statisticsLeaveType').value,
        reason_code: byId('statisticsReason').value,
        teacher_id: byId('statisticsTeacher').value,
        processing_status: byId('statisticsProcessingStatus').value,
        batch_id: ledgerBatchFilter
      };
    }

    function sortStatistics(kind, rows) {
      var sort = statisticsSort[kind];
      return rows.slice().sort(function (left, right) {
        var leftValue = left[sort.key];
        var rightValue = right[sort.key];
        if (typeof leftValue === 'string' || typeof rightValue === 'string') {
          var compared = String(leftValue || '').localeCompare(String(rightValue || ''), 'zh-CN');
          return compared * sort.direction || String(left.teacher_name || '').localeCompare(String(right.teacher_name || ''), 'zh-CN') || String(left.leave_item_id || '').localeCompare(String(right.leave_item_id || ''));
        }
        var numeric = (leftValue - rightValue) * sort.direction;
        return numeric || String(left.teacher_name || '').localeCompare(String(right.teacher_name || ''), 'zh-CN') || String(left.leave_item_id || '').localeCompare(String(right.leave_item_id || ''));
      });
    }

    function statisticsRows(kind) {
      var source = kind === 'ledger' ? statisticsData.leave_details : statisticsData[kind === 'leave' ? 'leave_statistics' : 'collaboration_statistics'];
      if (kind === 'ledger' && ledgerBatchFilter) {
        source = source.filter(function (row) { return row.batch_id === ledgerBatchFilter; });
      }
      return sortStatistics(kind, source);
    }

    function formatVersionReference(value) {
      if (!value) { return ''; }
      var timestamps = statisticsData && statisticsData.version_timestamps || {};
      return String(value).replace(/V\d+/g, function (versionNumber) {
        return app.displayTime.formatVersionLabel(versionNumber, timestamps[versionNumber]);
      });
    }

    function formatVersion(version) {
      return app.displayTime.formatVersionLabel(version.versionNumber, version.timestamp);
    }

    function versionByNumber(versionNumber) {
      return state.versions.find(function (item) { return item.versionNumber === versionNumber; });
    }

    function displayLedgerValue(row, key) {
      if (key === 'created_at_utc') { return app.displayTime.formatBeijingMinute(row[key]); }
      if (key === 'related_version') { return formatVersionReference(row[key]); }
      return row[key];
    }

    function renderLeaveLedger() {
      var container = byId('leaveLedgerTable');
      container.innerHTML = '';
      var rows = statisticsRows('ledger');
      var download = byId('downloadLeaveLedgerCsvBtn');
      download.disabled = !rows.length;
      download.title = rows.length ? '下载当前筛选范围和排序的 CSV' : '当前筛选范围没有可导出的记录';
      byId('clearLedgerLinkBtn').hidden = !ledgerBatchFilter;
      if (!rows.length) { container.innerHTML = '<p class="empty-state">当前筛选范围没有请假明细记录。</p>'; return; }
      var table = document.createElement('table');
      table.className = 'statistics-table leave-ledger-table';
      var head = document.createElement('thead');
      var header = document.createElement('tr');
      statisticsColumns.ledger.forEach(function (column) {
        var cell = document.createElement('th');
        var button = document.createElement('button');
        button.type = 'button'; button.className = 'sort-button'; button.dataset.statisticsKind = 'ledger'; button.dataset.statisticsKey = column.key;
        button.textContent = column.label + (statisticsSort.ledger.key === column.key ? (statisticsSort.ledger.direction === -1 ? ' ↓' : ' ↑') : '');
        cell.appendChild(button); header.appendChild(cell);
      });
      var actionHeader = document.createElement('th'); actionHeader.textContent = '查看课程明细'; header.appendChild(actionHeader);
      head.appendChild(header); table.appendChild(head);
      var body = document.createElement('tbody');
      rows.forEach(function (row) {
        var line = document.createElement('tr');
        line.dataset.leaveItemId = row.leave_item_id;
        if (ledgerFocusPending && ledgerFocusLeaveIds.indexOf(row.leave_item_id) !== -1) { line.className = 'ledger-focus'; }
        statisticsColumns.ledger.forEach(function (column) {
          var cell = document.createElement('td');
          var value = displayLedgerValue(row, column.key);
          cell.textContent = column.key === 'notes' && !value ? '—' : String(value || '—');
          if (column.key === 'notes') { cell.className = 'ledger-notes'; }
          line.appendChild(cell);
        });
        var action = document.createElement('td');
        var toggle = document.createElement('button');
        toggle.type = 'button'; toggle.className = 'btn btn-small'; toggle.dataset.leaveLedgerDetail = row.leave_item_id;
        toggle.textContent = expandedLedgerLeaveIds[row.leave_item_id] ? '收起课程明细' : '查看课程明细';
        action.appendChild(toggle); line.appendChild(action); body.appendChild(line);
        if (expandedLedgerLeaveIds[row.leave_item_id]) {
          var detailRow = document.createElement('tr'); detailRow.className = 'ledger-detail-row';
          var detailCell = document.createElement('td'); detailCell.colSpan = statisticsColumns.ledger.length + 1;
          var detail = document.createElement('div'); detail.className = 'ledger-detail';
          var detailTable = document.createElement('table'); detailTable.className = 'ledger-detail-table';
          var detailHead = document.createElement('thead'); var detailHeader = document.createElement('tr');
          ['原日期', '原节次', '年级', '学科', '原授课教师', '当前状态', '调整后日期', '调整后节次', '调整后课程', '调整后教师', '关联确认版本'].forEach(function (label) { var cell = document.createElement('th'); cell.textContent = label; detailHeader.appendChild(cell); });
          detailHead.appendChild(detailHeader); detailTable.appendChild(detailHead);
          var detailBody = document.createElement('tbody');
          row.course_details.forEach(function (course) {
            var detailLine = document.createElement('tr');
            [course.original_date, course.original_period, course.grade, course.subject, course.teacher, course.status_label, course.adjusted_date, course.adjusted_period, course.adjusted_subject && course.adjusted_grade ? course.adjusted_grade + '｜' + course.adjusted_subject : '', course.adjusted_teacher, formatVersionReference(course.confirmed_version)].forEach(function (value) { var cell = document.createElement('td'); cell.textContent = value || '—'; detailLine.appendChild(cell); });
            detailBody.appendChild(detailLine);
          });
          detailTable.appendChild(detailBody); detail.appendChild(detailTable); detailCell.appendChild(detail); detailRow.appendChild(detailCell); body.appendChild(detailRow);
        }
      });
      table.appendChild(body); container.appendChild(table);
      if (ledgerFocusPending) {
        var focus = container.querySelector('.ledger-focus');
        if (focus && focus.scrollIntoView) { focus.scrollIntoView({ block: 'center', behavior: 'smooth' }); }
        ledgerFocusPending = false;
      }
    }

    function renderStatisticsTable(containerId, kind, columns, rows) {
      var container = byId(containerId);
      container.innerHTML = '';
      if (!rows.length) { container.innerHTML = '<p class="empty-state">当前筛选范围没有统计记录。</p>'; return; }
      var table = document.createElement('table');
      table.className = 'statistics-table';
      var head = document.createElement('thead');
      var header = document.createElement('tr');
      columns.forEach(function (column) {
        var cell = document.createElement('th');
        var button = document.createElement('button');
        button.type = 'button'; button.className = 'sort-button'; button.dataset.statisticsKind = kind; button.dataset.statisticsKey = column.key;
        button.textContent = column.label + (statisticsSort[kind].key === column.key ? (statisticsSort[kind].direction === -1 ? ' ↓' : ' ↑') : '');
        cell.appendChild(button); header.appendChild(cell);
      });
      head.appendChild(header); table.appendChild(head);
      var body = document.createElement('tbody');
      sortStatistics(kind, rows).forEach(function (row) {
        var line = document.createElement('tr');
        columns.forEach(function (column) { var cell = document.createElement('td'); cell.textContent = String(row[column.key]); line.appendChild(cell); });
        body.appendChild(line);
      });
      table.appendChild(body); container.appendChild(table);
    }

    function renderStatistics() {
      if (!statisticsData) { return; }
      var overview = statisticsData.overview;
      byId('statisticsStatus').textContent = statisticsData.semester.semester_name + '｜' + statisticsData.filters.start_date + ' 至 ' + statisticsData.filters.end_date;
      var cards = [
        ['缺席记录', overview.leave_records], ['因私', overview.personal_count], ['因公', overview.official_count], ['未分类', overview.unclassified_count],
        ['涉及教师', overview.teacher_count], ['影响课时', overview.affected_periods], ['已确认解决课时', overview.resolved_periods], ['未确认解决课时', overview.unresolved_periods], ['当前有效协同教师', overview.collaborator_count]
      ];
      var holder = byId('statisticsOverview'); holder.innerHTML = '';
      cards.forEach(function (card) { var item = document.createElement('div'); item.className = 'stat-card'; item.innerHTML = '<span></span><strong></strong>'; item.firstChild.textContent = card[0]; item.lastChild.textContent = String(card[1]); holder.appendChild(item); });
      if (!ledgerBatchFilter && ledgerFocusLeaveIds.length) {
        var focused = statisticsData.leave_details.find(function (row) { return ledgerFocusLeaveIds.indexOf(row.leave_item_id) !== -1; });
        if (focused) { ledgerBatchFilter = focused.batch_id; }
      }
      renderLeaveLedger();
      renderStatisticsTable('leaveStatisticsTable', 'leave', statisticsColumns.leave, statisticsRows('leave'));
      renderStatisticsTable('collaborationStatisticsTable', 'collaboration', statisticsColumns.collaboration, statisticsRows('collaboration'));
      [['leave', 'downloadLeaveStatisticsCsvBtn'], ['collaboration', 'downloadCollaborationStatisticsCsvBtn']].forEach(function (entry) {
        var enabled = statisticsRows(entry[0]).length > 0;
        var button = byId(entry[1]);
        button.disabled = !enabled;
        button.title = enabled ? '下载当前筛选范围和排序的 CSV' : '当前筛选范围没有可导出的记录';
      });
    }

    function downloadStatisticsCsv(kind) {
      if (!statisticsData) { return; }
      var rows = statisticsRows(kind);
      if (!rows.length) { return; }
      var suffix = kind === 'ledger' ? '请假明细记录' : kind === 'leave' ? '请假与缺席统计' : '协同调课统计';
      var columns = statisticsCsvColumns[kind] || statisticsColumns[kind];
      var csvRows = kind === 'ledger' ? rows.map(function (row) {
        return Object.assign({}, row, { created_at_utc: app.displayTime.formatBeijingMinute(row.created_at_utc) });
      }) : rows;
      downloadBlob({
        blob: new Blob([app.statisticsCsv.build(columns, csvRows)], { type: 'text/csv;charset=utf-8' }),
        filename: app.statisticsCsv.filename(statisticsData.filters, suffix)
      });
    }

    async function refreshStatistics() {
      if (!adapter.isShared || !byId('statisticsSemester').value) { return; }
      var result = await adapter.getStatistics(statisticsFilters());
      if (!result.ok) { byId('statisticsStatus').textContent = result.error || '统计读取失败。'; return; }
      statisticsData = result;
      renderStatistics();
    }

    function showRelatedLeaveRecords(leaveIds) {
      if (!leaveIds.length) { return; }
      var known = statisticsData && statisticsData.leave_details.find(function (row) { return leaveIds.indexOf(row.leave_item_id) !== -1; });
      if (known) {
        ledgerBatchFilter = known.batch_id;
      } else {
        var activeIds = leaveBatch.map(function (entry) { return entry.leaveRequest.id; });
        ledgerBatchFilter = leaveIds.some(function (id) { return activeIds.indexOf(id) !== -1; }) ? 'current-batch:' + model.data.term.id : 'history-batch:' + model.data.term.id;
      }
      ledgerFocusLeaveIds = leaveIds.slice();
      ledgerFocusPending = true;
      leaveIds.forEach(function (leaveId) { expandedLedgerLeaveIds[leaveId] = true; });
      byId('statisticsSemester').value = model.data.term.id;
      syncStatisticsDates();
      var semester = statisticsSemester();
      byId('statisticsStartDate').value = semester.start_date;
      byId('statisticsEndDate').value = semester.end_date;
      byId('statisticsProcessingStatus').value = '';
      showPanel('statisticsPanel');
    }

    function solverDiagnostic() {
      var affected = leaveBatch.reduce(function (items, entry) { return items.concat(entry.affected); }, []);
      var businessTime = app.businessTime.normalize(state.businessTime);
      var excluded = affected.filter(function (item) {
        return !app.businessTime.isOccurrenceStartAllowed(item, businessTime, model.data.periods);
      }).length;
      return { affected: affected.length, excluded: excluded, eligible: affected.length - excluded, businessTime: businessTime };
    }

    function renderSolverConstraints() {
      var container = byId('solverConstraintSummary');
      if (!container) { return; }
      var now = app.businessTime.current(state.businessTime);
      var diagnostic = solverDiagnostic();
      var time = now.date + ' ' + now.time + (now.warning ? '（手动业务时间）' : '（跟随本机时间）');
      container.textContent = '当前业务时间：' + time + '；请假课程前后 14 天；过去或已开始课程排除；请假冲突、教师/年级时段冲突、节假日/停课/禁用时段、星期五第五节均不可用；最多连续三节；课程实例最多参与一次；课时守恒；搜索上限：单人多节 600，多人 900。已识别受影响课程 ' + diagnostic.affected + ' 节；因业务时间排除 ' + diagnostic.excluded + ' 节；正式进入求解 ' + diagnostic.eligible + ' 节。';
    }

    Array.from(document.querySelectorAll('.tab')).forEach(function (tab) {
      tab.addEventListener('click', function () { showPanel(tab.getAttribute('data-section')); });
    });

    ui.initializeSelects();
    ui.initializeLeaveDateSelects();
    if (byId('scheduleTeacherSelect').options.length) { byId('scheduleTeacherSelect').selectedIndex = 0; }
    renderBusinessTime(true);
    window.setInterval(function () { renderBusinessTime(false); }, 30000);
    byId('statisticsSemester').addEventListener('change', function () { syncStatisticsDates(); refreshStatistics(); });
    ['statisticsStartDate', 'statisticsEndDate', 'statisticsLeaveType', 'statisticsReason', 'statisticsTeacher', 'statisticsProcessingStatus'].forEach(function (id) {
      byId(id).addEventListener('change', refreshStatistics);
    });
    byId('refreshStatisticsBtn').addEventListener('click', function () { perform(this, '正在刷新...', refreshStatistics); });
    byId('resetStatisticsFiltersBtn').addEventListener('click', function () {
      byId('statisticsLeaveType').value = ''; byId('statisticsReason').value = ''; byId('statisticsTeacher').value = ''; byId('statisticsProcessingStatus').value = '';
      ledgerBatchFilter = ''; ledgerFocusLeaveIds = []; ledgerFocusPending = false; expandedLedgerLeaveIds = {};
      var active = semesterCatalog.find(function (semester) { return semester.is_active; });
      if (active) { byId('statisticsSemester').value = active.semester_id; }
      syncStatisticsDates(); refreshStatistics();
    });
    ['leaveLedgerTable', 'leaveStatisticsTable', 'collaborationStatisticsTable'].forEach(function (id) {
      byId(id).addEventListener('click', function (event) {
        var detail = event.target.closest('button[data-leave-ledger-detail]');
        if (detail) {
          var leaveId = detail.dataset.leaveLedgerDetail;
          expandedLedgerLeaveIds[leaveId] = !expandedLedgerLeaveIds[leaveId];
          renderStatistics();
          return;
        }
        var button = event.target.closest('button[data-statistics-kind]');
        if (!button || !statisticsData) { return; }
        var sort = statisticsSort[button.dataset.statisticsKind];
        sort.direction = sort.key === button.dataset.statisticsKey ? sort.direction * -1 : (button.dataset.statisticsKey === 'teacher_name' ? 1 : -1);
        sort.key = button.dataset.statisticsKey;
        renderStatistics();
      });
    });
    byId('clearLedgerLinkBtn').addEventListener('click', function () {
      ledgerBatchFilter = ''; ledgerFocusLeaveIds = []; ledgerFocusPending = false; expandedLedgerLeaveIds = {};
      renderStatistics();
    });
    byId('downloadLeaveLedgerCsvBtn').addEventListener('click', function () { downloadStatisticsCsv('ledger'); });
    byId('downloadLeaveStatisticsCsvBtn').addEventListener('click', function () { downloadStatisticsCsv('leave'); });
    byId('downloadCollaborationStatisticsCsvBtn').addEventListener('click', function () { downloadStatisticsCsv('collaboration'); });

    function syncBusinessTimeFields() {
      byId('manualBusinessTimeFields').hidden = !byId('businessTimeManual').checked;
    }
    byId('businessTimeSystem').addEventListener('change', syncBusinessTimeFields);
    byId('businessTimeManual').addEventListener('change', syncBusinessTimeFields);
    byId('saveBusinessTimeBtn').addEventListener('click', function () {
      perform(this, '正在保存...', async function () {
        var next = {
          mode: byId('businessTimeManual').checked ? 'manual' : 'system',
          manualDate: byId('businessTimeDate').value,
          manualTime: byId('businessTimeClock').value
        };
        if (next.mode === 'manual' && !app.businessTime.isValidManual(next)) {
          byId('businessTimeMessage').textContent = '请选择有效的手动业务日期和时间。';
          byId('businessTimeMessage').className = 'form-message';
          return;
        }
        state.businessTime = app.businessTime.normalize(next);
        if (!await persist('业务时间设置已保存。', {
          action_type: 'settings_updated', object_type: 'settings', object_id: 'businessTime',
          change_summary: '更新当前业务时间模式'
        })) { return; }
        renderBusinessTime(true);
        byId('businessTimeMessage').textContent = state.businessTime.mode === 'manual' ? '当前使用手动业务时间。' : '已恢复跟随本机时间。';
        byId('businessTimeMessage').className = state.businessTime.mode === 'manual' ? 'form-message manual-warning' : 'form-message success';
      });
    });

    function newOperatorId() {
      var token = window.crypto && typeof window.crypto.randomUUID === 'function' ? window.crypto.randomUUID() : String(Date.now());
      return 'operator-' + token.replace(/[^A-Za-z0-9._:-]/g, '-');
    }

    function renderSessionIdentity() {
      var sharedOnly = [byId('sharedIdentityPanel'), byId('sharedBackupPanel'), byId('semesterImportPanel')];
      sharedOnly.forEach(function (panel) { if (panel) { panel.hidden = !adapter.isShared; } });
      if (!adapter.isShared || !app.sessionContext) { return; }
      var session = app.sessionContext.getSession();
      byId('sessionDeviceName').value = session.device_name || '';
      byId('sessionOperatorName').value = session.operator_name || '';
      byId('sessionIdentityStatus').textContent = session.operator_name ? '当前操作者：' + session.operator_name : '未设置操作者';
    }

    byId('saveSessionIdentityBtn').addEventListener('click', function () {
      perform(this, '正在保存...', async function () {
        var current = app.sessionContext.getSession();
        var deviceName = byId('sessionDeviceName').value.trim();
        var operatorName = byId('sessionOperatorName').value.trim();
        if (!deviceName) {
          byId('sessionIdentityMessage').textContent = '设备名称不能为空。';
          return;
        }
        app.sessionContext.configure({
          device_name: deviceName,
          operator_id: operatorName ? (current.operator_id || newOperatorId()) : null,
          operator_name: operatorName
        });
        await adapter.registerSession();
        renderSessionIdentity();
        byId('sessionIdentityMessage').textContent = '操作者与设备已保存。';
        byId('sessionIdentityMessage').className = 'form-message success';
        await refreshAudit();
      });
    });

    byId('clearSessionOperatorBtn').addEventListener('click', function () {
      perform(this, '正在清除...', async function () {
        app.sessionContext.clearOperator();
        await adapter.registerSession();
        renderSessionIdentity();
        byId('sessionIdentityMessage').textContent = '当前操作者已清除。';
        byId('sessionIdentityMessage').className = 'form-message success';
      });
    });

    function auditContextText(event) {
      var operator = event.operator_name_snapshot || '未设置操作者';
      var device = event.device_name_snapshot || '未命名设备';
      var revisions = event.previous_revision == null ? '' : ' · revision ' + event.previous_revision + (event.new_revision == null ? '' : ' → ' + event.new_revision);
      return operator + ' · ' + device + revisions;
    }

    var auditOffset = 0;
    function auditFilters() { return { start_date: byId('auditStartDate').value, end_date: byId('auditEndDate').value, operator_id: byId('auditOperatorFilter').value, device_id: byId('auditDeviceFilter').value, action_type: byId('auditActionFilter').value, success: byId('auditSuccessFilter').value }; }
    async function refreshAudit(append) {
      if (!adapter.isShared) { return; }
      if (!append) { auditOffset = 0; }
      var result = await adapter.listAudit(50, auditOffset, auditFilters());
      var list = byId('auditEventList');
      if (!append) { list.innerHTML = ''; }
      if (!result.ok) {
        var failed = document.createElement('p');
        failed.className = 'empty-state audit-failure';
        failed.textContent = result.error || '操作日志加载失败。';
        list.appendChild(failed);
        return;
      }
      auditOffset += result.events.length;
      byId('loadMoreAuditBtn').hidden = result.events.length < 50;
      byId('recentAuditSummary').textContent = result.events.length ? '最近记录：' + app.displayTime.formatBeijingAuditTime(result.events[0].server_time_utc) + ' · ' + result.events[0].action_type + '。完整记录请在“操作日志”页面查看。' : '暂无操作日志。';
      if (!result.events.length) {
        var empty = document.createElement('p');
        empty.className = 'empty-state';
        empty.textContent = '暂无操作日志。';
        list.appendChild(empty);
        return;
      }
      if (!append) {
        function filterOptions(id, values, label) {
          var select = byId(id); var current = select.value;
          select.innerHTML = '';
          var all = document.createElement('option'); all.value = ''; all.textContent = label; select.appendChild(all);
          values.forEach(function (item) { var option = document.createElement('option'); option.value = item.value; option.textContent = item.text; select.appendChild(option); });
          select.value = current;
        }
        var unique = function (items) { var seen = {}; return items.filter(function (item) { if (!item.value || seen[item.value]) { return false; } seen[item.value] = true; return true; }); };
        filterOptions('auditOperatorFilter', unique(result.events.map(function (event) { return { value: event.operator_id || '', text: event.operator_name_snapshot || '未设置操作者' }; })), '全部操作者');
        filterOptions('auditDeviceFilter', unique(result.events.map(function (event) { return { value: event.device_id || '', text: event.device_name_snapshot || '未命名设备' }; })), '全部设备');
        filterOptions('auditActionFilter', unique(result.events.map(function (event) { return { value: event.action_type, text: event.action_type }; })), '全部动作');
      }
      result.events.forEach(function (event) {
        var row = document.createElement('div');
        row.className = 'audit-row';
        var time = document.createElement('div');
        time.className = 'audit-time';
        time.textContent = app.displayTime.formatBeijingAuditTime(event.server_time_utc || event.display_time);
        var action = document.createElement('div');
        action.className = 'audit-action ' + (event.success ? 'audit-success' : 'audit-failure');
        action.textContent = (event.success ? '成功 · ' : '失败 · ') + event.action_type;
        var details = document.createElement('div');
        details.className = 'audit-context';
        details.textContent = (event.change_summary || event.object_type) + ' · ' + auditContextText(event);
        row.appendChild(time);
        row.appendChild(action);
        row.appendChild(details);
        list.appendChild(row);
      });
    }

    byId('refreshAuditBtn').addEventListener('click', function () {
      perform(this, '正在刷新...', refreshAudit);
    });
    byId('loadMoreAuditBtn').addEventListener('click', function () { perform(this, '正在加载...', function () { return refreshAudit(true); }); });
    ['auditStartDate', 'auditEndDate', 'auditOperatorFilter', 'auditDeviceFilter', 'auditActionFilter', 'auditSuccessFilter'].forEach(function (id) { byId(id).addEventListener('change', function () { refreshAudit(); }); });
    byId('showAuditLogBtn').addEventListener('click', function () { showPanel('auditPanel'); refreshAudit(); });

    byId('exportPortableBackupBtn').addEventListener('click', function () {
      perform(this, '正在导出...', async function () {
        var exported = await adapter.exportPortable();
        if (exported.error) {
          byId('backupMessage').textContent = exported.error;
          byId('backupMessage').className = 'form-message';
          return;
        }
        downloadBlob(exported);
        byId('backupMessage').textContent = '完整数据库迁移包已导出。';
        byId('backupMessage').className = 'form-message success';
        await refreshAudit();
      });
    });

    byId('restorePortableBackupInput').addEventListener('change', function () {
      var file = this.files[0];
      if (!file) { return; }
      var input = this;
      if (!window.confirm('恢复完整迁移包将替换当前共享数据库。系统会先自动备份当前数据，是否继续？')) {
        input.value = '';
        return;
      }
      input.disabled = true;
      byId('backupMessage').textContent = '正在校验并恢复完整迁移包...';
      byId('backupMessage').className = 'form-message';
      (async function () {
        try {
          var restored = await adapter.restorePortable(file);
          if (!restored.ok) {
            byId('backupMessage').textContent = restored.error || '完整迁移包恢复失败。';
            return;
          }
          adopt(restored);
          committedSnapshot = clone(restored);
          renderAll();
          byId('backupMessage').textContent = '完整迁移包已恢复，当前页面已重新加载正式数据。';
          byId('backupMessage').className = 'form-message success';
          await refreshAudit();
        } finally {
          input.disabled = false;
          input.value = '';
        }
      }()).catch(function (error) {
        byId('backupMessage').textContent = error.message || '完整迁移包恢复失败。';
        byId('backupMessage').className = 'form-message';
        input.disabled = false;
        input.value = '';
      });
    });

    function setImportProgress(completeThrough, current) {
      Array.from(byId('semesterImportSteps').querySelectorAll('[data-import-step]')).forEach(function (item) {
        var step = Number(item.getAttribute('data-import-step'));
        item.classList.toggle('is-complete', step <= completeThrough);
        item.classList.toggle('is-current', step === current);
      });
    }

    function setImportMessage(message, success) {
      byId('semesterImportMessage').textContent = message || '';
      byId('semesterImportMessage').className = success ? 'form-message success' : 'form-message';
    }

    function renderImportResult(result, heading) {
      var container = byId('semesterImportSummary');
      container.innerHTML = '';
      var title = document.createElement('p');
      title.textContent = heading;
      container.appendChild(title);
      var summary = result.summary || {};
      var details = document.createElement('p');
      details.className = 'technical-note';
      details.textContent = '文件 ' + (summary.files || 0) + '；数据行 ' + (summary.rows || 0) + '；错误 ' + (summary.errors || 0) + '；警告 ' + (summary.warnings || 0) + '。';
      container.appendChild(details);
      if (result.issues && result.issues.length) {
        var list = document.createElement('ul');
        list.className = 'import-issues';
        result.issues.slice(0, 20).forEach(function (issue) {
          var item = document.createElement('li');
          item.textContent = issue.file + (issue.row ? ' 第' + issue.row + '行' : '') + (issue.field ? ' · ' + issue.field : '') + '：' + issue.message;
          list.appendChild(item);
        });
        container.appendChild(list);
      }
    }

    function resetSemesterImportSelection() {
      semesterImportJobId = null;
      semesterImportTarget = null;
      semesterImportWarningCount = 0;
      byId('previewSemesterImportBtn').disabled = true;
      byId('commitSemesterImportBtn').disabled = true;
      byId('activateSemesterBtn').disabled = true;
    }

    function setSemesterActivation(activation) {
      semesterActivation = activation && activation.status === 'active' ? activation : null;
      var rollback = byId('rollbackSemesterActivationBtn');
      var notice = byId('semesterActivationNotice');
      rollback.disabled = !semesterActivation;
      if (!semesterActivation) {
        notice.textContent = '';
        return;
      }
      var target = semesterActivation.target_semester || {};
      var previous = semesterActivation.previous_semester || {};
      semesterImportTarget = target.semester_id || semesterImportTarget;
      notice.textContent = '已于 ' + app.displayTime.formatBeijingMinute(semesterActivation.activated_at_utc) + ' 激活“' + (target.semester_name || target.semester_id) + '”；可撤回本次激活并恢复“' + (previous.semester_name || previous.semester_id) + '”。撤回不会删除新学期数据。';
    }

    function renderExistingSemesters(semesters) {
      var container = byId('existingSemestersList');
      container.innerHTML = '';
      semesterCatalog = Array.isArray(semesters) ? semesters.slice() : [];
      if (!Array.isArray(semesters) || !semesters.length) {
        var empty = document.createElement('p');
        empty.className = 'empty-state';
        empty.textContent = '当前没有已导入学期，请上传标准学期 ZIP。';
        container.appendChild(empty);
        return;
      }
      semesters.forEach(function (semester) {
        var row = document.createElement('div');
        row.className = 'existing-semester-row';
        var identity = document.createElement('div');
        identity.className = 'existing-semester-name';
        var id = document.createElement('strong');
        id.textContent = semester.semester_id + '｜' + semester.semester_name;
        var dates = document.createElement('span');
        dates.className = 'existing-semester-meta';
        dates.textContent = semester.start_date + ' 至 ' + semester.end_date;
        var imported = document.createElement('span');
        imported.className = 'existing-semester-meta';
        imported.textContent = semester.imported_at_utc ? '导入时间：' + app.displayTime.formatBeijingMinute(semester.imported_at_utc) : '导入时间：系统初始数据';
        identity.append(id, dates, imported);

        var statistics = document.createElement('div');
        statistics.className = 'semester-stats';
        statistics.textContent = '基础课 ' + semester.base_course_count + '｜请假 ' + semester.leave_count + '｜草稿/方案 ' + semester.draft_count + '/' + semester.plan_count + '｜已确认 ' + semester.confirmed_plan_count + '｜版本 ' + semester.version_count + '｜审计关联 ' + semester.audit_count;

        var actions = document.createElement('div');
        actions.className = 'semester-actions';
        var state = document.createElement('span');
        state.className = 'semester-state ' + (semester.is_active ? 'active' : 'inactive');
        state.textContent = semester.is_active ? '当前活动，不能单独删除' : '未激活';
        actions.appendChild(state);
        if (!semester.is_active) {
          var activate = document.createElement('button');
          activate.className = 'btn';
          activate.type = 'button';
          activate.dataset.semesterAction = 'activate';
          activate.dataset.semesterId = semester.semester_id;
          activate.textContent = '激活';
          actions.appendChild(activate);
          if (semester.can_delete) {
            var remove = document.createElement('button');
            remove.className = 'btn btn-quiet';
            remove.type = 'button';
            remove.dataset.semesterAction = 'delete';
            remove.dataset.semesterId = semester.semester_id;
            remove.textContent = '删除';
            actions.appendChild(remove);
          } else if (semester.has_business_history) {
            var retained = document.createElement('span');
            retained.className = 'existing-semester-meta';
            retained.textContent = '含业务历史，禁止直接删除';
            actions.appendChild(retained);
          }
        }
        row.append(identity, statistics, actions);
        container.appendChild(row);
      });
    }

    async function refreshSemesterActivationStatus() {
      var result = await adapter.semesterActivationStatus();
      if (result && result.ok) {
        setSemesterActivation(result.activation);
        renderExistingSemesters(result.semesters);
        populateStatisticsFilters();
      }
    }

    async function activateImportedSemester(semesterId) {
      var target = semesterCatalog.find(function (semester) { return semester.semester_id === semesterId; });
      var current = semesterCatalog.find(function (semester) { return semester.is_active; });
      if (!target || target.is_active) { return; }
      var currentName = current ? current.semester_name + '（' + current.semester_id + '）' : '无';
      if (!window.confirm('当前活动学期：“' + currentName + '”。\n即将激活：“' + target.semester_name + '（' + target.semester_id + '）”。\n切换后页面、请假和调课将基于目标学期；系统会先自动备份，之后可撤回本次激活。是否继续？')) { return; }
      var result = await adapter.activateSemester(semesterId);
      if (!result.ok) { setImportMessage(resultError(result)); return; }
      adopt(result);
      committedSnapshot = clone(result);
      renderAll();
      setSemesterActivation(result.activation);
      byId('semesterImportStatus').textContent = '学期已激活';
      setImportMessage('已激活“' + target.semester_name + '”，正式数据已重新加载。', true);
      await refreshSemesterActivationStatus();
      await refreshAudit();
    }

    function configurePublicDemoTools() {
      var holder = byId('publicDemoEnvironmentTools');
      var identity = app.runtimeIdentity || {};
      if (!holder || identity.environment !== 'public-demo') { return; }
      holder.innerHTML = '';
      var section = document.createElement('section');
      section.className = 'public-demo-panel';
      var heading = document.createElement('h4');
      heading.textContent = '公开合成演示数据';
      var note = document.createElement('p');
      note.className = 'technical-note';
      note.textContent = '仅影响本地 public-demo SQLite；恢复前会创建演示迁移包，不访问任何外部系统。';
      var reset = document.createElement('button');
      reset.id = 'resetPublicDemoEnvironmentBtn';
      reset.className = 'btn btn-quiet';
      reset.type = 'button';
      reset.textContent = '恢复空白验收基线';
      reset.addEventListener('click', function () {
        if (!window.confirm('将恢复合成空白基线：唯一活动的 H1、17 名合成教师和 168 条基础课程。现有本地演示数据会先备份。确认恢复？')) { return; }
        perform(reset, '正在重置...', async function () {
          var result = await adapter.resetPublicDemoBaseline();
          if (!result.ok) { setImportMessage(resultError(result)); return; }
          app.sessionContext.clear();
          clearOnboardingConfirmation();
          var refreshed = await adapter.reload();
          adopt(refreshed);
          committedSnapshot = clone(refreshed);
          resetSemesterImportSelection();
          setSemesterActivation(null);
          renderAll();
          setImportProgress(0, 1);
          setImportMessage('已恢复合成空白基线。旧演示会话已清除，请重新确认设备和操作者后继续操作。', true);
          await refreshSemesterActivationStatus();
          await refreshAudit();
          renderOnboarding();
        });
      });
      var demo = document.createElement('button');
      demo.id = 'resetPublicDemoSceneBtn';
      demo.className = 'btn btn-primary';
      demo.type = 'button';
      demo.textContent = '恢复合成演示数据';
      demo.addEventListener('click', function () {
        if (!window.confirm('将恢复完全合成的 H2 演示现场，包括请假、草稿、确认版本、撤销历史和校历。现有本地演示数据会先备份。确认恢复？')) { return; }
        perform(demo, '正在恢复...', async function () {
          var result = await adapter.resetPublicDemoScene();
          if (!result.ok) { setImportMessage(resultError(result)); return; }
          app.sessionContext.clear();
          clearOnboardingConfirmation();
          var refreshed = await adapter.reload();
          adopt(refreshed);
          committedSnapshot = clone(refreshed);
          resetSemesterImportSelection();
          setSemesterActivation(null);
          renderAll();
          setImportProgress(0, 1);
          setImportMessage('已恢复完整合成演示现场。旧演示会话已清除，请重新确认设备和操作者。', true);
          await refreshSemesterActivationStatus();
          await refreshAudit();
          renderOnboarding();
        });
      });
      section.append(heading, note, demo, reset);
      holder.appendChild(section);
    }

    async function deleteImportedSemester(semesterId) {
      var semester = semesterCatalog.find(function (item) { return item.semester_id === semesterId; });
      if (!semester || semester.is_active || !semester.can_delete) { return; }
      var detail = '基础课 ' + semester.base_course_count + '；请假 ' + semester.leave_count + '；草稿/方案 ' + semester.draft_count + '/' + semester.plan_count + '；已确认 ' + semester.confirmed_plan_count + '；版本 ' + semester.version_count + '；审计关联 ' + semester.audit_count + '。';
      if (!window.confirm('将删除未激活学期“' + semester.semester_name + '（' + semester.semester_id + '）”。\n' + detail + '\n系统会先自动备份，且不删除审计记录。是否继续？')) { return; }
      var confirmation = window.prompt('请输入完整学期 ID “' + semester.semester_id + '”以确认删除：', '');
      if (confirmation !== semester.semester_id) {
        setImportMessage('学期 ID 未完整匹配，未删除任何数据。');
        return;
      }
      var result = await adapter.deleteSemester(semester.semester_id, confirmation);
      if (!result.ok) { setImportMessage(resultError(result)); return; }
      setImportMessage('已删除未激活学期“' + semester.semester_name + '”；自动备份 ' + result.backup_id + ' 已完成。', true);
      await refreshSemesterActivationStatus();
      await refreshAudit();
    }

    function acceptSemesterValidation(result) {
      renderImportResult(result, result.valid ? '模板校验通过' : '模板校验未通过');
      if (!result.valid || !result.import_job_id) {
        resetSemesterImportSelection();
        setImportProgress(3, 4);
        if (result.errorCode === 'invalid_audit_context') {
          setImportMessage('审计身份已失效。请重新确认设备和操作者后再上传 ZIP。');
        } else {
          setImportMessage(result.error || '请修正模板中的错误后重新上传。');
        }
        return false;
      }
      semesterImportJobId = result.import_job_id;
      semesterImportTarget = null;
      semesterImportWarningCount = Number(result.summary && result.summary.warnings) || 0;
      byId('previewSemesterImportBtn').disabled = false;
      byId('commitSemesterImportBtn').disabled = true;
      byId('activateSemesterBtn').disabled = true;
      byId('semesterImportStatus').textContent = '校验通过';
      setImportProgress(4, 5);
      setImportMessage('模板已通过服务端统一校验。', true);
      return true;
    }

    byId('existingSemestersList').addEventListener('click', function (event) {
      var button = event.target.closest('button[data-semester-action]');
      if (!button) { return; }
      var semesterId = button.dataset.semesterId;
      perform(button, button.dataset.semesterAction === 'delete' ? '正在删除...' : '正在激活...', async function () {
        if (button.dataset.semesterAction === 'delete') {
          await deleteImportedSemester(semesterId);
        } else {
          await activateImportedSemester(semesterId);
        }
      });
    });

    byId('downloadBlankSemesterTemplateBtn').addEventListener('click', function () {
      perform(this, '正在下载...', async function () {
        var result = await adapter.downloadBlankSemesterTemplate();
        if (result.error) { setImportMessage(result.error); return; }
        downloadBlob(result);
        setImportProgress(1, 2);
        setImportMessage('空白标准模板已下载。', true);
      });
    });

    byId('downloadCurrentSemesterTemplateBtn').addEventListener('click', function () {
      perform(this, '正在下载...', async function () {
        var result = await adapter.downloadCurrentSemesterTemplate();
        if (result.error) { setImportMessage(result.error); return; }
        downloadBlob(result);
        setImportProgress(1, 2);
        setImportMessage('当前学期参考模板已下载。这是辅助建档方式，不是正式导入验收路径；正式导入请上传事先准备好的标准模板 ZIP。', true);
      });
    });

    byId('semesterTemplateInput').addEventListener('change', function () {
      var file = this.files[0];
      if (!file) { return; }
      var input = this;
      resetSemesterImportSelection();
      input.disabled = true;
      setImportProgress(2, 3);
      setImportMessage('正在上传并统一校验模板...');
      (async function () {
        try {
          var result = await adapter.validateSemesterTemplate(file);
          acceptSemesterValidation(result);
        } finally {
          input.disabled = false;
          input.value = '';
        }
      }()).catch(function (error) {
        setImportMessage(error.message || '模板上传失败。');
        input.disabled = false;
        input.value = '';
      });
    });

    byId('semesterFilesInput').addEventListener('change', function () {
      var files = Array.from(this.files || []);
      var input = this;
      if (!files.length) { return; }
      input.disabled = true;
      Promise.all(files.map(async function (file) {
        semesterLooseFiles[file.name] = await file.text();
      })).then(function () {
        byId('validateSemesterFilesBtn').disabled = false;
        byId('semesterImportSummary').textContent = '已识别文件：' + Object.keys(semesterLooseFiles).sort().join('、');
        setImportProgress(2, 3);
        setImportMessage('已加入 ' + Object.keys(semesterLooseFiles).length + ' 个逐文件模板。', true);
      }).catch(function () {
        setImportMessage('逐文件模板读取失败。');
      }).finally(function () {
        input.disabled = false;
        input.value = '';
      });
    });

    byId('validateSemesterFilesBtn').addEventListener('click', function () {
      perform(this, '正在校验...', async function () {
        var result = await adapter.validateSemesterFiles(semesterLooseFiles);
        acceptSemesterValidation(result);
      });
    });

    byId('copyCurrentSemesterBtn').addEventListener('click', function () {
      perform(this, '正在复制...', async function () {
        byId('semesterModeCopy').checked = true;
        var info = {
          semester_id: byId('newSemesterId').value.trim(),
          semester_name: byId('newSemesterName').value.trim(),
          start_date: byId('newSemesterStart').value,
          end_date: byId('newSemesterEnd').value
        };
        var result = await adapter.copyCurrentSemester(info);
        acceptSemesterValidation(result);
      });
    });

    byId('previewSemesterImportBtn').addEventListener('click', function () {
      perform(this, '正在预览...', async function () {
        var result = await adapter.previewSemesterImport(semesterImportJobId);
        if (!result.ok) { setImportMessage(result.error || '差异预览失败。'); return; }
        semesterImportTarget = result.semester.semester_id;
        byId('newSemesterId').value = result.semester.semester_id;
        byId('newSemesterName').value = result.semester.semester_name;
        byId('newSemesterStart').value = result.semester.start_date;
        byId('newSemesterEnd').value = result.semester.end_date;
        renderImportResult(result, '目标：' + result.semester.semester_name + '（' + result.semester.start_date + ' 至 ' + result.semester.end_date + '）');
        var counts = Object.keys(result.counts || {}).map(function (key) { return key + ' ' + result.counts[key]; }).join('；');
        var detail = document.createElement('p');
        detail.textContent = '导入数据：' + counts;
        byId('semesterImportSummary').appendChild(detail);
        var differences = result.differences || {};
        var diffDetail = document.createElement('p');
        function masterText(label, value) {
          value = value || { added: [], modified: [], inactive: [] };
          return label + ' 新增' + value.added.length + ' / 修改' + value.modified.length + ' / 停用' + value.inactive.length;
        }
        diffDetail.textContent = masterText('教师', differences.teachers) + '；' + masterText('学科', differences.subjects) + '；' + masterText('年级', differences.grades) + '；能力关系 ' + (differences.capabilities || 0) + '；周课程 ' + (differences.weekly_courses || 0) + '；教师冲突 ' + (differences.teacher_conflicts || 0) + '；年级冲突 ' + (differences.grade_conflicts || 0) + '；节次 ' + (differences.periods || 0) + '；校历例外 ' + (differences.calendar_exceptions || 0) + '；禁用时段 ' + (differences.blocked_slots || 0) + '；请假 ' + (differences.leave_requests || 0) + '。';
        byId('semesterImportSummary').appendChild(diffDetail);
        byId('commitSemesterImportBtn').disabled = !result.can_commit;
        byId('semesterImportStatus').textContent = result.can_commit ? '等待导入' : '目标学期已存在';
        setImportProgress(5, result.can_commit ? 6 : 5);
        setImportMessage(result.can_commit ? '差异预览完成，可自动备份并导入非活动学期。' : '目标学期已存在，不能静默覆盖。', result.can_commit);
      });
    });

    byId('commitSemesterImportBtn').addEventListener('click', function () {
      if (semesterImportWarningCount > 0 && !window.confirm('模板仍有 ' + semesterImportWarningCount + ' 条警告。请确认已逐条核对并接受这些警告后继续。')) { return; }
      if (!window.confirm('系统将先自动备份当前数据库，再以单事务导入非活动学期。是否继续？')) { return; }
      perform(this, '正在备份并导入...', async function () {
        setImportProgress(5, 6);
        var result = await adapter.commitSemesterImport(semesterImportJobId, true);
        if (!result.ok) { setImportMessage(resultError(result)); return; }
        semesterImportTarget = result.semester_id;
        setSemesterActivation(null);
        byId('activateSemesterBtn').disabled = false;
        byId('semesterImportStatus').textContent = '已导入，尚未激活';
        setImportProgress(8, 9);
        setImportMessage('自动备份 ' + result.backup_id + ' 已完成；单事务导入及导入后完整性校验通过。新学期保持非活动状态，当前实际课表未切换。', true);
        await refreshSemesterActivationStatus();
        await refreshAudit();
      });
    });

    byId('activateSemesterBtn').addEventListener('click', function () {
      perform(this, '正在激活...', async function () {
        await activateImportedSemester(semesterImportTarget);
      });
    });

    byId('rollbackSemesterActivationBtn').addEventListener('click', function () {
      if (!semesterActivation) { return; }
      var target = semesterActivation.target_semester || {};
      var previous = semesterActivation.previous_semester || {};
      if (!window.confirm('将从“' + (target.semester_name || target.semester_id) + '”切回“' + (previous.semester_name || previous.semester_id) + '”。系统会先创建自动备份；“' + (target.semester_name || target.semester_id) + '”的数据将保留。确认撤回本次激活？')) { return; }
      perform(this, '正在恢复...', async function () {
        var result = await adapter.rollbackSemesterActivation(semesterActivation.activation_id);
        if (!result.ok) { setImportMessage(resultError(result)); return; }
        adopt(result);
        committedSnapshot = clone(result);
        renderAll();
        setSemesterActivation(null);
        byId('semesterImportStatus').textContent = '已恢复上一学期';
        setImportMessage('已于 ' + app.displayTime.formatBeijingMinute(result.activation && result.activation.reverted_at_utc) + ' 撤回本次激活并恢复上一学期；新学期数据仍然保留且保持未激活。', true);
        await refreshSemesterActivationStatus();
        await refreshAudit();
      });
    });

    function populateTeacherSelect(id, includeInactive) {
      var select = byId(id);
      if (!select) { return; }
      var previous = select.value;
      select.innerHTML = '';
      model.data.teachers.filter(function (teacher) {
        return includeInactive || (teacher.active && (!Array.isArray(model.data.termTeacherIds) || model.data.termTeacherIds.indexOf(teacher.id) !== -1));
      }).forEach(function (teacher) {
        var option = document.createElement('option');
        option.value = teacher.id;
        option.textContent = teacher.name + (teacher.active ? '' : '（已停用）');
        select.appendChild(option);
      });
      if (Array.from(select.options).some(function (option) { return option.value === previous; })) {
        select.value = previous;
      }
    }

    function refreshTeacherSelects() {
      populateTeacherSelect('teacherSelect', false);
      populateTeacherSelect('leaveTeacherSelect', false);
      populateTeacherSelect('scheduleTeacherSelect', false);
      populateTeacherSelect('datedLeaveTeacherSelect', false);
      populateTeacherSelect('maintenanceTeacherSelect', true);
    }

    function replaceOptions(id, values, placeholder) {
      var select = byId(id);
      if (!select) { return; }
      var previous = select.value;
      select.innerHTML = '';
      if (placeholder != null) {
        var empty = document.createElement('option');
        empty.value = '';
        empty.textContent = placeholder;
        select.appendChild(empty);
      }
      values.forEach(function (item) {
        var option = document.createElement('option');
        option.value = item.value;
        option.textContent = item.text;
        select.appendChild(option);
      });
      if (Array.from(select.options).some(function (option) { return option.value === previous; })) { select.value = previous; }
    }

    function refreshSemesterControls() {
      var term = model.data.term;
      byId('termNotice').textContent = term.name + '：' + term.startDate + ' 至 ' + term.endDate + (term.isTechnicalDefault ? '（技术默认校历）' : '');
      byId('baseCourseStatus').textContent = '当前学期基础课程 ' + model.data.courses.length + ' 条，只读；所有实际调课通过确定版本叠加。';
      replaceOptions('scheduleGradeSelect', model.data.grades.map(function (grade) { return { value: grade, text: model.gradeName(grade) }; }));
      ['leaveStartPeriod', 'leaveEndPeriod'].forEach(function (id) {
        replaceOptions(id, model.data.periods.map(function (period) { return { value: period.id, text: period.name }; }), '-- 选择节次 --');
      });
      refreshLeaveReasons();
      ['leaveStartDate', 'leaveEndDate', 'businessTimeDate'].forEach(function (id) {
        var input = byId(id);
        input.min = term.startDate;
        input.max = term.endDate;
        if (input.value && (input.value < term.startDate || input.value > term.endDate)) { input.value = ''; }
      });
      var weekInput = byId('weekInput');
      weekInput.removeAttribute('min');
      weekInput.removeAttribute('max');
      if (weekInput.dataset.termId !== term.id) {
        weekInput.value = '';
        weekInput.dataset.termId = term.id;
      }
      if (!weekInput.value) {
        var monday = term.startDate;
        while (app.dateUtils.weekdayOf(monday) !== '星期一' && monday < term.endDate) { monday = app.dateUtils.addDays(monday, 1); }
        weekInput.value = monday;
      }
      var dayInput = byId('dayInput');
      dayInput.removeAttribute('min');
      dayInput.removeAttribute('max');
      if (dayInput.dataset.termId !== term.id) {
        dayInput.value = term.startDate;
        dayInput.dataset.termId = term.id;
      }
    }

    function normalizeWeekInput() {
      var input = byId('weekInput');
      var monday = app.dateUtils.mondayOf(input.value);
      if (monday) { input.value = monday; }
      return monday;
    }

    function renderWeek() {
      if (byId('queryDay').checked) {
        renderDay();
        return;
      }
      var mode = byId('queryGrade').checked ? 'grade' : 'teacher';
      var target = mode === 'grade' ? byId('scheduleGradeSelect').value : byId('scheduleTeacherSelect').value;
      ui.renderWeeklySchedule(normalizeWeekInput() || byId('weekInput').value, mode, target, activeMoves(), unresolvedLeaveOccurrenceIds());
      byId('scheduleStatus').textContent = state.versions.length ? '已应用 ' + activeMoves().length + ' 条移动' : '按基础课表显示';
    }

    function renderDay() {
      var input = byId('dayInput');
      var date = app.dateUtils.parseDate(input.value) ? input.value : model.data.term.startDate;
      input.value = date;
      var info = app.effectiveSchedule.dateScheduleInfo(date);
      byId('dayCalendarStatus').textContent = info.label || (info.isMakeupWorkday ? '调休补课｜按' + info.weekday + '课表' : '正常上课日');
      ui.renderDailySchedule(date, activeMoves(), unresolvedLeaveOccurrenceIds());
      byId('scheduleStatus').textContent = state.versions.length ? '已应用 ' + activeMoves().length + ' 条移动' : '按基础课表显示';
    }

    function shiftDay(days) {
      var input = byId('dayInput');
      var date = app.dateUtils.parseDate(input.value) ? input.value : model.data.term.startDate;
      input.value = app.dateUtils.addDays(date, days);
      renderDay();
    }

    function shiftWeek(days) {
      var input = byId('weekInput');
      var monday = normalizeWeekInput() || app.dateUtils.mondayOf(model.data.term.startDate);
      input.value = app.dateUtils.addDays(monday, days);
      renderWeek();
    }

    function syncQueryMode() {
      var gradeMode = byId('queryGrade').checked;
      var dayMode = byId('queryDay').checked;
      byId('scheduleTeacherSelect').parentElement.hidden = gradeMode || dayMode;
      byId('scheduleGradeField').hidden = !gradeMode || dayMode;
      byId('weeklyScheduleControls').hidden = dayMode;
      byId('dailyScheduleControls').hidden = !dayMode;
      renderWeek();
    }
    byId('queryTeacher').addEventListener('change', syncQueryMode);
    byId('queryGrade').addEventListener('change', syncQueryMode);
    byId('queryDay').addEventListener('change', syncQueryMode);
    byId('weekInput').addEventListener('change', normalizeWeekInput);
    byId('previousWeekBtn').addEventListener('click', function () { shiftWeek(-7); });
    byId('nextWeekBtn').addEventListener('click', function () { shiftWeek(7); });
    byId('refreshWeekBtn').addEventListener('click', function () { perform(this, '正在查询...', renderWeek); });
    byId('dayInput').addEventListener('change', renderDay);
    byId('previousDayBtn').addEventListener('click', function () { shiftDay(-1); });
    byId('nextDayBtn').addEventListener('click', function () { shiftDay(1); });
    byId('todayBtn').addEventListener('click', function () {
      byId('dayInput').value = app.businessTime.current(state.businessTime).date;
      renderDay();
    });

    function readLeave() {
      return app.exchangeSolver.createLeaveRequest({
        teacher: byId('datedLeaveTeacherSelect').value,
        startDate: byId('leaveStartDate').value,
        startPeriod: byId('leaveStartPeriod').value,
        endDate: byId('leaveEndDate').value,
        endPeriod: byId('leaveEndPeriod').value,
        leaveType: byId('leaveType').value,
        reasonCode: byId('leaveReason').value,
        notes: byId('leaveNotes').value.trim()
      }, activeMoves());
    }

    function refreshLeaveReasons() {
      var type = byId('leaveType').value || 'personal';
      var choices = type === 'official' ? [
        { value: 'business_trip', text: '公差' }, { value: 'training', text: '培训' },
        { value: 'team_competition', text: '比赛带队' }, { value: 'teaching_research', text: '教研活动' }, { value: 'other', text: '其他' }
      ] : [
        { value: 'sick', text: '病假' }, { value: 'personal', text: '事假' }, { value: 'other', text: '其他' }
      ];
      replaceOptions('leaveReason', choices);
    }

    function renderBatch() {
      var container = byId('leaveBatchList');
      container.innerHTML = '';
      byId('batchCount').textContent = leaveBatch.length + '条';
      byId('leaveStatus').textContent = leaveBatch.length ? '批次中 ' + leaveBatch.length + ' 位教师' : '尚未加入请假';
      if (!leaveBatch.length) {
        var empty = document.createElement('p');
        empty.className = 'empty-state';
        empty.textContent = '先加入一位或多位请假教师。';
        container.appendChild(empty);
        return;
      }
      leaveBatch.forEach(function (entry, index) {
        var row = document.createElement('article');
        row.className = 'batch-item';
        var text = document.createElement('div');
        text.innerHTML = '<strong></strong><span></span>';
        text.firstChild.textContent = entry.leaveRequest.teacher + ' · ' + entry.affected.length + '节受影响';
        var classification = entry.leaveRequest.leaveType === 'personal' ? '因私请假' : entry.leaveRequest.leaveType === 'official' ? '因公请假' : '未分类';
        text.lastChild.textContent = entry.leaveRequest.startDate + ' ' + entry.leaveRequest.startPeriod + ' 至 ' + entry.leaveRequest.endDate + ' ' + entry.leaveRequest.endPeriod + '｜' + classification + '｜' + (entry.leaveRequest.reason || '未填写原因');
        row.appendChild(text);
        var affectedList = document.createElement('ul');
        affectedList.className = 'move-list';
        entry.affected.forEach(function (occurrence) {
          var affectedItem = document.createElement('li');
          affectedItem.textContent = occurrence.date + ' ' + occurrence.period + ' · ' + model.gradeName(occurrence.grade) + ' · ' + model.subjectName(occurrence.subject);
          affectedList.appendChild(affectedItem);
        });
        row.appendChild(affectedList);
        var remove = document.createElement('button');
        remove.type = 'button';
        remove.className = 'icon-button';
        remove.setAttribute('aria-label', '删除' + entry.leaveRequest.teacher + '请假');
        remove.setAttribute('data-remove-leave', String(index));
        remove.textContent = '删除';
        row.appendChild(remove);
        container.appendChild(row);
      });
    }

    function clearPlansData() {
      currentPlans = [];
      selectedPlan = null;
    }

    function renderPlans() {
      byId('saveDraftBtn').disabled = !selectedPlan;
      ui.renderExchangePlans({
        valid: true,
        affected: leaveBatch.reduce(function (all, entry) { return all.concat(entry.affected); }, []),
        plans: currentPlans
      });
    }

    byId('addLeaveToBatchBtn').addEventListener('click', function () {
      perform(this, '正在加入...', async function () {
        var result = readLeave();
        if (!result.valid) { setMessage(result.message); return; }
        var duplicate = leaveBatch.some(function (entry) {
          return entry.leaveRequest.teacher === result.leaveRequest.teacher &&
            entry.leaveRequest.startDate === result.leaveRequest.startDate &&
            entry.leaveRequest.startPeriod === result.leaveRequest.startPeriod &&
            entry.leaveRequest.endDate === result.leaveRequest.endDate &&
            entry.leaveRequest.endPeriod === result.leaveRequest.endPeriod;
        });
        if (duplicate) { setMessage('该请假已在当前批次中。'); return; }
        leaveBatch.push(result);
        state.leaveRequests.push(clone(result.leaveRequest));
        clearPlansData();
        if (!await persist('请假已加入共享批次。', {
          action_type: 'leave_added', object_type: 'leave', object_id: result.leaveRequest.id,
          change_summary: '将' + result.leaveRequest.leaveType + '/' + result.leaveRequest.reasonCode + '请假加入当前批次',
          metadata: { leave_type: result.leaveRequest.leaveType, reason_code: result.leaveRequest.reasonCode, reason: result.leaveRequest.reason }
        })) { return; }
        renderBatch();
        renderPlans();
        setMessage('已加入 ' + result.leaveRequest.teacher + '，可继续加入或生成整体方案。', true);
      });
    });

    byId('leaveType').addEventListener('change', refreshLeaveReasons);

    byId('leaveBatchList').addEventListener('click', function (event) {
      var button = event.target.closest('[data-remove-leave]');
      if (!button) { return; }
      var index = Number(button.getAttribute('data-remove-leave'));
      var entry = leaveBatch[index];
      if (!entry || !window.confirm('删除 ' + entry.leaveRequest.teacher + ' 的本批次请假吗？')) { return; }
      perform(button, '正在删除...', async function () {
        leaveBatch.splice(index, 1);
        clearPlansData();
        if (!await persist('请假已从共享批次删除。', {
          action_type: 'leave_removed', object_type: 'leave', object_id: entry.leaveRequest.id,
          change_summary: '从当前批次移除请假'
        })) { return; }
        renderBatch();
        renderPlans();
        setMessage('已从当前批次删除。', true);
      });
    });

    byId('clearLeaveBatchBtn').addEventListener('click', function () {
      if (!leaveBatch.length || !window.confirm('清空当前请假批次和未保存方案吗？')) { return; }
      perform(this, '正在清空...', async function () {
        leaveBatch = [];
        clearPlansData();
        if (!await persist('共享请假批次已清空。', {
          action_type: 'leave_batch_cleared', object_type: 'leave_batch',
          change_summary: '清空当前请假批次'
        })) { return; }
        renderBatch();
        renderPlans();
        setMessage('当前批次已清空。', true);
      });
    });

    byId('solveLeaveBatchBtn').addEventListener('click', function () {
      var button = this;
      var original = button.textContent;
      var started = Date.now();
      button.disabled = true;
      button.textContent = '正在生成，请稍候……';
      setMessage('请勿重复点击，复杂批次可能需要数秒至数十秒。');
      window.setTimeout(async function () {
        try {
          if (!leaveBatch.length) { setMessage('请先加入至少一条请假。'); return; }
          var diagnostic = solverDiagnostic();
          var businessTime = diagnostic.businessTime;
          if (businessTime.mode === 'manual' && !window.confirm('当前使用手动业务时间：' + businessTime.manualDate + ' ' + businessTime.manualTime + '。已经发生或已开始课程不会参与。选择“确定”继续生成；选择“取消”前往修改业务时间。')) {
            showPanel('settingsPanel');
            return;
          }
          if (leaveBatch.length === 1) {
            var entry = leaveBatch[0];
            currentPlans = entry.affected.length === 1 ? app.exchangeSolver.solveSingle(entry.leaveRequest, entry.affected[0], activeMoves(), [entry.leaveRequest], { businessTime: businessTime }) : app.exchangeSolver.solveBatch(entry.leaveRequest, entry.affected, activeMoves(), [entry.leaveRequest], { searchLimit: 600, businessTime: businessTime });
          } else {
            currentPlans = app.exchangeSolver.solveConcurrent(leaveBatch, activeMoves(), { searchLimit: 900, businessTime: businessTime });
          }
          selectedPlan = null;
          if (!await persist('生成方案及 moves 已保存到共享数据库。', {
            action_type: 'plans_generated', object_type: 'plan_batch',
            change_summary: '生成整体调课方案',
            metadata: { plan_count: currentPlans.length, leave_count: leaveBatch.length }
          })) { return; }
          renderPlans();
          var elapsed = Date.now() - started;
          var limited = Boolean(currentPlans.searchReachedLimit) || currentPlans.some(function (plan) { return plan.scoreSummary.searchReachedLimit; });
          var completeCount = currentPlans.filter(function (plan) { return !plan.unresolvedOccurrenceIds.length; }).length;
          var coverage = completeCount === currentPlans.length ? '当前返回完整方案' : completeCount === 0 ? '当前返回部分方案' : '当前返回完整和部分方案';
          var explored = currentPlans.exploredNodes || currentPlans.reduce(function (max, plan) { return Math.max(max, plan.scoreSummary.exploredNodes || 0); }, 0);
          var nodes = explored ? '；检查候选节点 ' + explored : '';
          if (!currentPlans.length) {
            setMessage('没有满足全部硬约束的方案；当前未返回完整或部分方案；已识别 ' + diagnostic.affected + ' 节，业务时间排除 ' + diagnostic.excluded + ' 节；当前为' + (businessTime.mode === 'manual' ? '手动' : '本机') + '业务时间；实际耗时 ' + elapsed + ' 毫秒' + (limited ? '；搜索达到上限，结果不保证全局最优' : '') + nodes + '。');
            return;
          }
          setMessage('已生成 ' + currentPlans.length + ' 套方案；' + coverage + '；实际耗时 ' + elapsed + ' 毫秒' + (limited ? '；搜索达到上限，结果不保证全局最优' : '') + nodes + '。', true);
        } catch (error) {
          setMessage((error.message || '方案生成失败。') + '；实际耗时 ' + (Date.now() - started) + ' 毫秒。');
        } finally {
          button.disabled = false;
          button.textContent = original;
        }
      }, 0);
    });

    byId('datedLeaveResult').addEventListener('click', function (event) {
      var button = event.target.closest('.plan-select');
      if (!button) { return; }
      selectedPlan = currentPlans.find(function (plan) { return plan.id === button.getAttribute('data-plan-id'); }) || null;
      Array.from(byId('datedLeaveResult').querySelectorAll('.plan-card')).forEach(function (card) {
        card.classList.toggle('is-selected', selectedPlan && card.getAttribute('data-plan-id') === selectedPlan.id);
      });
      Array.from(byId('datedLeaveResult').querySelectorAll('.plan-select')).forEach(function (item) {
        item.textContent = selectedPlan && item.getAttribute('data-plan-id') === selectedPlan.id ? '已选择' : '选择此方案';
      });
      byId('saveDraftBtn').disabled = !selectedPlan;
      setMessage(selectedPlan && selectedPlan.unresolvedOccurrenceIds.length ? '已选择部分候选，可保存为未完整草稿，但不能确认。' : '已选择完整方案，可保存为草稿。', true);
    });

    byId('saveDraftBtn').addEventListener('click', function () {
      perform(this, '正在保存草稿...', async function () {
        if (!selectedPlan) { setMessage('请先选择一套方案。'); return; }
        var draft = app.versioning.createDraft(state, selectedPlan, byId('leaveReason').value.trim(), byId('leaveNotes').value.trim());
        if (!await persist('草稿已保存到共享数据库。', {
          action_type: 'draft_saved', object_type: 'draft', object_id: draft.id,
          change_summary: '保存调课草稿', metadata: { move_count: draft.moves.length }
        })) { return; }
        renderVersions();
        setMessage('草稿已保存，可在“草稿与版本”中查看并确定。', true);
      });
    });

    function moveList(moves) {
      var list = document.createElement('ul');
      list.className = 'move-list';
      app.versioning.diff(moves).forEach(function (item) {
        var line = document.createElement('li');
        line.textContent = item.before + '；' + item.after;
        list.appendChild(line);
      });
      return list;
    }

    function relatedLeaveIdsForVersion(version) {
      var ids = (version.leaveRequests || []).filter(function (id) { return typeof id === 'string' && id; });
      if (!ids.length && version.actionType === 'revert' && version.revertedVersion) {
        var reverted = state.versions.find(function (item) { return item.versionNumber === version.revertedVersion; });
        ids = reverted && (reverted.leaveRequests || []).filter(function (id) { return typeof id === 'string' && id; }) || [];
      }
      return ids;
    }

    function appendRelatedLeaveAction(container, leaveIds) {
      if (!leaveIds.length) {
        var unavailable = document.createElement('span');
        unavailable.className = 'technical-note';
        unavailable.textContent = '关联请假信息不可用';
        container.appendChild(unavailable);
        return;
      }
      var related = document.createElement('button');
      related.type = 'button'; related.className = 'btn btn-small';
      related.dataset.showRelatedLeaves = leaveIds.join('|');
      related.textContent = '查看关联请假';
      container.appendChild(related);
    }

    function renderVersions() {
      var draftList = byId('draftList');
      draftList.innerHTML = '';
      byId('draftCount').textContent = state.drafts.length + '份';
      if (!state.drafts.length) {
        var noDraft = document.createElement('p');
        noDraft.className = 'empty-state';
        noDraft.textContent = '保存方案后会出现在这里。';
        draftList.appendChild(noDraft);
      }
      state.drafts.forEach(function (draft) {
        var card = document.createElement('article');
        card.className = 'history-card';
        var heading = document.createElement('div');
        heading.className = 'history-heading';
        heading.textContent = draft.id + ' · ' + draft.moves.length + '条移动' + (app.versioning.canConfirm(draft) ? '' : ' · 未完整草稿');
        card.appendChild(heading);
        card.appendChild(moveList(draft.moves));
        var actions = document.createElement('div');
        actions.className = 'action-row compact';
        var confirm = document.createElement('button');
        confirm.type = 'button';
        confirm.className = 'btn btn-primary btn-small';
        confirm.setAttribute('data-confirm-draft', draft.id);
        confirm.textContent = app.versioning.canConfirm(draft) ? '确定草稿' : '未覆盖全部请假课程，不能确定';
        confirm.disabled = !app.versioning.canConfirm(draft);
        actions.appendChild(confirm);
        appendRelatedLeaveAction(actions, (draft.leaveRequestIds || []).filter(function (id) { return typeof id === 'string' && id; }));
        var remove = document.createElement('button');
        remove.type = 'button';
        remove.className = 'btn btn-quiet btn-small';
        remove.setAttribute('data-delete-draft', draft.id);
        remove.textContent = '删除草稿';
        actions.appendChild(remove);
        card.appendChild(actions);
        draftList.appendChild(card);
      });

      var versionList = byId('versionList');
      versionList.innerHTML = '';
      byId('versionCount').textContent = state.versions.length + '个版本';
      if (!state.versions.length) {
        var noVersion = document.createElement('p');
        noVersion.className = 'empty-state';
        noVersion.textContent = '确定草稿后会生成版本。';
        versionList.appendChild(noVersion);
      }
      state.versions.slice().reverse().forEach(function (version) {
        var card = document.createElement('article');
        card.className = 'history-card';
        var title = document.createElement('div');
        title.className = 'history-heading';
        title.textContent = formatVersion(version) + ' · ' + (version.actionType === 'revert' ? '撤销恢复' : '已确定');
        card.appendChild(title);
        if (version.actionType === 'revert') {
          var note = document.createElement('p');
          var reverted = versionByNumber(version.revertedVersion);
          note.textContent = '撤销版本：' + (reverted ? formatVersion(reverted) : version.revertedVersion) + '；原因：' + (version.reason || '未填写');
          card.appendChild(note);
        }
        if (version.moves.length) { card.appendChild(moveList(version.moves)); }
        var actions = document.createElement('div');
        actions.className = 'action-row compact';
        appendRelatedLeaveAction(actions, relatedLeaveIdsForVersion(version));
        var plan = state.confirmedPlans.find(function (item) { return item.versionNumber === version.versionNumber; });
        if (version.actionType === 'confirm' && plan && !plan.reverted) {
          var revert = document.createElement('button');
          revert.type = 'button';
          revert.className = 'btn btn-quiet btn-small';
          revert.setAttribute('data-revert-version', version.versionNumber);
          revert.textContent = '撤销此版本';
          actions.appendChild(revert);
        }
        card.appendChild(actions);
        versionList.appendChild(card);
      });
    }

    byId('draftList').addEventListener('click', function (event) {
      var related = event.target.closest('[data-show-related-leaves]');
      if (related) { showRelatedLeaveRecords(related.dataset.showRelatedLeaves.split('|').filter(Boolean)); return; }
      var confirm = event.target.closest('[data-confirm-draft]');
      if (confirm) {
        perform(confirm, '正在确定...', async function () {
          var result = app.versioning.confirmDraft(state, confirm.getAttribute('data-confirm-draft'));
          if (!result.ok) { setStorageMessage(result.error, false); return; }
          currentPlans = [];
          leaveBatch = [];
          if (!await persist('已确定为 ' + formatVersion(result.version) + '。', {
            action_type: 'plan_confirmed', object_type: 'schedule_version', object_id: result.version.versionNumber,
            change_summary: '确定调课草稿', metadata: { move_count: result.version.moves.length }
          })) { return; }
          renderBatch();
          renderPlans();
          renderVersions();
          renderWeek();
        });
        return;
      }
      var remove = event.target.closest('[data-delete-draft]');
      if (remove && window.confirm('删除该草稿吗？已确定版本不会受影响。')) {
        perform(remove, '正在删除...', async function () {
          var draftId = remove.getAttribute('data-delete-draft');
          state.drafts = state.drafts.filter(function (draft) { return draft.id !== draftId; });
          if (!await persist('草稿已删除。', {
            action_type: 'draft_deleted', object_type: 'draft', object_id: draftId,
            change_summary: '删除未确定草稿'
          })) { return; }
          renderVersions();
        });
      }
    });

    byId('versionList').addEventListener('click', function (event) {
      var related = event.target.closest('[data-show-related-leaves]');
      if (related) { showRelatedLeaveRecords(related.dataset.showRelatedLeaves.split('|').filter(Boolean)); return; }
      var button = event.target.closest('[data-revert-version]');
      var targetVersion = button && versionByNumber(button.getAttribute('data-revert-version'));
      if (!button || !window.confirm('撤销 ' + (targetVersion ? formatVersion(targetVersion) : button.getAttribute('data-revert-version')) + ' 并创建新的恢复版本吗？')) { return; }
      perform(button, '正在撤销...', async function () {
        var result = app.versioning.revertVersion(state, button.getAttribute('data-revert-version'), '页面人工撤销');
        if (!result.ok) { setStorageMessage(result.error, false); return; }
        if (!await persist('已生成 ' + formatVersion(result.version) + ' 撤销恢复版本。', {
          action_type: 'version_reverted', object_type: 'schedule_version', object_id: result.version.versionNumber,
          change_summary: '撤销已确定版本', metadata: { reverted_version: button.getAttribute('data-revert-version') }
        })) { return; }
        renderVersions();
        renderWeek();
      });
    });

    byId('exportDataBtn').addEventListener('click', function () {
      perform(this, '正在导出...', async function () {
        var text = await adapter.exportJson(state);
        var blob = new Blob([text], { type: 'application/json' });
        var link = document.createElement('a');
        link.href = URL.createObjectURL(blob);
        link.download = 'classswap-public-demo-' + app.displayTime.formatBeijingMinute(new Date()).replace(/[ :]/g, '-') + '.json';
        link.click();
        URL.revokeObjectURL(link.href);
        setStorageMessage('业务 JSON 已从正式数据源导出。');
      });
    });

    function previewText(summary) {
      return '教师 ' + summary.teachers + '；基础课程 ' + summary.courses + '；附加能力 ' + summary.capabilities +
        '；请假 ' + summary.leaveRequests + '；草稿 ' + summary.drafts + '；确定方案 ' + summary.confirmedPlans +
        '；版本 ' + summary.versions + '；moves ' + summary.moves + '。';
    }

    byId('importDataInput').addEventListener('change', function () {
      var file = this.files[0];
      if (!file) { return; }
      var input = this;
      input.disabled = true;
      setStorageMessage('正在校验旧版业务 JSON...');
      var reader = new FileReader();
      reader.onload = async function () {
        try {
          var preview = await adapter.previewImport(reader.result);
          if (!preview.ok) {
            setStorageMessage(preview.error || 'JSON 校验失败。', false);
            return;
          }
          var summary = previewText(preview.summary);
          byId('migrationSummary').textContent = '迁移预览：' + summary;
          if (!window.confirm('迁移预览：' + summary + ' 是否继续？')) { return; }
          var overwrite = false;
          if (preview.requires_overwrite_confirmation) {
            overwrite = window.confirm('共享数据库已有记录，不支持自动合并。请确认已备份，并明确覆盖当前业务数据。');
            if (!overwrite) { return; }
          }
          var imported = await adapter.importJson(reader.result, overwrite);
          if (!imported.ok) {
            setStorageMessage(resultError(imported), false);
            return;
          }
          adopt(imported);
          committedSnapshot = clone(imported);
          renderAll();
          setStorageMessage('旧版业务 JSON 已事务化迁移；基础课程继续来自共享 SQLite。');
        } catch (error) {
          setStorageMessage(error.message || 'JSON 迁移失败。', false);
        } finally {
          input.disabled = false;
          input.value = '';
        }
      };
      reader.onerror = function () {
        setStorageMessage('JSON 文件读取失败。', false);
        input.disabled = false;
        input.value = '';
      };
      reader.readAsText(file);
    });

    byId('resetDataBtn').addEventListener('click', function () {
      if (!window.confirm('恢复默认数据会清空草稿和版本，是否继续？')) { return; }
      perform(this, '正在恢复...', async function () {
        var reset = await adapter.reset({
          action_type: 'state_reset', object_type: 'workspace',
          change_summary: '恢复默认业务数据'
        });
        if (!reset.ok) { setStorageMessage(resultError(reset), false); return; }
        adopt(reset);
        committedSnapshot = clone(reset);
        renderAll();
        setStorageMessage('已恢复共享数据库默认业务状态。');
      });
    });

    async function saveTeachers(message, audit) {
      state.teachers = model.data.teachers.map(clone);
      if (!await persist(message, audit)) { return false; }
      refreshTeacherSelects();
      return true;
    }

    byId('addTeacherBtn').addEventListener('click', function () {
      var button = this;
      perform(button, '正在新增...', async function () {
        var name = byId('maintenanceTeacherName').value.trim();
        if (!model.addTeacher({ id: name, name: name })) {
          setStorageMessage('新增失败：姓名不能为空且不能重复。', false);
          return;
        }
        await saveTeachers('教师已新增。', {
          action_type: 'teacher_created', object_type: 'teacher', object_id: name,
          change_summary: '新增教师'
        });
      });
    });
    byId('renameTeacherBtn').addEventListener('click', function () {
      var button = this;
      perform(button, '正在保存...', async function () {
        if (model.renameTeacher(byId('maintenanceTeacherSelect').value, byId('maintenanceTeacherName').value.trim())) {
          await saveTeachers('教师姓名已更新。', {
            action_type: 'teacher_updated', object_type: 'teacher', object_id: byId('maintenanceTeacherSelect').value,
            change_summary: '修改教师姓名'
          });
        }
      });
    });
    byId('toggleTeacherBtn').addEventListener('click', function () {
      var button = this;
      perform(button, '正在保存...', async function () {
        var teacher = model.getTeacher(byId('maintenanceTeacherSelect').value);
        if (teacher) {
          model.setTeacherActive(teacher.id, !teacher.active);
          await saveTeachers('教师状态已更新。', {
            action_type: 'teacher_status_updated', object_type: 'teacher', object_id: teacher.id,
            change_summary: teacher.active ? '恢复教师' : '停用教师'
          });
        }
      });
    });
    byId('addCapabilityBtn').addEventListener('click', function () {
      var button = this;
      perform(button, '正在保存...', async function () {
        if (model.addTeacherCapability(byId('maintenanceTeacherSelect').value, byId('maintenanceCapabilityType').value, byId('maintenanceCapabilityValue').value.trim())) {
          await saveTeachers('教师能力已增加。', {
            action_type: 'teacher_capability_added', object_type: 'teacher', object_id: byId('maintenanceTeacherSelect').value,
            change_summary: '增加教师能力'
          });
        }
      });
    });
    byId('removeCapabilityBtn').addEventListener('click', function () {
      if (!window.confirm('删除该附加能力吗？')) { return; }
      var button = this;
      perform(button, '正在保存...', async function () {
        if (model.removeTeacherCapability(byId('maintenanceTeacherSelect').value, byId('maintenanceCapabilityType').value, byId('maintenanceCapabilityValue').value.trim())) {
          await saveTeachers('教师能力已删除。', {
            action_type: 'teacher_capability_removed', object_type: 'teacher', object_id: byId('maintenanceTeacherSelect').value,
            change_summary: '删除教师能力'
          });
        }
      });
    });

    function setTermDependentControlsDisabled(disabled) {
      Array.from(document.querySelectorAll('#schedulePanel button, #schedulePanel input, #schedulePanel select, #leavePanel button, #leavePanel input, #leavePanel select, #versionPanel button, #teacherPanel button, #teacherPanel input, #teacherPanel select, #downloadCurrentSemesterTemplateBtn, #copyCurrentSemesterBtn')).forEach(function (control) {
        if (disabled && !control.disabled) {
          control.disabled = true;
          control.dataset.noActiveSemesterDisabled = 'true';
        } else if (!disabled && control.dataset.noActiveSemesterDisabled === 'true') {
          control.disabled = false;
          delete control.dataset.noActiveSemesterDisabled;
        }
      });
    }

    function renderNoActiveSemester() {
      setTermDependentControlsDisabled(true);
      byId('termNotice').textContent = '请先导入并激活一个学期。';
      byId('baseCourseStatus').textContent = '当前没有已导入学期，请上传标准学期 ZIP。';
      byId('scheduleStatus').textContent = '请先导入并激活一个学期';
      byId('weeklyScheduleResult').innerHTML = '<p class="empty-state">请先导入并激活一个学期。</p>';
      byId('leaveStatus').textContent = '请先导入并激活一个学期';
      byId('leaveBatchList').innerHTML = '<p class="empty-state">请先导入并激活一个学期。</p>';
      byId('datedLeaveResult').innerHTML = '<p class="empty-state">请先导入并激活一个学期。</p>';
      byId('draftList').innerHTML = '<p class="empty-state">请先导入并激活一个学期。</p>';
      byId('versionList').innerHTML = '<p class="empty-state">请先导入并激活一个学期。</p>';
      byId('solverConstraintSummary').textContent = '请先导入并激活一个学期。';
    }

    function renderAll() {
      if (!hasActiveSemester) {
        renderBusinessTime(true);
        renderSessionIdentity();
        renderNoActiveSemester();
        return;
      }
      setTermDependentControlsDisabled(false);
      refreshTeacherSelects();
      refreshSemesterControls();
      populateStatisticsFilters();
      renderBatch();
      renderPlans();
      renderVersions();
      renderWeek();
      renderBusinessTime(true);
      renderSessionIdentity();
      renderSolverConstraints();
    }

    function onboardingStorageKey() {
      var identity = app.runtimeIdentity || {};
      return (identity.storagePrefix || 'classswap_public_demo_v1') + ':session_confirmed';
    }
    function onboardingConfirmed() {
      try { return window.sessionStorage.getItem(onboardingStorageKey()) === '1'; } catch (_error) { return false; }
    }
    function markOnboardingConfirmed() {
      try { window.sessionStorage.setItem(onboardingStorageKey(), '1'); } catch (_error) { /* session confirmation is best effort */ }
    }
    function clearOnboardingConfirmation() {
      try { window.sessionStorage.removeItem(onboardingStorageKey()); } catch (_error) { /* session confirmation is best effort */ }
    }
    function renderOnboarding() {
      var dialog = byId('sessionOnboardingDialog');
      if (!adapter.isShared || onboardingConfirmed()) { dialog.hidden = true; return; }
      var session = app.sessionContext.getSession();
      var current = app.businessTime.current(state.businessTime);
      byId('onboardingDeviceName').value = session.device_name || '本机浏览器';
      byId('onboardingOperatorName').value = session.operator_name || '教务主任';
      byId('onboardingBusinessTime').textContent = current.warning ? '当前使用手动业务时间：' + current.date + ' ' + current.time + '。请确认继续使用或切回跟随本机时间。' : '当前业务时间：跟随本机时间 · ' + current.date + ' ' + current.time;
      byId('onboardingManualChoices').hidden = !current.warning;
      dialog.hidden = false;
    }
    byId('keepManualBusinessTimeBtn').addEventListener('click', function () { renderOnboarding(); });
    byId('useSystemBusinessTimeBtn').addEventListener('click', function () {
      state.businessTime = app.businessTime.normalize({ mode: 'system' });
      renderBusinessTime(true); renderOnboarding();
    });
    byId('confirmSessionOnboardingBtn').addEventListener('click', function () {
      perform(this, '正在进入...', async function () {
        var deviceName = byId('onboardingDeviceName').value.trim();
        var operatorName = byId('onboardingOperatorName').value.trim();
        if (!deviceName || !operatorName) { byId('sessionOnboardingMessage').textContent = '请填写设备名称和当前操作者。'; return; }
        var session = app.sessionContext.getSession();
        app.sessionContext.configure({ device_name: deviceName, operator_id: session.operator_id || newOperatorId(), operator_name: operatorName });
        await adapter.registerSession();
        if (!hasActiveSemester) {
          markOnboardingConfirmed();
          renderSessionIdentity();
          byId('sessionOnboardingDialog').hidden = true;
          byId('sessionOnboardingMessage').textContent = '';
          setStorageMessage('验收身份已确认；请上传并激活一个学期。', true);
          return;
        }
        if (!await persist('已确认本次启动会话。', { action_type: 'settings_updated', object_type: 'settings', object_id: 'session_onboarding', change_summary: '确认启动会话与业务时间' })) {
          byId('sessionOnboardingMessage').textContent = '启动确认未保存：' + byId('storageMessage').textContent;
          return;
        }
        markOnboardingConfirmed();
        renderSessionIdentity();
        byId('sessionOnboardingDialog').hidden = true;
        byId('sessionOnboardingMessage').textContent = '';
        await refreshAudit();
      });
    });

    renderAll();
    setImportProgress(0, 1);
    configurePublicDemoTools();
    refreshSemesterActivationStatus().catch(function () { setSemesterActivation(null); });
    refreshAudit();
    renderOnboarding();
    if (loaded.error) {
      setStorageMessage(loaded.error, false);
    } else {
      setStorageMessage(adapter.isShared ? '共享 SQLite 数据已加载。' : '旧版浏览器本地数据已加载。', true);
    }
    app.runtime = {
      getState: function () { return clone(state); },
      getLeaveBatch: function () { return clone(leaveBatch); },
      getPlans: function () { return clone(currentPlans); },
      getBusinessTime: function () { return clone(state.businessTime); },
      getRevision: function () { return adapter.getRevision(); },
      reload: async function () {
        var refreshed = await adapter.reload();
        adopt(refreshed);
        committedSnapshot = clone(refreshed);
        renderAll();
        return clone(state);
      }
    };
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', function () {
      bootstrap().catch(function (error) {
        console.error('课程管理系统初始化失败：', error);
        showBootstrapFailure(error);
      });
    });
  } else {
    bootstrap().catch(function (error) {
      console.error('课程管理系统初始化失败：', error);
      showBootstrapFailure(error);
    });
  }
}(window.CourseScheduler));
