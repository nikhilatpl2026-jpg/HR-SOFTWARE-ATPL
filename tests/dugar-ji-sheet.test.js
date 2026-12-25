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

test('Age Problem Sheet and No Code & Zero Net sheet link live to Main Sheet without duplicate ID clashes', () => {
  const rows = [
    {
      empId: '00135', name: 'ONROLL WORKER', father: 'SOHAN LAL', dob: '10-05-1985',
      pfNo: '100330064649', esiNo: '2706516566', gender: 'MALE',
      category: 'STAFF NAME', basic: 20000, gross: 27000,
      monthDays: 30, absent: 2, paidDays: 28, earnBasic: 18667, grossEarned: 25200,
      totalGross: 27000, manualAmount: 27000, diffAmount: 0,
      pfEmployee: 2240, esiEmployee: 0, advance: 0, totalDeduction: 2240, netPayable: 24760,
      remarks: 'onroll'
    },
    {
      empId: '20001', name: 'AGE PROB ONE', father: 'FATHER A', dob: '01-01-1960',
      pfNo: 'NA', esiNo: 'NA', gender: 'MALE',
      category: 'CARD NO 01', basic: 15000, gross: 18000,
      monthDays: 30, absent: 10, paidDays: 0, earnBasic: 0, grossEarned: 0,
      totalGross: 0, manualAmount: 9500, diffAmount: 9500,
      pfEmployee: 0, esiEmployee: 0, advance: 0, totalDeduction: 0, netPayable: 0,
      ageProblem: true, remarks: 'age problem'
    },
    {
      empId: '20002', name: 'AGE PROB TWO', father: 'FATHER B', dob: '05-05-1962',
      pfNo: '100999888777', esiNo: 'NA', gender: 'MALE',
      category: 'GUARD', basic: 14000, gross: 16000,
      monthDays: 30, absent: 30, paidDays: 0, earnBasic: 0, grossEarned: 0,
      totalGross: 0, manualAmount: 5000, diffAmount: 5000,
      pfEmployee: 0, esiEmployee: 0, advance: 0, totalDeduction: 0, netPayable: 0,
      ageStatus: 'AGE_PROBLEM', remarks: 'off roll'
    },
    {
      empId: 'WITHOUT CODE', name: 'UNCODED ALPHA', father: '', dob: '',
      pfNo: 'NA', esiNo: 'NA', gender: 'MALE',
      category: 'CARD NO.3', basic: 12000, gross: 15000,
      monthDays: 30, absent: 30, paidDays: 0, earnBasic: 0, grossEarned: 0,
      totalGross: 0, manualAmount: 1800, diffAmount: 1800,
      pfEmployee: 0, esiEmployee: 0, advance: 0, totalDeduction: 0, netPayable: 0,
      isUncoded: true, remarks: 'off roll'
    },
    {
      empId: 'WITHOUT CODE', name: 'UNCODED BETA', father: '', dob: '',
      pfNo: 'NA', esiNo: 'NA', gender: 'FEMALE',
      category: 'CARD NO.6', basic: 12000, gross: 15000,
      monthDays: 30, absent: 30, paidDays: 0, earnBasic: 0, grossEarned: 0,
      totalGross: 0, manualAmount: 4200, diffAmount: 4200,
      pfEmployee: 0, esiEmployee: 0, advance: 0, totalDeduction: 0, netPayable: 0,
      isUncoded: true, remarks: 'off roll'
    },
    {
      empId: '30001', name: 'SMALL AMOUNT WORKER', father: 'FATHER C', dob: '01-01-1995',
      pfNo: 'NA', esiNo: 'NA', gender: 'MALE',
      category: 'DYING', basic: 14000, gross: 16000,
      monthDays: 30, absent: 30, paidDays: 0, earnBasic: 0, grossEarned: 0,
      totalGross: 0, manualAmount: 1200, diffAmount: 1200,
      pfEmployee: 0, esiEmployee: 0, advance: 0, totalDeduction: 0, netPayable: 0,
      remarks: 'off roll'
    },
    {
      empId: '30002', name: 'ZERO NET ONROLL', father: 'FATHER D', dob: '01-01-1990',
      pfNo: '100111222333', esiNo: 'NA', gender: 'MALE',
      category: 'FELTING', basic: 15000, gross: 18000,
      monthDays: 30, absent: 30, paidDays: 0, earnBasic: 0, grossEarned: 0,
      totalGross: 0, manualAmount: 0, diffAmount: 0,
      pfEmployee: 0, esiEmployee: 0, advance: 0, totalDeduction: 0, netPayable: 0,
      remarks: 'onroll'
    }
  ];

  const wb = studio.buildComplianceWorkbook(XLSX, rows, { month: '2026-11', monthDays: 30, smartOffRollBelow: 3500 }, { mamFile: 'NOV_MAM.csv' });
  assert.equal(wb.SheetNames[0], 'Main Sheet');
  assert.equal(wb.SheetNames[1], 'Dugar Ji Sheet');
  assert.equal(wb.SheetNames[2], 'Age Problem Sheet');
  assert.equal(wb.SheetNames[3], 'No Code & Zero Net');

  // Round-trip through full OOXML styling
  const bytes = studio.styleComplianceWorkbookBytes(XLSX, wb);
  const parsed = XLSX.read(bytes, { type: 'array', cellStyles: true });
  const wsMain = parsed.Sheets['Main Sheet'];
  const wsAge = parsed.Sheets['Age Problem Sheet'];
  const wsZero = parsed.Sheets['No Code & Zero Net'];

  // Verify Age Problem Sheet contains ONLY the 2 age problem workers + Total row
  const ageRows = XLSX.utils.sheet_to_json(wsAge, { header: 1 });
  assert.equal(ageRows.length, 4, 'Header + 2 age problem rows + TOTAL row');
  assert.equal(wsAge['B2'].v, '20001');
  assert.equal(wsAge['B3'].v, '20002');
  assert.equal(wsAge['A2'].f, 'IF(C2="","",ROW()-1)');
  assert.equal(wsAge['A3'].f, 'IF(C3="","",ROW()-1)');
  assert.equal(wsAge['K4'].f, 'SUM(K2:K3)');
  assert.equal(wsAge['K4'].v, 14500);

  // Verify Age Problem cells point directly to the exact matching row in Main Sheet
  const ageSrcRow1 = Number(/!B(\d+)$/.exec(wsAge['B2'].f)[1]);
  assert.equal(wsMain['C' + ageSrcRow1].v, 'AGE PROB ONE');
  assert.equal(wsAge['C2'].f, `'Main Sheet'!C${ageSrcRow1}`);
  assert.equal(wsAge['E2'].f, `'Main Sheet'!E${ageSrcRow1}`);
  assert.equal(wsAge['N2'].f, `'Main Sheet'!AI${ageSrcRow1}`);

  // Verify No Code & Zero Net sheet contains all 4 non-age exceptions + TOTAL + 7-row Diff Reconciliation block
  const zeroRows = XLSX.utils.sheet_to_json(wsZero, { header: 1 });
  assert.equal(zeroRows.length, 13, 'Header + 4 exception rows + TOTAL + blank + 6 reconciliation rows');
  const zeroNames = zeroRows.slice(1, 5).map(r => r[2]);
  assert.deepEqual(zeroNames, ['UNCODED ALPHA', 'UNCODED BETA', 'SMALL AMOUNT WORKER', 'ZERO NET ONROLL']);
  const zeroReasons = zeroRows.slice(1, 5).map(r => r[13]);
  assert.deepEqual(zeroReasons, ['NO CODE + SMALL AMOUNT', 'NO CODE', 'SMALL AMOUNT (OFF ROLL)', 'ZERO NET PAYABLE']);

  // Verify live Diff Amount Reconciliation matches Main Sheet exactly (Gap = 0)
  assert.equal(zeroRows[7][2], 'DIFF AMOUNT RECONCILIATION (EXACT MATCH)');
  assert.equal(wsZero['J9'].v, 0, 'Onroll paid worker has 0 diff in this fixture');
  assert.ok(wsZero['J9'].f.startsWith('SUMIFS('), 'Onroll diff uses live SUMIFS against Main Sheet');
  assert.equal(wsZero['J10'].f, "'Age Problem Sheet'!L4");
  assert.equal(wsZero['J10'].v, 14500);
  assert.equal(wsZero['J11'].f, 'J6');
  assert.equal(wsZero['J11'].v, 7200);
  assert.equal(wsZero['J12'].f, 'SUM(J9:J11)');
  assert.equal(wsZero['J12'].v, 21700);
  assert.equal(wsZero['J13'].v, 21700);
  assert.equal(wsZero['L13'].v, 'EXACT MATCH (Gap = 0)');

  // CRITICAL: both WITHOUT CODE rows link to DISTINCT Main Sheet rows (no VLOOKUP collision!)
  const alphaSrc = Number(/!C(\d+)$/.exec(wsZero['C2'].f)[1]);
  const betaSrc = Number(/!C(\d+)$/.exec(wsZero['C3'].f)[1]);
  assert.notEqual(alphaSrc, betaSrc, 'Each WITHOUT CODE row must reference its own distinct Main Sheet row');
  assert.equal(wsMain['C' + alphaSrc].v, 'UNCODED ALPHA');
  assert.equal(wsMain['C' + betaSrc].v, 'UNCODED BETA');
  assert.equal(wsZero['I2'].v, 1800);
  assert.equal(wsZero['I3'].v, 4200);
  assert.equal(wsZero['I6'].f, 'SUM(I2:I5)');
  assert.equal(wsZero['I6'].v, 1800 + 4200 + 1200 + 0);
  assert.equal(wsZero['A2'].f, 'IF(C2="","",ROW()-1)');
  assert.ok(!JSON.stringify(zeroRows.slice(1, 5)).includes('AGE PROB'));
  assert.ok(!JSON.stringify(zeroRows).includes('#REF!'));
});

test('Age Problem Sheet and No Code & Zero Net handle empty matches and Banner / COMPACT_25 modes', () => {
  const cleanOnroll = [
    {
      empId: '00135', name: 'ALL GOOD', father: 'SOHAN LAL',
      pfNo: '100330064649', esiNo: 'NA', gender: 'MALE',
      category: 'STAFF NAME', basic: 20000, gross: 27000,
      monthDays: 30, absent: 0, paidDays: 30, earnBasic: 20000, grossEarned: 27000,
      totalGross: 27000, manualAmount: 27000, diffAmount: 0,
      pfEmployee: 2400, esiEmployee: 0, advance: 0, totalDeduction: 2400, netPayable: 24600,
      remarks: 'onroll'
    }
  ];

  // Empty matches -> clean info row, no broken SUM range
  const wbEmpty = studio.buildComplianceWorkbook(XLSX, cleanOnroll, { month: '2026-11', monthDays: 30 });
  const wsAgeE = wbEmpty.Sheets['Age Problem Sheet'];
  const wsZeroE = wbEmpty.Sheets['No Code & Zero Net'];
  assert.equal(wsAgeE['C2'].v, 'No age problem employees');
  assert.equal(wsZeroE['C2'].v, 'No uncoded or zero-net employees');
  assert.ok(!Object.values(wsAgeE).some(c => c && c.f && c.f.includes('SUM(')));
  assert.ok(!wsZeroE['L3'] || !wsZeroE['L3'].f || !wsZeroE['L3'].f.includes('SUM('), 'Empty data table must not emit broken SUM range');
  assert.equal(wsZeroE['L10'].v, 'EXACT MATCH (Gap = 0)');

  // Banner + COMPACT_25 mode with an age problem row -> dynamic header shifts & col mapping
  const withAge = cleanOnroll.concat([{
    empId: '20009', name: 'COMPACT AGE', father: 'F',
    pfNo: 'NA', esiNo: 'NA', gender: 'MALE',
    category: 'DYING', basic: 15000, gross: 15000,
    monthDays: 30, absent: 30, paidDays: 0, earnBasic: 0, grossEarned: 0,
    totalGross: 0, manualAmount: 3000, diffAmount: 3000,
    pfEmployee: 0, esiEmployee: 0, advance: 0, totalDeduction: 0, netPayable: 0,
    remarks: 'age problem'
  }]);
  const wbComp = studio.buildComplianceWorkbook(XLSX, withAge, { month: '2026-11', monthDays: 30 }, {
    exportOptions: { includeBanner: true, includeFormulas: true, template: 'COMPACT_25' }
  });
  const wsMainC = wbComp.Sheets['Main Sheet'];
  const wsAgeC = wbComp.Sheets['Age Problem Sheet'];
  const srcRow = Number(/!B(\d+)$/.exec(wsAgeC['B2'].f)[1]);
  assert.equal(srcRow, 5, 'Banner mode puts header on row 3, onroll row 4, red age problem row 5');
  assert.equal(wsMainC['C5'].v, 'COMPACT AGE');
  assert.equal(wsAgeC['E2'].v, '', 'COMPACT_25 has no D.O.B column, stays blank without broken formula');
  assert.equal(wsAgeC['E2'].f, undefined);
  assert.equal(wsAgeC['N2'].f, `'Main Sheet'!X5`, 'COMPACT_25 Net Payable lives in column X');
});

