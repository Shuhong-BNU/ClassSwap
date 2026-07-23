(function (app) {
  'use strict';

  app.runtimeIdentity = {
    appIdentity: 'classswap-public-demo',
    environment: 'public-demo',
    storagePrefix: 'classswap_public_demo_v1',
    displayName: 'ClassSwap 公开合成演示',
    banner: '公开合成演示环境｜恢复操作只影响本地演示数据'
  };
  app.runtimeIdentityReady = fetch('/api/runtime-identity', { cache: 'no-store' }).then(function (response) {
    if (!response.ok) { throw new Error('runtime identity unavailable'); }
    return response.json();
  }).then(function (identity) {
    if (!identity.ok || !identity.app_identity || !identity.environment || !identity.storage_prefix) {
      throw new Error('runtime identity invalid');
    }
    app.runtimeIdentity = {
      appIdentity: identity.app_identity,
      environment: identity.environment,
      storagePrefix: identity.storage_prefix,
      displayName: identity.display_name || '本地 SQLite 数据',
      banner: identity.banner || ''
    };
    return app.runtimeIdentity;
  }).catch(function () {
    return app.runtimeIdentity;
  });
}(window.CourseScheduler));
