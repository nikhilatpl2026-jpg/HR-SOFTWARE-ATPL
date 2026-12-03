const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');
const XLSX = require(path.join(ROOT, 'xlsx.full.min.js'));
const rec = require(path.join(ROOT, 'mam-erp-reconcile-v1.js'));

function buildXlsxBuffer(sheets) {
  const wb = XLSX.utils.book_new();
  for (const s of sheets) {
    const ws = XLSX.utils.aoa_to_sheet(s.rows);
    XLSX.utils.book_append_sheet(wb, ws, s.name);
  }
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
}

test('parses ERP weight+Lot cells strictly without ever adding Lot no into weight', () => {
  const c1 = rec.parseDailyCell({ empty: false, isNumber: false, num: null, text: '278 (Lot: 1329)' });
  assert.equal(c1.sum, 278);
  assert.deepEqual(c1.entries.map((e) => ({ w: e.weight, l: e.lot })), [{ w: 278, l: '1329' }]);

  const c2 = rec.parseDailyCell({ empty: false, isNumber: false, num: null, text: '30,475 (Lot: IN0084,1325)' });
  assert.equal(c2.sum, 505);
  assert.deepEqual(c2.entries.map((e) => ({ w: e.weight, l: e.lot })), [
    { w: 30, l: 'IN0084' },
    { w: 475, l: '1325' }
  ]);

  const c3 = rec.parseDailyCell({ empty: false, isNumber: false, num: null, text: '808, (Lot: INW0067,)' });
  assert.equal(c3.sum, 808);
  assert.deepEqual(c3.entries.map((e) => ({ w: e.weight, l: e.lot })), [{ w: 808, l: 'INW0067' }]);

  // Ambiguous mismatched weight count (2) vs lot count (1) -> never guess lot
  const c4 = rec.parseDailyCell({ empty: false, isNumber: false, num: null, text: '30,475 (Lot: IN0084)' });
  assert.equal(c4.sum, 505);
  assert.equal(c4.entries[0].lotUncertain, true);
  assert.equal(c4.entries[0].lot, '');
});

test('detects exact missing Hazri date (20 vs 19) and exact missing Maal Lot No without guessing ambiguous cases', () => {
  // Build MAM headers for Days 1..20
  const dayHeadersMam = Array.from({ length: 20 }, (_, i) => String(i + 1));
  const dayHeadersErp = Array.from({ length: 20 }, (_, i) => 'D' + (i + 1));

  // Emp 101 (Hazri): MAM has 20 hazri (D1..D20 = 1), ERP missed D14 => 19 hazri
  const mamEmp101Days = Array(20).fill(1);
  const erpEmp101Days = Array(20).fill(1);
  erpEmp101Days[13] = ''; // Date 14 missing in ERP!

  // Emp 102 (Maal):
  // - D3: ERP "30,475 (Lot: IN0084,1325)" (505 kg), MAM "475" => missed 30 kg of exact Lot IN0084!
  // - D5: ERP "278 (Lot: 1329)", MAM "" => missed 278 kg of exact Lot 1329!
  // - D6: ERP "200,200 (Lot: 13125,13126)", MAM "200" => ambiguous lot => MUST say "pata nahi"!
  // - D7: MAM "350", ERP "" => ERP missing, MAM has no lot => MUST say "pata nahi"!
  const mamEmp102Days = Array(20).fill('');
  const erpEmp102Days = Array(20).fill('');
  mamEmp102Days[2] = 475;                         // D3 MAM
  erpEmp102Days[2] = '30,475 (Lot: IN0084,1325)'; // D3 ERP
  erpEmp102Days[4] = '278 (Lot: 1329)';           // D5 ERP
  mamEmp102Days[5] = 200;                         // D6 MAM
  erpEmp102Days[5] = '200,200 (Lot: 13125,13126)';// D6 ERP
  mamEmp102Days[6] = 350;                         // D7 MAM

  const mamBuf = buildXlsxBuffer([{
    name: 'Card 1',
    rows: [
      ['Code', 'Card No. 1', 'Loctation', ...dayHeadersMam, 'Days', 'Salry', 'Total'],
      [101, 'Raju Hazri', 'C1C', ...mamEmp101Days, 20, 18100, 12067],
      [102, 'Gudiya Maal', 'C1W', ...mamEmp102Days, 1025, 2.25, 2306],
      ['', 'Shrawan NoCode', 'C1C', 1, ...Array(19).fill(''), 1, 15000, 500]
    ]
  }]);

  const erpBuf = buildXlsxBuffer([{
    name: 'Card 1',
    rows: [
      ['#', 'Employee Code', 'Employee', 'Machine Code', 'Machine Name', 'Shift', ...dayHeadersErp, 'Rate', 'Total Weight', 'Salary'],
      [1, 101, 'Raju Hazri', 'C1C', 'Card', 'D', ...erpEmp101Days, '₹ 18,100.00', 0, 11463],
      [2, 102, 'Gudiya Maal', 'C1W', 'Winder', 'D', ...erpEmp102Days, '₹2.25 / kg', 983, 2211.75]
    ]
  }]);

  const res = rec.reconcileBuffers(mamBuf, erpBuf, { XLSX, mamSheet: 'Card 1', erpSheet: 'Card 1' });

  // Verify Emp 101 Hazri (20 vs 19, missed on Date 14)
  const e101 = res.employees.find((e) => e.code === '101');
  assert.equal(e101.mamHazri, 20);
  assert.equal(e101.erpHazri, 19);
  assert.equal(e101.hazriDiff, -1);
  assert.equal(e101.hazriDiffDates.length, 1);
  assert.equal(e101.hazriDiffDates[0].dateNum, 14);
  assert.ok(e101.hazriDiffDates[0].whatMissed.includes('ERP me 1 hazri chhoot gayi'));

  // Verify Emp 102 Maal & exact Lot matching
  const e102 = res.employees.find((e) => e.code === '102');
  assert.equal(e102.mamMaal, 1025);
  assert.equal(e102.erpMaal, 1183); // 505 + 278 + 400 (NO lot numbers ever added!)
  assert.equal(e102.maalDiff, 158);
  assert.equal(e102.maalDiffDates.length, 4);

  const d3 = e102.maalDiffDates.find((d) => d.dateNum === 3);
  assert.equal(d3.lotNo, 'IN0084');
  assert.ok(d3.whatMissed.includes('30 kg'));

  const d5 = e102.maalDiffDates.find((d) => d.dateNum === 5);
  assert.equal(d5.lotNo, '1329');
  assert.ok(d5.whatMissed.includes('278 kg'));

  const d6 = e102.maalDiffDates.find((d) => d.dateNum === 6);
  assert.equal(d6.lotNo, 'pata nahi');

  const d7 = e102.maalDiffDates.find((d) => d.dateNum === 7);
  assert.equal(d7.lotNo, 'pata nahi');
  assert.ok(d7.whatMissed.includes('ERP me 350 kg'));

  // Blank code row isolated into diagnostics ("pata nahi"), never fuzzy-matched
  assert.equal(res.diagnostics.mamMissingCodeRows.length, 1);
  assert.equal(res.diagnostics.mamMissingCodeRows[0].name, 'Shrawan NoCode');

  // Excel export contains all 3 audit sheets
  const outWb = rec.buildExportWorkbook(res, XLSX);
  assert.deepEqual(outWb.SheetNames, ['Employee_Summary', 'Date_Wise_Farak', 'Day_By_Day_All', 'Pata_Nahi_Alerts']);
});

test('multi-card Excel sheet selection: isolates selected Card 2 cleanly vs All Sheets', () => {
  const mamBuf = buildXlsxBuffer([
    {
      name: 'Card 1',
      rows: [
        ['Code', 'Card No. 1', 'Loctation', '1', '2', '3', '4', '5', 'Days', 'Salry', 'Total'],
        [201, 'Card1 Worker', 'C1C', 1, 1, 1, 1, 1, 5, 15000, 2500]
      ]
    },
    {
      name: 'Card 2',
      rows: [
        ['Code', 'Card No. 2', 'Loctation', '1', '2', '3', '4', '5', 'Days', 'Salry', 'Total'],
        [202, 'Card2 Worker', 'C2C', 1, 1, 1, 1, 1, 5, 15000, 2500]
      ]
    }
  ]);

  const erpBuf = buildXlsxBuffer([
    {
      name: 'Card 1',
      rows: [
        ['Employee Code', 'Employee', 'D1', 'D2', 'D3', 'D4', 'D5', 'Rate', 'Total Weight', 'Salary'],
        [201, 'Card1 Worker', 1, 1, 1, 1, 1, '₹ 15,000.00', 0, 2500]
      ]
    },
    {
      name: 'Card 2',
      rows: [
        ['Employee Code', 'Employee', 'D1', 'D2', 'D3', 'D4', 'D5', 'Rate', 'Total Weight', 'Salary'],
        [202, 'Card2 Worker', 1, '', 1, 1, 1, '₹ 15,000.00', 0, 2000]
      ]
    }
  ]);

  // Select Card 2 ONLY
  const card2Only = rec.reconcileBuffers(mamBuf, erpBuf, { XLSX, mamSheet: 'Card 2', erpSheet: 'Card 2' });
  assert.deepEqual(card2Only.employees.map((e) => e.code), ['202']);
  assert.equal(card2Only.employees[0].hazriDiffDates[0].dateNum, 2);

  // Select All Sheets Combined
  const allSheets = rec.reconcileBuffers(mamBuf, erpBuf, { XLSX, mamSheet: '__ALL__', erpSheet: '__ALL__' });
  assert.deepEqual(allSheets.employees.map((e) => e.code), ['201', '202']);
  assert.equal(allSheets.summary.matchedClean, 1);
  assert.equal(allSheets.summary.hazriMismatchCount, 1);
});

test('real attached MAM & ERP CSV files parse with zero parse/internal errors and accurate Lot extraction', (t) => {
  const mamPath = '/app/applet/public/assets/aistudio/attendence_sheet_nov-26__3_s_6eb412e5.csv';
  const erpPath = '/app/applet/public/assets/aistudio/mam_vs_erp_finalCLAUDE2_0414ad43.csv';
  if (!fs.existsSync(mamPath) || !fs.existsSync(erpPath)) {
    t.skip('Attached CSV files not available in workspace');
    return;
  }
  const mamBuf = fs.readFileSync(mamPath);
  const erpBuf = fs.readFileSync(erpPath);
  const res = rec.reconcileBuffers(mamBuf, erpBuf, { XLSX });

  assert.equal(res.diagnostics.mamParseErrorCells.length, 0);
  assert.equal(res.diagnostics.erpParseErrorCells.length, 0);
  assert.equal(res.diagnostics.mamInternalMismatches.length, 0);
  assert.equal(res.diagnostics.erpInternalMismatches.length, 0);
  assert.equal(res.diagnostics.mamUnknownKindRows.length, 0);
  assert.equal(res.diagnostics.erpUnknownKindRows.length, 0);

  // 26540 ABUL HASAN total weight in ERP is 8046 kg (lot numbers never added)
  const abul = res.employees.find((e) => e.code === '26540');
  assert.equal(abul.erpMaal, 8046);
  // 26498 VIKKI KUMAR combines N-shift (7646) + D-shift (400) = 8046 kg
  const vikki = res.employees.find((e) => e.code === '26498');
  assert.equal(vikki.erpMaal, 8046);
  // 26430 GUDIYA RAJBHAR matched 1 hazri on both sheets, and exact Maal sums (4613 ERP, 7322 MAM)
  const gudiya = res.employees.find((e) => e.code === '26430');
  assert.equal(gudiya.mamHazri, 1);
  assert.equal(gudiya.erpHazri, 1);
  assert.equal(gudiya.mamMaal, 7322);
  assert.equal(gudiya.erpMaal, 4613);
});

test('ERP wiring: index.html, erp-permission-guard-v1.js & browser DOM mount cleanly', () => {
  const indexHtml = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const guardJs = fs.readFileSync(path.join(ROOT, 'erp-permission-guard-v1.js'), 'utf8');

  assert.ok(indexHtml.includes('id="vn-mamerpcompare"'));
  assert.ok(indexHtml.includes('id="page-mamerpcompare"'));
  assert.ok(indexHtml.includes("'mamerpcompare':'cat-sal'"));
  assert.ok(indexHtml.includes('mam-erp-reconcile-v1.js'));
  assert.ok(guardJs.includes('mamerpcompare:1'));

  const code = fs.readFileSync(path.join(ROOT, 'mam-erp-reconcile-v1.js'), 'utf8');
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
  elements['cat-sal'] = mkEl('DIV', 'cat-sal');
  elements['page-mamerpcompare'] = mkEl('DIV', 'page-mamerpcompare');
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
  assert.ok(win.ATPLMamErpReconcileV1);
  assert.ok(elements['vn-mamerpcompare']);
  win.goPage('mamerpcompare');
  assert.equal(goCalled, 'mamerpcompare');
  assert.ok(elements['page-mamerpcompare'].innerHTML.includes('MAM vs ERP Sheet Matcher'));
});

test("human-brain smart checks: Date-Shift detection, Fixed Salary exclusion, Smart Card pairing & 0-overlap alert", () => {
  // 1. Smart Card sheet pairing
  assert.equal(rec.findBestMatchingSheet("Card No. 01", ["Card 1", "Card 2", "Card 13"]), "Card 1");
  assert.equal(rec.findBestMatchingSheet("Card 13", ["Card No. 1", "Card No. 13"]), "Card No. 13");

  // 2. Date-Shift swap detection (total equals 278 kg, shifted D5 -> D6) + Fixed Salary row + 100% SURE verdict
  const mamBuf = buildXlsxBuffer([{
    name: "Card No. 5",
    rows: [
      ["Code", "Card No. 5", "Loctation", "1", "2", "3", "4", "5", "6", "Days", "Salry", "Total"],
      [501, "Shifted Worker", "C5W", "", "", "", "", 278, "", 278, 2.25, 625.5],
      [502, "Supervisor Fixed", "", "", "", "", "", "", "", "", "", 20000]
    ]
  }]);
  const erpBuf = buildXlsxBuffer([{
    name: "Card 5",
    rows: [
      ["Employee Code", "Employee", "Machine Code", "D1", "D2", "D3", "D4", "D5", "D6", "Rate", "Total Weight", "Salary"],
      [501, "Shifted Worker", "C5W", "", "", "", "", "", "278 (Lot: 1329)", "₹2.25 / kg", 278, 625.5]
    ]
  }]);
  const res = rec.reconcileBuffers(mamBuf, erpBuf, { XLSX, mamSheet: "Card No. 5", erpSheet: "Card 5" });
  const e501 = res.employees.find((e) => e.code === "501");
  assert.equal(e501.maalDiff, 0);
  assert.equal(e501.maalShifts.length, 1);
  assert.equal(e501.maalShifts[0].mamDate, 5);
  assert.equal(e501.maalShifts[0].erpDate, 6);
  assert.equal(e501.maalShifts[0].lotNo, "1329");
  assert.ok(e501.smartVerdict.includes("date shift"));

  const e502 = res.employees.find((e) => e.code === "502");
  assert.equal(e502.status, "FIXED_SALARY");
  assert.equal(e502.isFixedSalaryOnly, true);

  // Export includes Day_By_Day_All 4th sheet
  const wb = rec.buildExportWorkbook(res, XLSX);
  assert.deepEqual(wb.SheetNames, ["Employee_Summary", "Date_Wise_Farak", "Day_By_Day_All", "Pata_Nahi_Alerts"]);

  // 3. Zero-overlap Card mismatch warning
  const wrongErp = buildXlsxBuffer([{
    name: "Card 9",
    rows: [
      ["Employee Code", "Employee", "D1", "D2", "D3", "D4", "D5", "Rate", "Total Weight", "Salary"],
      [999, "Other Card", 1, 1, 1, 1, 1, "₹ 15,000.00", 0, 2500]
    ]
  }]);
  const mismatchWarn = rec.reconcileBuffers(mamBuf, wrongErp, { XLSX });
  assert.equal(mismatchWarn.summary.commonEmployees, 0);
  assert.equal(mismatchWarn.sheetWarnings.length, 1);
  assert.ok(mismatchWarn.sheetWarnings[0].includes("EK BHI Employee Code common nahi mila"));
});
