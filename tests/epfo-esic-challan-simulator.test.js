'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');
const simSrc = fs.readFileSync(path.join(ROOT, 'atpl-epfo-esic-simulator-v1.js'), 'utf8');
const htmlSrc = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const guardSrc = fs.readFileSync(path.join(ROOT, 'erp-permission-guard-v1.js'), 'utf8');

function loadSim() {
  const store = new Map();
  const ctx = {
    window: null,
    localStorage: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k)
    },
    console
  };
  ctx.window = ctx;
  ctx.globalThis = ctx;
  vm.createContext(ctx);
  vm.runInContext(simSrc, ctx);
  return { api: ctx.ATPLEpfoEsicSimulator, store };
}

test('HTML, permission guard, and strict offline guardrails', () => {
  assert.ok(htmlSrc.includes('id="vn-challansim"'), 'Sidebar item vn-challansim must exist');
  assert.ok(htmlSrc.includes("goPage('challansim')"), 'Sidebar item must route to challansim');
  assert.ok(htmlSrc.includes('id="page-challansim"'), 'Page container page-challansim must exist');
  assert.ok(htmlSrc.includes("'challansim':'cat-sal'"), 'catMap must map challansim to cat-sal');
  assert.ok(htmlSrc.includes('atpl-epfo-esic-simulator-v1.js'), 'index.html must load simulator script');
  assert.ok(guardSrc.includes('challansim:1'), 'permission guard MASTER_READ must include challansim:1');
  assert.ok(simSrc.includes('PRACTICE SIMULATOR, not a government portal'), 'Mandatory disclaimer must be present');
  assert.ok(!/\bfetch\s*\(|XMLHttpRequest|sendBeacon/.test(simSrc), 'Simulator must make zero network calls');
});

test('ESIC sample 10 employees pass and all 14 validation rules trigger accurately', () => {
  const { api } = loadSim();
  const master = api.getSampleMaster();
  const cleanRows = api.getSampleEsicRows(11, 2026, false);
  assert.equal(cleanRows.length, 10, 'Sample data must have 10 employees');

  const okRes = api.validateEsic({
    month: 11,
    year: 2026,
    contributionType: 'MC',
    rows: cleanRows,
    master,
    filedList: []
  });
  assert.equal(okRes.ok, true);
  assert.equal(okRes.passedCount, 10);
  assert.equal(okRes.failedCount, 0);

  const challan = api.buildEsicChallanSummary({ month: 11, year: 2026, contributionType: 'MC', rows: cleanRows });
  assert.ok(challan.challanNumber.startsWith('SIM-ESIC-202611-'));
  assert.ok(challan.totals.grandTotal > 0);

  // Filed month blocks re-filing
  const filedRes = api.validateEsic({
    month: 11,
    year: 2026,
    contributionType: 'MC',
    rows: cleanRows,
    master,
    filedList: [challan]
  });
  assert.equal(filedRes.ok, false);
  assert.ok(filedRes.globalErrors.some((e) => /already filed/i.test(e)));

  // Error practice set triggers all row-level rules
  const errRows = api.getSampleEsicRows(11, 2026, true);
  errRows[0].name = ''; // blank mandatory field
  const errRes = api.validateEsic({
    month: 11,
    year: 2026,
    contributionType: 'MC',
    rows: errRows,
    master,
    filedList: []
  });
  assert.equal(errRes.ok, false);
  const allMsg = errRes.results.flatMap((r) => r.reasons).join('\n');
  assert.match(allMsg, /Blank mandatory field/);
  assert.match(allMsg, /12 digits with no letters or spaces/);
  assert.match(allMsg, /Duplicate IP Number/);
  assert.match(allMsg, /does not match stored master/);
  assert.match(allMsg, /greater than the 30 days/);
  assert.match(allMsg, /negative or not a valid number/);
  assert.match(allMsg, /does not match Total Wages/);
  assert.match(allMsg, /Aadhaar .* not 12 digits/);
  assert.match(allMsg, /before Date of Joining/);
  assert.match(allMsg, /outside the selected wage month/);
  assert.match(allMsg, /days worked with zero wages/);
});

test('ESIC & EPF file upload validation detects wrong type, delimiter, missing/wrong header, and column count mismatch', () => {
  const { api } = loadSim();
  const master = api.getSampleMaster();

  // ESIC wrong file type
  assert.match(api.parseEsicFileContent('test.txt', 'a,b').fatalErrors[0], /Wrong file type/);
  // ESIC wrong delimiter
  assert.match(api.parseEsicFileContent('test.csv', 'IP Number#~#Name\n1#~#A').fatalErrors[0], /Wrong delimiter/);
  // ESIC header missing (first cell 12 digits)
  assert.match(api.parseEsicFileContent('test.csv', '310900100001,AARAV,1992-04-12,410900100001,2022-01-10,,30,18000,135,585').fatalErrors[0], /Header row missing/);
  // ESIC header wrong order
  const swappedHeader = [...api.ESIC_HEADERS];
  [swappedHeader[0], swappedHeader[1]] = [swappedHeader[1], swappedHeader[0]];
  assert.match(api.parseEsicFileContent('test.csv', swappedHeader.join(',') + '\nA,B,C,D,E,F,1,2,3,4').fatalErrors[0], /wrong order/);
  // ESIC missing column in row
  const badRowCsv = api.ESIC_HEADERS.join(',') + '\n310900100001,AARAV SHARMA,1992-04-12';
  const parsedBadRow = api.parseEsicFileContent('test.csv', badRowCsv);
  assert.ok(parsedBadRow.rawRowErrors[1][0].includes('missing'));

  // EPF ECR wrong file type
  assert.match(api.parseEpfEcrText('ecr.csv', 'a').fatalErrors[0], /Wrong file type/);
  // EPF ECR wrong delimiter
  assert.match(api.parseEpfEcrText('ecr.txt', 'UAN,Member Name').fatalErrors[0], /Wrong delimiter/);
  // EPF ECR clean parse + validate 10 sample employees
  const sampleEpf = api.getSampleEpfRows(11, 2026, false);
  const ecrTxt = [api.EPF_HEADERS.join('#~#')]
    .concat(sampleEpf.map((r) => [r.uan, r.memberName, r.grossWages, r.epfWages, r.epsWages, r.edliWages, r.epfContrib, r.epsContrib, r.edliContrib, r.adminCharges, r.ncpDays, r.refundOfAdvances].join('#~#')))
    .join('\n');
  const parsedEcr = api.parseEpfEcrText('nov_2026_ecr.txt', ecrTxt);
  assert.equal(parsedEcr.ok, true);
  assert.equal(parsedEcr.rows.length, 10);

  const epfVal = api.validateEpf({ month: 11, year: 2026, rows: parsedEcr.rows, master, filedList: [] });
  assert.equal(epfVal.ok, true);
  assert.equal(epfVal.passedCount, 10);

  // EPF EPS ceiling & error set
  const epfErr = api.validateEpf({ month: 11, year: 2026, rows: api.getSampleEpfRows(11, 2026, true), master, filedList: [] });
  assert.equal(epfErr.ok, false);
  const epfMsgs = epfErr.results.flatMap((r) => r.reasons).join('\n');
  assert.match(epfMsgs, /statutory ceiling of ₹15000/);
  assert.match(epfMsgs, /12 digits with no letters or spaces/);
  assert.match(epfMsgs, /Duplicate UAN/);
  assert.match(epfMsgs, /Blank mandatory field/);
});
