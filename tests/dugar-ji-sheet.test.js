const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const XLSX = require('../xlsx.full.min.js');
const studio = require('../mam-compliance-excel-studio.js');

function evalSimpleVlookup(formula, sheetsByName) {
  const m = /VLOOKUP\(\$[A-Z]+\d+,'([^']+)'!\$([A-Z]+)\$(\d+):\$([A-Z]+)\$(\d+),(\d+),FALSE\)/.exec(formula || '');
  if (!m) return null;
  const [, shName, startCol, startRowStr, , endRowStr, colOffsetStr] = m;
  const ws = sheetsByName[shName];
  assert.ok(ws, `Referenced sheet "${shName}" must exist`);
  const colToNum = s => s.split('').reduce((acc, ch) => acc * 26 + (ch.charCodeAt(0) - 64), 0) - 1;
  const baseCol0 = colToNum(startCol);
  const targetCol0 = baseCol0 + Number(colOffsetStr) - 1;
  const colRef = s => {
    let n = s + 1, out = '';
    while (n > 0) { const rem = (n - 1) % 26; out = String.fromCharCode(65 + rem) + out; n = Math.floor((n - 1) / 26); }
    return out;
  };
  return {
    shName,
    startRow: Number(startRowStr),
    endRow: Number(endRowStr),
    targetCol: colRef(targetCol0),
    targetCol0
  };
}

test('Dugar Ji Sheet is generated beside Main Sheet with live VLOOKUP formulas and zero #REF!', () => {
  const sampleRows = [
    {
      empId: '00135', name: 'SAMPAT LAL', father: 'SOHAN LAL',
      pfNo: '100330064649', esiNo: '2706516566', gender: 'MALE',
      department: 'STAFF', designation: 'MANAGER', category: 'STAFF NAME',
      basic: 20489, hra: 7171, gross: 27660,
      monthDays: 30, workingDays: 24, sunAllow: 4, hd: 0, absent: 2, paidDays: 28,
      overtimeHours: 0, earnBasic: 19123, earnHra: 6693, grossEarned: 25816,
      earnedBonus: 1593, otAmount: 0, totalGross: 27409, manualAmount: 27660, diffAmount: 251,
      pfEmployee: 2295, pfEmployer: 2486, esiEmployee: 143, esiEmployer: 621,
      advance: 500, totalDeduction: 2938, netPayable: 24471, remarks: 'onroll'
    },
    {
      empId: '10568', name: 'SANJAY', father: 'KAPIL',
      pfNo: '101588916485', esiNo: '2706860297', gender: 'MALE',
      department: '', designation: '', category: 'CARD NO 01',
      basic: 17391, hra: 2609, gross: 20000,
      monthDays: 30, workingDays: 23, sunAllow: 4, hd: 0, absent: 3, paidDays: 27,
      overtimeHours: 3, earnBasic: 15652, earnHra: 2348, grossEarned: 18000,
      earnedBonus: 1304, otAmount: 577, totalGross: 19881, manualAmount: 20000, diffAmount: 119,
      pfEmployee: 1878, pfEmployer: 2035, esiEmployee: 117, esiEmployer: 509,
      advance: 0, totalDeduction: 1995, netPayable: 17886, remarks: 'onroll'
    },
    {
      empId: '99901', name: 'EXCLUDED OFF ROLL', father: 'TEST',
      pfNo: 'NA', esiNo: 'NA', gender: 'MALE',
      department: '', designation: '', category: 'CARD NO.3',
      basic: 15000, hra: 0, gross: 15000,
      monthDays: 30, workingDays: 0, sunAllow: 0, hd: 0, absent: 30, paidDays: 0,
      overtimeHours: 0, earnBasic: 0, earnHra: 0, grossEarned: 0,
      earnedBonus: 0, otAmount: 0, totalGross: 0, manualAmount: 0, diffAmount: 0,
      pfEmployee: 0, pfEmployer: 0, esiEmployee: 0, esiEmployer: 0,
      advance: 0, totalDeduction: 0, netPayable: 0, remarks: 'off roll'
    },
    {
      empId: '99902', name: 'EXCLUDED AGE PROB', father: 'TEST',
      pfNo: 'NA', esiNo: 'NA', gender: 'MALE',
      department: '', designation: '', category: 'GUARD',
      basic: 16000, hra: 0, gross: 16000,
      monthDays: 30, workingDays: 10, sunAllow: 0, hd: 0, absent: 20, paidDays: 10,
      overtimeHours: 0, earnBasic: 0, earnHra: 0, grossEarned: 0,
      earnedBonus: 0, otAmount: 0, totalGross: 0, manualAmount: 0, diffAmount: 0,
      pfEmployee: 0, pfEmployer: 0, esiEmployee: 0, esiEmployer: 0,
      advance: 0, totalDeduction: 0, netPayable: 0, remarks: 'age problem'
    }
  ];

  const wb = studio.buildComplianceWorkbook(XLSX, sampleRows, { month: '2026-11', monthDays: 30 }, { mamFile: 'NOV_MAM.csv' });
  assert.equal(wb.SheetNames[0], 'Main Sheet');
  assert.equal(wb.SheetNames[1], 'Dugar Ji Sheet', 'Dugar Ji Sheet should sit directly next to Main Sheet');

  const bytes = studio.styleComplianceWorkbookBytes(XLSX, wb);
  const parsed = XLSX.read(bytes, { type: 'array', cellStyles: true });
  const wsMain = parsed.Sheets['Main Sheet'];
  const wsDug = parsed.Sheets['Dugar Ji Sheet'];
  assert.ok(wsDug, 'Reparsed workbook must contain Dugar Ji Sheet');

  // Verify merged group banner row & 20 exact headers
  assert.equal(wsDug['A1'].v, 'Empolyee Master');
  assert.equal(wsDug['J1'].v, 'Attendance');
  assert.equal(wsDug['O1'].v, 'Total Deduction');
  assert.equal(wsDug['S1'].v, 'Bank Transfer Amount');
  assert.equal((wsDug['!merges'] || []).length, 4);

  const hdrs = XLSX.utils.sheet_to_json(wsDug, { header: 1 })[1];
  assert.deepEqual(hdrs, [
    'S. No.', 'Emp. ID', 'Name of employee', 'Fathers Name', 'UAN NO', 'ESIC NO',
    'Gender', 'Department', 'Category', 'Month Of Days', 'Absent', 'Paid Days',
    'Gross Total Salary', 'Total Gross Earned Salary', 'PF @12%', 'ESIC @0.75%',
    'Advance Deduction', 'Total Deduction', 'Net Payable', 'Transfer'
  ]);

  // Verify only the 2 onroll employees appear, plus Grand Total on row 5
  assert.equal(wsDug['B3'].v, '00135');
  assert.equal(wsDug['B4'].v, '10568');
  assert.equal(wsDug['A5'].v, 'Grand Total');
  assert.ok(!JSON.stringify(XLSX.utils.sheet_to_json(wsDug, { header: 1 })).includes('EXCLUDED OFF ROLL'));
  assert.ok(!JSON.stringify(XLSX.utils.sheet_to_json(wsDug, { header: 1 })).includes('EXCLUDED AGE PROB'));
  assert.ok(!JSON.stringify(XLSX.utils.sheet_to_json(wsDug, { header: 1 })).includes('#REF!'));

  // Verify S.No. uses #REF!-proof ROW()-2 formula and Emp. ID links directly to Main Sheet
  assert.equal(wsDug['A3'].f, 'IF(B3="","",ROW()-2)');
  assert.equal(wsDug['B3'].f, "'Main Sheet'!B2");
  assert.equal(wsDug['B4'].f, "'Main Sheet'!B3");

  // Verify EVERY VLOOKUP column resolves to the EXACT right header in Main Sheet
  const mainHdrs = XLSX.utils.sheet_to_json(wsMain, { header: 1 })[0];
  const expectedMap = [
    ['C3', 'Name of employee'],
    ['D3', 'Fathers Name'],
    ['E3', 'PF NO'],
    ['F3', 'ESI NO'],
    ['G3', 'Gender'],
    ['H3', 'Department'],
    ['J3', 'Month Of Days'],
    ['K3', 'Absent'],
    ['L3', 'Paid Days'],
    ['M3', 'Gross Total Salary'],
    ['N3', 'Total Gross salary'],
    ['O3', 'PF@12%'],
    ['P3', 'ESIC @0.75%'],
    ['Q3', 'Advance Deduction']
  ];
  for (const [addr, expectedMainHeader] of expectedMap) {
    const f = wsDug[addr].f;
    assert.ok(f && f.includes('VLOOKUP('), `Cell ${addr} must use VLOOKUP, got: ${f}`);
    const ref = evalSimpleVlookup(f, parsed.Sheets);
    assert.ok(ref, `Could not parse VLOOKUP in ${addr}: ${f}`);
    assert.equal(ref.shName, 'Main Sheet');
    assert.equal(ref.startRow, 2);
    assert.equal(ref.endRow, 5, 'Lookup range must span all 4 rows in Main Sheet');
    assert.equal(mainHdrs[ref.targetCol0], expectedMainHeader, `${addr} VLOOKUP col must match "${expectedMainHeader}"`);
  }

  // Verify Department / Category / Transfer mapping
  assert.equal(wsDug['H3'].v, 'STAFF');
  assert.equal(wsDug['I3'].v, 'STAFF');
  assert.equal(wsDug['H4'].v, 'PRODUCTION');
  assert.equal(wsDug['I4'].v, 'SEMI-SKILED');
  assert.equal(wsDug['T3'].v, 'Bank');

  // Verify live Deduction, Net Payable, and Grand Total SUM formulas
  assert.equal(wsDug['R3'].f, 'IF(B3="","",SUM(O3:Q3))');
  assert.equal(wsDug['S3'].f, 'IF(B3="","",MAX(0,N3-R3))');
  assert.equal(wsDug['M5'].f, 'SUM(M3:M4)');
  assert.equal(wsDug['N5'].f, 'SUM(N3:N4)');
  assert.equal(wsDug['O5'].f, 'SUM(O3:O4)');
  assert.equal(wsDug['P5'].f, 'SUM(P3:P4)');
  assert.equal(wsDug['Q5'].f, 'SUM(Q3:Q4)');
  assert.equal(wsDug['R5'].f, 'SUM(R3:R4)');
  assert.equal(wsDug['S5'].f, 'SUM(S3:S4)');
  assert.equal(wsDug['R3'].v, 2938);
  assert.equal(wsDug['S3'].v, 24471);
  assert.equal(wsDug['S5'].v, 24471 + 17886);
});

test('Dugar Ji Sheet adapts VLOOKUP offsets dynamically for Banner mode and COMPACT_25 template', () => {
  const rows = [
    {
      empId: '10589', name: 'SUGRA', father: 'VAJIR SHAH',
      pfNo: '101900483355', esiNo: '2707145788', gender: 'FEMALE',
      category: 'DYING', basic: 13043, gross: 15000,
      monthDays: 30, absent: 5, paidDays: 25, overtimeHours: 0,
      earnBasic: 10869, grossEarned: 10869, totalGross: 13405,
      pfEmployee: 1304, esiEmployee: 82, advance: 0,
      totalDeduction: 1386, netPayable: 12019, remarks: 'onroll'
    }
  ];

  // Banner mode shifts Main Sheet header to row 3, data starts row 4
  const wbBanner = studio.buildComplianceWorkbook(XLSX, rows, { month: '2026-11', monthDays: 30 }, {
    exportOptions: { includeBanner: true, includeFormulas: true, template: 'FULL' }
  });
  const wsDugB = wbBanner.Sheets['Dugar Ji Sheet'];
  assert.equal(wsDugB['B3'].f, "'Main Sheet'!B4");
  const refB = evalSimpleVlookup(wsDugB['N3'].f, wbBanner.Sheets);
  assert.equal(refB.startRow, 4);
  assert.equal(refB.endRow, 4);

  // COMPACT_25 mode changes column offsets — must resolve dynamically!
  const wbCompact = studio.buildComplianceWorkbook(XLSX, rows, { month: '2026-11', monthDays: 30 }, {
    exportOptions: { includeBanner: false, includeFormulas: true, template: 'COMPACT_25' }
  });
  const wsMainC = wbCompact.Sheets['Main Sheet'];
  const wsDugC = wbCompact.Sheets['Dugar Ji Sheet'];
  const compactHdrs = XLSX.utils.sheet_to_json(wsMainC, { header: 1 })[0];
  const refNet = evalSimpleVlookup(wsDugC['N3'].f, wbCompact.Sheets);
  assert.equal(compactHdrs[refNet.targetCol0], 'Total Gross salary');
  const refPf = evalSimpleVlookup(wsDugC['O3'].f, wbCompact.Sheets);
  assert.equal(compactHdrs[refPf.targetCol0], 'PF@12%');
  assert.equal(wsDugC['H3'].v, 'DYING');
  assert.equal(wsDugC['I3'].v, 'UNSKILED');
});

test('Dugar Ji mapping helpers match real Nov-26 CSV departments cleanly', () => {
  const cases = [
    [{ category: 'STAFF NAME' }, 'STAFF'],
    [{ category: 'CARD NO 01' }, 'PRODUCTION'],
    [{ category: 'CARD NO.6' }, 'PRODUCTION'],
    [{ category: 'NEW CARD 10' }, 'PRODUCTION'],
    [{ category: 'CARD-13 RANJEET' }, 'PRODUCTION'],
    [{ category: 'BOOKLAY /CONDENCER' }, 'PRODUCTION'],
    [{ category: 'KACHI WASHING' }, 'PRODUCTION'],
    [{ category: 'SHORTING' }, 'PRODUCTION'],
    [{ category: 'SM PALLEDAR' }, 'PRODUCTION'],
    [{ category: 'PRAKASH TEAM' }, 'PRODUCTION'],
    [{ category: 'GUARD' }, 'SECURITY'],
    [{ category: 'SWEEPER' }, 'HOUSE-KEEPER'],
    [{ category: 'MAINTANCE EMPLOYEE' }, 'MAINTANCE'],
    [{ category: 'MAMRAJ BLENDING' }, 'BLENDING'],
    [{ category: 'WARE HOUSE BLENDING' }, 'BLENDING'],
    [{ category: 'ETP' }, 'ETP AREA'],
    [{ category: 'DYING' }, 'DYING'],
    [{ category: 'WASHING' }, 'WASHING'],
    [{ category: 'FELTING' }, 'FELTING'],
    [{ category: 'PACKING' }, 'PACKING'],
    [{ category: 'CONSTRUTION' }, 'CONSTURCTION']
  ];
  for (const [row, expected] of cases) {
    assert.equal(studio.mapDugarDepartment(row), expected, `Failed for ${JSON.stringify(row)}`);
  }
});

test('Dugar Ji Sheet handles real Nov-26 sample CSV fixture end-to-end', () => {
  const csvPath = path.join(__dirname, '..', 'public', 'assets', 'aistudio', 'nov_saalary_lokesh21_5b585959.csv');
  if (!fs.existsSync(csvPath)) return;
  const csvWb = XLSX.read(fs.readFileSync(csvPath, 'utf8'), { type: 'string' });
  const aoa = XLSX.utils.sheet_to_json(csvWb.Sheets[csvWb.SheetNames[0]], { header: 1, defval: '' });
  const rows = [];
  for (let i = 1; i < aoa.length; i++) {
    const r = aoa[i];
    const id = String(r[1] || '').trim();
    const rem = String(r[24] || '').trim().toLowerCase();
    if (!id || id === 'Grand Total' || (rem !== 'onroll' && rem !== 'off roll')) continue;
    const toN = v => Number(String(v || '').replace(/[,\s]/g, '')) || 0;
    rows.push({
      empId: id, name: String(r[2] || '').trim(), father: String(r[3] || '').trim(),
      pfNo: String(r[6] || '').trim(), esiNo: String(r[7] || '').trim(), gender: String(r[8] || '').trim(),
      category: String(r[9] || '').trim(), basic: toN(r[10]), gross: toN(r[11]),
      monthDays: 30, absent: toN(r[12]), paidDays: toN(r[13]), overtimeHours: toN(r[14]),
      earnBasic: toN(r[15]), grossEarned: toN(r[15]), totalGross: toN(r[16]),
      manualAmount: toN(r[17]), diffAmount: toN(r[18]),
      pfEmployee: toN(r[19]), esiEmployee: toN(r[20]), advance: toN(r[21]),
      totalDeduction: toN(r[22]), netPayable: toN(r[23]), remarks: rem
    });
  }
  const onrollCount = rows.filter(r => r.remarks === 'onroll').length;
  const wb = studio.buildComplianceWorkbook(XLSX, rows, { month: '2026-11', monthDays: 30 }, { mamFile: 'nov_saalary_lokesh21.csv' });
  const wsDug = wb.Sheets['Dugar Ji Sheet'];
  assert.ok(wsDug);
  const totalRow = 3 + onrollCount;
  assert.equal(wsDug['A' + totalRow].v, 'Grand Total');
  assert.equal(wsDug['S' + totalRow].f, `SUM(S3:S${totalRow - 1})`);
  // No #REF! anywhere in Dugar Ji Sheet
  const allVals = Object.keys(wsDug).filter(k => !k.startsWith('!')).map(k => wsDug[k] && wsDug[k].v);
  assert.ok(!allVals.some(v => String(v).includes('#REF!')));
});
