const root = new URL('../', import.meta.url);
const oldName = '示范学校';
const allowed = new Set(['legacy/legacy-system-snapshot.html', 'docs/ClassSwap_迭代上下文与需求规格v1.0_20260720.md', 'tests/school-name-scan.js']);
const ignored = new Set(['.git', '.idea', 'runtime']);
const matches = [];
async function scan(directory, relative = '') {
  for await (const entry of Deno.readDir(directory)) {
    if (ignored.has(entry.name)) { continue; }
    const next = relative ? relative + '/' + entry.name : entry.name;
    if (entry.isDirectory) { if (entry.name !== '__pycache__') { await scan(new URL(entry.name + '/', directory), next); } continue; }
    if (!entry.isFile || allowed.has(next)) { continue; }
    try { if ((await Deno.readTextFile(new URL(entry.name, directory))).includes(oldName)) { matches.push(next); } } catch (_error) { /* Ignore binary files. */ }
  }
}
await scan(root);
if (matches.length) { throw new Error('正式文件仍包含旧校名：' + matches.join('、')); }
console.log('正式应用和当前文档未发现旧校名。');
