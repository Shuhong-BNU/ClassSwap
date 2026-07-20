const root = new URL('../', import.meta.url);
function node(tag) {
  return { tagName: tag.toUpperCase(), children: [], options: [], textContent: '', value: '', appendChild(child) { this.children.push(child); if (this.tagName === 'SELECT' && child.tagName === 'OPTION') this.options.push(child); return child; }, addEventListener() {}, setAttribute() {} };
}
const elements = {};
['passed', 'failed', 'results', 'teacherSelect', 'leaveTeacherSelect', 'startDaySelect', 'endDaySelect', 'startPeriodSelect', 'endPeriodSelect'].forEach((id) => { elements[id] = node(id.includes('Select') ? 'select' : id === 'results' ? 'ol' : 'span'); });
['teacherSelect', 'leaveTeacherSelect'].forEach((id) => { const placeholder = node('option'); placeholder.value = ''; elements[id].appendChild(placeholder); });
let ready;
globalThis.window = globalThis;
globalThis.localStorage = { getItem() { return null; }, setItem() {} };
globalThis.document = {
  readyState: 'loading',
  getElementById(id) { return elements[id] || (elements[id] = node('div')); },
  createElement: node,
  addEventListener(name, callback) { if (name === 'DOMContentLoaded') ready = callback; }
};
globalThis.addEventListener = (name, callback) => { if (name === 'DOMContentLoaded') ready = callback; };
for (const file of ['js/namespace.js', 'js/initial-data.js', 'js/data-model.js', 'js/schedule.js', 'js/date-utils.js', 'js/display-time.js', 'js/business-time.js', 'js/effective-schedule.js', 'js/scoring.js', 'js/exchange-solver.js', 'js/storage.js', 'js/versioning.js', 'js/substitute.js', 'js/ui.js', 'tests/tests.js']) {
  (0, eval)(await Deno.readTextFile(new URL(file, root)));
}
ready();
const failures = elements.results.children.filter((item) => item.className === 'test-fail').map((item) => item.textContent);
console.log(JSON.stringify({ total: elements.results.children.length, passed: Number(elements.passed.textContent.replace(/\D/g, '')), failed: Number(elements.failed.textContent.replace(/\D/g, '')), failures }));
if (failures.length) Deno.exit(1);
