const root = new URL('../', import.meta.url);
const ignored = new Set(['.git', '__pycache__', 'runtime']);
const matches = [];
const forbiddenNames = [
  [0x5357, 0x6d77, 0x533a, 0x4f53, 0x5b66, 0x6821].map((value) => String.fromCharCode(value)).join(''),
  [0x5357, 0x6d77, 0x533a, 0x4e1a, 0x4f59, 0x4f53, 0x80b2, 0x5b66, 0x6821].map((value) => String.fromCharCode(value)).join(''),
  ['nan', 'hai'].join(''),
];
const deniedPath = Deno.args[0];
const deniedNames = deniedPath ? (await Deno.readTextFile(deniedPath)).split(/\r?\n/).filter(Boolean) : [];

async function scan(directory, relative = '') {
  for await (const entry of Deno.readDir(directory)) {
    if (ignored.has(entry.name)) continue;
    const next = relative ? `${relative}/${entry.name}` : entry.name;
    if (entry.isDirectory) {
      await scan(new URL(`${entry.name}/`, directory), next);
      continue;
    }
    if (!entry.isFile) continue;
    const lowerName = next.toLowerCase();
    if (forbiddenNames.some((name) => lowerName.includes(name.toLowerCase()))) matches.push(`${next} (filename)`);
    try {
      const text = await Deno.readTextFile(new URL(entry.name, directory));
      if (forbiddenNames.some((name) => text.toLowerCase().includes(name.toLowerCase()))) matches.push(next);
      if (deniedNames.some((name) => text.includes(name))) matches.push(`${next} (denylist)`);
    } catch (_error) {
      // Binary and unreadable files are handled by the release file inventory.
    }
  }
}

await scan(root);
if (matches.length) throw new Error(`公开副本包含受限名称：${[...new Set(matches)].join('、')}`);

const seed = JSON.parse(await Deno.readTextFile(new URL('data/seed.json', root)));
if (seed.teachers.length !== 17 || !seed.teachers.every((teacher, index) => teacher.id === `teacher-${String(index + 1).padStart(2, '0')}` && teacher.name === `教师${String(index + 1).padStart(2, '0')}`)) throw new Error('演示教师不符合合成命名规则');
for (const field of ['leaveBatches', 'leaveItems', 'drafts', 'plans', 'planMoves', 'scheduleVersions', 'scheduleVersionMoves', 'auditEvents', 'backups', 'operators', 'devices', 'importJobs', 'importFiles']) {
  if (Array.isArray(seed[field]) && seed[field].length) throw new Error(`seed 不得包含运营数据：${field}`);
}
console.log(`公开脱敏扫描通过：ClassSwap 演示 seed、产品名称与${deniedNames.length ? '真实姓名拒绝清单' : '内置规则'}均无受限内容。`);
