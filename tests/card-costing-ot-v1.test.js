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

test('calculates Card Salary Grand Total ÷ Maal Produced across separate columns (200, 95, 36) & comma-separated cells', () => {
  // Salary sheet with Card No. 01 Grand Total = 5,00,000
  const salBuf = buildBuf([{
    name: 'Card No. 01',
    rows: [
      ['Code', 'Card No. 01', 'Loc.', '1', '2', '3', 'Total', 'Salry', 'Total', 'Adv', 'Total Amt.'],
      [1001, 'Raju', 'C1C', 1, 1, 1, 30, 250000, 250000, '', ''],
      [1002, 'Mohan', 'C1R', 1.25, 1.5, 1, 30, 250000, 250000, '', ''],
      ['', '', '', '', '', '', '', '', '', '', ''],
      ['', 'Grand Total', '', '', '', '', '', '', 500000, '', '']
    ]
  }]);

  // Maal sheet with 3 separate production columns (e.g. 200, 95, 36) + a summary Total column (must NOT double count) + Total row at bottom
  const maalBuf = buildBuf([{
    name: 'Maal Sheet',
    rows: [
      ['Date', 'Cotton', 'Poly', 'Waste', 'Total'],
      ['01-Nov', 200, 95, 36, 331],
      ['02-Nov', '200, 95, 36', 0, 0, 331], // comma-separated also supported!
      ['03-Nov', 15000, 5000, 4338, 24338],
      ['Total', 15400, 5190, 4374, 25000]
    ]
  }]);

  const salRep = costing.analyzeArrayBuffer(salBuf, { XLSX, fileName: 'Nov-Salary.xlsx', monthDays: 30 });
  assert.equal(salRep.cards.length, 1);
  assert.equal(salRep.cards[0].sheetGrandTotal, 500000);
  assert.equal(salRep.cards[0].effectiveSalary, 500000);

  const maalRep = costing.analyzeMaalArrayBuffer(maalBuf, { XLSX, fileName: 'Nov-Maal.xlsx' });
  const selectedHeaders = maalRep.columns.filter((c) => c.selected).map((c) => c.header);
  assert.deepEqual(selectedHeaders, ['Cotton', 'Poly', 'Waste']);
  const totalRowCol = maalRep.columns.find((c) => c.header === 'Total');
  assert.equal(totalRowCol.selected, false, 'Summary Total column should not auto-select when detail columns exist');

  // Sum of Cotton (15400 + 331? wait: 200+331+15000=15531) + Poly (95+5000=5095) + Waste (36+4338=4374) = 25000
  const sum = costing.computeCardCosting(salRep, maalRep, { unitLabel: 'Kg' });
  assert.equal(sum.totalSalary, 500000);
  assert.equal(sum.totalMaal, 25000);
  assert.equal(sum.overallCosting, 20); // 500000 / 25000 = ₹20/Kg
  assert.equal(sum.rows[0].costingPerUnit, 20);

  // Also works with Card-named columns across multiple cards + manual Maal override
  const multiSalBuf = buildBuf([
    { name: 'Card 1', rows: [['Code', 'Card 1', 'Days', 'Salry', 'Total'], [1, 'A', 30, 100000, 100000]] },
    { name: 'Card 2', rows: [['Code', 'Card 2', 'Days', 'Salry', 'Total'], [2, 'B', 30, 200000, 200000]] }
  ]);
  const multiMaalBuf = buildBuf([{
    name: 'Master Maal',
    rows: [
      ['Date', 'Card 1 Cotton', 'Card 1 Waste', 'Card 2 Ring'],
      ['01-Nov', 200, 50, 500],
      ['02-Nov', 200, 50, 500]
    ]
  }]);
  const mSal = costing.analyzeArrayBuffer(multiSalBuf, { XLSX, fileName: 'S.xlsx' });
  const mMaal = costing.analyzeMaalArrayBuffer(multiMaalBuf, { XLSX, fileName: 'M.xlsx' });
  const mCost = costing.computeCardCosting(mSal, mMaal, { manualMaalByCard: { CARD_2: 2000 } });
  assert.equal(mCost.rows[0].totalMaal, 500);
  assert.equal(mCost.rows[0].costingPerUnit, 200); // 100000 / 500
  assert.equal(mCost.rows[1].totalMaal, 2000); // manual override respected
  assert.equal(mCost.rows[1].costingPerUnit, 100); // 200000 / 2000
});

test('extracts OT shifts cleanly without counting piece-rate production rows', () => {
  const buf = buildBuf([{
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

  const rep = costing.analyzeArrayBuffer(buf, { XLSX, fileName: 'Nov-26.xlsx', monthDays: 30 });
  const c = rep.cards[0];
  assert.equal(c.regularShifts, 8);
  assert.equal(c.otShifts, 3.5);
  assert.equal(c.otCost, 1900);
  assert.equal(c.productionCost, 1166);

  const exportWb = costing.buildExportWorkbook([rep], 0, costing.computeCardCosting(rep, null), null, XLSX);
  assert.ok(exportWb.SheetNames.includes('Card Costing'));
  assert.ok(exportWb.SheetNames.includes('Location Costing'));
  assert.ok(exportWb.SheetNames.includes('OT Leaderboard'));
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
  assert.ok(pageEl.innerHTML.includes('Card Costing'));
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

  assert.deepEqual({ ...sandbox.readVnavCatState() }, { 'cat-dash': true, 'cat-sal': true, 'cat-emp': true, 'cat-tools': true });
  sandbox.toggleVcat('cat-emp');
  assert.equal(domMap['cat-emp'].classList.contains('collapsed'), false);
  sandbox.toggleVcat('cat-emp');
  assert.equal(domMap['cat-emp'].classList.contains('collapsed'), true);
});
