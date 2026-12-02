const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');
const XLSX = require(path.join(ROOT, 'xlsx.full.min.js'));
const auditor = require(path.join(ROOT, 'card-total-auditor-v1.js'));

function makeSampleSheetAoA(opts = {}) {
  // Columns: Code, Card No. 1, Loctation, 1, 2, Days, Salry, Total
  const rows = [
    ['Code', opts.cardHeader || 'Card No. 1', 'Loctation', '1', '2', 'Days', 'Salry', 'Total'],
    ['', 'CARD', '', '', '', '', '', ''],
    [26453, 'Rambabu', 'C1C', 1, 1, 2, 15000, 1000],
    [25492, 'Gulab Chand', 'C1C', 1.5, 1.5, 3, 15000, 1500],
    ['', '', '', '', '', '', '', 2500], // Section CARD subtotal (Row 5)
    ['', '', '', '', '', '', '', ''],
    [26303, 'Ramawadh', 'C1W', 100, 200, 300, 2.25, 675], // Row 7
    [26303, 'Ramawadh', 'C1WA', 1, '', 1, 12900, 430],    // Row 8
    [26303, 'Ramawadh', 'C1R', 1, 1, 2, 15000, 1000],    // Row 9
    ['', '', '', '', '', '', '', opts.ramawadhSub != null ? opts.ramawadhSub : 2105], // Row 10 (Emp Sub)
    ['', '', '', '', '', '', '', ''],
    [10568, 'Sanjay', '', '', '', '', '', 20000],        // Row 12 (Fixed)
    ['', '', '', '', '', '', '', ''],
    ['', '', '', '', '', '', '', opts.grandTotal != null ? opts.grandTotal : 24605]  // Row 14 (Grand Total)
  ];
  return rows;
}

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

test('real Mam CSV structure: CARD/OP-TE/Ring sections, 8 multi-entry employees, and ₹3 Grand Total diff within ₹20 tolerance', (t) => {
  const realCsvCandidates = [
    '/app/applet/public/assets/aistudio/attendence_sheet_nov-26__3_s_6eb412e5.csv'
  ];
  const csvPath = realCsvCandidates.find((p) => fs.existsSync(p));
  if (!csvPath) {
    t.skip('Real CSV attachment not present in CI workspace');
    return;
  }
  const buf = fs.readFileSync(csvPath);
  const res = auditor.auditArrayBuffer(buf, {
    XLSX,
    fileName: 'attendence sheet nov-26 (3)s.csv',
    tolerance: 20
  });

  assert.equal(res.cards.length, 1);
  const c = res.cards[0];
  assert.equal(c.cardLabel, 'Card No. 01');
  assert.equal(c.monthDays, 30);
  assert.equal(c.softwareGrandTotal, 346069);
  assert.equal(c.sheetGrandTotal, 346066);
  assert.equal(c.grandDiff, -3);
  assert.equal(c.grandStatus, 'ROUNDING_OK');
  assert.equal(c.verdict, 'ROUNDING_OK');
  assert.equal(c.counts.criticalErrors, 0);
  assert.equal(c.counts.empSubTotal, 8);
  assert.equal(c.counts.secSubTotal, 3);
  assert.equal(c.counts.rowIssues, 0);

  // Under strict ₹0 tolerance, the ₹3 and ₹1 rounding diffs are flagged cleanly
  const strict = auditor.auditArrayBuffer(buf, {
    XLSX,
    fileName: 'attendence sheet nov-26 (3)s.csv',
    tolerance: 0
  });
  assert.equal(strict.cards[0].grandStatus, 'ERROR');
  assert.ok(strict.cards[0].counts.empSubErrors >= 4);
});

test('catches Ramawadh 3-entry / 2-counted subtotal mismatch (value + Excel SUM formula)', () => {
  // Case A: Ramawadh has 3 rows (675 + 430 + 1000 = 2105), Excel =SUM(H7:H8) only summed 2 rows = 1105
  const rows = makeSampleSheetAoA({ ramawadhSub: 1105, grandTotal: 23605 });
  const buf = buildWorkbookFromSheets([
    {
      name: 'Card 1',
      rows,
      formulas: {
        H5: { f: 'SUM(H3:H4)', v: 2500 },
        H10: { f: 'SUM(H7:H8)', v: 1105 }, // Missed H9!
        H14: { f: 'H5+H10+H12', v: 23605 }
      }
    }
  ]);

  const res = auditor.auditArrayBuffer(buf, { XLSX, fileName: 'nov-26.xlsx', tolerance: 20 });
  assert.equal(res.cards.length, 1);
  const c = res.cards[0];
  assert.equal(c.softwareGrandTotal, 24605);
  assert.equal(c.sheetGrandTotal, 23605);
  assert.equal(c.grandDiff, -1000);
  assert.equal(c.grandStatus, 'ERROR');
  assert.equal(c.verdict, 'ERROR');

  assert.equal(c.employeeSubtotals.length, 1);
  const ram = c.employeeSubtotals[0];
  assert.equal(ram.code, '26303');
  assert.equal(ram.entryCount, 3);
  assert.equal(ram.softwareSum, 2105);
  assert.equal(ram.sheetTotal, 1105);
  assert.equal(ram.diff, -1000);
  assert.equal(ram.status, 'ERROR');
  assert.deepEqual(ram.missingFormulaRows, [9]);
  assert.ok(ram.note.includes('3 me se sirf 2'));
});

test('catches formula skipping a row even if subtotal diff equals zero (0-amount 3rd row skipped in SUM formula)', () => {
  const rows = makeSampleSheetAoA({ ramawadhSub: 1105, grandTotal: 23605 });
  rows[8] = [26303, 'Ramawadh', 'C1R', 0, 0, 0, 15000, 0]; // Active row structure with 0 total, Wait: 0 days & 0 sal -> let's give days=0.001 or make Row 9 exist in block
  rows[8] = [26303, 'Ramawadh', 'C1R', 0, '', 0, 15000, 0];
  const buf = buildWorkbookFromSheets([
    {
      name: 'Card 1',
      rows,
      formulas: {
        H5: { f: 'SUM(H3:H4)', v: 2500 },
        H10: { f: 'SUM(H7:H8)', v: 1105 }, // Value happens to match 675+430+0=1105, BUT formula skipped Row 9!
        H14: { f: 'H5+H10+H12', v: 23605 }
      }
    }
  ]);

  const res = auditor.auditArrayBuffer(buf, { XLSX, fileName: 'nov-26.xlsx', tolerance: 20 });
  const ram = res.cards[0].employeeSubtotals[0];
  assert.equal(ram.status, 'ERROR');
  assert.deepEqual(ram.missingFormulaRows, [9]);
});

test('multi-card workbook: validates 10-employee ₹5,00,000 vs ₹15 rounding OK vs ₹5,000 mismatch card-by-card', () => {
  // Card 1: Exact ₹5,00,000 (10 employees * ₹50,000) vs Sheet says ₹4,99,985 -> -₹15 (ROUNDING_OK under ₹20 tolerance)
  const card1Rows = [['Code', 'Card No. 1', 'Loctation', 'Total']];
  for (let i = 1; i <= 10; i++) {
    card1Rows.push([26000 + i, 'Worker ' + i, 'C1C', 50000]);
  }
  card1Rows.push(['', '', '', '']);
  card1Rows.push(['', 'Grand Total', '', 499985]);

  // Card 2: Software = ₹5,00,000, Sheet says ₹4,95,000 -> -₹5,000 (ERROR)
  const card2Rows = [['Code', 'Card No. 2', 'Loctation', 'Total']];
  for (let i = 1; i <= 10; i++) {
    card2Rows.push([27000 + i, 'Staff ' + i, 'C2C', 50000]);
  }
  card2Rows.push(['', '', '', '']);
  card2Rows.push(['', 'Grand Total', '', 495000]);

  const buf = buildWorkbookFromSheets([
    { name: 'Card 1', rows: card1Rows },
    { name: 'Card 2', rows: card2Rows }
  ]);

  const res = auditor.auditArrayBuffer(buf, { XLSX, fileName: 'multi.xlsx', tolerance: 20 });
  assert.equal(res.cards.length, 2);
  assert.equal(res.cards[0].cardLabel, 'Card No. 01');
  assert.equal(res.cards[0].softwareGrandTotal, 500000);
  assert.equal(res.cards[0].sheetGrandTotal, 499985);
  assert.equal(res.cards[0].grandDiff, -15);
  assert.equal(res.cards[0].grandStatus, 'ROUNDING_OK');
  assert.equal(res.cards[0].verdict, 'ROUNDING_OK');

  assert.equal(res.cards[1].cardLabel, 'Card No. 02');
  assert.equal(res.cards[1].softwareGrandTotal, 500000);
  assert.equal(res.cards[1].sheetGrandTotal, 495000);
  assert.equal(res.cards[1].grandDiff, -5000);
  assert.equal(res.cards[1].grandStatus, 'ERROR');
  assert.equal(res.cards[1].verdict, 'ERROR');

  assert.equal(res.totals.softwareGrandTotal, 1000000);
  assert.equal(res.totals.sheetGrandTotal, 994985);
  assert.equal(res.totals.cardsWithErrors, 1);

  // Export generation works cleanly
  const exportWb = auditor.buildAuditExportWorkbook(res, XLSX);
  assert.ok(exportWb.SheetNames.includes('Card_Summary'));
  assert.ok(exportWb.SheetNames.includes('Employee_Subtotals'));
});

test('catches row-level Days sum vs 1..31 mismatch and Days*Rate calculation errors', () => {
  const rows = [
    ['Code', 'Card No. 3', 'Loctation', '1', '2', '3', 'Days', 'Salry', 'Total'],
    [26111, 'Rohan', 'C3R', 1, 1, 1, 5, 15000, 1500], // Daily=3 vs Days=5; Total=1500 vs 5*15000/30=2500
    ['', '', '', '', '', '', '', '', ''],
    ['', '', '', '', '', '', '', '', 1500]
  ];
  const buf = buildWorkbookFromSheets([{ name: 'Card 3', rows }]);
  const res = auditor.auditArrayBuffer(buf, { XLSX, fileName: 'nov-26.xlsx', tolerance: 20, monthDays: 30 });
  assert.equal(res.cards[0].counts.rowIssues, 1);
  assert.equal(res.cards[0].rowIssues[0].rowIssues.length, 2);
});

test('ERP wiring: index.html, erp-permission-guard-v1.js & browser DOM mount cleanly', () => {
  const indexHtml = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const guardJs = fs.readFileSync(path.join(ROOT, 'erp-permission-guard-v1.js'), 'utf8');

  assert.ok(indexHtml.includes('id="vn-cardtotalaudit"'));
  assert.ok(indexHtml.includes('id="page-cardtotalaudit"'));
  assert.ok(indexHtml.includes("'cardtotalaudit':'cat-sal'"));
  assert.ok(indexHtml.includes('card-total-auditor-v1.js'));
  assert.ok(guardJs.includes('cardtotalaudit:1'));

  // Execute card-total-auditor-v1.js in minimal browser VM and verify goPage('cardtotalaudit') & liveFeatures()
  const code = fs.readFileSync(path.join(ROOT, 'card-total-auditor-v1.js'), 'utf8');
  const elements = {};
  function mkEl(tag, id) {
    const obj = {
      tagName: String(tag || 'DIV').toUpperCase(),
      _id: id || '',
      get id() { return this._id; },
      set id(v) { this._id = String(v); elements[this._id] = this; },
      className: '',
      innerHTML: '',
      textContent: '',
      style: {},
      children: [],
      attrs: {},
      classList: {
        set: new Set(),
        add(c) { this.set.add(c); },
        remove(c) { this.set.delete(c); },
        toggle(c, on) { if (on) this.set.add(c); else this.set.delete(c); },
        contains(c) { return this.set.has(c); }
      },
      setAttribute(k, v) { this.attrs[k] = String(v); if (k === 'id') elements[v] = this; },
      getAttribute(k) { return this.attrs[k] || null; },
      appendChild(ch) { this.children.push(ch); return ch; },
      insertBefore(ch) { this.children.push(ch); return ch; },
      querySelectorAll() { return []; },
      querySelector() { return null; }
    };
    return obj;
  }
  const catSal = mkEl('DIV', 'cat-sal');
  const pageEl = mkEl('DIV', 'page-cardtotalaudit');
  elements['cat-sal'] = catSal;
  elements['page-cardtotalaudit'] = pageEl;
  elements['arr-sal'] = mkEl('SPAN', 'arr-sal');

  let goCalled = '';
  const win = {
    document: {
      readyState: 'complete',
      head: mkEl('HEAD', 'head'),
      body: mkEl('BODY', 'body'),
      getElementById: (id) => elements[id] || null,
      createElement: (tag) => mkEl(tag),
      querySelector: () => mkEl('DIV'),
      addEventListener() {}
    },
    XLSX,
    goPage(name) { goCalled = name; return true; },
    setTimeout() {}
  };
  win.window = win;
  win.globalThis = win;

  vm.runInNewContext(code, win);
  assert.ok(win.ATPLCardTotalAuditorV1);
  assert.ok(elements['vn-cardtotalaudit']);
  win.goPage('cardtotalaudit');
  assert.equal(goCalled, 'cardtotalaudit');
  assert.ok(pageEl.innerHTML.includes('Card-Wise Sheet Total'));
});

test("detects bottom Grand Total placed directly below standalone employee row with zero blank gap (Card No. 07 Swaminath pattern)", () => {
  // Mirrors Card No. 07 screenshot: earlier subtotals at rows 5 & 9, blank row 10, standalone 26575 Swaminath row 11 (20000),
  // then Grand Total IMMEDIATELY on row 12 (no blank line!) summing earlier subtotals + row 11.
  const rows = [
    ["Code", "Card No. 7", "Loctation", "1", "2", "Days", "Salry", "Total"],
    ["", "CARD", "", "", "", "", "", ""],
    [26453, "Rambabu", "C7C", 1, 1, 2, 15000, 1000],
    [25492, "Gulab Chand", "C7C", 1.5, 1.5, 3, 15000, 1500],
    ["", "", "", "", "", "", "", 2500], // Row 5 subtotal
    [26246, "Malti Barman", "C7W", 100, 100, 200, 2.25, 450],
    [26246, "Malti Barman", "C7R", 1, 1, 2, 15000, 1000],
    [26246, "Malti Barman", "C7PA", 1, "", 1, 12000, 400],
    ["", "", "", "", "", "", "", 1850], // Row 9 subtotal
    ["", "", "", "", "", "", "", ""],   // Blank row 10
    [26575, "Swaminath", "", "", "", "", "", 20000], // Row 11 standalone
    ["", "", "", "", "", "", "", 24350.02]          // Row 12 Grand Total (no blank gap!)
  ];

  // With Excel formula =SUM(H5+H9+H11)
  const bufXlsx = buildWorkbookFromSheets([
    {
      name: "Card 7",
      rows,
      formulas: {
        H5: { f: "SUM(H3:H4)", v: 2500 },
        H9: { f: "SUM(H6:H8)", v: 1850 },
        H12: { f: "SUM(H5+H9+H11)", v: 24350.02 }
      }
    }
  ]);
  const resXlsx = auditor.auditArrayBuffer(bufXlsx, { XLSX, fileName: "card7.xlsx", tolerance: 20 });
  const cXlsx = resXlsx.cards[0];
  assert.equal(cXlsx.softwareGrandTotal, 24350);
  assert.equal(cXlsx.sheetGrandTotal, 24350.02);
  assert.equal(cXlsx.grandTotalRowNo, 12);
  assert.equal(cXlsx.grandDiff, 0.02);
  assert.equal(cXlsx.grandStatus, "ROUNDING_OK");
  assert.equal(cXlsx.counts.empSubErrors, 0);
  assert.equal(cXlsx.employeeSubtotals.length, 1); // Only Malti Barman, NOT Swaminath!
  assert.equal(cXlsx.employeeSubtotals[0].name, "Malti Barman");

  // Also without Excel formula (CSV / cached values only, zero blank gap before Grand Total)
  const bufNoFormula = buildWorkbookFromSheets([{ name: "Card 7", rows }]);
  const resNoFormula = auditor.auditArrayBuffer(bufNoFormula, { XLSX, fileName: "card7.xlsx", tolerance: 20 });
  const cNoF = resNoFormula.cards[0];
  assert.equal(cNoF.sheetGrandTotal, 24350.02);
  assert.equal(cNoF.grandTotalRowNo, 12);
  assert.equal(cNoF.grandStatus, "ROUNDING_OK");
  assert.equal(cNoF.counts.empSubErrors, 0);
});
