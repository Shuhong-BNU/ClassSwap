const root = new URL('../', import.meta.url);
const source = await Deno.readTextFile(new URL('js/runtime-mode.js', root));

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

async function loadRuntime(health) {
  const banner = { textContent: '', className: '', hidden: true };
  const app = {
    runtimeIdentity: {
      appIdentity: 'classswap-public-demo',
      environment: 'public-demo',
      displayName: 'ClassSwap 脱敏演示 / 数据均为虚构'
    }
  };
  const window = { CourseScheduler: app, location: { protocol: 'http:' } };
  const document = { readyState: 'complete', getElementById: () => banner };
  const fetch = async () => ({ ok: true, json: async () => health });
  new Function('window', 'document', 'fetch', source)(window, document, fetch);
  await app.runtimeReady;
  return { app, banner };
}

Deno.test('matching public backend enables shared mode', async () => {
  const { app, banner } = await loadRuntime({ ok: true, app_identity: 'classswap-public-demo', environment: 'public-demo' });
  assert(app.runtimeMode.shared === true, '匹配身份应启用共享模式');
  assert(banner.hidden === true, '匹配身份不应显示错误横幅');
});

Deno.test('mismatched backend blocks shared writes with a clear message', async () => {
  const { app, banner } = await loadRuntime({ ok: true, app_identity: ['nan', 'hai-private'].join(''), environment: 'private' });
  assert(app.runtimeMode.shared === false, '身份不匹配必须禁用共享写入');
  assert(app.runtimeMode.error.includes('不匹配的后端'), '身份不匹配错误不明确');
  assert(banner.textContent.includes('不匹配的后端'), '页面未显示身份不匹配提示');
});
