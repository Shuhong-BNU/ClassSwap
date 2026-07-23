(function (app) {
  'use strict';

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
      var banner = byId('runtimeModeBanner');
      if (banner) {
        banner.textContent = error.message || '无法加载共享 SQLite 数据。';
        banner.className = 'runtime-banner error';
        banner.hidden = false;
      }
      setStorageMessage(error.message || '无法加载共享 SQLite 数据。', false);
      Array.from(document.querySelectorAll('button, input, select')).forEach(function (control) {
        control.disabled = true;
      });
    }

    function adopt(snapshot) {
      var selectedId = selectedPlan && selectedPlan.id;
      state = clone(snapshot.state);
      state.businessTime = app.businessTime.normalize(state.businessTime);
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

    function showPanel(panelId) {
      Array.from(document.querySelectorAll('.panel')).forEach(function (panel) { panel.hidden = panel.id !== panelId; });
      Array.from(document.querySelectorAll('.tab')).forEach(function (tab) { tab.classList.toggle('is-active', tab.getAttribute('data-section') === panelId); });
      if (panelId === 'statisticsPanel') { refreshStatistics(); }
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
    refreshLeaveReasons();
    if (byId('scheduleTeacherSelect').options.length) { byId('scheduleTeacherSelect').selectedIndex = 0; }
    renderBusinessTime(true);
    window.setInterval(function () { renderBusinessTime(false); }, 30000);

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
      byId('recentAuditSummary').textContent = result.events.length ? '最近记录：' + app.displayTime.formatBeijingDateTime(result.events[0].server_time_utc) + ' · ' + result.events[0].action_type + '。完整记录请在“操作日志”页面查看。' : '暂无操作日志。';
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
        time.textContent = app.displayTime.formatBeijingDateTime(event.server_time_utc || event.display_time) + '（北京时间）';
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

    function acceptSemesterValidation(result) {
      renderImportResult(result, result.valid ? '模板校验通过' : '模板校验未通过');
      if (!result.valid || !result.import_job_id) {
        resetSemesterImportSelection();
        setImportProgress(3, 4);
        setImportMessage(result.error || '请修正模板中的错误后重新上传。');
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
        setImportMessage('当前学期数据模板已下载。包含教师、学科、年级、能力、基础周课表、节次、校历和禁用时段。不包含请假、草稿、调课版本和操作日志。创建新学期前请修改学期 ID、日期并重新核对校历。', true);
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
        byId('activateSemesterBtn').disabled = false;
        byId('semesterImportStatus').textContent = '已导入，尚未激活';
        setImportProgress(8, 9);
        setImportMessage('自动备份 ' + result.backup_id + ' 已完成；单事务导入及导入后完整性校验通过。新学期保持非活动状态，当前实际课表未切换。', true);
        await refreshAudit();
      });
    });

    byId('activateSemesterBtn').addEventListener('click', function () {
      if (!window.confirm('激活后所有客户端将读取新学期课表、校历、节次和禁用时段。是否继续？')) { return; }
      perform(this, '正在激活...', async function () {
        var result = await adapter.activateSemester(semesterImportTarget);
        if (!result.ok) { setImportMessage(resultError(result)); return; }
        adopt(result);
        committedSnapshot = clone(result);
        renderAll();
        byId('semesterImportStatus').textContent = '新学期已激活';
        setImportProgress(9, 0);
        setImportMessage('新学期已激活，正式数据已重新加载。', true);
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
      ['leaveStartDate', 'leaveEndDate', 'businessTimeDate'].forEach(function (id) {
        var input = byId(id);
        input.min = term.startDate;
        input.max = term.endDate;
        if (input.value && (input.value < term.startDate || input.value > term.endDate)) { input.value = ''; }
      });
      byId('weekInput').removeAttribute('min');
      byId('weekInput').removeAttribute('max');
      if (!byId('weekInput').value) {
        var monday = term.startDate;
        while (app.dateUtils.weekdayOf(monday) !== '星期一' && monday < term.endDate) { monday = app.dateUtils.addDays(monday, 1); }
        byId('weekInput').value = monday;
      }
    }

    function renderWeek() {
      var mode = byId('queryGrade').checked ? 'grade' : 'teacher';
      var target = mode === 'grade' ? byId('scheduleGradeSelect').value : byId('scheduleTeacherSelect').value;
      var monday = app.dateUtils.mondayOf(byId('weekInput').value);
      if (monday) { byId('weekInput').value = monday; }
      ui.renderWeeklySchedule(monday || byId('weekInput').value, mode, target, activeMoves());
      byId('scheduleStatus').textContent = state.versions.length ? '已应用 ' + activeMoves().length + ' 条移动' : '按基础课表显示';
    }

    function renderSchoolDay() {
      var date = byId('dayInput').value;
      var holder = byId('dailyScheduleResult'); holder.innerHTML = '';
      var info = app.effectiveSchedule.dateScheduleInfo(date);
      var title = document.createElement('h3'); title.textContent = date + ' 全校日课表' + (info.label ? '｜' + info.label : ''); holder.appendChild(title);
      if (!info.isInstructional) { var empty = document.createElement('p'); empty.className = 'empty-state'; empty.textContent = info.label || '不排课'; holder.appendChild(empty); return; }
      var base = app.effectiveSchedule.baseOccurrencesOn(date);
      var current = app.effectiveSchedule.getEffectiveOccurrencesOn(date, activeMoves());
      var table = document.createElement('table'); table.className = 'schedule-table';
      var header = document.createElement('tr'); ['节次', '年级', '原课程', '现课程'].forEach(function (label) { var cell = document.createElement('th'); cell.textContent = label; header.appendChild(cell); }); table.appendChild(header);
      model.data.periods.forEach(function (period) {
        var baseRows = base.filter(function (item) { return item.period === period.id; });
        var currentRows = current.filter(function (item) { return item.period === period.id; });
        var grades = Array.from(new Set(baseRows.concat(currentRows).map(function (item) { return item.grade; }))).sort();
        grades.forEach(function (grade, index) {
          var line = document.createElement('tr');
          [[index === 0 ? period.name : ''], [grade], [baseRows.filter(function (item) { return item.grade === grade; }).map(function (item) { return model.subjectName(item.subject) + '｜' + (model.getTeacher(item.teacher) || {}).name; }).join('；') || '—'], [currentRows.filter(function (item) { return item.grade === grade; }).map(function (item) { return model.subjectName(item.subject) + '｜' + (model.getTeacher(item.teacher) || {}).name; }).join('；') || '—']].forEach(function (values) { var cell = document.createElement('td'); cell.textContent = values[0]; line.appendChild(cell); }); table.appendChild(line);
        });
      }); holder.appendChild(table);
    }

    function syncQueryMode() {
      var gradeMode = byId('queryGrade').checked;
      byId('scheduleTeacherSelect').parentElement.hidden = gradeMode;
      byId('scheduleGradeField').hidden = !gradeMode;
      renderWeek();
    }
    byId('queryTeacher').addEventListener('change', syncQueryMode);
    byId('queryGrade').addEventListener('change', syncQueryMode);
    byId('weekInput').addEventListener('change', function () { var monday = app.dateUtils.mondayOf(this.value); if (monday) { this.value = monday; } });
    byId('previousWeekBtn').addEventListener('click', function () { var monday = app.dateUtils.mondayOf(byId('weekInput').value); if (monday) { byId('weekInput').value = app.dateUtils.addDays(monday, -7); renderWeek(); } });
    byId('nextWeekBtn').addEventListener('click', function () { var monday = app.dateUtils.mondayOf(byId('weekInput').value); if (monday) { byId('weekInput').value = app.dateUtils.addDays(monday, 7); renderWeek(); } });
    byId('refreshWeekBtn').addEventListener('click', function () { perform(this, '正在查询...', renderWeek); });
    byId('refreshDayBtn').addEventListener('click', function () { perform(this, '正在查询...', renderSchoolDay); });
    byId('dayInput').addEventListener('change', renderSchoolDay);

    function readLeave() {
      return app.exchangeSolver.createLeaveRequest({
        teacher: byId('datedLeaveTeacherSelect').value,
        startDate: byId('leaveStartDate').value,
        startPeriod: byId('leaveStartPeriod').value,
        endDate: byId('leaveEndDate').value,
        endPeriod: byId('leaveEndPeriod').value,
        leaveType: byId('leaveType').value,
        reasonCode: byId('leaveReason').value,
        reason: byId('leaveReason').options[byId('leaveReason').selectedIndex].text,
        notes: byId('leaveNotes').value.trim()
      }, activeMoves());
    }

    function refreshLeaveReasons() {
      var official = byId('leaveType').value === 'official';
      var choices = official ? [['business_trip', '公差'], ['training', '培训'], ['team_competition', '比赛带队'], ['teaching_research', '教研活动'], ['other', '其他']] : [['sick', '病假'], ['personal', '事假'], ['other', '其他']];
      byId('leaveReason').innerHTML = '';
      choices.forEach(function (choice) { var option = document.createElement('option'); option.value = choice[0]; option.textContent = choice[1]; byId('leaveReason').appendChild(option); });
    }
    byId('leaveType').addEventListener('change', refreshLeaveReasons);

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
        text.lastChild.textContent = entry.leaveRequest.startDate + ' ' + entry.leaveRequest.startPeriod + ' 至 ' + entry.leaveRequest.endDate + ' ' + entry.leaveRequest.endPeriod + '｜' + (entry.leaveRequest.leaveType === 'official' ? '因公请假' : '因私请假') + '｜' + (entry.leaveRequest.reason || '未填写');
        row.appendChild(text);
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
          change_summary: '将请假加入当前批次'
        })) { return; }
        renderBatch();
        renderPlans();
        setMessage('已加入 ' + result.leaveRequest.teacher + '，可继续加入或生成整体方案。', true);
      });
    });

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
      setMessage('已选择方案，可保存为草稿。', true);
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
        heading.textContent = draft.id + ' · ' + draft.moves.length + '条移动';
        card.appendChild(heading);
        card.appendChild(moveList(draft.moves));
        var actions = document.createElement('div');
        actions.className = 'action-row compact';
        var confirm = document.createElement('button');
        confirm.type = 'button';
        confirm.className = 'btn btn-primary btn-small';
        confirm.setAttribute('data-confirm-draft', draft.id);
        confirm.textContent = '确定草稿';
        actions.appendChild(confirm);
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
        title.textContent = app.displayTime.formatVersionLabel(version.versionNumber, version.timestamp) + ' · ' + (version.actionType === 'revert' ? '撤销恢复' : '已确定');
        card.appendChild(title);
        if (version.actionType === 'revert') {
          var note = document.createElement('p');
          var reverted = state.versions.find(function (item) { return item.versionNumber === version.revertedVersion; });
          note.textContent = '撤销版本：' + (reverted ? app.displayTime.formatVersionLabel(reverted.versionNumber, reverted.timestamp) : version.revertedVersion) + '；原因：' + (version.reason || '未填写');
          card.appendChild(note);
        }
        if (version.moves.length) { card.appendChild(moveList(version.moves)); }
        var plan = state.confirmedPlans.find(function (item) { return item.versionNumber === version.versionNumber; });
        if (version.actionType === 'confirm' && plan && !plan.reverted) {
          var revert = document.createElement('button');
          revert.type = 'button';
          revert.className = 'btn btn-quiet btn-small';
          revert.setAttribute('data-revert-version', version.versionNumber);
          revert.textContent = '撤销此版本';
          card.appendChild(revert);
        }
        versionList.appendChild(card);
      });
    }

    byId('draftList').addEventListener('click', function (event) {
      var confirm = event.target.closest('[data-confirm-draft]');
      if (confirm) {
        perform(confirm, '正在确定...', async function () {
          var result = app.versioning.confirmDraft(state, confirm.getAttribute('data-confirm-draft'));
          if (!result.ok) { setStorageMessage(result.error, false); return; }
          if (!await persist('已确定为 ' + app.displayTime.formatVersionLabel(result.version.versionNumber, result.version.timestamp) + '。', {
            action_type: 'plan_confirmed', object_type: 'schedule_version', object_id: result.version.versionNumber,
            change_summary: '确定调课草稿', metadata: { move_count: result.version.moves.length }
          })) { return; }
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
      var button = event.target.closest('[data-revert-version]');
      var targetVersion = state.versions.find(function (item) { return item.versionNumber === (button && button.getAttribute('data-revert-version')); });
      if (!button || !window.confirm('撤销 ' + (targetVersion ? app.displayTime.formatVersionLabel(targetVersion.versionNumber, targetVersion.timestamp) : button.getAttribute('data-revert-version')) + ' 并创建新的恢复版本吗？')) { return; }
      perform(button, '正在撤销...', async function () {
        var result = app.versioning.revertVersion(state, button.getAttribute('data-revert-version'), '页面人工撤销');
        if (!result.ok) { setStorageMessage(result.error, false); return; }
        if (!await persist('已生成 ' + result.version.versionNumber + ' 撤销恢复版本。', {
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
        link.download = 'classswap-' + new Date().toISOString().slice(0, 19).replace(/:/g, '-') + '.json';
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

    var statisticsData = null;
    var statisticsColumns = {
      ledger: [{ key: 'teacher_name', label: '教师' }, { key: 'leave_type_label', label: '性质' }, { key: 'reason_label', label: '原因' }, { key: 'start_date', label: '开始日期' }, { key: 'affected_periods', label: '影响课时' }, { key: 'resolved_periods', label: '已解决课时' }, { key: 'processing_status_label', label: '处理状态' }, { key: 'created_at_utc', label: '录入时间' }],
      leave: [{ key: 'teacher_name', label: '教师' }, { key: 'leave_records', label: '请假记录' }, { key: 'affected_periods', label: '影响课时' }, { key: 'resolved_periods', label: '已解决课时' }, { key: 'unresolved_periods', label: '未解决课时' }],
      collaboration: [{ key: 'teacher_name', label: '协同教师' }, { key: 'accepted_periods', label: '当前有效协同课时' }]
    };
    function statisticsFilters() {
      return { start_date: byId('statisticsStartDate').value, end_date: byId('statisticsEndDate').value, leave_type: byId('statisticsLeaveType').value, processing_status: byId('statisticsStatusFilter').value };
    }
    function renderStatisticsTable(id, columns, rows, detail) {
      var holder = byId(id); holder.innerHTML = '';
      if (!rows.length) { holder.textContent = '当前筛选范围没有记录。'; return; }
      var table = document.createElement('table'); table.className = 'schedule-table';
      var head = document.createElement('tr'); columns.forEach(function (column) { var cell = document.createElement('th'); cell.textContent = column.label; head.appendChild(cell); }); if (detail) { var action = document.createElement('th'); action.textContent = '课程明细'; head.appendChild(action); } table.appendChild(head);
      rows.forEach(function (row) {
        var line = document.createElement('tr'); columns.forEach(function (column) { var cell = document.createElement('td'); var value = row[column.key]; cell.textContent = column.key === 'created_at_utc' ? app.displayTime.formatBeijingMinute(value) : (value == null || value === '' ? '—' : value); line.appendChild(cell); });
        if (detail) { var cell = document.createElement('td'); var button = document.createElement('button'); button.className = 'btn btn-small'; button.type = 'button'; button.textContent = '查看课程'; button.addEventListener('click', function () { cell.textContent = row.course_details.map(function (item) { return item.original_date + ' ' + item.original_period + '：' + item.status_label + (item.confirmed_version ? '｜' + app.displayTime.formatVersionLabel(item.confirmed_version, item.confirmed_at_utc) : ''); }).join('；') || '无受影响课程'; }); cell.appendChild(button); line.appendChild(cell); }
        table.appendChild(line);
      }); holder.appendChild(table);
    }
    function renderStatistics() {
      if (!statisticsData) { return; }
      var overview = statisticsData.overview;
      byId('statisticsSummary').textContent = '请假记录 ' + overview.leave_records + ' 条｜影响课时 ' + overview.affected_periods + '｜已确认解决 ' + overview.resolved_periods + '｜未解决 ' + overview.unresolved_periods + '｜当前有效协同教师 ' + overview.collaborator_count;
      renderStatisticsTable('leaveLedgerResult', statisticsColumns.ledger, statisticsData.leave_details, true);
      renderStatisticsTable('leaveStatisticsResult', statisticsColumns.leave, statisticsData.leave_statistics, false);
      renderStatisticsTable('collaborationStatisticsResult', statisticsColumns.collaboration, statisticsData.collaboration_statistics, false);
    }
    async function refreshStatistics() {
      var result = await adapter.getStatistics(statisticsFilters());
      if (!result.ok) { byId('statisticsSummary').textContent = result.error || '统计读取失败。'; return; }
      statisticsData = result; renderStatistics();
    }
    function downloadStatistics(kind) {
      if (!statisticsData) { return; }
      var rows = kind === 'ledger' ? statisticsData.leave_details.map(function (row) { return Object.assign({}, row, { created_at_utc: app.displayTime.formatBeijingMinute(row.created_at_utc) }); }) : statisticsData[kind === 'leave' ? 'leave_statistics' : 'collaboration_statistics'];
      var blob = new Blob([app.statisticsCsv.build(statisticsColumns[kind], rows)], { type: 'text/csv;charset=utf-8' });
      downloadBlob({ blob: blob, filename: 'classswap_' + kind + '_statistics.csv' });
    }
    byId('refreshStatisticsBtn').addEventListener('click', function () { perform(this, '正在刷新...', refreshStatistics); });
    ['statisticsStartDate', 'statisticsEndDate', 'statisticsLeaveType', 'statisticsStatusFilter'].forEach(function (id) { byId(id).addEventListener('change', refreshStatistics); });
    byId('downloadLedgerCsvBtn').addEventListener('click', function () { downloadStatistics('ledger'); });
    byId('downloadLeaveStatisticsCsvBtn').addEventListener('click', function () { downloadStatistics('leave'); });
    byId('downloadCollaborationCsvBtn').addEventListener('click', function () { downloadStatistics('collaboration'); });
    byId('resetDemoScenarioBtn').addEventListener('click', function () {
      if (!window.confirm('将恢复完全合成的公开演示现场，是否继续？')) { return; }
      perform(this, '正在恢复...', async function () { var result = await adapter.resetDemo(); if (!result.ok) { setStorageMessage(result.error || '恢复失败。', false); return; } adopt(result); committedSnapshot = clone(result); renderAll(); await refreshStatistics(); setStorageMessage('已恢复完全合成的公开演示现场。', true); });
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

    function renderAll() {
      refreshTeacherSelects();
      refreshSemesterControls();
      renderBatch();
      renderPlans();
      renderVersions();
      renderWeek();
      if (!byId('dayInput').value) { byId('dayInput').value = model.data.term.startDate; }
      renderSchoolDay();
      renderBusinessTime(true);
      renderSessionIdentity();
      renderSolverConstraints();
      byId('statisticsStartDate').value = model.data.term.startDate;
      byId('statisticsEndDate').value = model.data.term.endDate;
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
        if (!await persist('已确认本次启动会话。', { action_type: 'settings_updated', object_type: 'settings', object_id: 'session_onboarding', change_summary: '确认启动会话与业务时间' })) { return; }
        markOnboardingConfirmed();
        renderSessionIdentity();
        byId('sessionOnboardingDialog').hidden = true;
        await refreshAudit();
      });
    });

    renderAll();
    setImportProgress(0, 1);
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
    document.addEventListener('DOMContentLoaded', bootstrap);
  } else {
    bootstrap();
  }
}(window.CourseScheduler));
