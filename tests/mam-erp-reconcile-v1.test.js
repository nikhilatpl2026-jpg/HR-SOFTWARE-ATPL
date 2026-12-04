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

test('V3 Master & 100% Proof: stacked C-1/C-2 single-tab, multi-tab C-1..C-13, Cross-Card Transfer, Lot variants, Day formats, leading zero & implied Hazri', () => {
  // Lot extraction variants (never leaks Lot into Maal weight)
  const l1 = rec.parseDailyCell({ empty: false, isNumber: false, num: null, text: '278 (Lot 1329)' });
  assert.equal(l1.sum, 278);
  assert.deepEqual(l1.entries.map((e) => ({ w: e.weight, l: e.lot })), [{ w: 278, l: '1329' }]);

  const l2 = rec.parseDailyCell({ empty: false, isNumber: false, num: null, text: '278 [Lot: 1329]' });
  assert.equal(l2.sum, 278);
  assert.deepEqual(l2.entries.map((e) => ({ w: e.weight, l: e.lot })), [{ w: 278, l: '1329' }]);

  const l3 = rec.parseDailyCell({ empty: false, isNumber: false, num: null, text: '30 (Lot: IN0084)\n475 (Lot: 1325)' });
  assert.equal(l3.sum, 505);
  assert.deepEqual(l3.entries.map((e) => ({ w: e.weight, l: e.lot })), [
    { w: 30, l: 'IN0084' },
    { w: 475, l: '1325' }
  ]);

  // Smart card canonical tags for C-1..C-13
  assert.equal(rec.canonicalCardTag('C-1'), 'CARD_1');
  assert.equal(rec.canonicalCardTag('C-13'), 'CARD_13');
  assert.equal(rec.canonicalCardTag('Card No. 07'), 'CARD_7');

  // Stacked C-1 & C-2 inside a SINGLE tab in Master MAM vs Multi-tab ERP (with empty Summary tab + Card 1 + Card 7)
  const mamStackedBuf = buildXlsxBuffer([{
    name: 'MasterSheet',
    rows: [
      ['Code', 'Card No. 1', 'Loctation', '1-Nov', '02/11/2026', 'Day 3', 'Day 4', 'Day 5', 'Days', 'Salry', 'Total'],
      ['026303', 'Ramawadh', 'C1W', 100, '', '', '', '', 100, 2.25, 225],
      ['', 'Ramawadh', 'C1WA', 1, 1, 1, '', '', 3, '', 1290], // Contiguous identical name + blank Rate (implied ₹430/day)
      ['26527', 'Ajay', 'C1R', 1, 1, 1, 1, 1, 5, 15100, 2517], // Marked in MAM C-1, transferred to ERP Card 7!
      ['', '', '', '', '', '', '', '', '', '', ''],
      ['Code', 'Card No. 2', 'Loctation', '1-Nov', '02/11/2026', 'Day 3', 'Day 4', 'Day 5', 'Days', 'Salry', 'Total'],
      ['202', 'Card2 Worker', 'C2C', 1, 1, 1, 1, 1, 5, 15000, 2500]
    ]
  }]);

  const erpMasterBuf = buildXlsxBuffer([
    { name: 'Summary', rows: [['ATPL Monthly Master'], ['Total Cards', 13]] },
    {
      name: 'Card 1',
      rows: [
        ['Employee Code', 'Employee', 'D1', 'D2', 'D3', 'D4', 'D5', 'Rate', 'Total Weight', 'Salary'],
        ['26303', 'Ramawadh', '100 (Lot 9001)', '', '', '', '', '₹2.25 / kg', 100, 225],
        ['26303', 'Ramawadh', 1, 1, 1, '', '', '₹ 12,900.00', 0, 1290]
      ]
    },
    {
      name: 'Card 2',
      rows: [
        ['Employee Code', 'Employee', 'D1', 'D2', 'D3', 'D4', 'D5', 'Rate', 'Total Weight', 'Salary'],
        ['202', 'Card2 Worker', 1, 1, 1, 1, 1, '₹ 15,000.00', 0, 2500]
      ]
    },
    {
      name: 'Card 7',
      rows: [
        ['Employee Code', 'Employee', 'D1', 'D2', 'D3', 'D4', 'D5', 'Rate', 'Total Weight', 'Salary'],
        ['26527', 'Ajay', 1, 1, 1, 1, 1, '₹ 15,100.00', 0, 2517]
      ]
    }
  ]);

  const mamWb = XLSX.read(mamStackedBuf, { type: 'buffer' });
  const erpWb = XLSX.read(erpMasterBuf, { type: 'buffer' });
  const mamUnits = rec.extractWorkbookUnits(mamWb, 'MAM', 'MAM_MASTER.xlsx', XLSX, 0);
  const erpUnits = rec.extractWorkbookUnits(erpWb, 'ERP', 'ERP_MASTER.xlsx', XLSX, 0);

  // Stacked MasterSheet cleanly split into C-1 and C-2
  assert.equal(mamUnits.length, 2);
  assert.deepEqual(mamUnits.map((u) => u.cardTag), ['CARD_1', 'CARD_2']);

  // Compare ONLY Card 1 of MAM vs Card 1 of ERP:
  // - 026303 matches 26303 cleanly (100 kg Lot 9001 + 3 implied hazri matched!)
  // - 26527 Ajay flags Cross-Card Transfer found in unselected ERP "Card 7"!
  const c1Res = rec.reconcileUnitLists(mamUnits, erpUnits, {
    mamUnitIds: [mamUnits[0].id],
    erpUnitIds: [erpUnits[1].id], // Card 1
    mamAllUnits: mamUnits,
    erpAllUnits: erpUnits
  });
  const ram = c1Res.employees.find((e) => e.code === '26303');
  assert.equal(ram.status, 'MATCHED');
  assert.equal(ram.mamHazri, 3);
  assert.equal(ram.erpHazri, 3);
  assert.equal(ram.mamMaal, 100);
  assert.equal(ram.erpMaal, 100);

  const ajay = c1Res.employees.find((e) => e.code === '26527');
  assert.equal(ajay.status, 'MATCHED');
  assert.equal(ajay.crossCardErpHazri, 5);
  assert.equal(ajay.hazriDiff, 0);
  assert.ok(ajay.otherCardHints.some((h) => h.includes('Card 7')));
  assert.ok(ajay.smartVerdict.includes('Card 7'));

  // All Cards Combined across C-1..C-7 matches 100% cleanly with Math Cross-Proof!
  const allRes = rec.reconcileUnitLists(mamUnits, erpUnits, { mamUnitIds: ['__ALL__'], erpUnitIds: ['__ALL__'] });
  assert.equal(allRes.summary.totalEmployees, 3);
  assert.equal(allRes.summary.matchedClean, 3);
  assert.equal(allRes.proof.zeroLotLeakProof, true);

  // Also test real CSVs produce zeroLotLeakProof === true
  const mamCsv = '/app/applet/public/assets/aistudio/attendence_sheet_nov-26__3_s_6eb412e5.csv';
  const erpCsv = '/app/applet/public/assets/aistudio/mam_vs_erp_finalCLAUDE2_0414ad43.csv';
  if (fs.existsSync(mamCsv) && fs.existsSync(erpCsv)) {
    const realRes = rec.reconcileBuffers(fs.readFileSync(mamCsv), fs.readFileSync(erpCsv), { XLSX });
    assert.equal(realRes.proof.zeroLotLeakProof, true);
    assert.ok(realRes.proof.erpLotCellsCount > 0);
  }
});

test('V3.1 Flat Master Sheet & Combined MAM+ERP Workbook: extracts C-1..C-13 from Machine Code, sorts numerically & splits combined workbook', () => {
  // 1. Flat single-tab ERP sheet containing C-1, C-2, C-10, C-13 mixed in ONE table (no separate tabs or Card banners!)
  const erpFlatBuf = buildXlsxBuffer([{
    name: 'Sheet1',
    rows: [
      ['#', 'Employee Code', 'Employee', 'Machine Code', 'Machine Name', 'Shift', 'D1', 'D2', 'D3', 'D4', 'D5', 'Rate', 'Total Weight', 'Salary'],
      [1, 1301, 'Thirteen Worker', 'C13C', 'Card', 'D', 1, 1, 1, 1, 1, '₹ 18,100.00', 0, 3017],
      [2, 201, 'Two Worker', 'C2C', 'Card', 'D', 1, 1, '', 1, 1, '₹ 18,100.00', 0, 2413],
      [3, 1001, 'Ten Worker', 'C10W', 'Winder', 'D', '150 (Lot: 77)', '', '', '', '', '₹2.25 / kg', 150, 337.5],
      [4, 101, 'One Worker', 'C1C', 'Card', 'D', 1, 1, 1, 1, 1, '₹ 15,000.00', 0, 2500]
    ]
  }]);
  const erpWb = XLSX.read(erpFlatBuf, { type: 'buffer' });
  const erpUnits = rec.buildUnitsFromWorkbooks([{ fileName: 'ERP_ALL.xlsx', wb: erpWb }], 'ERP', XLSX);
  // Sorted numerically C-1, C-2, C-10, C-13 (never lexicographical C-10 before C-2!)
  assert.deepEqual(erpUnits.map((u) => u.cardTag), ['CARD_1', 'CARD_2', 'CARD_10', 'CARD_13']);
  assert.deepEqual(erpUnits.map((u) => u.shortLabel), ['C-1', 'C-2', 'C-10', 'C-13']);

  // Real attached ERP CSV (Sheet1) detects CARD_13 cleanly via Machine Code (C13*)
  const erpCsv = '/app/applet/public/assets/aistudio/mam_vs_erp_finalCLAUDE2_0414ad43.csv';
  if (fs.existsSync(erpCsv)) {
    const csvWb = XLSX.read(fs.readFileSync(erpCsv), { type: 'buffer' });
    const csvUnits = rec.buildUnitsFromWorkbooks([{ fileName: 'erp.csv', wb: csvWb }], 'ERP', XLSX);
    assert.equal(csvUnits.length, 1);
    assert.equal(csvUnits[0].cardTag, 'CARD_13');
    assert.equal(csvUnits[0].shortLabel, 'C-13');
  }

  // 2. Single Combined Excel workbook containing BOTH MAM sheets (C-1, C-13) & ERP sheets (C-1, C-13)
  const comboBuf = buildXlsxBuffer([
    {
      name: 'MAM C-1',
      rows: [
        ['Code', 'Card No. 1', 'Loctation', '1', '2', '3', '4', '5', 'Days', 'Salry', 'Total'],
        [101, 'One Worker', 'C1C', 1, 1, 1, 1, 1, 5, 15000, 2500]
      ]
    },
    {
      name: 'MAM C-13',
      rows: [
        ['Code', 'Card No. 13', 'Loctation', '1', '2', '3', '4', '5', 'Days', 'Salry', 'Total'],
        [1301, 'Thirteen Worker', 'C13C', 1, 1, 1, '', 1, 4, 18100, 2413]
      ]
    },
    {
      name: 'ERP C-1',
      rows: [
        ['Employee Code', 'Employee', 'Machine Code', 'D1', 'D2', 'D3', 'D4', 'D5', 'Rate', 'Total Weight', 'Salary'],
        [101, 'One Worker', 'C1C', 1, 1, 1, 1, 1, '₹ 15,000.00', 0, 2500]
      ]
    },
    {
      name: 'ERP C-13',
      rows: [
        ['Employee Code', 'Employee', 'Machine Code', 'D1', 'D2', 'D3', 'D4', 'D5', 'Rate', 'Total Weight', 'Salary'],
        [1301, 'Thirteen Worker', 'C13C', 1, 1, 1, 1, 1, '₹ 18,100.00', 0, 3017]
      ]
    }
  ]);
  const comboWb = XLSX.read(comboBuf, { type: 'buffer' });
  const split = rec.splitCombinedWorkbook(comboWb, 'Combined_Master.xlsx', XLSX);
  assert.deepEqual(split.mamUnits.map((u) => u.cardTag), ['CARD_1', 'CARD_13']);
  assert.deepEqual(split.erpUnits.map((u) => u.cardTag), ['CARD_1', 'CARD_13']);

  const c13Compare = rec.reconcileUnitLists(split.mamUnits, split.erpUnits, {
    mamUnitIds: [split.mamUnits[1].id],
    erpUnitIds: [split.erpUnits[1].id]
  });
  assert.equal(c13Compare.employees.length, 1);
  assert.equal(c13Compare.employees[0].code, '1301');
  assert.equal(c13Compare.employees[0].hazriDiffDates[0].dateNum, 4);
  assert.ok(c13Compare.employees[0].hazriDiffDates[0].whatMissed.includes('MAM me 1 hazri chhoot gayi'));
});

test('V3.2 UI scroll & Report Download: desktop overflow-y scroll enabled, sticky Download Report button present & exported workbook has !cols + !autofilter', () => {
  const code = fs.readFileSync(path.join(ROOT, 'mam-erp-reconcile-v1.js'), 'utf8');
  assert.ok(code.includes('#page-mamerpcompare.active{'), 'Active page rule must exist');
  assert.ok(code.includes('overflow-y:auto!important'), 'Desktop active page must allow vertical scroll');
  assert.ok(code.includes('id="mepBarExportBtn"'), 'Sticky toolbar must contain Download Report button');

  const mamBuf = buildXlsxBuffer([{
    name: 'Card 6',
    rows: [
      ['Code', 'Card No. 6', 'Loctation', '1', '2', '3', '4', '5', 'Days', 'Salry', 'Total'],
      [25815, 'Shrawan', 'C6SP', 100, 100, 100, 100, 100, 500, 2.25, 1125]
    ]
  }]);
  const erpBuf = buildXlsxBuffer([{
    name: 'Card 6',
    rows: [
      ['Employee Code', 'Employee', 'Machine Code', 'D1', 'D2', 'D3', 'D4', 'D5', 'Rate', 'Total Weight', 'Salary'],
      [25815, 'Shrawan', 'C6SP', '100 (Lot: 0054)', '100 (Lot: 0054)', '100 (Lot: 0054)', '100 (Lot: 0054)', '153 (Lot: 0054)', '₹2.25 / kg', 553, 1244.25]
    ]
  }]);
  const res = rec.reconcileBuffers(mamBuf, erpBuf, { XLSX, mamSheet: 'Card 6', erpSheet: 'Card 6' });
  const wb = rec.buildExportWorkbook(res, XLSX);
  wb.SheetNames.forEach((sn) => {
    const ws = wb.Sheets[sn];
    assert.ok(Array.isArray(ws['!cols']) && ws['!cols'].length > 0, `${sn} must have !cols widths`);
    assert.ok(ws['!autofilter'] && ws['!autofilter'].ref, `${sn} must have !autofilter`);
  });
});

test('V3.3 regression: zero-checkable MAM card (mamCheckableRows===0) renders proof & table without sm TDZ crash + Combined workbook retains D1..D31 & ambiguous sheets', async () => {
  // 1. Combined workbook with: MAM C-6 (no Days/TotalWeight col -> checkableRowCount===0), ERP Sheet4 (D1..D5 headers only -> sideHint ERP), and ambiguous SheetX (DD/MM dates -> never dropped!)
  const comboBuf = buildXlsxBuffer([
    {
      name: 'mam card 06',
      rows: [
        ['Code', 'Card No. 6', 'Loctation', '1', '2', '3', '4', '5', 'Salry', 'Total'],
        [25815, 'Shrawan', 'C6SP', 100, 100, 100, 100, 100, 2.25, 1125]
      ]
    },
    {
      name: 'erp card no 06',
      rows: [
        ['Employee Code', 'Employee', 'Machine Code', 'D1', 'D2', 'D3', 'D4', 'D5', 'Rate', 'Total Weight', 'Salary'],
        [25815, 'Shrawan', 'C6SP', '100 (Lot: 0054)', '100 (Lot: 0054)', '100 (Lot: 0054)', '100 (Lot: 0054)', '153 (Lot: 0054)', '₹2.25 / kg', 553, 1244.25]
      ]
    },
    {
      name: 'Sheet4',
      rows: [
        ['Code', 'Employee', 'D1', 'D2', 'D3', 'D4', 'D5', 'Rate'],
        [7701, 'Generic D-Col Worker', 1, 1, 1, 1, 1, 15000]
      ]
    },
    {
      name: 'SheetAmbig',
      rows: [
        ['Code', 'Name', '01/11', '02/11', '03/11', '04/11', '05/11'],
        [8801, 'Ambig Sheet Worker', 1, 1, 1, 1, 1]
      ]
    }
  ]);
  const comboWb = XLSX.read(comboBuf, { type: 'buffer' });
  const split = rec.splitCombinedWorkbook(comboWb, 'mam vs erp final.xlsx', XLSX);
  assert.ok(split.erpUnits.some((u) => u.sheetName === 'Sheet4'), 'Sheet4 with D1..D5 headers must be in erpUnits');
  assert.ok(split.mamUnits.some((u) => u.sheetName === 'SheetAmbig'), 'Ambiguous valid sheet must not be dropped from mamUnits');
  assert.ok(split.erpUnits.some((u) => u.sheetName === 'SheetAmbig'), 'Ambiguous valid sheet must not be dropped from erpUnits');

  // 2. Full browser VM render() test with mamCheckableRows === 0 (reproduces previous Reference/TypeError on sm.totalMamHazri)
  const code = fs.readFileSync(path.join(ROOT, 'mam-erp-reconcile-v1.js'), 'utf8');
  const elements = {};
  function mkEl(tag, id) {
    const obj = {
      tagName: String(tag || 'DIV').toUpperCase(),
      _id: id || '',
      get id() { return this._id; },
      set id(v) { this._id = String(v); elements[this._id] = this; },
      _innerHTML: '',
      get innerHTML() { return this._innerHTML; },
      set innerHTML(v) { this._innerHTML = String(v); },
      textContent: '',
      value: '',
      disabled: false,
      checked: true,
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
      querySelectorAll(sel) {
        if (sel === '[id]') return Object.values(elements);
        return [];
      },
      querySelector() { return null; }
    };
    return obj;
  }
  function registerIdsFromHtml(html) {
    const re = /id="([^"]+)"/g;
    let m;
    while ((m = re.exec(html)) !== null) {
      if (!elements[m[1]]) elements[m[1]] = mkEl('DIV', m[1]);
    }
  }
  elements['cat-sal'] = mkEl('DIV', 'cat-sal');
  const pg = mkEl('DIV', 'page-mamerpcompare');
  Object.defineProperty(pg, 'innerHTML', {
    get() { return this._innerHTML; },
    set(v) { this._innerHTML = String(v); registerIdsFromHtml(this._innerHTML); }
  });
  elements['page-mamerpcompare'] = pg;
  elements['arr-sal'] = mkEl('SPAN', 'arr-sal');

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
    goPage() { return true; },
    setTimeout() {}
  };
  win.window = win;
  win.globalThis = win;
  vm.runInNewContext(code, win);

  // Simulate Card 6 (mamCheckableRows === 0) comparison + render via UI controls
  win.goPage('mamerpcompare');
  const c6Mam = split.mamUnits.filter((u) => u.sheetName === 'mam card 06');
  const c6Erp = split.erpUnits.filter((u) => u.sheetName === 'erp card no 06');
  assert.equal(c6Mam[0].parsedSheet.checkableRowCount, 0, 'MAM card 06 has no Days/TotalWeight col so checkableRowCount===0');
  const c6Res = win.ATPLMamErpReconcileV1.reconcileUnitLists(c6Mam, c6Erp, {
    mamUnitIds: [c6Mam[0].id],
    erpUnitIds: [c6Erp[0].id]
  });
  assert.equal(c6Res.proof.mamCheckableRows, 0);

  // Trigger render through file input onchange on comboWb buffer
  const fakeFile = {
    name: 'mam vs erp final.xlsx',
    async arrayBuffer() { return comboBuf.buffer.slice(comboBuf.byteOffset, comboBuf.byteOffset + comboBuf.byteLength); }
  };
  elements['mepComboInput'].onchange({ target: { files: [fakeFile] } });
  await new Promise((r) => setTimeout(r, 40));
  // Select specifically mam card 06 via dropdown handler
  elements['mepMamSheetSel'].value = c6Mam[0].id;
  elements['mepMamSheetSel'].onchange();
  assert.ok(!elements['mepResults'].innerHTML.includes('Compare error'), 'Card 06 must NOT throw Compare error');
  assert.ok(elements['mepResults'].innerHTML.includes('25815'), 'Card 06 table must render employee 25815');
  assert.ok(elements['mepProofBar'].innerHTML.includes('500 kg'), 'Proof bar must render MAM fallback summary cleanly');
});

test('V3.4 OK status/tab & Machine tracking: OK (MAM=ERP) tab shows exact Maal+Hazri matches, Date-Wise Farak shows MAM vs ERP machine & export includes machines', async () => {
  const mamBuf = buildXlsxBuffer([{
    name: 'Card 13',
    rows: [
      ['Code', 'Card No. 13', 'Loctation', '1', '2', '3', '4', '5', 'Days', 'Salry', 'Total'],
      // Emp 101: 100% OK (Hazri 5=5, Maal 0=0)
      [101, 'Perfect Ok Hazri', 'C13C', 1, 1, 1, 1, 1, 5, 18100, 3017],
      // Emp 102: 100% OK Maal (500 kg = 500 kg)
      [102, 'Perfect Ok Maal', 'C13W', 200, 300, '', '', '', 500, 2.25, 1125],
      // Emp 103: Mismatch on D3 (MAM ran C13C, ERP ran C13R1 Ring Frame!) + D4 (MAM missed)
      [103, 'Machine Diff Worker', 'C13C', 1, 1, 1.5, '', 1, 4.5, 18100, 2715],
      // Emp 104: Fixed Salary only (NOT on ERP -> must NOT appear in OK MAM=ERP tab)
      [104, 'Fixed Master', 'C13C', '', '', '', '', '', '', '', 25000]
    ]
  }]);
  const erpBuf = buildXlsxBuffer([{
    name: 'Card 13',
    rows: [
      ['#', 'Employee Code', 'Employee', 'Machine Code', 'Machine Name', 'Shift', 'D1', 'D2', 'D3', 'D4', 'D5', 'Rate', 'Total Weight', 'Salary'],
      [1, 101, 'Perfect Ok Hazri', 'C13C', 'Card', 'D', 1, 1, 1, 1, 1, '₹ 18,100.00', 0, 3017],
      [2, 102, 'Perfect Ok Maal', 'C13W', 'Winder', 'D', '200 (Lot: 11)', '300 (Lot: 12)', '', '', '', '₹2.25 / kg', 500, 1125],
      [3, 103, 'Machine Diff Worker', 'C13R1', 'Ring Frame', 'D', 1, 1, 1, 1, 1, '₹ 18,100.00', 0, 3017]
    ]
  }]);

  const res = rec.reconcileBuffers(mamBuf, erpBuf, { XLSX, mamSheet: 'Card 13', erpSheet: 'Card 13' });
  assert.equal(res.summary.okExactCount, 2);

  const e103 = res.employees.find((e) => e.code === '103');
  const d3 = e103.hazriDiffDates.find((d) => d.dateNum === 3);
  assert.equal(d3.mamMachine, 'C13C');
  assert.equal(d3.erpMachine, 'C13R1 (Ring Frame)');
  assert.equal(d3.machineChanged, true);

  const d4 = e103.hazriDiffDates.find((d) => d.dateNum === 4);
  assert.equal(d4.mamMachine, 'blank (Usual: C13C)');
  assert.equal(d4.erpMachine, 'C13R1 (Ring Frame)');

  // Verify Excel export includes MAM Machine, ERP Machine & OK (MAM = ERP) status
  const outWb = rec.buildExportWorkbook(res, XLSX);
  assert.deepEqual(outWb.SheetNames, ['Employee_Summary', 'Date_Wise_Farak', 'Day_By_Day_All', 'Pata_Nahi_Alerts']);
  const empAoa = XLSX.utils.sheet_to_json(outWb.Sheets['Employee_Summary'], { header: 1 });
  assert.ok(empAoa[0].includes('MAM Machine') && empAoa[0].includes('ERP Machine'));
  const row101 = empAoa.find((r) => r[0] === '101');
  assert.equal(row101[row101.length - 1], 'OK (MAM = ERP)');
  const diffAoa = XLSX.utils.sheet_to_json(outWb.Sheets['Date_Wise_Farak'], { header: 1 });
  assert.ok(diffAoa[0].includes('MAM Machine (Us Din)') && diffAoa[0].includes('ERP Machine (Us Din)'));

  // Verify browser VM UI renders OK tab, OK pills & Machine column in Date-Wise Farak
  const code = fs.readFileSync(path.join(ROOT, 'mam-erp-reconcile-v1.js'), 'utf8');
  const elements = {};
  const tabBtns = [];
  function mkEl(tag, id) {
    const obj = {
      tagName: String(tag || 'DIV').toUpperCase(),
      _id: id || '',
      get id() { return this._id; },
      set id(v) { this._id = String(v); elements[this._id] = this; },
      _innerHTML: '',
      get innerHTML() { return this._innerHTML; },
      set innerHTML(v) { this._innerHTML = String(v); },
      textContent: '',
      value: '',
      disabled: false,
      checked: true,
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
      querySelectorAll(sel) {
        if (sel === '.mep-tbtn') return tabBtns;
        return [];
      },
      querySelector() { return null; }
    };
    return obj;
  }
  function registerControlsFromHtml(html) {
    const reId = /id="([^"]+)"/g;
    let m;
    while ((m = reId.exec(html)) !== null) {
      if (!elements[m[1]]) elements[m[1]] = mkEl('DIV', m[1]);
    }
    const reTab = /<button class="mep-tbtn[^"]*" data-tab="([^"]+)"(?: id="([^"]+)")?/g;
    while ((m = reTab.exec(html)) !== null) {
      const btn = (m[2] && elements[m[2]]) ? elements[m[2]] : mkEl('BUTTON');
      btn.setAttribute('data-tab', m[1]);
      tabBtns.push(btn);
    }
  }
  elements['cat-sal'] = mkEl('DIV', 'cat-sal');
  const pg = mkEl('DIV', 'page-mamerpcompare');
  Object.defineProperty(pg, 'innerHTML', {
    get() { return this._innerHTML; },
    set(v) { this._innerHTML = String(v); registerControlsFromHtml(this._innerHTML); }
  });
  elements['page-mamerpcompare'] = pg;
  elements['arr-sal'] = mkEl('SPAN', 'arr-sal');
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
    goPage() { return true; },
    setTimeout() {}
  };
  win.window = win;
  win.globalThis = win;
  vm.runInNewContext(code, win);
  win.goPage('mamerpcompare');

  elements['mepMamInput'].onchange({
    target: { files: [{ name: 'mam.xlsx', async arrayBuffer() { return mamBuf.buffer.slice(mamBuf.byteOffset, mamBuf.byteOffset + mamBuf.byteLength); } }] }
  });
  elements['mepErpInput'].onchange({
    target: { files: [{ name: 'erp.xlsx', async arrayBuffer() { return erpBuf.buffer.slice(erpBuf.byteOffset, erpBuf.byteOffset + erpBuf.byteLength); } }] }
  });
  await new Promise((r) => setTimeout(r, 40));

  assert.equal(elements['mepOkTabBtn'].textContent, '✅ OK (MAM = ERP) (2)');

  // Switch to OK (MAM = ERP) tab -> shows 101 & 102 cleanly, excludes 103 (mismatch) & 104 (fixed salary)
  const okBtn = tabBtns.find((b) => b.getAttribute('data-tab') === 'ok');
  okBtn.onclick();
  assert.ok(elements['mepResults'].innerHTML.includes('Perfect Ok Hazri'));
  assert.ok(elements['mepResults'].innerHTML.includes('Perfect Ok Maal'));
  assert.ok(elements['mepResults'].innerHTML.includes('✅ OK (MAM = ERP)'));
  assert.ok(!elements['mepResults'].innerHTML.includes('Machine Diff Worker'));
  assert.ok(!elements['mepResults'].innerHTML.includes('Fixed Master'));

  // Switch to Date-Wise Farak tab -> shows MAM & ERP Machine names on D3 & Alag Machine badge
  const diffBtn = tabBtns.find((b) => b.getAttribute('data-tab') === 'datediff');
  diffBtn.onclick();
  assert.ok(elements['mepResults'].innerHTML.includes('Machine (MAM / ERP)'));
  assert.ok(elements['mepResults'].innerHTML.includes('C13R1 (Ring Frame)'));
  assert.ok(elements['mepResults'].innerHTML.includes('Alag Machine'));
});

test('V3.5 MAM present & ERP strictly blank on that date -> 100% SURE; partial ERP non-blank -> PATA NAHI', () => {
  const mamBuf = buildXlsxBuffer([{
    name: 'Card 3',
    rows: [
      ['Code', 'Card No. 3', 'Loctation', '1', '2', '3', '4', '5', 'Days', 'Salry', 'Total'],
      // 25205 Krishnakanta: D17-like D2 has 479 kg on MAM and completely blank on ERP -> 100% SURE!
      [25205, 'Krishnakanta', 'C3W', '', 479, '', '', '', 479, 2.25, 1078],
      // 25206 Partial Case: D3 has 479 kg on MAM and 200 kg (NOT blank!) on ERP -> must stay PATA NAHI!
      [25206, 'Partial Worker', 'C3W', '', '', 479, '', '', 479, 2.25, 1078]
    ]
  }]);
  const erpBuf = buildXlsxBuffer([{
    name: 'Card 3',
    rows: [
      ['Employee Code', 'Employee', 'Machine Code', 'Machine Name', 'D1', 'D2', 'D3', 'D4', 'D5', 'Rate', 'Total Weight', 'Salary'],
      [25205, 'Krishnakanta', 'C3W', 'Winder', '479 (Lot: 3336)', '', '', '', '', '₹2.25 / kg', 479, 1078],
      [25206, 'Partial Worker', 'C3W', 'Winder', '', '', '200 (Lot: 4444)', '', '', '₹2.25 / kg', 200, 450]
    ]
  }]);
  const res = rec.reconcileBuffers(mamBuf, erpBuf, { XLSX, mamSheet: 'Card 3', erpSheet: 'Card 3' });

  const krish = res.employees.find((e) => e.code === '25205');
  const krishD2 = krish.maalDiffDates.find((d) => d.dateNum === 2);
  assert.equal(krishD2.erpVal, 0);
  assert.equal(krishD2.certainty, '100% SURE');
  assert.equal(krish.certainty, '100% SURE');

  const part = res.employees.find((e) => e.code === '25206');
  const partD3 = part.maalDiffDates.find((d) => d.dateNum === 3);
  assert.equal(partD3.erpVal, 200);
  assert.equal(partD3.certainty, 'PATA NAHI');
  assert.equal(part.certainty, 'PATA NAHI');
});

test('V3.6 All-Sheets Hazri Cross-Card Check: settles D10 hazri found on another ERP/MAM card cleanly without false mismatch, while catching true missing hazri when both cards active', () => {
  const mamBuf = buildXlsxBuffer([
    {
      name: 'MAM Card 11',
      rows: [
        ['Code', 'Card No. 11', 'Loctation', '8', '9', '10', '11', '12', 'Days', 'Salry', 'Total'],
        // Emp 301: worked D8..D12 on MAM C-11 (5 hazri). On D10 ERP shifted him to ERP C-12 -> All-Sheets match -> OK!
        [301, 'Shifted OneDay', 'C11C', 1, 1, 1, 1, 1, 5, 18100, 3017],
        // Emp 302: worked D8..D12 on MAM C-11 AND ALSO worked D10 on MAM C-12 (total 2 on D10!), while ERP only has C-12 D10=1 -> MUST still flag 1 missed!
        [302, 'DoubleCard Worker', 'C11C', 1, 1, 1, 1, 1, 5, 18100, 3017],
        // Emp 303: worked D10 = 2 hazri on MAM C-11, 0 on ERP C-11, 1 on ERP C-12 -> settles 1, flags ONLY 1 missed!
        [303, 'Partial Shift', 'C11C', 1, 1, 2, 1, 1, 6, 18100, 3620]
      ]
    },
    {
      name: 'MAM Card 12',
      rows: [
        ['Code', 'Card No. 12', 'Loctation', '8', '9', '10', '11', '12', 'Days', 'Salry', 'Total'],
        [302, 'DoubleCard Worker', 'C12C', '', '', 1, '', '', 1, 18100, 603]
      ]
    }
  ]);

  const erpBuf = buildXlsxBuffer([
    {
      name: 'ERP Card 11',
      rows: [
        ['Employee Code', 'Employee', 'Machine Code', 'Machine Name', 'D8', 'D9', 'D10', 'D11', 'D12', 'Rate', 'Total Weight', 'Salary'],
        [301, 'Shifted OneDay', 'C11C', 'Card', 1, 1, '', 1, 1, '₹ 18,100.00', 0, 2413],
        [302, 'DoubleCard Worker', 'C11C', 'Card', 1, 1, '', 1, 1, '₹ 18,100.00', 0, 2413],
        [303, 'Partial Shift', 'C11C', 'Card', 1, 1, '', 1, 1, '₹ 18,100.00', 0, 2413]
      ]
    },
    {
      name: 'ERP Card 12',
      rows: [
        ['Employee Code', 'Employee', 'Machine Code', 'Machine Name', 'D8', 'D9', 'D10', 'D11', 'D12', 'Rate', 'Total Weight', 'Salary'],
        [301, 'Shifted OneDay', 'C12C', 'Card', '', '', 1, '', '', '₹ 18,100.00', 0, 603],
        [302, 'DoubleCard Worker', 'C12C', 'Card', '', '', 1, '', '', '₹ 18,100.00', 0, 603],
        [303, 'Partial Shift', 'C12C', 'Card', '', '', 1, '', '', '₹ 18,100.00', 0, 603]
      ]
    }
  ]);

  const mamUnits = rec.extractWorkbookUnits(XLSX.read(mamBuf, { type: 'buffer' }), 'MAM', 'MAM.xlsx', XLSX, 0);
  const erpUnits = rec.extractWorkbookUnits(XLSX.read(erpBuf, { type: 'buffer' }), 'ERP', 'ERP.xlsx', XLSX, 0);

  // Compare Card 11 ONLY (with all Master units available in mamAllUnits/erpAllUnits)
  const c11 = rec.reconcileUnitLists(mamUnits, erpUnits, {
    mamUnitIds: [mamUnits[0].id],
    erpUnitIds: [erpUnits[0].id],
    mamAllUnits: mamUnits,
    erpAllUnits: erpUnits
  });

  // 301: D10 found on ERP Card 12 -> 0 Hazri diff, status MATCHED (OK)!
  const e301 = c11.employees.find((e) => e.code === '301');
  assert.equal(e301.status, 'MATCHED');
  assert.equal(e301.hazriDiff, 0);
  assert.equal(e301.hazriDiffDates.length, 0);
  assert.equal(e301.crossCardErpHazri, 1);
  assert.ok(e301.smartVerdict.includes('ERP Card 12'));

  // 302: ERP Card 12 already consumed by MAM Card 12 -> STILL flags 1 missed hazri on D10!
  const e302 = c11.employees.find((e) => e.code === '302');
  assert.equal(e302.status, 'HAZRI_MISMATCH');
  assert.equal(e302.hazriDiff, -1);
  assert.equal(e302.hazriDiffDates.length, 1);
  assert.equal(e302.hazriDiffDates[0].dateNum, 10);

  // 303: MAM C-11 D10=2, ERP C-11 D10=0, ERP C-12 D10=1 -> settles 1, flags ONLY 1 missed!
  const e303 = c11.employees.find((e) => e.code === '303');
  assert.equal(e303.status, 'HAZRI_MISMATCH');
  assert.equal(e303.hazriDiff, -1);
  assert.equal(e303.hazriDiffDates[0].diff, -1);
  assert.ok(e303.hazriDiffDates[0].whatMissed.includes('1 hazri chhoot gayi'));
});

test('V3.7 Screenshot 25045 Arjun Singh regression: MAM Card 1 worker shifted to ERP Sheet4 (C7S) settles D1..D5 across sheets & shows C7S machine cleanly', () => {
  const mamBuf = buildXlsxBuffer([{
    name: 'mam card 1',
    rows: [
      ['Code', 'Card No. 1', 'Loctation', '1', '2', '3', '4', '5', 'Days', 'Salry', 'Total'],
      [25045, 'Arjun Singh', 'C1S', 1, 1, 1, 1, 1, 5, 15000, 2500],
      [99999, 'Truly Missing Worker', 'C1S', 1, 1, '', '', '', 2, 15000, 1000]
    ]
  }]);
  const erpBuf = buildXlsxBuffer([
    {
      name: 'erp card no 1',
      rows: [
        ['Employee Code', 'Employee', 'Machine Code', 'D1', 'D2', 'D3', 'D4', 'D5', 'Rate', 'Total Weight', 'Salary'],
        [10001, 'Other Worker', 'C1C', 1, 1, 1, 1, 1, '₹ 15,000.00', 0, 2500]
      ]
    },
    {
      name: 'Sheet4',
      rows: [
        ['Employee Code', 'Employee', 'Machine Code', 'Shift', 'D1', 'D2', 'D3', 'D4', 'D5', 'Rate', 'Total Weight', 'Salary'],
        // Arjun Singh worked D1..D4 on Sheet4 (C7S), genuinely missed D5 everywhere -> ONLY D5 should be flagged, with C7S machine shown!
        [25045, 'Arjun Singh', 'C7S', 'D', 1, 1, 1, 1, '', '₹ 15,000.00', 0, 2000]
      ]
    }
  ]);

  const mamUnits = rec.extractWorkbookUnits(XLSX.read(mamBuf, { type: 'buffer' }), 'MAM', 'Master.xlsx', XLSX, 0);
  const erpUnits = rec.extractWorkbookUnits(XLSX.read(erpBuf, { type: 'buffer' }), 'ERP', 'Master.xlsx', XLSX, 0);

  const res = rec.reconcileUnitLists(mamUnits, erpUnits, {
    mamUnitIds: [mamUnits[0].id],
    erpUnitIds: [erpUnits[0].id], // Compare Card 1 ONLY
    mamAllUnits: mamUnits,
    erpAllUnits: erpUnits
  });

  const arjun = res.employees.find((e) => e.code === '25045');
  // D1..D4 settled via Sheet4 (crossCardErpHazri = 4), ONLY D5 flagged as missed!
  assert.equal(arjun.crossCardErpHazri, 4);
  assert.equal(arjun.hazriDiffDates.length, 1);
  assert.equal(arjun.hazriDiffDates[0].dateNum, 5);
  assert.equal(arjun.status, 'HAZRI_MISMATCH');
  assert.ok(arjun.hazriDiffDates[0].erpMachine.includes('C7S'), 'ERP machine must show C7S from Sheet4 instead of blank dash');

  // Worker absent from ALL ERP cards stays ONLY_MAM
  const trulyMissing = res.employees.find((e) => e.code === '99999');
  assert.equal(trulyMissing.status, 'ONLY_MAM');
});

test('V3.8 All-Sheets Maal Cross-Card Check: 26638 Mamota & 26656 Ekadashi 142 kg C3R1.80 on MAM Card 7 settles ERP Card 03 cleanly without false diff', () => {
  const mamBuf = buildXlsxBuffer([
    {
      name: 'mam card 03',
      rows: [
        ['Code', 'Card No. 3', 'Loctation', '26', '27', '28', '29', '30', 'Days', 'Salry', 'Total'],
        [26535, 'Sushila', 'C3R1.80', '', '', 516, '', '', 516, 1.8, 929]
      ]
    },
    {
      name: 'mam card 7',
      rows: [
        ['Code', 'Card No. 7', 'Loctation', '26', '27', '28', '29', '30', 'Days', 'Salry', 'Total'],
        [26638, 'Mamta barman', 'C7R1.80', '', 85, 116, 305, 263, 769, 1.8, 1384],
        [26638, 'Mamta barman', 'C1R2.60', '', '', 139, '', '', 139, 2.6, 361],
        [26638, 'Mamta barman', 'C3R1.80', '', '', 142, '', '', 142, 1.8, 256],
        [26656, 'Ekadashi', 'C7R1.80', '', 85, 130, 288, 264, 767, 1.8, 1381],
        [26656, 'Ekadashi', 'C1R2.60', '', '', 146, '', '', 146, 2.6, 380],
        [26656, 'Ekadashi', 'C3R1.80', '', '', 142, '', '', 142, 1.8, 256]
      ]
    }
  ]);

  const erpBuf = buildXlsxBuffer([
    {
      name: 'erp card 03',
      rows: [
        ['Employee Code', 'Employee', 'Machine Code', 'Machine Name', 'D26', 'D27', 'D28', 'D29', 'D30', 'Rate', 'Total Weight', 'Salary'],
        [26535, 'Sushila', 'C3R1.8', 'Reeling', '', '', '705 (Lot: 3341)', '', '', '₹1.8 / kg', 705, 1269],
        [26638, 'MAMOTA BARMAN', 'C3R1.8', 'Reeling', '', '', '142 (Lot: 3335)', '', '', '₹1.8 / kg', 142, 256],
        [26656, 'EKADASHI MODAK', 'C3R1.8', 'Reeling', '', '', '142 (Lot: 3335)', '', '', '₹1.8 / kg', 142, 256]
      ]
    },
    {
      name: 'erp card 07',
      rows: [
        ['Employee Code', 'Employee', 'Machine Code', 'Machine Name', 'D26', 'D27', 'D28', 'D29', 'D30', 'Rate', 'Total Weight', 'Salary'],
        [26638, 'MAMOTA BARMAN', 'C7R1.8', 'Reeling', '', '85 (Lot: 3301)', '116 (Lot: 3302)', '305 (Lot: 3303)', '263 (Lot: 3304)', '₹1.8 / kg', 769, 1384],
        [26656, 'EKADASHI MODAK', 'C7R1.8', 'Reeling', '', '85 (Lot: 3301)', '130 (Lot: 3302)', '288 (Lot: 3303)', '264 (Lot: 3304)', '₹1.8 / kg', 767, 1381]
      ]
    },
    {
      name: 'erp card 01',
      rows: [
        ['Employee Code', 'Employee', 'Machine Code', 'Machine Name', 'D26', 'D27', 'D28', 'D29', 'D30', 'Rate', 'Total Weight', 'Salary'],
        [26638, 'MAMOTA BARMAN', 'C1R2.6', 'Reeling', '', '', '139 (Lot: 3311)', '', '', '₹2.6 / kg', 139, 361],
        [26656, 'EKADASHI MODAK', 'C1R2.6', 'Reeling', '', '', '146 (Lot: 3311)', '', '', '₹2.6 / kg', 146, 380]
      ]
    }
  ]);

  const mamUnits = rec.extractWorkbookUnits(XLSX.read(mamBuf, { type: 'buffer' }), 'MAM', 'Master.xlsx', XLSX, 0);
  const erpUnits = rec.extractWorkbookUnits(XLSX.read(erpBuf, { type: 'buffer' }), 'ERP', 'Master.xlsx', XLSX, 0);
  const mamC3 = mamUnits.find((u) => u.sheetName === 'mam card 03');
  const erpC3 = erpUnits.find((u) => u.sheetName === 'erp card 03');

  // Compare Card 3 ONLY (mam card 03 vs erp card 03) with full Master workbook in mamAllUnits/erpAllUnits
  const c3 = rec.reconcileUnitLists(mamUnits, erpUnits, {
    mamUnitIds: [mamC3.id],
    erpUnitIds: [erpC3.id],
    mamAllUnits: mamUnits,
    erpAllUnits: erpUnits
  });

  // 26638 Mamota & 26656 Ekadashi found 142 kg on MAM Card 7 (C3R1.80) -> ZERO false Maal Farak, status MATCHED (OK)!
  const mamota = c3.employees.find((e) => e.code === '26638');
  assert.equal(mamota.status, 'MATCHED');
  assert.equal(mamota.maalDiff, 0);
  assert.equal(mamota.maalDiffDates.length, 0);
  assert.equal(mamota.crossCardMamMaal, 142);
  assert.ok(mamota.smartVerdict.includes('mam card 7'));

  const ekadashi = c3.employees.find((e) => e.code === '26656');
  assert.equal(ekadashi.status, 'MATCHED');
  assert.equal(ekadashi.maalDiff, 0);
  assert.equal(ekadashi.maalDiffDates.length, 0);
  assert.equal(ekadashi.crossCardMamMaal, 142);

  // 26535 Sushila has genuine 189 kg diff on Card 3 (no other card covers it) -> STILL flagged accurately!
  const sushila = c3.employees.find((e) => e.code === '26535');
  assert.equal(sushila.status, 'MAAL_MISMATCH');
  assert.equal(sushila.maalDiff, 189);

  // True missing case: if MAM Card 7 does NOT have the C3R1.80 142 kg row, ERP Card 03's 142 kg IS still caught with Lot 3335!
  const mamMissingBuf = buildXlsxBuffer([
    {
      name: 'mam card 03',
      rows: [
        ['Code', 'Card No. 3', 'Loctation', '26', '27', '28', '29', '30', 'Days', 'Salry', 'Total'],
        [26535, 'Sushila', 'C3R1.80', '', '', 516, '', '', 516, 1.8, 929]
      ]
    },
    {
      name: 'mam card 7',
      rows: [
        ['Code', 'Card No. 7', 'Loctation', '26', '27', '28', '29', '30', 'Days', 'Salry', 'Total'],
        [26638, 'Mamta barman', 'C7R1.80', '', 85, 116, 305, 263, 769, 1.8, 1384],
        [26638, 'Mamta barman', 'C1R2.60', '', '', 139, '', '', 139, 2.6, 361]
      ]
    }
  ]);
  const mamMissUnits = rec.extractWorkbookUnits(XLSX.read(mamMissingBuf, { type: 'buffer' }), 'MAM', 'Master.xlsx', XLSX, 0);
  const c3Miss = rec.reconcileUnitLists(mamMissUnits, erpUnits, {
    mamUnitIds: [mamMissUnits.find((u) => u.sheetName === 'mam card 03').id],
    erpUnitIds: [erpC3.id],
    mamAllUnits: mamMissUnits,
    erpAllUnits: erpUnits
  });
  const mamotaMiss = c3Miss.employees.find((e) => e.code === '26638');
  assert.equal(mamotaMiss.maalDiff, 142);
  assert.equal(mamotaMiss.maalDiffDates.length, 1);
  assert.equal(mamotaMiss.maalDiffDates[0].lotNo, '3335');
  assert.equal(mamotaMiss.maalDiffDates[0].certainty, '100% SURE');
});
