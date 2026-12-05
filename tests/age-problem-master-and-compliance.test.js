'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');
const XLSX = require(path.join(ROOT, 'xlsx.full.min.js'));
const studio = require(path.join(ROOT, 'mam-compliance-excel-studio.js'));

function createMockRealtimeSandbox(opts) {
  const store = new Map();
  const initialEmps = (opts && opts.employees) || [];
  const broadcasts = [];
  const fetches = [];
  const ctx = {
    console,
    Date,
    Math,
    JSON,
    Array,
    Object,
    String,
    Number,
    Boolean,
    Set,
    Map,
    Promise,
    setTimeout,
    clearTimeout,
    setInterval: () => 0,
    clearInterval: () => {},
    TextEncoder,
    TextDecoder,
    btoa: str => Buffer.from(str, 'binary').toString('base64'),
    atob: b64 => Buffer.from(b64, 'base64').toString('binary'),
    location: { origin: 'https://example.test', hostname: 'example.test', protocol: 'https:', pathname: '/' },
    EM: { data: initialEmps.map(x => Object.assign({}, x)), filtered: [], currentPage: 1, rowsPerPage: 50, selectedRows: new Set() },
    EMP_MASTER_DATA: initialEmps.map(x => Object.assign({}, x)),
    emFilter: () => { ctx.EM.filtered = ctx.EM.data.slice(); },
    emUpdateStats: () => {},
    emRenderTable: () => {},
    emGoPage: () => {},
    emBuildDeptFilter: () => {},
    addEventListener: () => {},
    document: { addEventListener: () => {}, getElementById: () => null, hidden: false },
    localStorage: {
      getItem: k => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => { store.set(k, String(v)); },
      removeItem: k => { store.delete(k); }
    },
    BroadcastChannel: class {
      constructor(name) { this.name = name; }
      postMessage(msg) { broadcasts.push({ channel: this.name, msg }); }
      close() {}
    },
    fetch: (url, init) => {
      fetches.push({ url, init });
      return Promise.resolve({ ok: true, json: async () => ({ ok: true, records: [], registry: {} }) });
    },
    XLSX
  };
  ctx.window = ctx;
  ctx.globalThis = ctx;
  const code = fs.readFileSync(path.join(ROOT, 'atpl-employee-master-realtime-engine.js'), 'utf8');
  vm.runInNewContext(code, ctx, { filename: 'atpl-employee-master-realtime-engine.js' });
  return { ctx, store, broadcasts, fetches };
}

test('Age Problem: Mam -> Compliance puts 100% into Diff and cuts 0 PF/ESIC (even if employee has PF & ESI numbers)', () => {
  const emps = [
    {
      emp_id: '101',
      name: 'RAMESH AGE ISSUE WITH PF ESI',
      father: 'SURESH',
      pf_no: '101234567890',
      esi_no: '1234567890',
      basic: 15000,
      hra: 3000,
      gross: 18000,
      dept: 'WEAVING',
      desig: 'WEAVER',
      cat1: 'CARD 01',
      age_status: 'AGE_PROBLEM'
    },
    {
      emp_id: '102',
      name: 'MAHESH AGE ISSUE NO PF ESI',
      father: 'DINESH',
      pf_no: 'NA',
      esi_no: 'NA',
      basic: 12000,
      hra: 2000,
      gross: 14000,
      dept: 'WEAVING',
      desig: 'HELPER',
      cat1: 'CARD 01',
      age_status: 'AGE_PROBLEM'
    },
    {
      emp_id: '103',
      name: 'SUNIL REGULAR WORKER',
      father: 'MOHAN',
      pf_no: '109876543210',
      esi_no: '9876543210',
      basic: 12000,
      hra: 2000,
      gross: 14000,
      dept: 'WEAVING',
      desig: 'WEAVER',
      cat1: 'CARD 01'
    }
  ];

  const mamRows = [
    { code: '101', name: 'RAMESH AGE ISSUE WITH PF ESI', manualAmount: 16500, category: 'CARD 01' },
    { code: '102', name: 'MAHESH AGE ISSUE NO PF ESI', manualAmount: 11200, category: 'CARD 01' },
    { code: '103', name: 'SUNIL REGULAR WORKER', manualAmount: 14000, category: 'CARD 01' }
  ];

  const rows = studio.generateComplianceRows(mamRows, emps, {
    settings: { month: '2026-10', monthDays: 31 }
  });

  assert.equal(rows.length, 3);

  const r101 = rows.find(r => r.empId === '101');
  assert.equal(r101.ageProblem, true);
  assert.equal(r101.ageStatus, 'AGE_PROBLEM');
  assert.equal(r101.pfNo, '101234567890');
  assert.equal(r101.esiNo, '1234567890');
  assert.equal(r101.pfMode, 'NONE');
  assert.equal(r101.esiMode, 'NONE');
  assert.equal(r101.pfEmployee, 0);
  assert.equal(r101.pfEmployer, 0);
  assert.equal(r101.esiEmployee, 0);
  assert.equal(r101.esiEmployer, 0);
  assert.equal(r101.paidDays, 0);
  assert.equal(r101.workingDays, 0);
  assert.equal(r101.totalGross, 0);
  assert.equal(r101.manualAmount, 16500);
  assert.equal(r101.diffAmount, 16500);
  assert.equal(r101.netPayable, 0);
  assert.equal(r101.remarks, 'age problem');
  assert.ok(r101.flags.some(f => /Age Problem/i.test(f)));

  const r102 = rows.find(r => r.empId === '102');
  assert.equal(r102.ageProblem, true);
  assert.equal(r102.pfEmployee, 0);
  assert.equal(r102.esiEmployee, 0);
  assert.equal(r102.totalGross, 0);
  assert.equal(r102.diffAmount, 11200);
  assert.equal(r102.netPayable, 0);
  assert.equal(r102.remarks, 'age problem');

  const r103 = rows.find(r => r.empId === '103');
  assert.equal(r103.ageProblem, false);
  assert.equal(r103.ageStatus, 'REGULAR');
  assert.ok(r103.paidDays > 0, 'Regular employee must get normal paidDays');
  assert.ok(r103.totalGross > 0, 'Regular employee must get normal totalGross');
  assert.ok(r103.pfEmployee > 0, 'Regular employee with PF No must have PF deducted');
  assert.ok(r103.esiEmployee > 0, 'Regular employee with ESI No must have ESI deducted');
  assert.equal(r103.remarks, 'onroll');

  // Verify Excel workbook output puts PF=0, ESIC=0, TotalGross=0, Diff=ManualAmount for Age Problem rows
  const wb = studio.buildComplianceWorkbook(XLSX, rows, { month: '2026-10', monthDays: 31 });
  const mainSheetName = wb.SheetNames.find(n => /main/i.test(n)) || wb.SheetNames[0];
  assert.ok(mainSheetName, 'Expected Main Sheet in generated workbook');
  const mat = XLSX.utils.sheet_to_json(wb.Sheets[mainSheetName], { header: 1, raw: true });
  const r101Excel = mat.find(r => String(r[1] || '').trim() === '101');
  assert.ok(r101Excel, 'Employee 101 must appear in Excel export');
  // Header indices: Total Gross (27), Manual Amount (28), Diff Amount (29), PF@12% (30), ESIC@0.75% (31)
  assert.equal(Number(r101Excel[27] || 0), 0);
  assert.equal(Number(r101Excel[28] || 0), 16500);
  assert.equal(Number(r101Excel[29] || 0), 16500);
  assert.equal(Number(r101Excel[30] || 0), 0);
  assert.equal(Number(r101Excel[31] || 0), 0);
  assert.equal(String(r101Excel[37] || '').trim(), 'age problem');
});

test('Sticky Age Problem Registry survives Master clear + fresh Master re-upload without Age Problem column', async () => {
  const initialEmps = [
    { emp_id: '201', name: 'RAMLAL', pf_no: '101112223334', esi_no: '1122334455', basic: 14000, gross: 16000, status: 'ACTIVE' },
    { emp_id: '202', name: 'SHYAMLAL', pf_no: '101112223335', esi_no: '1122334456', basic: 14000, gross: 16000, status: 'ACTIVE' }
  ];
  const { ctx, store, broadcasts } = createMockRealtimeSandbox({ employees: initialEmps });
  const Engine = ctx.ATPLEmployeeMasterRealtimeEngine;

  // 1. Default state should be REGULAR
  assert.equal(Engine.isAgeProblem('201'), false);
  assert.equal(Engine.isAgeProblem('202'), false);

  // 2. Mark 201 as AGE_PROBLEM via realtime engine
  Engine.updateEmployeeAgeStatus('201', 'AGE_PROBLEM', ctx.EM.data[0]);
  assert.equal(Engine.isAgeProblem('201'), true);
  assert.equal(Engine.isAgeProblem('202'), false);
  assert.ok(broadcasts.some(b => b.msg && b.msg.action === 'age_status_update' && b.msg.emp_id === '201' && b.msg.age_status === 'AGE_PROBLEM'));

  // 3. Clear ALL Master Data (simulating user deleting entire Master Data)
  await Engine.clearAllEmployees();
  assert.equal(ctx.EM.data.length, 0);
  assert.equal(store.get('AroraTextilesEmployeeMasterV3'), '[]');
  // Registry must still remember 201!
  const regAfterClear = JSON.parse(store.get('ATPL_AGE_PROBLEM_REGISTRY_V1') || '{}');
  assert.equal(regAfterClear['201'].age_status, 'AGE_PROBLEM');
  assert.equal(Engine.isAgeProblem('201'), true);

  // 4. Upload a brand-new Master Data Excel (without any age_status column!)
  const freshMasterUpload = [
    { emp_id: '201', name: 'RAMLAL FRESH', pf_no: '101112223334', esi_no: '1122334455', basic: 14500, gross: 17000, status: 'ACTIVE' },
    { emp_id: '202', name: 'SHYAMLAL FRESH', pf_no: '101112223335', esi_no: '1122334456', basic: 14500, gross: 17000, status: 'ACTIVE' }
  ];
  await Engine.saveEmployees(freshMasterUpload, { mode: 'replace' });

  const reloaded201 = ctx.EM.data.find(e => e.emp_id === '201');
  const reloaded202 = ctx.EM.data.find(e => e.emp_id === '202');
  assert.equal(reloaded201.age_status, 'AGE_PROBLEM');
  assert.equal(reloaded202.age_status, 'REGULAR');

  // 5. Run Mam -> Compliance with fresh Master + remembered registry
  const compRows = studio.generateComplianceRows(
    [
      { code: '201', name: 'RAMLAL FRESH', manualAmount: 15500, category: 'CARD 02' },
      { code: '202', name: 'SHYAMLAL FRESH', manualAmount: 15500, category: 'CARD 02' }
    ],
    // Even if passed raw fresh rows missing age_status, registry restores it automatically!
    freshMasterUpload.map(r => Object.assign({}, r)),
    {
      settings: { month: '2026-10', monthDays: 31 },
      ageProblemRegistry: regAfterClear
    }
  );
  const c201 = compRows.find(r => r.empId === '201');
  const c202 = compRows.find(r => r.empId === '202');
  assert.equal(c201.ageProblem, true);
  assert.equal(c201.pfEmployee, 0);
  assert.equal(c201.esiEmployee, 0);
  assert.equal(c201.totalGross, 0);
  assert.equal(c201.diffAmount, 15500);
  assert.equal(c201.remarks, 'age problem');

  assert.equal(c202.ageProblem, false);
  assert.ok(c202.pfEmployee > 0);
  assert.ok(c202.esiEmployee > 0);
  assert.ok(c202.totalGross > 0);
  assert.equal(c202.remarks, 'onroll');

  // 6. Explicitly switching 201 back to REGULAR restores normal On-Roll PF/ESIC
  Engine.updateEmployeeAgeStatus('201', 'REGULAR', reloaded201);
  assert.equal(Engine.isAgeProblem('201'), false);
  const compAfterSwitchBack = studio.generateComplianceRows(
    [{ code: '201', name: 'RAMLAL FRESH', manualAmount: 15500, category: 'CARD 02' }],
    ctx.EM.data,
    { settings: { month: '2026-10', monthDays: 31 }, ageProblemRegistry: Engine.getAgeProblemRegistry() }
  );
  const c201Reg = compAfterSwitchBack[0];
  assert.equal(c201Reg.ageProblem, false);
  assert.ok(c201Reg.pfEmployee > 0);
  assert.ok(c201Reg.esiEmployee > 0);
  assert.equal(c201Reg.remarks, 'onroll');
});

test('UI & Server integration: Master Data column, server endpoints, and sync hooks are wired', () => {
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  assert.ok(html.includes('AGE PROBLEM / REGULAR'), 'Master table header must have AGE PROBLEM / REGULAR column');
  assert.ok(html.includes('em-age-status-select'), 'Master table must render Age Problem / Regular select per employee');
  assert.ok(html.includes('window.emUpdateAgeStatus = function'), 'Master Data must define window.emUpdateAgeStatus');
  assert.ok(html.includes('ATPL_AGE_PROBLEM_REGISTRY_V1'), 'Master Data must reference persistent age registry key');

  const serverSrc = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
  assert.ok(serverSrc.includes("app.get('/api/sync/age-problem-registry'"), 'Server must expose GET /api/sync/age-problem-registry');
  assert.ok(serverSrc.includes("app.post('/api/sync/age-problem-registry'"), 'Server must expose POST /api/sync/age-problem-registry');
  assert.ok(serverSrc.includes('age_problem_registry_updated'), 'Server must broadcast age_problem_registry_updated SSE event');
  assert.ok(serverSrc.includes('applyAgeRegistryToEmployeeRecord'), 'Server must re-apply age registry on employee master upload');
});
