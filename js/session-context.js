(function (app, global) {
  'use strict';

  var SCHEMA_VERSION = 1;
  var MAX_ID_LENGTH = 128;
  var MAX_NAME_LENGTH = 100;
  var issuedIds = Object.create(null);
  var fallbackCounter = 0;
  var defaultContext = null;

  function storageKey() {
    return ((app.runtimeIdentity && app.runtimeIdentity.storagePrefix) || 'classswap_public_demo_v1') + ':session';
  }

  function isObject(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
  }

  function normalizeText(value, maximum) {
    if (typeof value !== 'string') { return ''; }
    return value.replace(/\s+/g, ' ').trim().slice(0, maximum);
  }

  function normalizeId(value) {
    var normalized = normalizeText(value, MAX_ID_LENGTH);
    if (!normalized || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(normalized)) { return ''; }
    return normalized;
  }

  function clone(value) {
    return JSON.parse(JSON.stringify(value));
  }

  function safeStorage(storage) {
    return storage && typeof storage.getItem === 'function' && typeof storage.setItem === 'function' ? storage : null;
  }

  function readStorage(storage) {
    if (!storage) { return null; }
    try {
      return storage.getItem(storageKey());
    } catch (_error) {
      return null;
    }
  }

  function writeStorage(storage, record) {
    if (!storage) { return false; }
    try {
      storage.setItem(storageKey(), JSON.stringify(record));
      return true;
    } catch (_error) {
      return false;
    }
  }

  function hex(bytes) {
    var output = '';
    for (var index = 0; index < bytes.length; index += 1) {
      output += bytes[index].toString(16).padStart(2, '0');
    }
    return output;
  }

  function randomToken(cryptoObject, clock) {
    var value;
    if (cryptoObject && typeof cryptoObject.randomUUID === 'function') {
      try { value = cryptoObject.randomUUID(); } catch (_error) { value = ''; }
    }
    if (!value && cryptoObject && typeof cryptoObject.getRandomValues === 'function') {
      try {
        var bytes = new Uint8Array(16);
        cryptoObject.getRandomValues(bytes);
        value = hex(bytes);
      } catch (_error2) {
        value = '';
      }
    }
    if (!value) {
      fallbackCounter += 1;
      var now = readClock(clock).getTime().toString(16);
      value = now + '-' + fallbackCounter.toString(16) + '-' + Math.floor(Math.random() * 0x100000000).toString(16);
    }
    value = normalizeId(String(value).replace(/[^A-Za-z0-9._:-]/g, '-'));
    if (!value) {
      fallbackCounter += 1;
      value = 'fallback-' + fallbackCounter.toString(16);
    }
    if (issuedIds[value]) {
      fallbackCounter += 1;
      value += '-' + fallbackCounter.toString(16);
    }
    issuedIds[value] = true;
    return value;
  }

  function readClock(clock) {
    var candidate;
    try {
      candidate = typeof clock === 'function' ? clock() : clock && typeof clock.now === 'function' ? clock.now() : new Date();
    } catch (_error) {
      candidate = new Date();
    }
    if (candidate instanceof Date && !Number.isNaN(candidate.getTime())) { return new Date(candidate.getTime()); }
    if (typeof candidate === 'number' || typeof candidate === 'string') {
      var parsed = new Date(candidate);
      if (!Number.isNaN(parsed.getTime())) { return parsed; }
    }
    return new Date();
  }

  function timezoneFrom(options, globalObject) {
    if (options && typeof options.timezone === 'string' && options.timezone.trim()) {
      return options.timezone.trim();
    }
    var intl = globalObject && globalObject.Intl;
    try {
      if (intl && typeof intl.DateTimeFormat === 'function') {
        var resolved = intl.DateTimeFormat().resolvedOptions();
        if (resolved && typeof resolved.timeZone === 'string' && resolved.timeZone) { return resolved.timeZone; }
      }
    } catch (_error) {
      // Fall through to a stable explicit value when Intl is unavailable.
    }
    return 'UTC';
  }

  function userAgentFrom(options, globalObject) {
    if (options && typeof options.userAgent === 'string') { return options.userAgent.slice(0, 2048); }
    var navigatorObject = globalObject && globalObject.navigator;
    return navigatorObject && typeof navigatorObject.userAgent === 'string' ? navigatorObject.userAgent.slice(0, 2048) : '';
  }

  function normalizeRecord(value, deviceId) {
    var record = isObject(value) ? value : {};
    var normalizedDeviceId = normalizeId(record.device_id) || deviceId;
    var operatorId = normalizeId(record.operator_id) || null;
    var operatorName = normalizeText(record.operator_name, MAX_NAME_LENGTH);
    if (!operatorId || !operatorName) {
      operatorId = null;
      operatorName = '';
    }
    return {
      schema_version: SCHEMA_VERSION,
      device_id: normalizedDeviceId,
      device_name: normalizeText(record.device_name, MAX_NAME_LENGTH),
      operator_id: operatorId,
      operator_name: operatorName
    };
  }

  function defaultShared(globalObject) {
    if (!globalObject || !globalObject.location) { return false; }
    return globalObject.location.protocol === 'http:' || globalObject.location.protocol === 'https:';
  }

  function defaultStorage(globalObject) {
    try { return globalObject && globalObject.localStorage ? globalObject.localStorage : null; } catch (_error) { return null; }
  }

  function create(options) {
    options = options || {};
    var globalObject = options.global || global;
    var shared = options.shared === true;
    var storage = safeStorage(options.storage || defaultStorage(globalObject));
    var cryptoObject = options.crypto || (globalObject && globalObject.crypto);
    var clock = options.clock;
    var userAgent = userAgentFrom(options, globalObject);
    var record = null;

    function ensureRecord() {
      if (!shared) { return null; }
      if (record) { return record; }
      var deviceId = randomToken(cryptoObject, clock);
      var raw = readStorage(storage);
      var parsed = null;
      var parsedSuccessfully = false;
      if (raw) {
        try {
          parsed = JSON.parse(raw);
          parsedSuccessfully = isObject(parsed);
        } catch (_error) {
          parsed = null;
        }
      }
      if (parsedSuccessfully && normalizeId(parsed.device_id)) {
        deviceId = normalizeId(parsed.device_id);
      }
      record = normalizeRecord(parsedSuccessfully ? parsed : null, deviceId);
      writeStorage(storage, record);
      return record;
    }

    function persist() {
      if (!record) { return false; }
      return writeStorage(storage, record);
    }

    function session() {
      var current = ensureRecord();
      return current ? clone(current) : null;
    }

    function setDeviceName(name) {
      var current = ensureRecord();
      if (!current) { return null; }
      current.device_name = normalizeText(name, MAX_NAME_LENGTH);
      persist();
      return clone(current);
    }

    function setOperator(operator, maybeName) {
      var current = ensureRecord();
      if (!current) { return null; }
      var source = isObject(operator) ? operator : { operator_id: operator, operator_name: maybeName };
      current.operator_id = normalizeId(source.operator_id != null ? source.operator_id : source.id) || null;
      current.operator_name = normalizeText(source.operator_name != null ? source.operator_name : source.name, MAX_NAME_LENGTH);
      persist();
      return clone(current);
    }

    function configure(metadata) {
      var current = ensureRecord();
      if (!current) { return null; }
      metadata = isObject(metadata) ? metadata : {};
      if (Object.prototype.hasOwnProperty.call(metadata, 'device_name')) {
        current.device_name = normalizeText(metadata.device_name, MAX_NAME_LENGTH);
      }
      if (Object.prototype.hasOwnProperty.call(metadata, 'operator_id')) {
        current.operator_id = normalizeId(metadata.operator_id) || null;
      }
      if (Object.prototype.hasOwnProperty.call(metadata, 'operator_name')) {
        current.operator_name = normalizeText(metadata.operator_name, MAX_NAME_LENGTH);
      }
      persist();
      return clone(current);
    }

    function clearOperator() {
      return setOperator(null, '');
    }

    function clear() {
      record = null;
      if (!storage) { return; }
      try { storage.removeItem(storageKey()); } catch (_error) { /* best effort */ }
    }

    function requestContext() {
      var current = ensureRecord();
      if (!current) { return null; }
      var now = readClock(clock);
      fallbackCounter += 1;
      var requestId = 'request-' + randomToken(cryptoObject, clock) + '-' + fallbackCounter.toString(16);
      return {
        request_id: requestId,
        client_time: now.toISOString(),
        client_timezone: timezoneFrom(options, globalObject),
        operator_id: current.operator_id,
        operator_name: current.operator_name,
        device_id: current.device_id,
        device_name: current.device_name,
        browser_user_agent: userAgent
      };
    }

    return {
      isShared: shared,
      storageKey: storageKey(),
      deviceIdIsAuthentication: false,
      getSession: session,
      setDeviceName: setDeviceName,
      setOperator: setOperator,
      clearOperator: clearOperator,
      clear: clear,
      configure: configure,
      buildRequestContext: requestContext
    };
  }

  function getDefault() {
    if (!defaultContext) {
      defaultContext = create({
        shared: defaultShared(global),
        global: global
      });
    }
    return defaultContext;
  }

  app.sessionContext = {
    schemaVersion: SCHEMA_VERSION,
    deviceIdIsAuthentication: false,
    create: create,
    getSession: function () { return getDefault().getSession(); },
    setDeviceName: function (name) { return getDefault().setDeviceName(name); },
    setOperator: function (operator, name) { return getDefault().setOperator(operator, name); },
    clearOperator: function () { return getDefault().clearOperator(); },
    clear: function () { return getDefault().clear(); },
    configure: function (metadata) { return getDefault().configure(metadata); },
    buildRequestContext: function () { return getDefault().buildRequestContext(); }
  };
  Object.defineProperty(app.sessionContext, 'key', { get: storageKey });
}(window.CourseScheduler, window));
