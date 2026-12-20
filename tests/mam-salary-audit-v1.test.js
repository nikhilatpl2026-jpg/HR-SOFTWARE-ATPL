const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');
const XLSX = require(path.join(ROOT, 'xlsx.full.min.js'));
const auditor = require(path.join(ROOT, 'mam-salary-audit-v1.js'));

function buildWorkbookFromSheets(sheetDefs) {
  const wb = XLSX.utils.book_new();
  for (const def of sheetDefs) {
    const ws = XLSX.utils.aoa_to_sheet(def.rows);
    if (def.formulas) {
      for (const [addr, spec] of Object.entries(def.formulas)) {
        ws[addr] = { t: 'n', v: spec.v, f: spec.f };
      }
    }
    XLSX.utils.book_append_sheet(wb, ws, def.name);
  }
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
}

test('real Nov-26 Final LA CSV: verifies Raju Kumar 3 places (25925), Ring Adv deduction (154830), and Grand/Side Total match (483497.23)', (t) => {
  const candidates = [
    '/app/applet/public/assets/aistudio/attendence_sheet_nov-26__final_LA_2150bb67.csv'
  ];
  const csvPath = candidates.find((p) => fs.existsSync(p));
  if (!csvPath) {
    t.skip('Real CSV attachment not present in workspace');
    return;
  }
  const buf = fs.readFileSync(csvPath);
  const res = auditor.auditArrayBuffer(buf, {
    XLSX,
    fileName: 'attendence_sheet_nov-26__final_LA.csv',
    tolerance: 20
  });
  assert.equal(res.cards.length, 1);
  const c = res.cards[0];
  assert.equal(c.cardLabel, 'Card No. 13 (Ranjeet)');
  assert.equal(c.monthDays, 30);
  assert.equal(c.employeeCount, 31);
  assert.equal(c.multiPlaceEmpCount, 14);
  assert.equal(c.activeRowCount, 65);
  assert.equal(c.inactiveBlankCount, 27);
  assert.equal(c.counts.criticalErrors, 0);

  // Photo 1: Raju Kumar 3 places -> 25925 exact
  const raju = c.employees.find((e) => e.code === '26490');
  assert.ok(raju);
  assert.equal(raju.entryCount, 3);
  assert.equal(raju.softwareGrossExact, 25925);
  assert.equal(raju.sheetDisplayTotal, 25925);
  assert.equal(raju.diff, 0);
  assert.equal(raju.status, 'EXACT');

  // Photo 2: Ring section 12 workers with Adv 10000 + 5000 deducted -> 154830
  const ring = c.sectionSubtotals.find((s) => s.sectionName === 'Ring');
  assert.ok(ring);
  assert.equal(ring.entryCount, 12);
  assert.equal(ring.advSum, 15000);
  assert.equal(ring.usesAdvDeduction, true);
  assert.equal(ring.sheetTotal, 154830);
  assert.equal(ring.status, 'ROUNDING_OK');

  assert.equal(c.advanceChecks.length, 3);
  assert.ok(c.advanceChecks.every((a) => a.ok));

  // Photo 3: Grand Total (483497) and Side Total Amt. (483497.23)
  assert.equal(c.softwareGrossTotal, 483497.23);
  assert.equal(c.sheetGrandTotal, 483497);
  assert.equal(c.sheetSideTotal, 483497.23);
  assert.equal(c.grandDiff, -0.23);
  assert.equal(c.sideDiff, 0);
  assert.equal(c.sideStatus, 'EXACT');
  assert.equal(c.grandStatus, 'ROUNDING_OK');
});

test('catches missed 3rd place entry (both Excel SUM formula & CSV value subset)', () => {
  const rows = [
    ['Code', 'card-13 Ranjeet', 'Loc.', '1', '2', '3', 'Total', 'Salry', 'Total', 'Adv', 'Total Amt.'],
    [26490, 'Raju Kumar', 'C13C', 2, '', '', 2, 18100, 1207, '', ''],
    [26490, 'Raju Kumar', 'C13R', '', 2.5, '', 2.5, 15100, 1258, '', ''],
    [26490, 'Raju Kumar', 'C13CH', '', '', 1, 1, 16000, 533, '', ''],
    ['', '', '', '', '', '', '', '', 2465, '', ''], // Missed Row 4 (533)!
    ['', '', '', '', '', '', '', '', '', '', ''],
    ['', '', '', '', '', '', '', '', 2465, '', 2465]
  ];
  const buf = buildWorkbookFromSheets([{
    name: 'Nov 26',
    rows,
    formulas: {
      I5: { f: 'SUM(I2:I3)', v: 2465 }, // Missed I4!
      I7: { f: 'I5', v: 2465 }
    }
  }]);
  const res = auditor.auditArrayBuffer(buf, { XLSX, fileName: 'nov-26.xlsx', tolerance: 20 });
  const c = res.cards[0];
  assert.equal(c.verdict, 'ERROR');
  assert.equal(c.employeeSubtotals.length, 1);
  assert.equal(c.employeeSubtotals[0].status, 'ERROR');
  assert.deepEqual(c.employeeSubtotals[0].missingFormulaRows, [4]);
  assert.ok(c.employeeSubtotals[0].note.includes('3 me se sirf 2'));
});

test('catches un-deducted Advance & missed worker in Section block + wrong Total Amt.', () => {
  const rows = [
    ['Code', 'card-13 Ranjeet', 'Loc.', '1', '2', 'Total', 'Salry', 'Total', 'Adv', 'Total Amt.'],
    ['', 'Ring', '', '', '', '', '', '', '', ''],
    [26521, 'Lakhan', 'C13R', 15, 15, 30, 15100, 15100, 5000, 10100],
    [26519, 'Shribas', 'C13R', 15, 15, 30, 15100, 15100, '', ''],
    ['', '', '', '', '', '', '', 30200, '', ''], // Forgot to deduct 5000 Adv! Should be 25200
    ['', '', '', '', '', '', '', '', '', ''],
    ['', '', '', '', '', '', '', 25200, '', 25200]
  ];
  const buf = buildWorkbookFromSheets([{ name: 'Card 13', rows }]);
  const res = auditor.auditArrayBuffer(buf, { XLSX, fileName: 'nov-26.xlsx', tolerance: 20 });
  const c = res.cards[0];
  assert.equal(c.sectionSubtotals.length, 1);
  assert.equal(c.sectionSubtotals[0].status, 'ERROR');
  assert.ok(c.sectionSubtotals[0].note.includes('deduct nahi hua'));
});

test('detects Grand Total mismatch and builds multi-sheet Excel export', () => {
  const rows = [
    ['Code', 'Card No. 1', 'Loc.', '1', 'Total', 'Salry', 'Total', 'Adv', 'Total Amt.'],
    [1001, 'Asha', 'C1R', 30, 30, 15000, 15000, 2000, 13000],
    [1002, 'Bina', 'C1R', 30, 30, 15000, 15000, '', ''],
    ['', '', '', '', '', '', '', '', ''],
    ['', '', '', '', '', '', 25000, '', 25000] // Should be 28000 net / 30000 gross
  ];
  const buf = buildWorkbookFromSheets([{ name: 'Card 1', rows }]);
  const res = auditor.auditArrayBuffer(buf, { XLSX, fileName: 'nov-26.xlsx', tolerance: 20 });
  assert.equal(res.cards[0].grandStatus, 'ERROR');
  const exportWb = auditor.buildAuditExportWorkbook(res, XLSX);
  assert.ok(exportWb.SheetNames.includes('Card Summary'));
  assert.ok(exportWb.SheetNames.includes('Employee Audit'));
  assert.ok(exportWb.SheetNames.includes('Advance Check'));
});

test('UI wiring, permission guard, and goPage("mamsalaryaudit") integration', () => {
  const indexHtml = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const guardJs = fs.readFileSync(path.join(ROOT, 'erp-permission-guard-v1.js'), 'utf8');
  assert.ok(indexHtml.includes('id="vn-mamsalaryaudit"'));
  assert.ok(indexHtml.includes('id="page-mamsalaryaudit"'));
  assert.ok(indexHtml.includes("'mamsalaryaudit':'cat-sal'"));
  assert.ok(indexHtml.includes('mam-salary-audit-v1.js'));
  assert.ok(guardJs.includes('mamsalaryaudit:1'));

  const code = fs.readFileSync(path.join(ROOT, 'mam-salary-audit-v1.js'), 'utf8');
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
      value: '20',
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
  const catSal = mkEl('DIV', 'cat-sal');
  const pageEl = mkEl('DIV', 'page-mamsalaryaudit');
  elements['cat-sal'] = catSal;
  elements['page-mamsalaryaudit'] = pageEl;
  elements['arr-sal'] = mkEl('SPAN', 'arr-sal');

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

  assert.ok(elements['vn-mamsalaryaudit']);
  win.goPage('mamsalaryaudit');
  assert.equal(goCalled, 'mamsalaryaudit');
  assert.ok(pageEl.innerHTML.includes('MAM Salary Audit'));
});
