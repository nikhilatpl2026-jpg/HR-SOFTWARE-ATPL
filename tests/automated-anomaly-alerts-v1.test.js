const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const XLSX = require('../xlsx.full.min.js');
const engine = require('../automated-anomaly-alerts-v1.js');

test('scanAnomalies detects critical, high, and warning payroll anomalies accurately', () => {
  const master = [
    { emp_id: '1001', name: 'RAM KUMAR', account_no: '123456789012', ifsc: 'SBIN0001234', pf_no: '100111222333', esi_no: '2701234567', dob: '01-01-1965' },
    { emp_id: '1002', name: 'SHYAM LAL', account_no: '123456789012', ifsc: 'SBIN0001234', pf_no: '100999888777', esi_no: 'NA', dob: '10-05-1990' },
    { emp_id: '1003', name: 'LEFT WORKER', account_no: '998877665544', ifsc: 'SBIN0001234', dol: '2026-10-01', dob: '01-01-1992' },
    { emp_id: '1004', name: 'NO BANK WORKER', account_no: '', ifsc: '', pf_no: '100555666777', esi_no: '2707778889', dob: '01-01-1995' }
  ];

  const prevRows = [
    { empId: '1002', name: 'SHYAM LAL', netPayable: 15000 }
  ];

  const rows = [
    // Duplicate Emp ID (1001 appears twice) + age 58+ (born 1965) + valid PF/ESIC
    { empId: '1001', name: 'RAM KUMAR', father: 'SOHAN', category: 'CARD NO 01', gross: 20000, totalGross: 20000, manualAmount: 20000, paidDays: 30, pfEmployee: 2400, esiEmployee: 150, netPayable: 17450, remarks: 'onroll' },
    { empId: '1001', name: 'RAM KUMAR', father: 'SOHAN', category: 'CARD NO 01', gross: 20000, totalGross: 20000, manualAmount: 20000, paidDays: 30, pfEmployee: 2400, esiEmployee: 150, netPayable: 17450, remarks: 'onroll' },
    // Same bank A/C as 1001 + MoM jump (15000 -> 32000) + high OT (55 hrs) + high advance (0) + negative? No, huge net
    { empId: '1002', name: 'SHYAM LAL', father: 'MOHAN', category: 'DYING', gross: 20000, totalGross: 32000, manualAmount: 32000, paidDays: 30, overtimeHours: 55, otAmount: 6000, pfEmployee: 2400, esiEmployee: 0, netPayable: 32000, remarks: 'onroll' },
    // Left (DOL) still paid!
    { empId: '1003', name: 'LEFT WORKER', father: 'F', category: 'WASHING', gross: 15000, totalGross: 12000, manualAmount: 12000, paidDays: 20, netPayable: 12000, remarks: 'onroll' },
    // Missing bank A/C & IFSC + Statutory Gap (PF=0 & ESIC=0 on active row) + large diff
    { empId: '1004', name: 'NO BANK WORKER', father: 'F2', category: 'FELTING', gross: 18000, totalGross: 15000, manualAmount: 22000, diffAmount: 7000, paidDays: 25, pfEmployee: 0, esiEmployee: 0, netPayable: 15000, remarks: 'onroll' },
    // Negative net payable + high advance cut
    { empId: '1005', name: 'NEG WORKER', father: 'F3', category: 'PACKING', gross: 15000, totalGross: 10000, manualAmount: 10000, paidDays: 20, advance: 12000, totalDeduction: 12000, netPayable: -2000, remarks: 'onroll' },
    // Uncoded employee with payable amount
    { empId: 'WITHOUT CODE', name: 'TEMP GUY', isUncoded: true, category: 'CARD NO.3', gross: 12000, totalGross: 0, manualAmount: 4500, paidDays: 0, netPayable: 0, remarks: 'off roll' }
  ];

  const report = engine.scanAnomalies({
    rows,
    prevRows,
    masterList: master,
    month: '2026-11',
    refDate: new Date('2026-12-25T00:00:00Z')
  });

  const rulesHit = new Set(report.alerts.map(a => a.rule));
  assert.ok(rulesHit.has('DUPLICATE_PAYMENT'), 'Must flag duplicate Emp ID');
  assert.ok(rulesHit.has('DUPLICATE_BANK_ACCOUNT'), 'Must flag shared bank A/C');
  assert.ok(rulesHit.has('DOL_ACTIVE_CONFLICT'), 'Must flag DOL employee still paid');
  assert.ok(rulesHit.has('NEGATIVE_OR_EXCESS_NET'), 'Must flag negative net payable');
  assert.ok(rulesHit.has('MISSING_BANK_OR_IFSC'), 'Must flag missing bank/IFSC');
  assert.ok(rulesHit.has('SALARY_JUMP_MOM'), 'Must flag MoM salary jump');
  assert.ok(rulesHit.has('HIGH_OVERTIME'), 'Must flag high OT hours');
  assert.ok(rulesHit.has('LARGE_DIFF_AMOUNT'), 'Must flag large Diff amount');
  assert.ok(rulesHit.has('STATUTORY_GAP'), 'Must flag PF/ESIC = 0 gap');
  assert.ok(rulesHit.has('AGE_PROBLEM_OR_58'), 'Must flag 58+ age EPS alert');
  assert.ok(rulesHit.has('UNCODED_PAYABLE'), 'Must flag WITHOUT CODE payable amount');
  assert.ok(rulesHit.has('HIGH_ADVANCE_CUT'), 'Must flag advance >= 70% of gross');
  assert.ok(report.summary.critical >= 4);

  // Verify dismissal reduces open count cleanly
  const firstFp = report.alerts[0].fp;
  const rep2 = engine.scanAnomalies({
    rows,
    prevRows,
    masterList: master,
    month: '2026-11',
    dismissed: { [firstFp]: '2026-12-25T00:00:00Z' },
    refDate: new Date('2026-12-25T00:00:00Z')
  });
  assert.equal(rep2.summary.resolved, 1);
  assert.equal(rep2.summary.open, report.summary.open - 1);

  // Verify Excel export builds 3 clean sheets
  const wb = engine.buildExportWorkbook(XLSX, report);
  assert.deepEqual(wb.SheetNames, ['Anomaly Alerts', 'Summary', 'Thresholds']);
  const outRows = XLSX.utils.sheet_to_json(wb.Sheets['Anomaly Alerts'], { header: 1 });
  assert.equal(outRows.length, report.alerts.length + 1);
});

test('parseUploadedSheetBuffer & scanAnomalies handle real Nov-26 CSV fixture cleanly', () => {
  const csvPath = path.join(__dirname, '..', 'public', 'assets', 'aistudio', 'nov_saalary_lokesh21_5b585959.csv');
  if (!fs.existsSync(csvPath)) return;
  const buf = fs.readFileSync(csvPath);
  const parsed = engine.parseUploadedSheetBuffer(XLSX, buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength), 'nov_saalary_lokesh21.csv');
  assert.ok(parsed.rows.length > 400, `Expected >400 rows, got ${parsed.rows.length}`);
  const rep = engine.scanAnomalies({ rows: parsed.rows, month: parsed.month, refDate: new Date('2026-12-25T00:00:00Z') });
  assert.ok(rep.alerts.length > 0, 'Real Nov-26 payroll should surface real alerts (e.g. missing bank, large diffs, age 58+, off-roll)');
  assert.ok(rep.summary.total === rep.alerts.length);
});

test('index.html & erp-permission-guard-v1.js wire Automated Anomaly Alerts cleanly', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  const guard = fs.readFileSync(path.join(__dirname, '..', 'erp-permission-guard-v1.js'), 'utf8');
  assert.ok(html.includes('automated-anomaly-alerts-v1.js'));
  assert.ok(guard.includes('anomalyalerts:1'));
});
