(function (app) {
  'use strict';

  function renderRelease(identity) {
    var target = document.getElementById('releaseMetadata');
    if (target) {
      target.textContent = 'v' + identity.version + ' · ' + identity.editionLabel + ' · ' + identity.releaseDate;
    }
  }

  app.runtimeIdentity = {
    appIdentity: 'classswap-public-demo',
    environment: 'public-demo',
    edition: 'public-demo',
    storagePrefix: 'classswap_public_demo_v1',
    displayName: 'ClassSwap 公开合成演示',
    banner: '公开合成演示环境｜恢复操作只影响本地演示数据',
    version: '',
    editionLabel: '',
    releaseDate: '',
    buildId: ''
  };
  app.runtimeIdentityReady = fetch('/api/runtime-identity', { cache: 'no-store' }).then(function (response) {
    if (!response.ok) { throw new Error('runtime identity unavailable'); }
    return response.json();
  }).then(function (identity) {
    if (!identity.ok || !identity.app_identity || !identity.environment || !identity.edition || !identity.storage_prefix ||
        !identity.version || !identity.edition_label || !identity.release_date || !identity.build_id) {
      throw new Error('runtime identity invalid');
    }
    if (identity.app_identity !== app.runtimeIdentity.appIdentity ||
        identity.environment !== app.runtimeIdentity.environment ||
        identity.edition !== app.runtimeIdentity.edition) {
      throw new Error('当前页面连接到不匹配的后端。已阻止读写，请启动公开演示项目。');
    }
    app.runtimeIdentity = {
      appIdentity: identity.app_identity,
      environment: identity.environment,
      edition: identity.edition,
      port: identity.port,
      storagePrefix: identity.storage_prefix,
      displayName: identity.display_name || '本地 SQLite 数据',
      banner: identity.banner || '',
      version: identity.version,
      editionLabel: identity.edition_label,
      releaseDate: identity.release_date,
      buildId: identity.build_id,
      gitCommit: identity.git_commit || ''
    };
    renderRelease(app.runtimeIdentity);
    return app.runtimeIdentity;
  });
}(window.CourseScheduler));
