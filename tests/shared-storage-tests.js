const root = new URL('../', import.meta.url);
const adapterSource = await Deno.readTextFile(new URL('js/storage-adapter.js', root));

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function assert(condition, message) {
  if (!condition) { throw new Error(message || '断言失败'); }
}

function fixtureState() {
  return {
    schemaVersion: 1,
    leaveRequests: [],
    drafts: [],
    confirmedPlans: [],
    versions: [],
    teachers: [{
      id: 'teacher-01',
      name: '共享教师',
      active: true,
      additionalCapabilities: { subjects: [], grades: [] }
    }],
    businessTime: { mode: 'system', manualDate: '', manualTime: '' }
  };
}

function fixtureModelData() {
  return {
    teachers: fixtureState().teachers,
    subjects: ['数学'],
    grades: ['四年级'],
    weekdays: ['星期一'],
    periods: [{ id: '第三节', start: '10:00' }],
    courses: [{
      id: 'demo-course-001',
      teacher: 'teacher-01',
      subject: '数学',
      grade: '四年级',
      weekday: '星期一',
      period: '第三节'
    }],
    term: { startDate: '2026-01-01', endDate: '2026-06-30' }
  };
}

function createAuthority() {
  var snapshot = {
    ok: true,
    data_revision: 1,
    state: fixtureState(),
    model_data: fixtureModelData(),
    active_leave_batch: [],
    generated_plans: []
  };
  var writes = [];

  function read() { return clone(snapshot); }

  function requireRevision(expected) {
    if (expected !== snapshot.data_revision) {
      var error = new Error('数据版本冲突。');
      error.code = 'revision_conflict';
      error.dataRevision = snapshot.data_revision;
      throw error;
    }
  }

  return {
    read: read,
    writes: writes,
    apiClient: function () {
      return {
        getState: async function () { return read(); },
        saveState: async function (payload) {
          requireRevision(payload.expected_revision);
          writes.push(clone(payload));
          snapshot.state = clone(payload.state);
          snapshot.active_leave_batch = clone(payload.active_leave_batch);
          snapshot.generated_plans = clone(payload.generated_plans);
          snapshot.data_revision += 1;
          return read();
        },
        exportBusiness: async function () {
          return { ok: true, data_revision: snapshot.data_revision, state: clone(snapshot.state) };
        },
        previewLegacy: async function (text) {
          var state = JSON.parse(text);
          return {
            ok: true,
            summary: {
              teachers: state.teachers.length,
              courses: snapshot.model_data.courses.length,
              capabilities: 0,
              leaveRequests: state.leaveRequests.length,
              leaveBatches: 0,
              drafts: state.drafts.length,
              confirmedPlans: state.confirmedPlans.length,
              versions: state.versions.length,
              moves: state.versions.reduce(function (total, version) { return total + version.moves.length; }, 0),
              businessTime: clone(state.businessTime)
            },
            requires_overwrite_confirmation: true
          };
        },
        commitLegacy: async function (text, expectedRevision, confirmOverwrite) {
          requireRevision(expectedRevision);
          assert(confirmOverwrite === true, '覆盖已有共享数据时未传递明确确认');
          snapshot.state = JSON.parse(text);
          snapshot.active_leave_batch = [];
          snapshot.generated_plans = [];
          snapshot.data_revision += 1;
          return read();
        },
        reset: async function (expectedRevision) {
          requireRevision(expectedRevision);
          snapshot.state = fixtureState();
          snapshot.active_leave_batch = [];
          snapshot.generated_plans = [];
          snapshot.data_revision += 1;
          return read();
        }
      };
    }
  };
}

function createClient(authority, conflictingLocalState) {
  var localRaw = JSON.stringify(conflictingLocalState || fixtureState());
  var localReads = 0;
  var localWrites = 0;
  var app = {
    model: { data: fixtureModelData() },
    apiClient: authority.apiClient(),
    storage: {
      load: function () { localReads += 1; return { state: JSON.parse(localRaw), error: null, raw: localRaw }; },
      save: function (state) { localWrites += 1; localRaw = JSON.stringify(state); return { ok: true }; },
      reset: function () { localWrites += 1; return { ok: true, state: fixtureState() }; },
      exportJson: function (state) { return JSON.stringify(state); },
      importJson: function (text) { localWrites += 1; return { ok: true, state: JSON.parse(text) }; }
    }
  };
  var clientWindow = {
    CourseScheduler: app,
    location: { protocol: 'http:' },
    localStorage: {
      getItem: function () { localReads += 1; return localRaw; },
      setItem: function (_key, value) { localWrites += 1; localRaw = value; }
    }
  };
  new Function('window', adapterSource)(clientWindow);
  return {
    adapter: app.storageAdapter,
    localAccess: function () { return { reads: localReads, writes: localWrites, raw: localRaw }; }
  };
}

function leaveFixture() {
  var leaveRequest = {
    id: 'leave-shared',
    teacher: 'teacher-01',
    startDate: '2026-01-05',
    startPeriod: '第三节',
    endDate: '2026-01-05',
    endPeriod: '第三节',
    reason: '共享测试',
    notes: '',
    affectedOccurrenceIds: ['demo-course-001@2026-01-05']
  };
  return {
    valid: true,
    leaveRequest: leaveRequest,
    affected: [{
      occurrenceId: 'demo-course-001@2026-01-05',
      baseCourseId: 'demo-course-001',
      date: '2026-01-05',
      weekday: '星期一',
      period: '第三节',
      teacher: 'teacher-01',
      subject: '数学',
      grade: '四年级'
    }]
  };
}

function planFixture() {
  return {
    id: 'plan-shared',
    status: 'draft',
    leaveRequestIds: ['leave-shared'],
    moves: [{
      occurrenceId: 'demo-course-001@2026-01-05',
      baseCourseId: 'demo-course-001',
      teacher: 'teacher-01',
      subject: '数学',
      grade: '四年级',
      fromDate: '2026-01-05',
      fromPeriod: '第三节',
      toDate: '2026-01-06',
      toPeriod: '第三节'
    }],
    unresolvedOccurrenceIds: [],
    scoreSummary: { covered: 1, searchReachedLimit: false, exploredNodes: 7 }
  };
}

export async function runSharedStorageTests() {
  var tests = [];
  function test(name, callback) { tests.push({ name: name, callback: callback }); }

  test('HTTP状态压过冲突localStorage且不访问本地权威数据', async function () {
    var authority = createAuthority();
    var conflicting = fixtureState();
    conflicting.teachers[0].name = '仅存在于localStorage';
    conflicting.businessTime = { mode: 'manual', manualDate: '2026-05-01', manualTime: '08:00' };
    var client = createClient(authority, conflicting);
    var loaded = await client.adapter.load();
    assert(loaded.state.teachers[0].name === '共享教师', 'HTTP加载被冲突localStorage覆盖');
    assert(loaded.state.businessTime.mode === 'system', 'HTTP设置被冲突localStorage覆盖');
    assert(client.localAccess().reads === 0 && client.localAccess().writes === 0, 'HTTP加载访问了localStorage');
  });

  test('共享批次、生成方案、草稿、设置和教师完整保存并被第二客户端读取', async function () {
    var authority = createAuthority();
    var first = createClient(authority);
    var second = createClient(authority);
    var firstState = (await first.adapter.load()).state;
    await second.adapter.load();
    var leave = leaveFixture();
    var plan = planFixture();
    firstState.leaveRequests = [clone(leave.leaveRequest)];
    firstState.drafts = [clone(plan)];
    firstState.businessTime = { mode: 'manual', manualDate: '2026-06-01', manualTime: '09:30' };
    firstState.teachers[0].name = '共享改名教师';
    var saved = await first.adapter.save(firstState, {
      activeLeaveBatch: [leave],
      generatedPlans: [plan]
    });
    assert(saved.ok, '第一客户端保存失败');
    var observed = await second.adapter.reload();
    assert(JSON.stringify(observed.state.drafts) === JSON.stringify(firstState.drafts), '第二客户端未读取共享草稿');
    assert(JSON.stringify(observed.active_leave_batch) === JSON.stringify([leave]), '第二客户端未读取共享请假批次');
    assert(JSON.stringify(observed.generated_plans) === JSON.stringify([plan]), '生成方案刷新后未持久化');
    assert(observed.state.businessTime.manualTime === '09:30', '第二客户端未读取共享设置');
    assert(observed.state.teachers[0].name === '共享改名教师', '第二客户端未读取共享教师');
    assert(authority.writes[0].expected_revision === 1, '保存未携带已加载修订号');
    assert(first.localAccess().writes === 0 && second.localAccess().writes === 0, 'HTTP保存写入了localStorage');
  });

  test('跨客户端草稿、确定和撤销经刷新依次可见', async function () {
    var authority = createAuthority();
    var first = createClient(authority);
    var second = createClient(authority);
    var firstSnapshot = await first.adapter.load();
    await second.adapter.load();
    var plan = planFixture();
    firstSnapshot.state.drafts = [clone(plan)];
    await first.adapter.save(firstSnapshot.state, { activeLeaveBatch: [], generatedPlans: [plan] });
    var secondSnapshot = await second.adapter.reload();
    assert(secondSnapshot.state.drafts.length === 1, '第二客户端刷新后看不到草稿');

    var draft = secondSnapshot.state.drafts.shift();
    secondSnapshot.state.confirmedPlans.push({ id: 'confirmed-shared', versionNumber: 'V1', moves: clone(draft.moves), reverted: false });
    secondSnapshot.state.versions.push({ versionNumber: 'V1', actionType: 'confirm', timestamp: '2026-07-20T01:00:00.000Z', moves: clone(draft.moves) });
    await second.adapter.save(secondSnapshot.state, { activeLeaveBatch: [], generatedPlans: [plan] });
    firstSnapshot = await first.adapter.reload();
    assert(firstSnapshot.state.drafts.length === 0 && firstSnapshot.state.versions[0].actionType === 'confirm', '第一客户端刷新后看不到确定版本');

    firstSnapshot.state.confirmedPlans[0].reverted = true;
    firstSnapshot.state.versions.push({ versionNumber: 'V2', actionType: 'revert', revertedVersion: 'V1', timestamp: '2026-07-20T02:00:00.000Z', moves: [] });
    await first.adapter.save(firstSnapshot.state, { activeLeaveBatch: [], generatedPlans: [plan] });
    secondSnapshot = await second.adapter.reload();
    assert(secondSnapshot.state.versions.length === 2 && secondSnapshot.state.versions[1].actionType === 'revert', '第二客户端刷新后看不到撤销版本');
    assert(secondSnapshot.state.confirmedPlans[0].reverted, '第二客户端未读取撤销后的实际状态');
  });

  test('409冲突返回固定冲突标识并保留权威写入', async function () {
    var authority = createAuthority();
    var first = createClient(authority);
    var stale = createClient(authority);
    var firstState = (await first.adapter.load()).state;
    var staleState = (await stale.adapter.load()).state;
    firstState.businessTime = { mode: 'manual', manualDate: '2026-06-01', manualTime: '10:00' };
    assert((await first.adapter.save(firstState, { activeLeaveBatch: [], generatedPlans: [] })).ok, '领先客户端保存失败');
    staleState.teachers[0].name = '陈旧覆盖';
    var rejected = await stale.adapter.save(staleState, { activeLeaveBatch: [], generatedPlans: [] });
    assert(!rejected.ok && rejected.conflict && rejected.errorCode === 'revision_conflict', '409未映射为固定冲突结果');
    assert(rejected.latestRevision === 2, '409未返回最新修订号');
    assert(authority.read().state.teachers[0].name === '共享教师', '陈旧写入覆盖了共享权威状态');
  });

  test('旧JSON由共享源导出、预览且事务提交后逐字段往返', async function () {
    var authority = createAuthority();
    var client = createClient(authority);
    var loaded = await client.adapter.load();
    loaded.state.businessTime = { mode: 'manual', manualDate: '2026-06-02', manualTime: '10:30' };
    loaded.state.drafts = [planFixture()];
    await client.adapter.save(loaded.state, { activeLeaveBatch: [leaveFixture()], generatedPlans: [planFixture()] });
    var exported = await client.adapter.exportJson(loaded.state);
    var expected = JSON.parse(exported);
    var preview = await client.adapter.previewImport(exported);
    assert(preview.ok && preview.summary.drafts === 1, '旧JSON预览未读取业务数据');
    assert(JSON.stringify(authority.read().state) === JSON.stringify(expected), '迁移预览修改了共享数据');
    var imported = await client.adapter.importJson(exported, true);
    assert(imported.ok && JSON.stringify(imported.state) === JSON.stringify(expected), '旧JSON提交后未逐字段往返');
    assert(imported.active_leave_batch.length === 0 && imported.generated_plans.length === 0, '旧JSON错误恢复了非旧版共享工作区数据');
    assert(client.localAccess().writes === 0, 'HTTP导入流程写入了localStorage');
  });

  var passed = 0;
  var failures = [];
  for (var item of tests) {
    try {
      await item.callback();
      passed += 1;
    } catch (error) {
      failures.push(item.name + ' - ' + error.message);
    }
  }
  return { total: tests.length, passed: passed, failed: failures.length, failures: failures };
}

if (import.meta.main) {
  var result = await runSharedStorageTests();
  console.log(JSON.stringify(result));
  if (result.failed) { Deno.exit(1); }
}
