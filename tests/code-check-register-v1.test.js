const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');
const ccr = require(path.join(ROOT, 'code-check-register-v1.js'));

const sampleMaster = [
  { emp_id: '26490', name: 'Raju Kumar', dept: 'Card-13', status: 'ACTIVE' },
  { emp_id: '26521', name: 'Lakhan', dept: 'Ring', status: 'LEFT', dol: '2026-10-15' },
  { emp_id: '26600', name: 'Mohan Das', dept: 'Winding', status: 'ACTIVE', age_status: 'AGE_PROBLEM' },
  { emp_id: '__ATPL_SYS__CODE_REGISTER_V1', _atpl_system: true, name: 'System Record' }
];

const sampleSaved = [
  { code: '26810', name: 'Ramesh Kumar', card: 'Card-13', status: 'valid', note: 'Mam approved Dec', updatedAt: '2026-12-20T10:00:00.000Z' },
  { code: '26811', name: 'Suresh Yadav', card: 'Ring', status: 'pending', note: 'Master entry baaki hai', updatedAt: '2026-12-20T11:00:00.000Z' },
  { code: '26812', name: 'Old Fake Code', card: '', status: 'invalid', note: 'Duplicate / band', updatedAt: '2026-12-20T12:00:00.000Z' }
];

test('validates active, left/DOL, age-problem, saved diary, name-match, and unknown codes accurately', () => {
  const res = ccr.validateInput('26490, 26521, 26600, 26810, 26811, 26812, 26999, Raju', sampleMaster, sampleSaved);
  assert.equal(res.length, 8);
  assert.equal(res[0].verdict, 'VALID_ACTIVE');
  assert.equal(res[1].verdict, 'LEFT_DOL');
  assert.equal(res[2].verdict, 'AGE_PROBLEM');
  assert.equal(res[3].verdict, 'SAVED_VALID');
  assert.equal(res[4].verdict, 'SAVED_PENDING');
  assert.equal(res[5].verdict, 'SAVED_INVALID');
  assert.equal(res[6].verdict, 'UNKNOWN');
  assert.equal(res[7].verdict, 'NAME_MATCH');
  assert.ok(res[7].masterNameMatches.some((e) => e.emp_id === '26490'));

  // System records (_atpl_system) must never leak into Master code checks
  const sysCheck = ccr.checkSingleQuery('__ATPL_SYS__CODE_REGISTER_V1', sampleMaster, sampleSaved);
  assert.equal(sysCheck.verdict, 'UNKNOWN');
});

test('parses multi-format bulk Code & Name lines (comma, tab, dash, space)', () => {
  const parsed = ccr.parseBulkCodeNameLines([
    '26810, Ramesh Kumar, Card-13',
    '26811\tSuresh Yadav',
    '26812 - Mohan Lal',
    '26813 Deepu Kumar'
  ].join('\n'));
  assert.equal(parsed.length, 4);
  assert.deepEqual(parsed[0], { code: '26810', name: 'Ramesh Kumar', note: 'Card-13' });
  assert.deepEqual(parsed[1], { code: '26811', name: 'Suresh Yadav', note: '' });
  assert.deepEqual(parsed[2], { code: '26812', name: 'Mohan Lal', note: '' });
  assert.deepEqual(parsed[3], { code: '26813', name: 'Deepu Kumar', note: '' });
});

test('merges local and remote registers preserving latest updatedAt and tombstones', () => {
  const local = [
    { code: '26810', name: 'Old Local Name', updatedAt: '2026-12-19T10:00:00.000Z', deleted: false },
    { code: '26815', name: 'Local Deleted', updatedAt: '2026-12-21T09:00:00.000Z', deleted: true }
  ];
  const remote = [
    { code: '26810', name: 'New Remote Name', updatedAt: '2026-12-20T10:00:00.000Z', deleted: false },
    { code: '26815', name: 'Local Deleted', updatedAt: '2026-12-18T09:00:00.000Z', deleted: false },
    { code: '26820', name: 'Cloud Only Worker', updatedAt: '2026-12-20T15:00:00.000Z', deleted: false }
  ];
  const merged = ccr.mergeRegisters(local, remote);
  const byCode = Object.fromEntries(merged.map((x) => [x.code, x]));
  assert.equal(byCode['26810'].name, 'New Remote Name');
  assert.equal(byCode['26815'].deleted, true);
  assert.equal(byCode['26820'].name, 'Cloud Only Worker');
});

test('UI wiring, permission guard, localStorage save/delete, and goPage("codecheck") work in VM', () => {
  const indexHtml = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const guardJs = fs.readFileSync(path.join(ROOT, 'erp-permission-guard-v1.js'), 'utf8');
  assert.ok(indexHtml.includes('id="vn-codecheck"'));
  assert.ok(indexHtml.includes('id="page-codecheck"'));
  assert.ok(indexHtml.includes("'codecheck':'cat-emp'"));
  assert.ok(indexHtml.includes('code-check-register-v1.js'));
  assert.ok(guardJs.includes('codecheck:1'));

  const code = fs.readFileSync(path.join(ROOT, 'code-check-register-v1.js'), 'utf8');
  const elements = {};
  function mkEl(tag, id) {
    const classes = new Set();
    let _id = id || '';
    const el = {
      tagName: tag,
      get id() { return _id; },
      set id(v) { _id = String(v || ''); if (_id) elements[_id] = el; },
      style: {},
      attributes: {},
      children: [],
      innerHTML: '',
      textContent: '',
      value: '',
      disabled: false,
      parentNode: null,
      classList: {
        add: (c) => classes.add(c),
        remove: (c) => classes.delete(c),
        toggle: (c, f) => (f ? classes.add(c) : classes.delete(c)),
        contains: (c) => classes.has(c)
      },
      setAttribute: (k, v) => { el.attributes[k] = String(v); if (k === 'id') elements[v] = el; },
      getAttribute: (k) => el.attributes[k] || '',
      appendChild: (ch) => { ch.parentNode = el; el.children.push(ch); return ch; },
      insertBefore: (ch) => { ch.parentNode = el; el.children.push(ch); return ch; },
      querySelectorAll: () => [],
      reset: () => {}
    };
    return el;
  }
  const lsStore = new Map();
  const catEmp = mkEl('DIV', 'cat-emp');
  const pageEl = mkEl('DIV', 'page-codecheck');
  elements['cat-emp'] = catEmp;
  elements['page-codecheck'] = pageEl;
  elements['arr-emp'] = mkEl('SPAN', 'arr-emp');

  let goCalled = null;
  const win = {
    document: {
      readyState: 'complete',
      head: mkEl('HEAD'),
      body: mkEl('BODY'),
      getElementById: (id) => elements[id] || null,
      createElement: (tag) => mkEl(tag),
      querySelector: () => mkEl('DIV'),
      addEventListener: () => {}
    },
    localStorage: {
      getItem: (k) => (lsStore.has(k) ? lsStore.get(k) : null),
      setItem: (k, v) => lsStore.set(k, String(v))
    },
    EM: { data: sampleMaster },
    goPage: (name) => { goCalled = name; },
    addEventListener: () => {},
    setTimeout: () => 0
  };
  win.window = win;
  vm.runInNewContext(code, win);

  assert.ok(elements['vn-codecheck']);
  win.goPage('codecheck');
  assert.equal(goCalled, 'codecheck');
  assert.ok(pageEl.innerHTML.includes('Code Check'));

  const up = win.ATPLCodeCheckRegisterV1.upsertEntries(
    [{ code: '26901', name: 'Kavita Devi', card: 'Card-10', status: 'valid', note: 'Confirmed' }],
    { skipCloud: true, skipBroadcast: true }
  );
  assert.equal(up.added, 1);
  assert.equal(win.ATPLCodeCheckRegisterV1.loadLocalEntries().length, 1);
  assert.equal(win.ATPLCodeCheckRegisterV1.checkSingleQuery('26901').verdict, 'SAVED_VALID');

  assert.equal(win.ATPLCodeCheckRegisterV1.deleteEntryByCode('26901'), true);
  assert.equal(win.ATPLCodeCheckRegisterV1.loadLocalEntries().length, 0);
});
