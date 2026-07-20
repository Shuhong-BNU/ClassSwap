(function (app) {
  'use strict';

  function setBanner(message, kind) {
    var banner = document.getElementById('runtimeModeBanner');
    if (!banner) { return; }
    banner.textContent = message;
    banner.className = 'runtime-banner ' + (kind || 'warning');
    banner.hidden = false;
  }

  function initialize() {
    if (window.location.protocol === 'file:') {
      app.runtimeMode = { shared: false, legacy: true };
      app.runtimeReady = Promise.resolve(app.runtimeMode);
      setBanner('当前为旧版浏览器本地模式。数据不会与其他浏览器或 SQLite 自动共享；请先导出 JSON，再通过 start.command 或 start.bat 启动正式共享模式并迁移。', 'warning');
      return;
    }
    app.runtimeMode = { shared: true, legacy: false };
    app.runtimeReady = fetch('/api/health', { cache: 'no-store' }).then(function (response) {
      if (!response.ok) { throw new Error('health unavailable'); }
      return response.json();
    }).then(function (health) {
      app.runtimeMode = { shared: health.ok === true, legacy: false };
      return app.runtimeMode;
    }).catch(function () {
      app.runtimeMode = { shared: false, legacy: false };
      setBanner('当前 HTTP 页面未连接共享 SQLite 服务。正式使用请通过 start.command 或 start.bat 启动。', 'error');
      return app.runtimeMode;
    });
  }

  if (document.readyState === 'loading') { document.addEventListener('DOMContentLoaded', initialize); } else { initialize(); }
}(window.CourseScheduler));
