const root = new URL('../', import.meta.url);
const source = await Deno.readTextFile(new URL('js/session-context.js', root));

const BUSINESS_STATE_KEY = 'classswap_public_demo_v1';

function assert(condition, message) {
  if (!condition) { throw new Error(message || '断言失败'); }
}

function assertEqual(actual, expected, message) {
  if (actual !== expected) {
    throw new Error((message || '值不相等') + `（实际：${actual}，期望：${expected}）`);
  }
}

function createStorage(initialValue) {
  const values = Object.create(null);
  const calls = [];
  if (initialValue !== undefined) { values['classswap_public_demo_v1:session'] = initialValue; }
  return {
    calls,
    values,
    getItem(key) {
      calls.push({ method: 'get', key });
      if (key === BUSINESS_STATE_KEY) { throw new Error('业务状态 key 不应被访问'); }
      return Object.prototype.hasOwnProperty.call(values, key) ? values[key] : null;
    },
    setItem(key, value) {
      calls.push({ method: 'set', key, value });
      if (key === BUSINESS_STATE_KEY) { throw new Error('业务状态 key 不应被写入'); }
      values[key] = String(value);
    },
    removeItem(key) {
      calls.push({ method: 'remove', key });
      if (key === BUSINESS_STATE_KEY) { throw new Error('业务状态 key 不应被清除'); }
      delete values[key];
    }
  };
}

function createCrypto() {
  let sequence = 0;
  return {
    randomUUID() {
      sequence += 1;
      return `00000000-0000-4000-8000-${String(sequence).padStart(12, '0')}`;
    }
  };
}

function loadModule(options) {
  const fakeWindow = {
    CourseScheduler: {},
    location: { protocol: options && options.protocol ? options.protocol : 'http:' },
    localStorage: options && options.storage,
    crypto: options && options.crypto,
    navigator: { userAgent: options && options.userAgent ? options.userAgent : 'Test Browser/1.0' },
    Intl: Intl
  };
  new Function('window', source)(fakeWindow);
  return fakeWindow.CourseScheduler.sessionContext;
}

Deno.test('HTTP session context uses a dedicated key and stable device identity', () => {
  const storage = createStorage();
  const contextApi = loadModule({ storage, crypto: createCrypto() });
  const defaultFirst = contextApi.getSession();
  const defaultSecond = contextApi.getSession();
  assert(defaultFirst && defaultSecond, '默认便利 API 应在 HTTP 模式返回会话');
  assertEqual(defaultFirst.device_id, defaultSecond.device_id, '默认便利 API 的 device_id 必须稳定');
  assert(contextApi.buildRequestContext().request_id, '默认便利 API 应可直接构造请求上下文');
  const context = contextApi.create({
    shared: true,
    storage,
    crypto: createCrypto(),
    timezone: 'Asia/Shanghai',
    userAgent: 'Chrome Test/1.0'
  });

  const first = context.getSession();
  const second = context.getSession();
  assert(first && second, '共享模式应返回会话上下文');
  assertEqual(first.device_id, second.device_id, '同一上下文的 device_id 必须稳定');
  assertEqual(first.schema_version, 1, '会话 schema 版本不正确');
  assert(storage.calls.every((call) => call.key !== BUSINESS_STATE_KEY), '不应访问业务状态 key');
  assert(storage.calls.some((call) => call.key === contextApi.key), '应访问专用会话 key');
  assertEqual(contextApi.deviceIdIsAuthentication, false, 'device_id 不得被标记为认证凭据');
});

Deno.test('Different storage objects receive different device IDs', () => {
  const storageA = createStorage();
  const storageB = createStorage();
  const contextApi = loadModule({ crypto: createCrypto() });
  const contextA = contextApi.create({ shared: true, storage: storageA, crypto: createCrypto() });
  const contextB = contextApi.create({ shared: true, storage: storageB, crypto: createCrypto() });
  const idA = contextA.getSession().device_id;
  const idB = contextB.getSession().device_id;
  assert(idA && idB && idA !== idB, '不同存储对象应生成不同 device_id');
  assert(storageA.values[contextApi.key] !== storageB.values[contextApi.key], '不同设备不应共享同一会话记录');
});

Deno.test('Corrupt or incomplete local metadata is recovered without touching business state', () => {
  const storage = createStorage('{not-json');
  const contextApi = loadModule({ storage, crypto: createCrypto() });
  const context = contextApi.create({ shared: true, storage, crypto: createCrypto() });
  const recovered = context.getSession();
  assert(recovered.device_id, '损坏记录恢复后应生成 device_id');
  assertEqual(recovered.device_name, '', '损坏记录恢复后设备名应为空');
  assertEqual(recovered.operator_id, null, '损坏记录恢复后操作者 ID 应为空');
  const persisted = JSON.parse(storage.values[contextApi.key]);
  assertEqual(persisted.device_id, recovered.device_id, '恢复后的会话应持久化');
  assert(storage.calls.every((call) => call.key !== BUSINESS_STATE_KEY), '恢复不应访问业务状态 key');

  const incompleteStorage = createStorage(JSON.stringify({
    schema_version: 999,
    device_id: 'device-existing',
    device_name: '  设备   A  ',
    operator_id: ' operator-1 ',
    operator_name: '  操作者 A  '
  }));
  const incomplete = contextApi.create({ shared: true, storage: incompleteStorage, crypto: createCrypto() }).getSession();
  assertEqual(incomplete.device_id, 'device-existing', '有效 device_id 应保留');
  assertEqual(incomplete.device_name, '设备 A', '设备名应规范化空白');
  assertEqual(incomplete.operator_id, 'operator-1', '操作者 ID 应规范化空白');
  assertEqual(incomplete.operator_name, '操作者 A', '操作者姓名应规范化空白');
  assertEqual(JSON.parse(incompleteStorage.values[contextApi.key]).schema_version, 1, '会话 schema 应升级为当前版本');

  const orphanOperatorStorage = createStorage(JSON.stringify({
    device_id: 'device-orphan',
    operator_id: 'operator-orphan',
    operator_name: ''
  }));
  const orphan = contextApi.create({ shared: true, storage: orphanOperatorStorage, crypto: createCrypto() }).getSession();
  assertEqual(orphan.operator_id, null, '只有操作者 ID 的不完整记录必须清除');
  assertEqual(orphan.operator_name, '', '只有操作者 ID 的不完整记录不得保留姓名');
});

Deno.test('Operator and device metadata are normalized and persisted', () => {
  const storage = createStorage();
  const contextApi = loadModule({ storage, crypto: createCrypto() });
  const context = contextApi.create({ shared: true, storage, crypto: createCrypto() });
  const configured = context.configure({
    device_name: '  值班室   Mac  ',
    operator_id: ' operator-001 ',
    operator_name: '  teacher-04  '
  });
  assertEqual(configured.device_name, '值班室 Mac', '设备名规范化失败');
  assertEqual(configured.operator_id, 'operator-001', '操作者 ID 规范化失败');
  assertEqual(configured.operator_name, 'teacher-04', '操作者姓名规范化失败');
  assertEqual(JSON.parse(storage.values[contextApi.key]).operator_name, 'teacher-04', '操作者姓名未持久化');

  const renamed = context.setDeviceName(' 新设备 ');
  assertEqual(renamed.device_name, '新设备', '设备名更新失败');
  const selected = context.setOperator({ id: 'operator-002', name: ' teacher-05 ' });
  assertEqual(selected.operator_id, 'operator-002', '对象形式操作者 ID 更新失败');
  assertEqual(selected.operator_name, 'teacher-05', '对象形式操作者姓名更新失败');
  const renamedOperator = context.configure({ operator_name: ' 新姓名 ' });
  assertEqual(renamedOperator.operator_id, 'operator-002', '单独更新操作者姓名不应清除 ID');
  assertEqual(renamedOperator.operator_name, '新姓名', '单独更新操作者姓名失败');
  const cleared = context.clearOperator();
  assertEqual(cleared.operator_id, null, '清除操作者 ID 失败');
  assertEqual(cleared.operator_name, '', '清除操作者姓名失败');
});

Deno.test('Clearing a session removes its own stored audit identity', () => {
  const storage = createStorage();
  const contextApi = loadModule({ storage, crypto: createCrypto() });
  const context = contextApi.create({ shared: true, storage, crypto: createCrypto() });
  context.configure({ device_name: '验收设备', operator_id: 'operator-old', operator_name: '验收操作者' });
  context.clear();
  assertEqual(storage.values[contextApi.key], undefined, '清除会话后不得保留旧审计身份');
  const fresh = context.getSession();
  assert(fresh.device_id && fresh.device_id !== 'operator-old', '清除后应生成新的设备会话');
  assertEqual(fresh.operator_id, null, '清除后不得继续使用旧操作者');
});

Deno.test('Request context contains fresh request identity and client clock metadata', () => {
  const storage = createStorage();
  const contextApi = loadModule({ storage, crypto: createCrypto() });
  const context = contextApi.create({
    shared: true,
    storage,
    crypto: createCrypto(),
    clock: () => new Date('2026-07-20T04:05:06.000Z'),
    timezone: 'Asia/Shanghai',
    userAgent: 'Edge Test/2.0'
  });
  context.configure({ device_name: '主控电脑', operator_id: 'operator-001', operator_name: 'teacher-06' });
  const first = context.buildRequestContext();
  const second = context.buildRequestContext();
  assert(first && second, '共享模式应构造请求上下文');
  assert(first.request_id && second.request_id && first.request_id !== second.request_id, '每次请求应生成新的 request_id');
  assert(/^request-[A-Za-z0-9._:-]+$/.test(first.request_id), 'request_id 格式不安全');
  assertEqual(first.client_time, '2026-07-20T04:05:06.000Z', 'client_time 未使用注入时钟');
  assertEqual(first.client_timezone, 'Asia/Shanghai', 'client_timezone 不正确');
  assertEqual(first.device_id, context.getSession().device_id, '请求 device_id 与会话不一致');
  assertEqual(first.device_name, '主控电脑', '请求设备名不正确');
  assertEqual(first.operator_id, 'operator-001', '请求操作者 ID 不正确');
  assertEqual(first.operator_name, 'teacher-06', '请求操作者姓名不正确');
  assertEqual(first.browser_user_agent, 'Edge Test/2.0', '浏览器 UA 不正确');
});

Deno.test('File mode returns no shared context and does not read or write storage', () => {
  const storage = createStorage();
  const contextApi = loadModule({ protocol: 'file:', storage, crypto: createCrypto() });
  const context = contextApi.create({ shared: false, storage, crypto: createCrypto() });
  assertEqual(context.getSession(), null, 'file 模式不应返回共享会话');
  assertEqual(context.buildRequestContext(), null, 'file 模式不应构造共享请求上下文');
  assertEqual(context.setDeviceName('设备'), null, 'file 模式不应写入设备名');
  assertEqual(context.setOperator('operator-001', '操作者'), null, 'file 模式不应写入操作者');
  assertEqual(storage.calls.length, 0, 'file 模式不应访问任何 localStorage key');

  assertEqual(contextApi.getSession(), null, '默认 file 模式也应返回 null');
  assertEqual(storage.calls.length, 0, '默认 file 模式不应访问 localStorage');
});
