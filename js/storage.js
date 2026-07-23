(function (app) {
  'use strict';

  var schemaVersion = 1;

  function storageKey() {
    return ((app.runtimeIdentity && app.runtimeIdentity.storagePrefix) || 'classswap_public_demo_v1') + ':business_state';
  }

  function defaultState() {
    return { schemaVersion: schemaVersion, leaveRequests: [], drafts: [], confirmedPlans: [], versions: [], teachers: app.model.data.teachers.map(function (teacher) { return JSON.parse(JSON.stringify(teacher)); }), businessTime: app.businessTime.normalize() };
  }

  function normalizeState(value) {
    value.businessTime = app.businessTime.normalize(value.businessTime);
    return value;
  }

  function validateState(value) {
    return Boolean(value && value.schemaVersion === schemaVersion && Array.isArray(value.leaveRequests) && Array.isArray(value.drafts) && Array.isArray(value.confirmedPlans) && Array.isArray(value.versions) && Array.isArray(value.teachers));
  }

  function load(storage) {
    var target = storage || window.localStorage;
    var raw = target.getItem(storageKey());
    if (!raw) { return { state: defaultState(), error: null, raw: null }; }
    try {
      var value = JSON.parse(raw);
      return validateState(value) ? { state: normalizeState(value), error: null, raw: raw } : { state: defaultState(), error: '本地数据格式或schemaVersion无效，未覆盖原数据。', raw: raw };
    } catch (error) {
      return { state: defaultState(), error: '本地数据无法解析，未覆盖原数据。', raw: raw };
    }
  }

  function save(state, storage) {
    var target = storage || window.localStorage;
    if (!validateState(state)) { return { ok: false, error: '保存数据格式无效。' }; }
    try { target.setItem(storageKey(), JSON.stringify(state)); return { ok: true }; } catch (error) { return { ok: false, error: '本地存储失败：' + error.message }; }
  }

  function exportJson(state) { return JSON.stringify(state, null, 2); }

  function importJson(text, storage) {
    try {
      var value = JSON.parse(text);
      if (!validateState(value)) { return { ok: false, error: '导入文件的schemaVersion或结构无效。' }; }
      normalizeState(value);
      var saved = save(value, storage);
      return saved.ok ? { ok: true, state: value } : saved;
    } catch (error) { return { ok: false, error: '导入文件不是有效JSON。' }; }
  }

  function reset(storage) {
    var state = defaultState();
    var saved = save(state, storage);
    return saved.ok ? { ok: true, state: state } : saved;
  }

  app.storage = { schemaVersion: schemaVersion, defaultState: defaultState, validateState: validateState, load: load, save: save, exportJson: exportJson, importJson: importJson, reset: reset };
  Object.defineProperty(app.storage, 'key', { get: storageKey });
}(window.CourseScheduler));
