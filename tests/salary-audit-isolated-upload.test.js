const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const repoRoot = path.join(__dirname, '..');
const indexHtml = fs.readFileSync(path.join(repoRoot, 'index.html'), 'utf8');
const xlsxCode = fs.readFileSync(path.join(repoRoot, 'xlsx.full.min.js'), 'utf8');

function createAuditEnv(initialGlobalFiles = []) {
  const makeClassList = (initial = []) => {
    const set = new Set(initial);
    return {
      add: (c) => set.add(c),
      remove: (c) => set.delete(c),
      toggle: (c, force) => {
        if (force === undefined) {
          if (set.has(c)) { set.delete(c); return false; }
          set.add(c); return true;
        }
        if (force) set.add(c); else set.delete(c);
        return Boolean(force);
      },
      contains: (c) => set.has(c)
    };
  };
  const makeEl = (id, tag = 'div', value = '') => ({
    id,
    tagName: tag.toUpperCase(),
    value,
    innerHTML: '',
    textContent: '',
    disabled: false,
    options: [],
    style: {},
    classList: makeClassList(),
    listeners: {},
    addEventListener(ev, fn) { this.listeners[ev] = fn; },
    scrollIntoView() {}
  });

  const els = {
    auditDropZone: makeEl('auditDropZone'),
    auditFileInput: makeEl('auditFileInput', 'input'),
    auditSavedPickSel: makeEl('auditSavedPickSel', 'select'),
    auditFilesBar: makeEl('auditFilesBar'),
    auditFileHint: makeEl('auditFileHint'),
    monthSel: makeEl('monthSel', 'select', '2'),
    daysBadge: makeEl('daysBadge'),
    auditResults: makeEl('auditResults'),
    auditDl: makeEl('auditDl', 'button'),
    auditDlInfo: makeEl('auditDlInfo'),
    auditBadge: makeEl('auditBadge')
  };
  els.auditDl.disabled = true;

  let savedToDbCount = 0;
  let centralSyncCount = 0;
  let googleSyncCount = 0;
  let alertCount = 0;
  const toasts = [];
  const writtenFiles = [];

  const startFn = indexHtml.indexOf('function auditEscHtml(v)');
  const endMarker = '// ═══════════════════════════════════════════════════════════════\n// DATE OF LEAVING';
  const endFn = indexHtml.indexOf(endMarker, startFn);
  assert.ok(startFn > 0 && endFn > startFn, 'Salary Audit JS engine block must exist in index.html');
  const auditJs = indexHtml.slice(startFn, endFn);

  const ctx = {
    console,
    Math,
    Date,
    Array,
    Object,
    String,
    Number,
    Boolean,
    RegExp,
    Error,
    Uint8Array,
    TextDecoder,
    setTimeout: (fn) => { fn(); return 1; },
    clearTimeout: () => {},
    document: {
      getElementById: (id) => els[id] || null
    },
    window: null,
    FILES: initialGlobalFiles.slice(),
    AUDIT_FILES: [],
    AUDIT_WB: null,
    MONTH_DAYS: {'1':31,'2':28,'2L':29,'3':31,'4':30,'5':31,'6':30,'7':31,'8':31,'9':30,'10':31,'11':30,'12':31},
    saApp: (wb, ws, name) => ctx.XLSX.utils.book_append_sheet(wb, ws, String(name).slice(0, 31)),
    updDays: () => {
      const v = els.monthSel.value;
      els.daysBadge.textContent = 'Correct Divisor: /' + ctx.MONTH_DAYS[v];
    },
    getAllLoadedSalaryFiles: () => ctx.FILES,
    saveFileToDB: () => { savedToDbCount++; },
    ATPLCentralFileSync: { uploadBulk: async () => { centralSyncCount++; } },
    ATPLGoogleSync: { uploadFile: async () => { googleSyncCount++; } },
    showToast: (msg) => { toasts.push(msg); },
    alert: () => { alertCount++; }
  };
  ctx.window = ctx;
  vm.createContext(ctx);
  vm.runInContext(xlsxCode, ctx);
  const origWriteFile = ctx.XLSX.writeFile;
  ctx.XLSX.writeFile = (wb, fname) => { writtenFiles.push({ wb, fname }); };
  ctx.origWriteFile = origWriteFile;
  vm.runInContext(auditJs, ctx);

  // Sync window.AUDIT_FILES reference helper
  return {
    ctx,
    els,
    toasts,
    writtenFiles,
    getSideEffectCounts: () => ({ savedToDbCount, centralSyncCount, googleSyncCount, alertCount })
  };
}

function makeWorkbookBuffer(XLSX, sheetsSpec) {
  const wb = XLSX.utils.book_new();
  for (const [sheetName, cellsMap] of Object.entries(sheetsSpec)) {
    const ws = {};
    let maxR = 0, maxC = 0;
    for (const [addr, cellDef] of Object.entries(cellsMap)) {
      const pos = XLSX.utils.decode_cell(addr);
      if (pos.r > maxR) maxR = pos.r;
      if (pos.c > maxC) maxC = pos.c;
      ws[addr] = cellDef;
    }
    ws['!ref'] = XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: maxR, c: maxC } });
    XLSX.utils.book_append_sheet(wb, ws, sheetName);
  }
  const raw = XLSX.write(wb, { type: 'array', bookType: 'xlsx' });
  const u8 = raw instanceof Uint8Array ? raw : new Uint8Array(raw);
  const ab = u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength);
  return { wb, ab };
}

test('Salary Audit UI markup has dedicated isolated upload controls inside #page-audit', () => {
  const auditSectionStart = indexHtml.indexOf('<div class="page" id="page-audit">');
  const auditSectionEnd = indexHtml.indexOf('<div class="page" id="page-dol">', auditSectionStart);
  assert.ok(auditSectionStart > 0 && auditSectionEnd > auditSectionStart);
  const auditHtml = indexHtml.slice(auditSectionStart, auditSectionEnd);

  assert.ok(auditHtml.includes('id="auditUploadBox"'));
  assert.ok(auditHtml.includes('id="auditDropZone"'));
  assert.ok(auditHtml.includes('id="auditFileInput"'));
  assert.ok(auditHtml.includes('id="auditFilesBar"'));
  assert.ok(auditHtml.includes('id="auditSavedPickSel"'));
  assert.ok(auditHtml.includes('All Files me upload nahi hogi'));
  assert.ok(!auditHtml.includes('handleFiles('), 'Salary Audit input must not use global handleFiles()');
});

test('Direct upload in Salary Audit isolates files from global All Files and ignores global FILES during scan', async () => {
  // Polluted global FILES (simulating 38 old mixed sheets)
  const dummyEnv = createAuditEnv();
  const globalPolluted1 = makeWorkbookBuffer(dummyEnv.ctx.XLSX, {
    'CARD 1': {
      A1: { t: 's', v: 'Code' }, B1: { t: 's', v: 'Employee Name' }, C1: { t: 's', v: 'Salary' },
      A2: { t: 's', v: '1001' }, B2: { t: 's', v: 'Old Mixed Employee 1' }, C2: { t: 'n', v: 1000, f: 'B2/30*20' },
      A3: { t: 's', v: '1002' }, B3: { t: 's', v: 'Old Mixed Employee 2' }, C3: { t: 'n', v: 1000, f: 'B3/28*20' }
    }
  });
  const globalPolluted2 = makeWorkbookBuffer(dummyEnv.ctx.XLSX, {
    'STAFF WAGES': {
      A1: { t: 's', v: 'Code' }, B1: { t: 's', v: 'Employee Name' }, C1: { t: 's', v: 'Salary' },
      A2: { t: 's', v: '2001' }, B2: { t: 's', v: 'Old Mixed Employee 3' }, C2: { t: 'n', v: 1000, f: 'B2/29*20' }
    }
  });

  const env = createAuditEnv([
    { name: '01-ARORA_OLD_2025.xlsx', wb: globalPolluted1.wb },
    { name: 'Aug_2025_Mixed.xlsx', wb: globalPolluted2.wb }
  ]);

  // Clicking Scan Karo BEFORE uploading into Salary Audit must NOT scan the 2 global FILES
  env.ctx.runAudit();
  assert.equal(env.els.auditBadge.textContent, '0');
  assert.equal(env.els.auditBadge.classList.contains('show'), false);
  assert.ok(env.els.auditResults.innerHTML.includes('Pehle Salary Audit me Sheet upload karo'));
  assert.equal(env.getSideEffectCounts().alertCount, 0);

  // Now upload a specific December sheet directly into Salary Audit
  // Notice: Col A = Sr, Col B = Emp Code, Col C = Employee Name!
  const targetDec = makeWorkbookBuffer(env.ctx.XLSX, {
    'ATTENDANCE': {
      A1: { t: 's', v: 'Sr No' }, B1: { t: 's', v: 'Emp Code' }, C1: { t: 's', v: 'Employee Name' },
      A2: { t: 'n', v: 1 }, B2: { t: 's', v: '101' }, C2: { t: 's', v: 'Prahlad' }
    },
    'CARD 1': {
      A1: { t: 's', v: 'Sr' }, B1: { t: 's', v: 'Code' }, C1: { t: 's', v: 'Employee Name' }, D1: { t: 's', v: 'Pay' }, E1: { t: 's', v: 'Remark' },
      A2: { t: 'n', v: 1 }, B2: { t: 's', v: 'E01' }, C2: { t: 's', v: 'Prahlad' }, D2: { t: 'n', v: 15000, f: 'IF(B2>0,ROUND((B2/30*25)+(B2/30),0),0)' },
      A3: { t: 'n', v: 2 }, B3: { t: 's', v: 'E02' }, C3: { t: 's', v: 'Noori beguma' }, D3: { t: 'n', v: 18000, f: 'B3/31*28' },
      A4: { t: 'n', v: 3 }, B4: { t: 's', v: 'E03' }, C4: { t: 's', v: 'Mantosh kumar' }, D4: { t: 'n', v: 0, f: 'TEXT(A4,"dd/30/yyyy")' }
    }
  });

  await env.ctx.auditHandleFiles([{
    name: 'December_2025_Salary.xlsx',
    arrayBuffer: async () => targetDec.ab
  }]);

  // Global FILES and storage/sync must remain completely untouched
  assert.equal(env.ctx.FILES.length, 2, 'Global FILES length must NOT increase');
  assert.equal(env.ctx.FILES.some((f) => f.name === 'December_2025_Salary.xlsx'), false);
  assert.equal(env.getSideEffectCounts().savedToDbCount, 0);
  assert.equal(env.getSideEffectCounts().centralSyncCount, 0);
  assert.equal(env.getSideEffectCounts().googleSyncCount, 0);

  // Month auto-detected from filename -> December (12, /31)
  assert.equal(env.els.monthSel.value, '12');
  assert.equal(env.els.daysBadge.textContent, 'Correct Divisor: /31');

  // Run audit -> only December_2025_Salary.xlsx is scanned!
  env.ctx.runAudit();

  // D2 has /30 (wrong for Dec /31) counted once, D3 has /31 (correct), D4 only has "dd/30/yyyy" inside quotes (ignored!)
  assert.equal(env.els.auditBadge.textContent, 1);
  assert.equal(env.els.auditBadge.classList.contains('show'), true);
  assert.equal(env.els.auditDl.disabled, false);
  assert.equal(env.els.auditDlInfo.textContent, '1 errors');

  // Employee name resolved from Col C ("Prahlad"), NOT Col B ("E01")
  assert.ok(env.els.auditResults.innerHTML.includes('Prahlad'));
  assert.ok(!env.els.auditResults.innerHTML.includes('Old Mixed Employee'));
  // Escaped < / > in formula and fixed both /30 occurrences to /31
  assert.ok(env.els.auditResults.innerHTML.includes('ROUND((B2/31*25)+(B2/31),0)'));

  // Cards: Errors Found = 1, Correct = 1, Scanned = 2
  assert.ok(env.els.auditResults.innerHTML.includes('<div class="card-val">1</div><div class="card-lbl">Correct</div>'));
  assert.ok(env.els.auditResults.innerHTML.includes('<div class="card-val">2</div><div class="card-lbl">Scanned</div>'));

  // Highlighted Excel download works
  assert.ok(env.ctx.AUDIT_WB && env.ctx.AUDIT_WB.SheetNames.includes('ERROR LIST'));
  const errRows = env.ctx.XLSX.utils.sheet_to_json(env.ctx.AUDIT_WB.Sheets['ERROR LIST'], { header: 1 });
  const dataRow = errRows.find((r) => r[0] === 1);
  assert.ok(dataRow);
  assert.equal(dataRow[1], 'December_2025_Salary.xlsx');
  assert.equal(dataRow[3], 'Prahlad');
  assert.equal(dataRow[4], 'D2');

  // Clearing audit files leaves global FILES intact & resets UI
  env.ctx.auditClearFiles();
  assert.equal(env.ctx.ATPLSalaryAudit.getFiles().length, 0);
  assert.equal(env.ctx.FILES.length, 2);
  assert.equal(env.els.auditBadge.textContent, '0');
  assert.equal(env.els.auditDl.disabled, true);
});

test('Month auto-detection handles leap year February, standard February, and optional single saved-file picker', async () => {
  const env = createAuditEnv();
  assert.equal(env.ctx.auditDetectMonthFromName('Salary_Feb_2024.xlsx'), '2L');
  assert.equal(env.ctx.auditDetectMonthFromName('Salary_Feb_2025.xlsx'), '2');
  assert.equal(env.ctx.auditDetectMonthFromName('Aug 2025 Sal.xlsx'), '8');
  assert.equal(env.ctx.auditDetectMonthFromName('01-ARORA TEX.xlsx'), '');

  const febWb = makeWorkbookBuffer(env.ctx.XLSX, {
    'CARD 1': {
      A1: { t: 's', v: 'Code' }, B1: { t: 's', v: 'Name' }, C1: { t: 's', v: 'Net' },
      A2: { t: 's', v: '101' }, B2: { t: 's', v: 'Deepak' }, C2: { t: 'n', v: 5000, f: 'A2/28*26' }
    }
  });
  const decWb = makeWorkbookBuffer(env.ctx.XLSX, {
    'CARD 1': {
      A1: { t: 's', v: 'Code' }, B1: { t: 's', v: 'Name' }, C1: { t: 's', v: 'Net' },
      A2: { t: 's', v: '999' }, B2: { t: 's', v: 'Other File Emp' }, C2: { t: 'n', v: 5000, f: 'A2/30*26' }
    }
  });

  env.ctx.FILES = [
    { name: 'Feb_2025_Sal.xlsx', wb: febWb.wb },
    { name: 'Other_Wrong_Month.xlsx', wb: decWb.wb }
  ];
  env.ctx.auditRefreshSavedPicker();
  env.els.auditSavedPickSel.value = 'Feb_2025_Sal.xlsx';
  env.ctx.auditUseSavedFile();

  assert.equal(env.ctx.ATPLSalaryAudit.getFiles().length, 1);
  assert.equal(env.els.monthSel.value, '2');
  env.ctx.runAudit();
  assert.equal(env.els.auditBadge.textContent, 0);
  assert.ok(env.els.auditResults.innerHTML.includes('Sab Sahi Hai!'));
  assert.ok(!env.els.auditResults.innerHTML.includes('Other File Emp'));
});
