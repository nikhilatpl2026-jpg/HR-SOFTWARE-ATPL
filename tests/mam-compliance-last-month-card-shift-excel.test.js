'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');
const XLSX = require(path.join(ROOT, 'xlsx.full.min.js'));
const studio = require(path.join(ROOT, 'mam-compliance-excel-studio.js'));

test('Card shift rule: Employee in Master Card 01 placed under C7/Card 7 in Mam sheet shifts directly to CARD NO.7 & survives Sync Master', () => {
  const master = [
    {
      emp_id: '00101',
      name: 'RAKESH VERMA',
      father: 'MAHESH VERMA',
      pf_no: '100111222333',
      esi_no: '2701112223',
      gender: 'MALE',
      dept: 'WEAVING',
      desig: 'WEAVER',
      cat2: 'CARD NO. 1',
      basic: 16000,
      gross: 20000
    },
    {
      emp_id: '00202',
      name: 'SUNIL SHARMA',
      father: 'RAMESH SHARMA',
      pf_no: '100444555666',
      esi_no: 'NA',
      gender: 'MALE',
      dept: 'WEAVING',
      desig: 'WEAVER',
      cat2: 'CARD NO.7',
      basic: 15000,
      gross: 18500
    },
    {
      emp_id: '00303',
      name: 'AMIT KUMAR',
      father: 'SURESH KUMAR',
      pf_no: 'NA',
      esi_no: 'NA',
      gender: 'MALE',
      dept: 'GENERAL',
      desig: 'HELPER',
      cat2: 'CARD NO 01',
      basic: 12000,
      gross: 14500
    }
  ];

  // Case 1: Grouped section CSV with C7 header
  const csvGrouped = [
    'Code,C7,Total',
    '101,Rakesh Verma,20000',
    '202,Sunil Sharma,18500',
    'Code,Card 7,Total',
    '303,Amit Kumar,14500'
  ].join('\n');
  const mamRows = studio.parseMamMatrix(studio.parseCsvText(csvGrouped), 'OCT_2026', 'OCT_2026_MAM.csv');
  const rows = studio.generateComplianceRows(mamRows, master, {
    settings: { month: '2026-10', monthDays: 31 }
  });

  assert.equal(rows.length, 3);
  assert.equal(rows[0].empId, '00101');
  assert.equal(rows[0].category, 'Card no.07', '00101 in C7 must directly become Card no.07 instead of old Card no.01');
  assert.equal(rows[0].cardShiftedFrom, 'Card no.01');
  assert.equal(rows[0].mamCategoryLocked, true);

  assert.equal(rows[1].empId, '00202');
  assert.equal(rows[1].category, 'Card no.07');
  assert.equal(rows[1].cardShiftedFrom, '', 'Existing Card no.07 employee has no card shift');

  assert.equal(rows[2].empId, '00303');
  assert.equal(rows[2].category, 'Card no.07', '00303 under Card 7 must shift directly from Card no.01 to Card no.07');
  assert.equal(rows[2].cardShiftedFrom, 'Card no.01');

  // Case 2: Explicit Card column in flat CSV
  const csvFlat = 'Code,Name,Card,Total\n101,Rakesh Verma,C7,20000\n';
  const flatMam = studio.parseMamMatrix(studio.parseCsvText(csvFlat), 'Sheet1', 'OCT_MAM.csv');
  const flatRows = studio.generateComplianceRows(flatMam, master, { settings: { month: '2026-10', monthDays: 31 } });
  assert.equal(flatRows[0].category, 'Card no.07');
  assert.equal(flatRows[0].cardShiftedFrom, 'Card no.01');
});

test('Last month PF & ESIC deduction rules apply accurately while absent/left & 0-day employees get strictly ₹0', () => {
  const master = [
    { emp_id: '00101', name: 'ANIL CAP', pf_no: 'PF101', esi_no: 'ESI101', cat2: 'CARD NO.1', basic: 22000, gross: 28000 },
    { emp_id: '00102', name: 'VIJAY EXEMPT', pf_no: 'NA', esi_no: 'NA', cat2: 'CARD NO.2', basic: 14000, gross: 17000 },
    { emp_id: '00103', name: 'RAJU FULL GROSS_ESI', pf_no: 'PF103', esi_no: 'ESI103', cat2: 'CARD NO.3', basic: 18000, gross: 23000 },
    { emp_id: '00104', name: 'LEFT WORKER MANOJ', pf_no: 'PF104', esi_no: 'ESI104', cat2: 'CARD NO.4', basic: 15000, gross: 18000 },
    { emp_id: '00105', name: 'ZERO DAY SURESH', pf_no: 'PF105', esi_no: 'ESI105', cat2: 'CARD NO.5', basic: 15000, gross: 18000 }
  ];

  // Build September reference/last month matrix where:
  // - 00101 had CAP_15000 PF (₹1,800 instead of 12% of 22,000=₹2,640) & EARN_BASIC ESIC (₹165)
  // - 00102 had PF=0 (exempt) and ESIC=0 (exempt) despite having PF/ESI numbers in Master
  // - 00103 had FULL_12 PF (₹2,160) & TOTAL_GROSS ESIC (0.75% of 24,500 = ₹184 instead of 0.75% of 18,000 = ₹135)
  // - 00104 (Manoj) had PF=₹1,800 & ESIC=₹113 cut last month, but is NOT present in October Mam sheet (Left/Absent!)
  // - 00105 (Suresh) had PF=₹1,800 & ESIC=₹113 last month, and has 0 Manual Amount in October
  const prevRefRows = [
    ['Employee ID', 'Name of employee', 'PF NO', 'ESI NO', 'Basic', 'Gross Total Salary', 'Month Of Days', 'Paid Days', 'Earn Basic', 'Total Gross salary', 'PF@12%', 'ESIC @0.75%', 'Remarks'],
    ['00101', 'ANIL CAP', 'PF101', 'ESI101', 22000, 28000, 30, 30, 22000, 29833, 1800, 165, 'onroll'],
    ['00102', 'VIJAY EXEMPT', 'NA', 'NA', 14000, 17000, 30, 30, 14000, 18166, 0, 0, 'onroll'],
    ['00103', 'RAJU FULL GROSS_ESI', 'PF103', 'ESI103', 18000, 23000, 30, 30, 18000, 24500, 2160, 184, 'onroll'],
    ['00104', 'LEFT WORKER MANOJ', 'PF104', 'ESI104', 15000, 18000, 30, 30, 15000, 19250, 1800, 113, 'onroll'],
    ['00105', 'ZERO DAY SURESH', 'PF105', 'ESI105', 15000, 18000, 30, 30, 15000, 19250, 1800, 113, 'onroll']
  ];

  const prevProfiles = studio.parseReferenceMatrix(prevRefRows, 'Main Sheet', 'SEP_2026_COMPLIANCE.xlsx');
  assert.equal(prevProfiles.byCode['101'].pfMode, 'CAP_15000');
  assert.equal(prevProfiles.byCode['101'].esiMode, 'EARN_BASIC');
  assert.equal(prevProfiles.byCode['102'].pfMode, 'NONE');
  assert.equal(prevProfiles.byCode['102'].esiMode, 'NONE');
  assert.equal(prevProfiles.byCode['103'].pfMode, 'FULL_12');
  assert.equal(prevProfiles.byCode['103'].esiMode, 'TOTAL_GROSS');

  // October Mam sheet omits 00104 (Left/Absent) and sets 00105 Manual=0
  const octMamCsv = [
    'Code,Name,Total',
    '101,ANIL CAP,29833',
    '102,VIJAY EXEMPT,18166',
    '103,RAJU FULL GROSS_ESI,24500',
    '105,ZERO DAY SURESH,0'
  ].join('\n');
  const octMam = studio.parseMamMatrix(studio.parseCsvText(octMamCsv), 'OCT_2026', 'OCT_2026_MAM.csv');
  const octRows = studio.generateComplianceRows(octMam, master, {
    settings: { month: '2026-10', monthDays: 31 },
    profiles: prevProfiles
  });

  // 00104 MUST NOT be present in October generated rows
  assert.equal(octRows.length, 4);
  assert.equal(octRows.some(r => r.empId === '00104'), false, 'Absent/left employee from last month must never be added');

  const r101 = octRows.find(r => r.empId === '00101');
  const r102 = octRows.find(r => r.empId === '00102');
  const r103 = octRows.find(r => r.empId === '00103');
  const r105 = octRows.find(r => r.empId === '00105');

  assert.equal(r101.pfMode, 'CAP_15000');
  assert.equal(r101.pfEmployee, 1800, 'CAP_15000 keeps PF capped at ₹1,800');
  assert.ok(r101.esiEmployee > 0);

  assert.equal(r102.pfMode, 'NONE');
  assert.equal(r102.pfEmployee, 0, 'NONE keeps PF ₹0');
  assert.equal(r102.esiEmployee, 0, 'NONE keeps ESIC ₹0');

  assert.equal(r103.pfMode, 'FULL_12');
  assert.equal(r103.esiMode, 'TOTAL_GROSS');
  assert.equal(r103.esiEmployee, studio.round0(r103.totalGross * 0.0075));

  assert.equal(r105.paidDays, 0);
  assert.equal(r105.pfEmployee, 0, '0 Paid Days must strictly cut ₹0 PF');
  assert.equal(r105.esiEmployee, 0, '0 Paid Days must strictly cut ₹0 ESIC');

  const audit = studio.computeLastMonthAudit(octRows, prevProfiles);
  assert.equal(audit.skippedAbsentCount, 1);
  assert.equal(audit.skippedAbsent[0].empId, '00104');
  assert.equal(audit.skippedAbsent[0].prevPf, 1800);
  assert.equal(audit.skippedAbsent[0].currPf, 0);
  assert.equal(audit.skippedAbsent[0].currEsi, 0);
  assert.equal(audit.zeroDayCurrentCount, 1);
  assert.equal(audit.zeroDayCurrent[0].empId, '00105');
});

test('Formatted Excel export & end-to-end browser workflow: Auto last-month PF/ESIC + Card Shift + Styled XLSX download', async () => {
  const studioSrc = fs.readFileSync(path.join(ROOT, 'mam-compliance-excel-studio.js'), 'utf8');
  const elements = new Map();
  let lastDownloadedBlob = null;

  function makeEl(tag, id) {
    const el = {
      tagName: String(tag || 'DIV').toUpperCase(),
      id: id || '',
      className: '',
      style: {},
      dataset: {},
      children: [],
      value: '',
      disabled: false,
      textContent: '',
      classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
      addEventListener() {},
      querySelector() { return null; },
      querySelectorAll() { return []; },
      appendChild(child) { this.children.push(child); if (child && child.id) elements.set(child.id, child); return child; },
      remove() { if (this.id) elements.delete(this.id); },
      click() {
        if (this.tagName === 'A' && this.download && this.href) {
          lastDownloadedBlob = this;
        }
      },
      set innerHTML(html) {
        this._innerHTML = String(html || '');
        for (const m of this._innerHTML.matchAll(/id="([^"]+)"/g)) {
          if (!elements.has(m[1])) elements.set(m[1], makeEl('DIV', m[1]));
        }
      },
      get innerHTML() { return this._innerHTML || ''; }
    };
    return el;
  }

  const body = makeEl('BODY', '');
  const head = makeEl('HEAD', '');
  const storageMap = new Map();
  storageMap.set('AroraTextilesEmployeeMasterV3', JSON.stringify([
    { emp_id: '00101', name: 'RAKESH VERMA', pf_no: 'PF101', esi_no: 'ESI101', cat2: 'CARD NO. 1', basic: 22000, gross: 28000 },
    { emp_id: '00102', name: 'VIJAY EXEMPT', pf_no: 'NA', esi_no: 'NA', cat2: 'CARD NO.2', basic: 14000, gross: 17000 },
    { emp_id: '00104', name: 'ABSENT MANOJ', pf_no: 'PF104', esi_no: 'ESI104', cat2: 'CARD NO.4', basic: 15000, gross: 18000 }
  ]));

  // Seed September 2026 compliance sheet into storage so October Mam upload auto-detects last month PF/ESIC!
  storageMap.set('ATPL_ComplianceSheets_V1', JSON.stringify({
    '2026-09': {
      id: '2026-09',
      month: '2026-09',
      mamFile: 'SEP_2026_MAM.csv',
      updatedAt: new Date().toISOString(),
      rows: [
        { empId: '00101', name: 'RAKESH VERMA', pfNo: 'PF101', esiNo: 'ESI101', category: 'CARD NO. 1', basic: 22000, gross: 28000, paidDays: 30, earnBasic: 22000, totalGross: 29833, pfMode: 'CAP_15000', esiMode: 'EARN_BASIC', pfEmployee: 1800, esiEmployee: 165, remarks: 'onroll' },
        { empId: '00102', name: 'VIJAY EXEMPT', pfNo: 'NA', esiNo: 'NA', category: 'CARD NO.2', basic: 14000, gross: 17000, paidDays: 30, earnBasic: 14000, totalGross: 18166, pfMode: 'NONE', esiMode: 'NONE', pfEmployee: 0, esiEmployee: 0, remarks: 'onroll' },
        { empId: '00104', name: 'ABSENT MANOJ', pfNo: 'PF104', esiNo: 'ESI104', category: 'CARD NO.4', basic: 15000, gross: 18000, paidDays: 30, earnBasic: 15000, totalGross: 19250, pfMode: 'FULL_12', esiMode: 'EARN_BASIC', pfEmployee: 1800, esiEmployee: 113, remarks: 'onroll' }
      ]
    }
  }));

  const blobPayloads = [];
  const sandbox = {
    console, setTimeout, clearTimeout, Math, Date, JSON, Set, Map, RegExp, Error, Number, String, Array, Object,
    TextEncoder, TextDecoder, Uint8Array,
    Blob: class MockBlob {
      constructor(parts, opts) { this.parts = parts; this.type = opts && opts.type; blobPayloads.push(parts[0]); }
    },
    URL: { createObjectURL: () => 'blob:mock-xlsx', revokeObjectURL() {} },
    XLSX,
    localStorage: {
      getItem: k => storageMap.has(k) ? storageMap.get(k) : null,
      setItem: (k, v) => storageMap.set(k, String(v)),
      removeItem: k => storageMap.delete(k)
    },
    sessionStorage: { getItem: () => null, setItem() {} },
    addEventListener() {},
    removeEventListener() {},
    fetch: () => Promise.resolve({ ok: false, json: () => Promise.resolve({}) }),
    document: {
      readyState: 'complete',
      head,
      body,
      getElementById: id => elements.get(id) || null,
      createElement: tag => makeEl(tag, ''),
      querySelector: sel => (sel === '.content' ? body : null),
      querySelectorAll: () => [],
      addEventListener() {}
    }
  };
  sandbox.window = sandbox;
  sandbox.self = sandbox;
  sandbox.globalThis = sandbox;
  vm.runInNewContext(studioSrc, sandbox);

  // Upload October Mam sheet where 00101 shifted to C7, 00102 present, 00104 left/absent
  const octCsv = [
    'Code,C7,Total',
    '101,Rakesh Verma,29833',
    'Code,CARD NO.2,Total',
    '102,Vijay Exempt,18166'
  ].join('\n');
  await elements.get('mcsMamInput').onchange({
    target: { files: [{ name: 'OCT_2026_MAM.csv', text: async () => octCsv }] }
  });

  const savedSheets = JSON.parse(storageMap.get('ATPL_ComplianceSheets_V1'));
  const octSheet = savedSheets['2026-10'];
  assert.ok(octSheet, 'October compliance sheet saved');
  assert.equal(octSheet.rows.length, 2, 'Left employee 00104 must NOT be carried over into October');

  const r101 = octSheet.rows.find(r => r.empId === '00101');
  const r102 = octSheet.rows.find(r => r.empId === '00102');
  assert.equal(r101.category, 'Card no.07', '00101 shifted directly from Card no.01 to Card no.07');
  assert.equal(r101.pfEmployee, 1800, 'Auto-applied September CAP_15000 rule to 00101');
  assert.equal(r102.pfEmployee, 0, 'Auto-applied September NONE rule to 00102');
  assert.equal(octSheet.lastMonthAudit.skippedAbsentCount, 1);
  assert.equal(octSheet.lastMonthAudit.skippedAbsent[0].empId, '00104');

  // Verify clicking Sync Master does NOT revert shifted CARD NO.7 back to Master CARD NO. 1!
  elements.get('mcsSyncMasterBtn').onclick();
  const afterMasterSync = JSON.parse(storageMap.get('ATPL_ComplianceSheets_V1'))['2026-10'];
  const r101After = afterMasterSync.rows.find(r => r.empId === '00101');
  assert.equal(r101After.category, 'Card no.07', 'Sync Master must preserve Mam shifted Card no.07');

  // Verify styled Excel Download produces rich OOXML workbook readable by XLSX with cellStyles
  elements.get('mcsDownloadBtn').onclick();
  assert.ok(lastDownloadedBlob && lastDownloadedBlob.download === 'ATPL_ESI_PF_Compliance_2026-10.xlsx');
  const xlsxBytes = blobPayloads[blobPayloads.length - 1];
  assert.ok(xlsxBytes instanceof Uint8Array && xlsxBytes.length > 2000);

  const parsedWb = XLSX.read(xlsxBytes, { type: 'array', cellStyles: true });
  assert.ok(parsedWb.SheetNames.includes('Main Sheet'));
  assert.ok(parsedWb.SheetNames.includes('Last Month & Card Audit'));
  assert.ok(parsedWb.SheetNames.includes('Card no.07'));
  assert.ok(parsedWb.SheetNames.includes('Card no.02'));

  const wsMain = parsedWb.Sheets['Main Sheet'];
  assert.equal(wsMain['A1'].s.fgColor.rgb, '1E3A8A', 'Header row must have Navy #1E3A8A fill');
  assert.equal(wsMain['C4'].s.fgColor.rgb, 'DBEAFE', 'Grand Total row must have Ice Blue #DBEAFE fill');
  assert.equal(wsMain['AI2'].s.fgColor.rgb, 'ECFDF5', 'Net Payable cell must have Mint Green #ECFDF5 highlight');
  assert.equal(wsMain['AE2'].s.fgColor.rgb, 'FFF7ED', 'PF deduction cell must have Soft Amber #FFF7ED highlight');

  // Verify Download Form modal opens and downloads customized Excel with banner enabled
  elements.get('mcsDownloadFormBtn').onclick();
  assert.ok(elements.get('mcsExportModal'));
  elements.get('mcsExpBanner').checked = true;
  elements.get('mcsExpRunXlsx').onclick();
  const customXlsx = blobPayloads[blobPayloads.length - 1];
  const customParsed = XLSX.read(customXlsx, { type: 'array' });
  assert.equal(customParsed.Sheets['Main Sheet']['A3'].v, 'S.No.');

  // Also verify Last Month PF/ESIC button executes cleanly without carrying over absent employees
  elements.get('mcsLastMonthBtn').onclick();
  const afterLastMonthBtn = JSON.parse(storageMap.get('ATPL_ComplianceSheets_V1'))['2026-10'];
  assert.equal(afterLastMonthBtn.rows.length, 2);
  assert.equal(afterLastMonthBtn.rows[0].pfEmployee, 1800);
  assert.ok(wsMain['W2'].f && wsMain['W2'].f.includes('ROUND('), 'Live Earn Basic formula preserved after styling');
  assert.ok(wsMain['X2'].f && wsMain['X2'].f.includes('ROUND('), 'Live Earn HRA formula preserved after styling');
  assert.ok(wsMain['AI4'].f && wsMain['AI4'].f.includes('SUM('), 'Grand Total Net Payable SUM formula preserved after styling');

  // Verify browser Sync Master & Last Month PF/ESIC NEVER overwrite TEMP/blank code rows even when Master has same name!
  const novCsv = [
    'CARD NO 01,EMP NAME,EMP AMOUNT',
    '101,RAKESH VERMA,29833',
    'TEMP-0050,Rakesh Verma,1510',
    ',Vijay Exempt,2200'
  ].join('\n');
  await elements.get('mcsMamInput').onchange({
    target: { files: [{ name: 'NOV_2026_MAM.csv', text: async () => novCsv }] }
  });
  elements.get('mcsSyncMasterBtn').onclick();
  elements.get('mcsLastMonthBtn').onclick();
  const novSheet = JSON.parse(storageMap.get('ATPL_ComplianceSheets_V1'))['2026-11'];
  const novUncoded = novSheet.rows.filter(r => r.empId === 'WITHOUT CODE');
  assert.equal(novUncoded.length, 2, 'TEMP-0050 and blank rows must remain WITHOUT CODE after Sync Master & Last Month PF/ESIC');
  assert.ok(novUncoded.every(u => u.pfEmployee === 0 && u.esiEmployee === 0 && u.totalGross === 0 && u.diffAmount === u.manualAmount && u.remarks === 'off roll'));
});

test('Screenshot Mam sheet (CARD NO 01 | EMP NAME | EMP AMOUNT): shifts Master Card 07 -> Card no.01, marks TEMP/blank as WITHOUT CODE with ₹0 PF/ESIC & 100% Diff', () => {
  const master = [
    { emp_id: '26527', name: 'AJAY', cat1: 'CARD NO 07', cat2: 'CARD NO 07', basic: 26522, hra: 3978, gross: 30500, pf_no: '1001', esi_no: '2701' },
    { emp_id: '26645', name: 'BIJAY MONDAL', cat1: 'CARD NO .01', cat2: 'CARD 1', basic: 18000, hra: 2700, gross: 20700, pf_no: '1002', esi_no: '2702' },
    { emp_id: '25815', name: 'SHRAWAN', cat1: 'CARD NO 6', cat2: 'CARD NO 6', basic: 18261, hra: 2739, gross: 21000, pf_no: '102074384699', esi_no: '2707315473' },
    { emp_id: '26606', name: 'UMESH SINGH', cat1: 'CARD - 01', cat2: 'CARD - 01', basic: 16000, hra: 2400, gross: 18400, pf_no: '1003', esi_no: '2703' }
  ];
  const mamMatrix = [
    ['CARD NO 01', 'EMP NAME', 'EMP AMOUNT'],
    ['26527', 'AJAY', 3347],
    ['26645', 'BIJAY MONDAL', 19957],
    ['TEMP-0050', 'Shrawan', 1510],
    ['', 'Dharmendra', 7405],
    ['26606', 'UMESH SINGH', 17720]
  ];
  const parsed = studio.parseMamMatrix(mamMatrix, 'Sheet1', 'MAM_CARD_01.xlsx');
  assert.equal(parsed.length, 5);
  assert.ok(parsed.every(r => r.category === 'Card no.01' && r.hasExplicitCategory));

  // Even when Last Month has 25815 SHRAWAN with active PF/ESIC, TEMP-0050 Shrawan MUST NEVER match 25815 by name!
  const profiles = studio.buildProfilesFromComplianceSheet({
    month: '2026-10',
    mamFile: 'OCT_2026.xlsx',
    rows: [
      {
        empId: '25815',
        name: 'SHRAWAN',
        pfNo: '102074384699',
        esiNo: '2707315473',
        category: 'Card no.06',
        basic: 18261,
        gross: 21000,
        paidDays: 26,
        earnBasic: 15826,
        totalGross: 18200,
        pfEmployee: 1800,
        esiEmployee: 119
      }
    ]
  });

  const rows = studio.generateComplianceRows(parsed, master, {
    settings: { month: '2026-11', monthDays: 30 },
    profiles,
    advanceMap: { '25815': 500 }
  });
  assert.equal(rows.length, 5);

  const ajay = rows.find(r => r.empId === '26527');
  assert.equal(ajay.category, 'Card no.01');
  assert.equal(ajay.cardShiftedFrom, 'Card no.07');
  assert.equal(ajay.mamCategoryLocked, true);

  const uncodedRows = rows.filter(r => r.empId === 'WITHOUT CODE');
  assert.equal(uncodedRows.length, 2, 'Both TEMP-0050 Shrawan and blank-code Dharmendra must become WITHOUT CODE');
  const shrawan = uncodedRows.find(r => r.name === 'Shrawan');
  const dharmendra = uncodedRows.find(r => r.name === 'Dharmendra');
  assert.ok(shrawan && dharmendra);

  [shrawan, dharmendra].forEach(u => {
    assert.equal(u.empId, 'WITHOUT CODE');
    assert.equal(u.isUncoded, true);
    assert.equal(u.masterMatched, false);
    assert.equal(u.isDuplicate, false);
    assert.equal(u.category, 'Card no.01');
    assert.equal(u.basic, 0);
    assert.equal(u.hra, 0);
    assert.equal(u.gross, 0);
    assert.equal(u.paidDays, 0);
    assert.equal(u.totalGross, 0);
    assert.equal(u.pfEmployee, 0);
    assert.equal(u.pfEmployer, 0);
    assert.equal(u.esiEmployee, 0);
    assert.equal(u.esiEmployer, 0);
    assert.equal(u.advance, 0);
    assert.equal(u.netPayable, 0);
    assert.equal(u.remarks, 'off roll');
    assert.equal(u.diffAmount, u.manualAmount);
  });
  assert.equal(shrawan.diffAmount, 1510);
  assert.equal(dharmendra.diffAmount, 7405);

  // Last Month audit must treat 25815 SHRAWAN as skippedAbsent rather than matching TEMP-0050 Shrawan
  const audit = studio.computeLastMonthAudit(rows, profiles);
  assert.equal(audit.skippedAbsentCount, 1);
  assert.equal(audit.skippedAbsent[0].empId, '25815');

  assert.deepEqual([...new Set(rows.map(r => r.category))], ['Card no.01']);
  const wb = studio.buildComplianceWorkbook(XLSX, rows, { month: '2026-11', monthDays: 30 }, { mamFile: 'MAM_CARD_01.xlsx' });
  const mainAoa = XLSX.utils.sheet_to_json(wb.Sheets['Main Sheet'], { header: 1 });
  assert.equal(mainAoa[0].length, 38);
  assert.equal(mainAoa[0].filter(h => /cat/i.test(h)).length, 1);
  assert.equal(mainAoa[0].indexOf('Category'), 11);
  const shrawanXl = mainAoa.find(r => r[2] === 'Shrawan');
  assert.equal(shrawanXl[1], 'WITHOUT CODE');
  assert.equal(shrawanXl[27], 0);
  assert.equal(shrawanXl[28], 1510);
  assert.equal(shrawanXl[29], 1510);
  assert.equal(shrawanXl[30], 0);
  assert.equal(shrawanXl[31], 0);
  assert.equal(shrawanXl[34], 0);
  assert.equal(shrawanXl[37], 'off roll');
  const catVals = [...new Set(mainAoa.slice(1, 6).map(r => r[11]))];
  assert.deepEqual(catVals, ['Card no.01']);
  const sumAoa = XLSX.utils.sheet_to_json(wb.Sheets['Category Summary'], { header: 1 });
  assert.equal(sumAoa.length, 3);
  assert.equal(sumAoa[1][1], 'Card no.01');
  assert.equal(sumAoa[1][2], 5);
  assert.ok(wb.SheetNames.includes('Card no.01'));
});

test('Human-brain <3500 off-roll, top-bar Holiday (HD) inside Paid Days, honest AC-AB Diff without MAX(0) & strict 3-wd OT cap', async () => {
  const master = [
    { emp_id: '26527', name: 'AJAY', cat1: 'CARD NO 01', cat2: 'CARD NO 01', basic: 26522, hra: 3978, gross: 30500, pf_no: '1001', esi_no: '2701' },
    { emp_id: '26645', name: 'BIJAY MONDAL', cat1: 'CARD NO 01', cat2: 'CARD NO 01', basic: 18000, hra: 2700, gross: 20700, pf_no: '1002', esi_no: '2702' },
    { emp_id: '26402', name: 'SARITA', cat1: 'CARD NO 01', cat2: 'CARD NO 01', basic: 24130, hra: 3740, gross: 27870, pf_no: '1003', esi_no: '2703' },
    { emp_id: '26629', name: 'BIPALB BARMAN', cat1: 'CARD NO 01', cat2: 'CARD NO 01', basic: 15000, hra: 2250, gross: 17250, pf_no: '1004', esi_no: '2704' },
    { emp_id: '26999', name: 'HIGH SALARY WORKER', cat1: 'CARD NO 01', cat2: 'CARD NO 01', basic: 39130, hra: 5870, gross: 45000, pf_no: '1005', esi_no: '2705' }
  ];
  const mamMatrix = [
    ['CARD NO 01', 'EMP NAME', 'EMP AMOUNT'],
    ['26527', 'AJAY', 3347],                 // <3500 workable (3 days) -> On Roll!
    ['26645', 'BIJAY MONDAL', 22927],        // Full on-roll + holiday target
    ['26402', 'SARITA', 90],                 // Tiny 90 -> Off Roll, 0 PF/ESIC, 100% Diff
    ['26629', 'BIPALB BARMAN', 500],         // Tiny 500 -> Off Roll, 0 PF/ESIC, 100% Diff
    ['26999', 'HIGH SALARY WORKER', 1600]     // <3500 only 1 day (<2 wd) -> Off Roll!
  ];
  const parsed = studio.parseMamMatrix(mamMatrix, 'Sheet1', 'MAM_SMART.xlsx');
  const rows = studio.generateComplianceRows(parsed, master, { settings: { month: '2026-11', monthDays: 30, holidayDays: 1 } });

  const ajay = rows.find(r => r.empId === '26527');
  const bijay = rows.find(r => r.empId === '26645');
  const sarita = rows.find(r => r.empId === '26402');
  const bipalb = rows.find(r => r.empId === '26629');
  const highSal = rows.find(r => r.empId === '26999');

  // 1) Smart < 3500 check
  assert.equal(ajay.remarks, 'onroll');
  assert.ok(ajay.workingDays >= 2 && ajay.overtimeHours <= 3, '3 working days can NEVER get 32 OT hours');
  assert.equal(sarita.paidDays, 0);
  assert.equal(sarita.hd, 0);
  assert.equal(sarita.totalGross, 0);
  assert.equal(sarita.diffAmount, 90);
  assert.equal(sarita.pfEmployee, 0);
  assert.equal(sarita.remarks, 'off roll');
  assert.equal(bipalb.paidDays, 0);
  assert.equal(bipalb.diffAmount, 500);
  assert.equal(bipalb.remarks, 'off roll');
  assert.equal(highSal.paidDays, 0);
  assert.equal(highSal.diffAmount, 1600);
  assert.equal(highSal.remarks, 'off roll');

  // 2) Holiday = 1 adjusts INSIDE Paid Days for Bijay without pushing Total Gross above Manual Amount
  assert.equal(bijay.hd, 1);
  assert.equal(bijay.workingDays + bijay.sunAllow + bijay.hd, bijay.paidDays);
  assert.ok(rows.every(r => r.totalGross <= r.manualAmount && r.diffAmount >= 0), 'Zero negative diffs allowed on auto-calculated rows');

  // 3) Honest Excel Diff formula (=AC2-AB2 without MAX(0, ...))
  const wb = studio.buildComplianceWorkbook(XLSX, rows, { month: '2026-11', monthDays: 30, holidayDays: 1 }, { mamFile: 'MAM_SMART.xlsx' });
  const wsMain = wb.Sheets['Main Sheet'];
  assert.equal(wsMain['AD2'].f, 'AC2-AB2', 'Diff formula must be honest AC2-AB2 without MAX(0, ...) clamp');
  assert.ok(!wsMain['AD2'].f.includes('MAX('));

  // 4) Browser VM: auto-heal old sheet with 3 wd / 32 OT + test top-bar mcsTopHoliday control
  const studioSrc = fs.readFileSync(path.join(ROOT, 'mam-compliance-excel-studio.js'), 'utf8');
  const elements = new Map();
  function makeEl(tag, id) {
    return {
      tagName: tag || 'DIV', id: id || '', className: '', style: {}, dataset: {}, children: [],
      value: '', disabled: false, textContent: '',
      classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
      addEventListener(ev, fn) { if (ev === 'keydown') this._onkeydown = fn; },
      querySelector() { return null; }, querySelectorAll() { return []; },
      appendChild(child) { this.children.push(child); if (child && child.id) elements.set(child.id, child); return child; },
      remove() {}, click() {},
      set innerHTML(html) {
        this._innerHTML = String(html || '');
        for (const m of this._innerHTML.matchAll(/id="([^"]+)"/g)) {
          if (!elements.has(m[1])) elements.set(m[1], makeEl('DIV', m[1]));
        }
      },
      get innerHTML() { return this._innerHTML || ''; }
    };
  }
  const body = makeEl('BODY', '');
  const head = makeEl('HEAD', '');
  const storageMap = new Map();
  storageMap.set('AroraTextilesEmployeeMasterV3', JSON.stringify(master));
  storageMap.set('ATPL_ComplianceSheets_V1', JSON.stringify({
    '2026-11': {
      id: '2026-11',
      month: '2026-11',
      mamFile: 'OLD.xlsx',
      settings: { month: '2026-11', monthDays: 30, maxOtHours: 32, clampNegativeDiff: true, otCapByWorkingDays: true },
      rows: [
        { uid: 'r1', empId: '26527', name: 'AJAY', category: 'Card no.01', basic: 26522, hra: 3978, gross: 30500, monthDays: 30, workingDays: 3, sunAllow: 0, hd: 0, paidDays: 3, overtimeHours: 32, manualAmount: 3347, pfNo: '1001', esiNo: '2701' },
        { uid: 'r2', empId: '26645', name: 'BIJAY MONDAL', category: 'Card no.01', basic: 18000, hra: 2700, gross: 20700, monthDays: 30, workingDays: 25, sunAllow: 4, hd: 0, paidDays: 29, overtimeHours: 1, manualAmount: 22927, pfNo: '1002', esiNo: '2702' }
      ]
    }
  }));
  const pageEl = makeEl('DIV', 'page-mamsalary');
  elements.set('page-mamsalary', pageEl);
  const sandbox = {
    console, Math, Date, JSON, Set, Map, RegExp, Object, Array, Number, String, Boolean, Promise, URL, Blob, Uint8Array,
    XLSX,
    localStorage: { getItem: k => (storageMap.has(k) ? storageMap.get(k) : null), setItem: (k, v) => storageMap.set(k, String(v)), removeItem: k => storageMap.delete(k) },
    sessionStorage: { getItem: () => null, setItem() {} },
    setTimeout, clearTimeout,
    addEventListener() {}, removeEventListener() {},
    fetch: () => Promise.resolve({ ok: false, json: () => Promise.resolve({}) }),
    document: { readyState: 'complete', head, body, getElementById: id => elements.get(id) || null, createElement: tag => makeEl(tag, ''), querySelector: sel => (sel === '.content' ? body : null), querySelectorAll: () => [], addEventListener() {} }
  };
  sandbox.window = sandbox; sandbox.self = sandbox; sandbox.globalThis = sandbox;
  vm.runInNewContext(studioSrc, sandbox);

  // Hydrated old sheet must have auto-healed 3 wd / 32 OT -> <= 3 OT & disabled clampNegativeDiff
  const healed = JSON.parse(storageMap.get('ATPL_ComplianceSheets_V1'))['2026-11'];
  const healedAjay = healed.rows.find(r => r.empId === '26527');
  assert.ok(healedAjay.overtimeHours <= 3, 'Old 3 working days / 32 OT row must auto-heal on load');
  assert.ok(healedAjay.totalGross <= healedAjay.manualAmount);

  // Top-bar Holiday input exists and updates sheet cleanly without breaking Paid Days / Diff
  const topHol = elements.get('mcsTopHoliday');
  assert.ok(topHol, 'Top bar Holiday (HD) input must exist');
  topHol.onchange({ target: { value: '2' } });
  const afterHol = JSON.parse(storageMap.get('ATPL_ComplianceSheets_V1'))['2026-11'];
  const holBijay = afterHol.rows.find(r => r.empId === '26645');
  assert.equal(afterHol.settings.holidayDays, 2);
  assert.equal(holBijay.hd, 2);
  assert.equal(holBijay.workingDays + holBijay.sunAllow + holBijay.hd, holBijay.paidDays);
  assert.ok(holBijay.diffAmount >= 0 && holBijay.totalGross <= holBijay.manualAmount);
});

test('Strict PF/ESIC rule (26303 RAMAWADH): valid PF/ESIC No ALWAYS deducts on active days; NA/missing strictly ₹0 even after last-month/hydration/sync', async () => {
  const realMaster = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/employee_master.json'), 'utf8'));
  const ramawadhMaster = realMaster.find(e => String(e.emp_id) === '26303');
  assert.ok(ramawadhMaster && studio.validId(ramawadhMaster.pf_no) && studio.validId(ramawadhMaster.esi_no), '26303 RAMAWADH must have PF & ESI numbers in real master');

  const testMaster = [
    ramawadhMaster,
    { emp_id: '90001', name: 'NO PF WORKER', pf_no: 'NA', esi_no: '2707000001', cat2: 'CARD NO 01', basic: 15120, hra: 5880, gross: 21000 },
    { emp_id: '90002', name: 'NO ESI WORKER', pf_no: '100999999999', esi_no: 'NA', cat2: 'CARD NO 01', basic: 15120, hra: 5880, gross: 21000 },
    { emp_id: '90003', name: 'NO STATUTORY WORKER', pf_no: 'NA', esi_no: 'NA', cat2: 'CARD NO 01', basic: 15120, hra: 5880, gross: 21000 }
  ];

  // Simulate dirty Last Month sheet where 26303 had pf=0 & esic=0 (e.g. before PF No was entered or legacy NONE mode)
  const prevRef = [
    ['Employee ID', 'Name of employee', 'PF NO', 'ESI NO', 'Basic', 'Gross Total Salary', 'Month Of Days', 'Paid Days', 'Earn Basic', 'Total Gross salary', 'PF@12%', 'ESIC @0.75%', 'Remarks'],
    ['26303', 'RAMAWADH', '100688456519', '2707477058', 25000, 25000, 30, 15, 10870, 13400, 0, 0, 'onroll'],
    ['90001', 'NO PF WORKER', 'NA', '2707000001', 15120, 21000, 30, 20, 10080, 14000, 0, 76, 'onroll'],
    ['90002', 'NO ESI WORKER', '100999999999', 'NA', 15120, 21000, 30, 20, 10080, 14000, 1210, 0, 'onroll']
  ];
  const prevProfiles = studio.parseReferenceMatrix(prevRef, 'Main Sheet', 'OCT_2026_COMPLIANCE.xlsx');
  assert.notEqual(prevProfiles.byCode['26303'].pfMode, 'NONE', 'Valid PF No must never auto-learn NONE from last month pf=0');
  assert.notEqual(prevProfiles.byCode['26303'].esiMode, 'NONE', 'Valid ESI No must never auto-learn NONE from last month esic=0');

  // Even if an old saved sheet object explicitly carried pfMode: 'NONE' / esiMode: 'NONE' onto 26303, generateComplianceRows heals it!
  const poisonedProfiles = studio.buildProfilesFromComplianceSheet({
    month: '2026-10',
    rows: [
      { empId: '26303', name: 'RAMAWADH', pfNo: 'NA', esiNo: 'NA', paidDays: 10, earnBasic: 7246, pfEmployee: 0, esiEmployee: 0, pfMode: 'NONE', esiMode: 'NONE' }
    ]
  });
  const mamRows = studio.parseMamMatrix([
    ['CARD NO 01', 'EMP NAME', 'EMP AMOUNT'],
    ['26303', 'RAMAWADH RAJBHAR', 6415],
    ['90001', 'NO PF WORKER', 14000],
    ['90002', 'NO ESI WORKER', 14000],
    ['90003', 'NO STATUTORY WORKER', 14000]
  ], 'Sheet1', 'NOV_2026_MAM.xlsx');

  const generated = studio.generateComplianceRows(mamRows, testMaster, {
    settings: { month: '2026-11', monthDays: 30 },
    profiles: poisonedProfiles
  });

  const gRam = generated.find(r => r.empId === '26303');
  const gNoPf = generated.find(r => r.empId === '90001');
  const gNoEsi = generated.find(r => r.empId === '90002');
  const gNoStat = generated.find(r => r.empId === '90003');

  assert.equal(gRam.pfNo, '100688456519');
  assert.equal(gRam.esiNo, '2707477058');
  assert.ok(gRam.paidDays > 0 && gRam.earnBasic > 0);
  assert.notEqual(gRam.pfMode, 'NONE');
  assert.notEqual(gRam.esiMode, 'NONE');
  assert.equal(gRam.pfEmployee, studio.round0(gRam.earnBasic * 0.12), '26303 MUST deduct 12% PF');
  assert.equal(gRam.esiEmployee, studio.round0(gRam.earnBasic * 0.0075), '26303 MUST deduct 0.75% ESIC');

  assert.equal(gNoPf.pfEmployee, 0, 'Worker without PF No MUST get ₹0 PF');
  assert.ok(gNoPf.esiEmployee > 0, 'Worker with ESI No MUST deduct ESIC');
  assert.ok(gNoEsi.pfEmployee > 0, 'Worker with PF No MUST deduct PF');
  assert.equal(gNoEsi.esiEmployee, 0, 'Worker without ESI No MUST get ₹0 ESIC');
  assert.equal(gNoStat.pfEmployee, 0, 'Worker without PF/ESI MUST get ₹0 PF');
  assert.equal(gNoStat.esiEmployee, 0, 'Worker without PF/ESI MUST get ₹0 ESIC');

  // Even forcing FULL_12 / EARN_BASIC onto NA worker must keep ₹0 PF & ₹0 ESIC
  gNoStat.pfMode = 'FULL_12';
  gNoStat.esiMode = 'EARN_BASIC';
  studio.recalculateRow(gNoStat, { month: '2026-11', monthDays: 30 });
  assert.equal(gNoStat.pfEmployee, 0);
  assert.equal(gNoStat.esiEmployee, 0);

  // Verify browser hydration auto-heals a stale saved sheet where 26303 had pfNo:'NA' / pfMode:'NONE'
  const studioSrc = fs.readFileSync(path.join(ROOT, 'mam-compliance-excel-studio.js'), 'utf8');
  const elements = new Map();
  function makeEl(tag, id) {
    return {
      tagName: String(tag || 'DIV').toUpperCase(), id: id || '', className: '', style: {}, dataset: {}, children: [], value: '', disabled: false, textContent: '',
      classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
      addEventListener() {}, querySelector() { return null; }, querySelectorAll() { return []; },
      appendChild(child) { this.children.push(child); if (child && child.id) elements.set(child.id, child); return child; },
      remove() {}, click() {},
      set innerHTML(html) {
        this._innerHTML = String(html || '');
        for (const m of this._innerHTML.matchAll(/id="([^"]+)"/g)) {
          if (!elements.has(m[1])) elements.set(m[1], makeEl('DIV', m[1]));
        }
      },
      get innerHTML() { return this._innerHTML || ''; }
    };
  }
  const body = makeEl('BODY', '');
  const head = makeEl('HEAD', '');
  const storageMap = new Map();
  storageMap.set('AroraTextilesEmployeeMasterV3', JSON.stringify(testMaster));
  storageMap.set('ATPL_ComplianceSheets_V1', JSON.stringify({
    '2026-11': {
      id: '2026-11',
      month: '2026-11',
      mamFile: 'NOV_MAM.xlsx',
      settings: { month: '2026-11', monthDays: 30 },
      rows: [
        { uid: 'r_ram', empId: '26303', name: 'RAMAWADH', category: 'Card no.01', basic: 21739, hra: 3261, gross: 25000, monthDays: 30, workingDays: 6, sunAllow: 1, hd: 0, paidDays: 7, overtimeHours: 0, earnBasic: 5072, totalGross: 6255, manualAmount: 6415, pfNo: 'NA', esiNo: '2707477058', pfMode: 'NONE', esiMode: 'AUTO', pfEmployee: 0, esiEmployee: 38 },
        { uid: 'r_npf', empId: '90001', name: 'NO PF WORKER', category: 'Card no.01', basic: 15120, hra: 5880, gross: 21000, monthDays: 30, workingDays: 18, sunAllow: 2, hd: 0, paidDays: 20, overtimeHours: 0, earnBasic: 10080, totalGross: 14000, manualAmount: 14000, pfNo: '100STALE', esiNo: '2707000001', pfMode: 'FULL_12', esiMode: 'EARN_BASIC', pfEmployee: 1210, esiEmployee: 76 }
      ]
    }
  }));
  const sandbox = {
    console, Math, Date, JSON, Set, Map, RegExp, Object, Array, Number, String, Boolean, Promise, URL, Blob, Uint8Array,
    XLSX,
    localStorage: { getItem: k => (storageMap.has(k) ? storageMap.get(k) : null), setItem: (k, v) => storageMap.set(k, String(v)), removeItem: k => storageMap.delete(k) },
    sessionStorage: { getItem: () => null, setItem() {} },
    setTimeout, clearTimeout,
    addEventListener() {}, removeEventListener() {},
    fetch: () => Promise.resolve({ ok: false, json: () => Promise.resolve({}) }),
    document: { readyState: 'complete', head, body, getElementById: id => elements.get(id) || null, createElement: tag => makeEl(tag, ''), querySelector: sel => (sel === '.content' ? body : null), querySelectorAll: () => [], addEventListener() {} }
  };
  sandbox.window = sandbox; sandbox.self = sandbox; sandbox.globalThis = sandbox;
  vm.runInNewContext(studioSrc, sandbox);

  const healedSheet = JSON.parse(storageMap.get('ATPL_ComplianceSheets_V1'))['2026-11'];
  const hRam = healedSheet.rows.find(r => r.empId === '26303');
  const hNpf = healedSheet.rows.find(r => r.empId === '90001');
  assert.equal(hRam.pfNo, '100688456519', 'Hydration must sync 26303 PF No from Master');
  assert.equal(hRam.pfMode, 'AUTO', 'Hydration must heal stale NONE PF rule when PF No exists');
  assert.equal(hRam.pfEmployee, 609, 'Hydration must calculate ₹609 PF for 26303');
  assert.equal(hRam.esiEmployee, 38, 'Hydration must calculate ₹38 ESIC for 26303');
  assert.equal(hNpf.pfNo, 'NA', 'Hydration must drop stale PF No if Master says NA');
  assert.equal(hNpf.pfEmployee, 0, 'Hydration must zero PF when Master has NA');

  // Verify Excel formulas match 26303 PF/ESIC 1:1
  const wb = studio.buildComplianceWorkbook(XLSX, [hRam, hNpf], { month: '2026-11', monthDays: 30 }, { mamFile: 'NOV_MAM.xlsx' });
  const wsMain = wb.Sheets['Main Sheet'];
  assert.equal(wsMain['AE2'].v, 609);
  assert.ok(wsMain['AE2'].f && wsMain['AE2'].f.includes('ROUND('));
  assert.equal(wsMain['AF2'].v, 38);
  assert.ok(wsMain['AF2'].f && wsMain['AF2'].f.includes('ROUND('));
  assert.equal(wsMain['AE3'].v, 0);
  assert.equal(wsMain['AE3'].f, '0');
});

test('Excel download puts red WITHOUT CODE / off-roll rows at bottom of Main Sheet & Card tabs while preserving Card/Department filter values', () => {
  const mixedRows = [
    {
      empId: 'WITHOUT CODE', isUncoded: true, name: 'Tufani', department: 'SM PALLEDAR',
      category: 'Card no.01', pfNo: 'NA', esiNo: 'NA', paidDays: 0, monthDays: 30,
      manualAmount: 0, diffAmount: 0, totalGross: 0, netPayable: 0, remarks: 'off roll'
    },
    {
      empId: '26724', name: 'SADAK', department: 'WARE HOUSE BLENDING',
      category: 'Card no.01', pfNo: 'PF101', esiNo: 'ES101', basic: 25043, hra: 3757, gross: 28800,
      workingDays: 9, sunAllow: 1, hd: 0, paidDays: 10, monthDays: 30, overtimeHours: 2,
      manualAmount: 10000, remarks: 'onroll'
    },
    {
      empId: 'WITHOUT CODE', isUncoded: true, name: 'Salim', department: 'WARE HOUSE BLENDING',
      category: 'Card no.02', pfNo: 'NA', esiNo: 'NA', paidDays: 0, monthDays: 30,
      manualAmount: 500, diffAmount: 500, totalGross: 0, netPayable: 0, remarks: 'off roll'
    },
    {
      empId: '26730', name: 'KALU KHAN', department: 'WARE HOUSE BLENDING',
      category: 'Card no.02', pfNo: 'PF102', esiNo: 'ES102', basic: 25043, hra: 3757, gross: 28800,
      workingDays: 2, sunAllow: 0, hd: 0, paidDays: 2, monthDays: 30, overtimeHours: 1,
      manualAmount: 2000, remarks: 'onroll'
    }
  ];

  const wb = studio.buildComplianceWorkbook(XLSX, mixedRows, { month: '2026-11', monthDays: 30 }, { mamFile: 'NOV_MIXED.xlsx' });
  const mainAoa = XLSX.utils.sheet_to_json(wb.Sheets['Main Sheet'], { header: 1 });
  // Row 0 = Header, Rows 1..2 = active black employees (26724 SADAK, 26730 KALU KHAN), Rows 3..4 = red WITHOUT CODE rows at bottom, Row 5 = GRAND TOTAL
  assert.equal(mainAoa[1][1], '26724');
  assert.equal(mainAoa[2][1], '26730');
  assert.equal(mainAoa[3][1], 'WITHOUT CODE');
  assert.equal(mainAoa[3][2], 'Tufani');
  assert.equal(mainAoa[3][11], 'Card no.01', 'Category preserved for Card filter');
  assert.equal(mainAoa[3][9], 'SM PALLEDAR', 'Department preserved for filter');
  assert.equal(mainAoa[4][1], 'WITHOUT CODE');
  assert.equal(mainAoa[4][2], 'Salim');
  assert.equal(mainAoa[4][11], 'Card no.02', 'Category preserved for Card filter');
  assert.equal(mainAoa[4][9], 'WARE HOUSE BLENDING', 'Department preserved for filter');
  assert.equal(mainAoa[5][2], 'GRAND TOTAL');
  // S.No. must be sequential 1, 2, 3, 4
  assert.deepEqual(mainAoa.slice(1, 5).map(r => r[0]), [1, 2, 3, 4]);
  // Alert styling metadata matches exact bottom Excel row numbers (1-indexed: header=1, black=2..3, red=4..5)
  assert.deepEqual(wb.__atplMeta['Main Sheet'].alertRows, [4, 5]);

  // Individual Category Tab (Card no.02) also puts 26730 KALU KHAN before red Salim
  const c2Aoa = XLSX.utils.sheet_to_json(wb.Sheets['Card no.02'], { header: 1 });
  assert.equal(c2Aoa[1][1], '26730');
  assert.equal(c2Aoa[2][1], 'WITHOUT CODE');
  assert.equal(c2Aoa[2][2], 'Salim');

  // Verify styled XLSX bytes build & re-read cleanly with bottom red rows intact
  const styledBytes = studio.styleComplianceWorkbookBytes(XLSX, wb);
  const parsedBack = XLSX.read(styledBytes, { type: 'array', cellStyles: true });
  assert.equal(parsedBack.Sheets['Main Sheet']['B4'].v, 'WITHOUT CODE');
  assert.equal(parsedBack.Sheets['Main Sheet']['B5'].v, 'WITHOUT CODE');
});
