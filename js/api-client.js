(function (app) {
  'use strict';

  function requestHeaders(options) {
    var headers = Object.assign({}, (options && options.headers) || {});
    var identity = app.runtimeIdentity && app.runtimeIdentity.appIdentity;
    if (identity) { headers['X-App-Identity'] = identity; }
    var context = app.sessionContext && app.sessionContext.buildRequestContext();
    if (!context) { return headers; }
    headers['X-Request-Id'] = context.request_id;
    headers['X-Client-Time'] = context.client_time;
    headers['X-Client-Timezone'] = context.client_timezone;
    if (context.operator_id) { headers['X-Operator-Id'] = context.operator_id; }
    if (context.device_id) { headers['X-Device-Id'] = context.device_id; }
    return headers;
  }

  async function request(path, options) {
    var response;
    try {
      options = Object.assign({ cache: 'no-store' }, options || {});
      options.headers = requestHeaders(options);
      response = await fetch(path, options);
    } catch (networkError) {
      var unavailable = new Error('无法连接共享 SQLite 服务。');
      unavailable.code = 'network_error';
      throw unavailable;
    }
    var payload;
    try {
      payload = await response.json();
    } catch (parseError) {
      var invalid = new Error('共享服务返回了无法解析的响应。');
      invalid.code = 'invalid_response';
      invalid.status = response.status;
      throw invalid;
    }
    if (!response.ok || payload.ok === false) {
      var error = new Error(payload.message || '共享服务请求失败。');
      error.code = payload.error_code || 'request_failed';
      error.status = response.status;
      error.dataRevision = payload.latest_revision != null ? payload.latest_revision : payload.data_revision;
      throw error;
    }
    return payload;
  }

  async function requestDownload(path, options) {
    var response;
    try {
      options = Object.assign({ cache: 'no-store' }, options || {});
      options.headers = requestHeaders(options);
      response = await fetch(path, options);
    } catch (_networkError) {
      var unavailable = new Error('无法连接共享 SQLite 服务。');
      unavailable.code = 'network_error';
      throw unavailable;
    }
    if (!response.ok) {
      var payload;
      try { payload = await response.json(); } catch (_parseError) { payload = {}; }
      var error = new Error(payload.message || '下载文件失败。');
      error.code = payload.error_code || 'request_failed';
      error.status = response.status;
      throw error;
    }
    var disposition = response.headers.get('Content-Disposition') || '';
    var match = disposition.match(/filename="([^"]+)"/i);
    return {
      blob: await response.blob(),
      filename: match ? match[1] : 'classswap-public-demo-backup.zip'
    };
  }

  function jsonOptions(method, payload) {
    return {
      method: method,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    };
  }

  function defaultDeviceName() {
    return '本机浏览器';
  }

  async function registerSession() {
    if (!app.sessionContext) { return null; }
    var session = app.sessionContext.getSession();
    if (!session) { return null; }
    if (!session.device_name) {
      session = app.sessionContext.configure({ device_name: defaultDeviceName() });
    }
    await request('/api/devices', jsonOptions('POST', {
      device_id: session.device_id,
      name: session.device_name,
      user_agent: window.navigator && window.navigator.userAgent ? window.navigator.userAgent : ''
    }));
    if (session.operator_id && session.operator_name) {
      await request('/api/operators', jsonOptions('POST', {
        operator_id: session.operator_id,
        name: session.operator_name,
        active: true
      }));
    }
    return session;
  }

  app.apiClient = {
    getState: function () { return request('/api/state'); },
    saveState: function (payload) { return request('/api/state', jsonOptions('PUT', payload)); },
    reset: function (expectedRevision, audit) { return request('/api/reset', jsonOptions('POST', { expected_revision: expectedRevision, audit: audit })); },
    exportBusiness: function () { return request('/api/export/business'); },
    previewLegacy: function (text) { return request('/api/legacy/import/preview', jsonOptions('POST', { json: text })); },
    commitLegacy: function (text, expectedRevision, confirmOverwrite) {
      return request('/api/legacy/import/commit', jsonOptions('POST', {
        json: text,
        expected_revision: expectedRevision,
        confirm_overwrite: confirmOverwrite === true,
        audit: {
          action_type: 'legacy_import',
          object_type: 'workspace',
          change_summary: '迁移旧版业务 JSON'
        }
      }));
    },
    registerSession: registerSession,
    listAudit: function (limit, offset, filters) {
      var query = new URLSearchParams(Object.assign({ limit: limit || 100, offset: offset || 0 }, filters || {}));
      return request('/api/audit?' + query.toString());
    },
    getStatistics: function (filters) {
      var query = new URLSearchParams(filters || {});
      return request('/api/statistics?' + query.toString());
    },
    exportPortable: function () {
      return requestDownload('/api/backups/export', jsonOptions('POST', { reason: 'manual_export' }));
    },
    restorePortable: function (file) {
      return request('/api/backups/restore', {
        method: 'POST',
        headers: { 'Content-Type': 'application/zip' },
        body: file
      });
    },
    downloadBlankSemesterTemplate: function () {
      return requestDownload('/api/templates/blank');
    },
    downloadCurrentSemesterTemplate: function () {
      return requestDownload('/api/templates/current-semester');
    },
    validateSemesterTemplate: function (file) {
      return request('/api/semester-import/validate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/zip' },
        body: file
      });
    },
    validateSemesterFiles: function (files) {
      return request('/api/semester-import/validate-files', jsonOptions('POST', { files: files }));
    },
    copyCurrentSemester: function (semesterInfo) {
      return request('/api/semester-import/copy-current', jsonOptions('POST', semesterInfo));
    },
    previewSemesterImport: function (jobId) {
      return request('/api/semester-import/preview', jsonOptions('POST', { import_job_id: jobId }));
    },
    commitSemesterImport: function (jobId, expectedRevision, confirmWarnings) {
      return request('/api/semester-import/commit', jsonOptions('POST', {
        import_job_id: jobId,
        expected_revision: expectedRevision,
        confirm_warnings: confirmWarnings === true
      }));
    },
    activateSemester: function (semesterId, expectedRevision) {
      return request('/api/semester-import/activate', jsonOptions('POST', {
        semester_id: semesterId,
        expected_revision: expectedRevision
      }));
    },
    getSemesterActivationStatus: function () {
      return request('/api/semester-import/activation-status');
    },
    rollbackSemesterActivation: function (activationId, expectedRevision) {
      return request('/api/semester-import/rollback-activation', jsonOptions('POST', {
        activation_id: activationId,
        expected_revision: expectedRevision
      }));
    },
    deleteSemester: function (semesterId, confirmationSemesterId, expectedRevision) {
      return request('/api/semester-import/delete', jsonOptions('POST', {
        semester_id: semesterId,
        confirmation_semester_id: confirmationSemesterId,
        expected_revision: expectedRevision
      }));
    },
    resetPublicDemoBaseline: function () {
      return request('/api/public-demo/reset-baseline', jsonOptions('POST', { confirm_reset: true }));
    },
    resetPublicDemoScene: function () {
      return request('/api/public-demo/reset-demo', jsonOptions('POST', { confirm_reset: true }));
    }
  };
}(window.CourseScheduler));
