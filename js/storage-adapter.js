(function (app) {
  'use strict';

  var shared = window.location.protocol !== 'file:';
  var revision = null;

  function clone(value) {
    return JSON.parse(JSON.stringify(value));
  }

  function normalizeSnapshot(snapshot) {
    if (!snapshot || snapshot.data_revision == null || !snapshot.state || !snapshot.model_data ||
        !Array.isArray(snapshot.active_leave_batch) || !Array.isArray(snapshot.generated_plans)) {
      var invalid = new Error('共享服务返回的数据结构无效。');
      invalid.code = 'invalid_response';
      throw invalid;
    }
    var normalized = Object.assign({}, snapshot, {
      ok: true,
      data_revision: snapshot.data_revision,
      state: clone(snapshot.state),
      model_data: clone(snapshot.model_data),
      active_leave_batch: clone(snapshot.active_leave_batch),
      generated_plans: clone(snapshot.generated_plans)
    });
    revision = snapshot.data_revision;
    return normalized;
  }

  function legacyModelData(state) {
    var modelData = app.model.getInitialData();
    modelData.teachers = clone(state.teachers);
    return modelData;
  }

  function failure(error) {
    return {
      ok: false,
      error: error.message || '共享数据操作失败。',
      errorCode: error.code || 'request_failed',
      conflict: error.code === 'revision_conflict',
      latestRevision: error.dataRevision
    };
  }

  async function load() {
    if (shared) {
      return normalizeSnapshot(await app.apiClient.getState());
    }
    var loaded = app.storage.load();
    return {
      ok: !loaded.error,
      error: loaded.error,
      raw: loaded.raw,
      data_revision: null,
      state: loaded.state,
      model_data: legacyModelData(loaded.state),
      active_leave_batch: [],
      generated_plans: []
    };
  }

  async function save(state, context) {
    if (!shared) {
      var local = app.storage.save(state);
      return local.ok ? {
        ok: true,
        data_revision: null,
        state: clone(state),
        model_data: legacyModelData(state),
        active_leave_batch: clone(context.activeLeaveBatch || []),
        generated_plans: clone(context.generatedPlans || [])
      } : local;
    }
    try {
      return normalizeSnapshot(await app.apiClient.saveState({
        expected_revision: revision,
        state: state,
        active_leave_batch: context.activeLeaveBatch || [],
        generated_plans: context.generatedPlans || [],
        audit: context.audit || null
      }));
    } catch (error) {
      return failure(error);
    }
  }

  async function exportJson(state) {
    if (!shared) { return app.storage.exportJson(state); }
    var exported = await app.apiClient.exportBusiness();
    return app.storage.exportJson(exported.state);
  }

  async function previewImport(text) {
    if (shared) {
      try { return await app.apiClient.previewLegacy(text); } catch (error) { return failure(error); }
    }
    var imported = app.storage.importJson(text, {
      getItem: function () { return null; },
      setItem: function () {}
    });
    if (!imported.ok) { return imported; }
    return {
      ok: true,
      summary: {
        teachers: imported.state.teachers.length,
        courses: app.model.data.courses.length,
        capabilities: imported.state.teachers.reduce(function (total, teacher) {
          var extra = teacher.additionalCapabilities || {};
          return total + (extra.subjects || []).length + (extra.grades || []).length;
        }, 0),
        leaveRequests: imported.state.leaveRequests.length,
        leaveBatches: 0,
        drafts: imported.state.drafts.length,
        confirmedPlans: imported.state.confirmedPlans.length,
        versions: imported.state.versions.length,
        moves: imported.state.versions.reduce(function (total, version) { return total + version.moves.length; }, 0),
        businessTime: imported.state.businessTime
      },
      requires_overwrite_confirmation: true
    };
  }

  async function importJson(text, confirmOverwrite) {
    if (!shared) {
      var local = app.storage.importJson(text);
      return local.ok ? {
        ok: true,
        data_revision: null,
        state: local.state,
        model_data: legacyModelData(local.state),
        active_leave_batch: [],
        generated_plans: []
      } : local;
    }
    try {
      return normalizeSnapshot(await app.apiClient.commitLegacy(text, revision, confirmOverwrite));
    } catch (error) {
      return failure(error);
    }
  }

  async function reset(audit) {
    if (!shared) {
      var modelData = app.model.getInitialData();
      var state = app.storage.defaultState();
      state.teachers = clone(modelData.teachers);
      var saved = app.storage.save(state);
      return saved.ok ? {
        ok: true,
        data_revision: null,
        state: state,
        model_data: modelData,
        active_leave_batch: [],
        generated_plans: []
      } : saved;
    }
    try { return normalizeSnapshot(await app.apiClient.reset(revision, audit)); } catch (error) { return failure(error); }
  }

  async function registerSession() {
    if (!shared) { return null; }
    return app.apiClient.registerSession();
  }

  async function listAudit(limit, offset) {
    if (!shared) { return { ok: true, events: [] }; }
    try { return await app.apiClient.listAudit(limit, offset); } catch (error) { return failure(error); }
  }

  async function exportPortable() {
    if (!shared) { return failure(new Error('完整数据库迁移包仅在共享 SQLite 模式可用。')); }
    try { return await app.apiClient.exportPortable(); } catch (error) { return failure(error); }
  }

  async function restorePortable(file) {
    if (!shared) { return failure(new Error('完整数据库迁移包仅在共享 SQLite 模式可用。')); }
    try { return normalizeSnapshot(await app.apiClient.restorePortable(file)); } catch (error) { return failure(error); }
  }

  function sharedOnlyError() {
    return failure(new Error('新学期导入仅在共享 SQLite 模式可用。'));
  }

  async function downloadBlankSemesterTemplate() {
    if (!shared) { return sharedOnlyError(); }
    try { return await app.apiClient.downloadBlankSemesterTemplate(); } catch (error) { return failure(error); }
  }

  async function downloadCurrentSemesterTemplate() {
    if (!shared) { return sharedOnlyError(); }
    try { return await app.apiClient.downloadCurrentSemesterTemplate(); } catch (error) { return failure(error); }
  }

  async function validateSemesterTemplate(file) {
    if (!shared) { return sharedOnlyError(); }
    try { return await app.apiClient.validateSemesterTemplate(file); } catch (error) { return failure(error); }
  }

  async function validateSemesterFiles(files) {
    if (!shared) { return sharedOnlyError(); }
    try { return await app.apiClient.validateSemesterFiles(files); } catch (error) { return failure(error); }
  }

  async function copyCurrentSemester(info) {
    if (!shared) { return sharedOnlyError(); }
    try { return await app.apiClient.copyCurrentSemester(info); } catch (error) { return failure(error); }
  }

  async function previewSemesterImport(jobId) {
    if (!shared) { return sharedOnlyError(); }
    try { return await app.apiClient.previewSemesterImport(jobId); } catch (error) { return failure(error); }
  }

  async function commitSemesterImport(jobId, confirmWarnings) {
    if (!shared) { return sharedOnlyError(); }
    try {
      var result = await app.apiClient.commitSemesterImport(jobId, revision, confirmWarnings);
      revision = result.data_revision;
      return result;
    } catch (error) { return failure(error); }
  }

  async function activateSemester(semesterId) {
    if (!shared) { return sharedOnlyError(); }
    try { return normalizeSnapshot(await app.apiClient.activateSemester(semesterId, revision)); } catch (error) { return failure(error); }
  }

  async function semesterActivationStatus() {
    if (!shared) { return { ok: true, activation: null }; }
    try { return await app.apiClient.getSemesterActivationStatus(); } catch (error) { return failure(error); }
  }

  async function rollbackSemesterActivation(activationId) {
    if (!shared) { return sharedOnlyError(); }
    try { return normalizeSnapshot(await app.apiClient.rollbackSemesterActivation(activationId, revision)); } catch (error) { return failure(error); }
  }

  async function deleteSemester(semesterId, confirmationSemesterId) {
    if (!shared) { return sharedOnlyError(); }
    try {
      var result = await app.apiClient.deleteSemester(semesterId, confirmationSemesterId, revision);
      revision = result.data_revision;
      return result;
    } catch (error) { return failure(error); }
  }

  async function resetPublicDemoBaseline() {
    if (!shared) { return sharedOnlyError(); }
    try { return await app.apiClient.resetPublicDemoBaseline(); } catch (error) { return failure(error); }
  }

  async function resetPublicDemoScene() {
    if (!shared) { return sharedOnlyError(); }
    try { return await app.apiClient.resetPublicDemoScene(); } catch (error) { return failure(error); }
  }

  async function getStatistics(filters) {
    if (!shared) { return sharedOnlyError(); }
    try { return await app.apiClient.getStatistics(filters); } catch (error) { return failure(error); }
  }

  app.storageAdapter = {
    isShared: shared,
    load: load,
    reload: load,
    save: save,
    exportJson: exportJson,
    previewImport: previewImport,
    importJson: importJson,
    reset: reset,
    registerSession: registerSession,
    listAudit: listAudit,
    exportPortable: exportPortable,
    restorePortable: restorePortable,
    downloadBlankSemesterTemplate: downloadBlankSemesterTemplate,
    downloadCurrentSemesterTemplate: downloadCurrentSemesterTemplate,
    validateSemesterTemplate: validateSemesterTemplate,
    validateSemesterFiles: validateSemesterFiles,
    copyCurrentSemester: copyCurrentSemester,
    previewSemesterImport: previewSemesterImport,
    commitSemesterImport: commitSemesterImport,
    activateSemester: activateSemester,
    semesterActivationStatus: semesterActivationStatus,
    rollbackSemesterActivation: rollbackSemesterActivation,
    deleteSemester: deleteSemester,
    resetPublicDemoBaseline: resetPublicDemoBaseline,
    resetPublicDemoScene: resetPublicDemoScene,
    getStatistics: getStatistics,
    getRevision: function () { return revision; }
  };
}(window.CourseScheduler));
