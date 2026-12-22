const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');
const XLSX = require(path.join(ROOT, 'xlsx.full.min.js'));
const costing = require(path.join(ROOT, 'card-costing-ot-v1.js'));

function buildBuf(sheetDefs) {
  const wb = XLSX.utils.book_new();
  sheetDefs.forEach((s) => {
    const ws = XLSX.utils.aoa_to_sheet(s.rows);
    XLSX.utils.book_append_sheet(wb, ws, s.name);
  });
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
}

test('extracts card costing, section/location OT breakdown, and separates piece-rate production from OT', () => {
  const octBuf = buildBuf([{
    name: 'Nov 26',
    rows: [
      ['Code', 'card-13 Ranjeet', 'Loc.', '1', '2', '3', '4', 'Total', 'Salry', 'Total', 'Adv', 'Total Amt.'],
      ['', 'Card', '', '', '', '', '', '', '', '', '', ''],
      [26490, 'Raju Kumar', 'C13C', 1, 1, 2, 1.5, 5.5, 18000, 3300, '', ''],
      ['', 'Ring', '', '', '', '', '', '', '', '', '', ''],
      [26521, 'Lakhan', 'C13R', 1.25, 1.25, 2.5, 1, 6, 15000, 3000, 1000, 2000],
      ['', 'Winding', '', '', '', '', '', '', '', '', '', ''],
      [26459, 'Neha', 'C13R1.8', 245, 232, 171, '', 648, 1.8, 1166, '', '']
    ]
  }]);

  const rep = costing.analyzeArrayBuffer(octBuf, { XLSX, fileName: 'Nov-26.xlsx' });
  assert.equal(rep.cards.length, 1);
  const c = rep.cards[0];
  assert.equal(c.cardLabel, 'Card No. 13 (Ranjeet)');
  assert.equal(c.workerCount, 3);
  assert.equal(c.monthDays, 30);

  // Raju: 4 regular + 1.5 OT (from 2->1 OT, 1.5->0.5 OT); Lakhan: 4 regular + 2 OT (0.25+0.25+1.5)
  assert.equal(c.regularShifts, 8);
  assert.equal(c.otShifts, 3.5);
  // Raju OT cost = 1.5 * (18000/30=600) = 900; Lakhan OT cost = 2 * (15000/30=500) = 1000 -> 1900 total
  assert.equal(c.otCost, 1900);
  // Neha production row (salary=1.8, qty=648) must count under productionCost, NOT OT
  assert.equal(c.productionCost, 1166);
  assert.equal(c.grossTotal, 7466);
  assert.equal(c.advTotal, 1000);
  assert.equal(c.netTotal, 6466);

  assert.equal(rep.locations.length, 3);
  const lakhan = rep.employees.find((e) => e.code === '26521');
  assert.ok(lakhan);
  assert.equal(lakhan.otShifts, 2);
  assert.equal(lakhan.otDaysCount, 3);
  assert.equal(lakhan.maxSingleDay, 2.5);

  // Multi-month comparison
  const decBuf = buildBuf([{
    name: 'Dec 26',
    rows: [
      ['Code', 'card-13 Ranjeet', 'Loc.', '1', '2', '3', '4', 'Total', 'Salry', 'Total', 'Adv', 'Total Amt.'],
      ['', 'Ring', '', '', '', '', '', '', '', '', '', ''],
      [26521, 'Lakhan', 'C13R', 2, 2, 2, 2, 8, 15000, 4000, '', '']
    ]
  }]);
  const decRep = costing.analyzeArrayBuffer(decBuf, { XLSX, fileName: 'Dec-26.xlsx', monthDays: 30 });
  const cmp = costing.compareReports([rep, decRep]);
  assert.equal(cmp.length, 1);
  assert.equal(cmp[0].grossBase, 7466);
  assert.equal(cmp[0].grossCurr, 4000);
  assert.equal(cmp[0].grossDiff, -3466);

  const exportWb = costing.buildExportWorkbook([rep, decRep], 0, XLSX);
  assert.ok(exportWb.SheetNames.includes('Card Costing'));
  assert.ok(exportWb.SheetNames.includes('Location Costing'));
  assert.ok(exportWb.SheetNames.includes('OT Leaderboard'));
  assert.ok(exportWb.SheetNames.includes('Month Compare'));
});

test('UI wiring, permission guard, and goPage("cardcosting") work cleanly', () => {
  const indexHtml = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const guardJs = fs.readFileSync(path.join(ROOT, 'erp-permission-guard-v1.js'), 'utf8');
  assert.ok(indexHtml.includes('id="vn-cardcosting"'));
  assert.ok(indexHtml.includes('id="page-cardcosting"'));
  assert.ok(indexHtml.includes("'cardcosting':'cat-sal'"));
  assert.ok(indexHtml.includes('card-costing-ot-v1.js'));
  assert.ok(guardJs.includes('cardcosting:1'));

  const code = fs.readFileSync(path.join(ROOT, 'card-costing-ot-v1.js'), 'utf8');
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
      querySelectorAll: () => []
    };
    return el;
  }
  elements['cat-sal'] = mkEl('DIV', 'cat-sal');
  const pageEl = mkEl('DIV', 'page-cardcosting');
  elements['page-cardcosting'] = pageEl;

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
    goPage: (name) => { goCalled = name; },
    addEventListener: () => {},
    setTimeout: () => 0
  };
  win.window = win;
  vm.runInNewContext(code, win);

  assert.ok(elements['vn-cardcosting']);
  win.goPage('cardcosting');
  assert.equal(goCalled, 'cardcosting');
  assert.ok(pageEl.innerHTML.includes('Card / Section Costing'));
});

test('sidebar sections default to collapsed and stay closed/open per user click in localStorage', () => {
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  for (const catId of ['cat-dash', 'cat-sal', 'cat-emp', 'cat-tools']) {
    assert.ok(html.includes(`class="vnav-sub collapsed" id="${catId}"`), `${catId} must start collapsed by default`);
  }
  assert.ok(html.includes("VNAV_CAT_STATE_KEY = 'ATPL_VnavCatState_V1'"));

  const tvIdx = html.indexOf('function toggleVcat(catId)');
  const fnStart = html.lastIndexOf('var VNAV_CAT_STATE_KEY', tvIdx);
  const fnEnd = html.indexOf('function updStats()', tvIdx);
  const catStateScript = html.slice(fnStart, fnEnd);

  const ls = new Map();
  const makeCatDom = (id) => {
    const classes = new Set(['vnav-sub', 'collapsed']);
    const el = {
      id,
      style: { maxHeight: '0px', overflow: 'hidden' },
      classList: {
        contains: (c) => classes.has(c),
        toggle: (c, force) => {
          const next = force === undefined ? !classes.has(c) : Boolean(force);
          if (next) classes.add(c); else classes.delete(c);
          return next;
        }
      }
    };
    const arr = { id: id.replace('cat-', 'arr-'), textContent: '▸', style: { transform: 'rotate(-90deg)' } };
    return { el, arr };
  };
  const domMap = {};
  ['cat-dash', 'cat-sal', 'cat-emp', 'cat-tools'].forEach((id) => {
    const { el, arr } = makeCatDom(id);
    domMap[id] = el;
    domMap[arr.id] = arr;
  });
  domMap.collapseAllBtn = { style: {} };
  domMap.collapseAllIcon = { textContent: '⊞' };
  domMap.collapseAllTxt = { textContent: 'Saare Expand Karo' };

  const sandbox = {
    ALL_VCATS_COLLAPSED: true,
    window: {},
    localStorage: {
      getItem: (k) => (ls.has(k) ? ls.get(k) : null),
      setItem: (k, v) => ls.set(k, String(v))
    },
    document: { getElementById: (id) => domMap[id] || null }
  };
  vm.createContext(sandbox);
  vm.runInContext(catStateScript, sandbox);

  // Default: all collapsed
  assert.deepEqual({ ...sandbox.readVnavCatState() }, { 'cat-dash': true, 'cat-sal': true, 'cat-emp': true, 'cat-tools': true });

  // Open Employee -> persisted as false (expanded); others stay true (collapsed)
  sandbox.toggleVcat('cat-emp');
  assert.equal(domMap['cat-emp'].classList.contains('collapsed'), false);
  assert.equal(domMap['arr-emp'].textContent, '▾');
  assert.equal(sandbox.readVnavCatState()['cat-emp'], false);
  assert.equal(sandbox.readVnavCatState()['cat-sal'], true);

  // Close Employee again -> stays collapsed across reload restore
  sandbox.toggleVcat('cat-emp');
  assert.equal(domMap['cat-emp'].classList.contains('collapsed'), true);
  assert.equal(domMap['arr-emp'].textContent, '▸');

  // Re-open Salary, then simulate reload applySavedVnavCatState
  sandbox.toggleVcat('cat-sal');
  domMap['cat-sal'].classList.toggle('collapsed', true);
  sandbox.applySavedVnavCatState();
  assert.equal(domMap['cat-sal'].classList.contains('collapsed'), false);
  assert.equal(domMap['cat-emp'].classList.contains('collapsed'), true);
});
