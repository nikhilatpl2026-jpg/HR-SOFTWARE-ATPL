const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');
const moduleSrc = fs.readFileSync(path.join(ROOT, 'atpl-employee-360-v1.js'), 'utf8');
const htmlSrc = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const guardSrc = fs.readFileSync(path.join(ROOT, 'erp-permission-guard-v1.js'), 'utf8');
const swSrc = fs.readFileSync(path.join(ROOT, 'sw.js'), 'utf8');

function createStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(String(k), String(v)); },
    removeItem: (k) => { map.delete(k); },
    clear: () => map.clear()
  };
}

function createEnv(seed = {}) {
  const localStorage = createStorage();
  const sessionStorage = createStorage();
  const els = {
    emp360Container: { id: 'emp360Container', innerHTML: '' },
    emp360DrawerRoot: { id: 'emp360DrawerRoot', innerHTML: '' },
    emp360DirSearchInput: { id: 'emp360DirSearchInput', value: '', focus() {} }
  };
  const bodyClasses = new Set();
  const docListeners = {};
  const appendedToHead = [];
  const appendedToBody = [];

  const mockDocument = {
    readyState: 'complete',
    head: {
      appendChild: (node) => {
        appendedToHead.push(node);
        if (node && node.id) els[node.id] = node;
      }
    },
    body: {
      appendChild: (node) => {
        appendedToBody.push(node);
        if (node && node.id) els[node.id] = node;
      },
      classList: {
        add: (c) => bodyClasses.add(c),
        remove: (c) => bodyClasses.delete(c),
        contains: (c) => bodyClasses.has(c)
      }
    },
    createElement: (tag) => ({ tagName: tag, id: '', textContent: '', innerHTML: '', style: {} }),
    getElementById: (id) => els[id] || null,
    querySelector: () => null,
    activeElement: null,
    addEventListener: (ev, fn) => {
      if (!docListeners[ev]) docListeners[ev] = [];
      docListeners[ev].push(fn);
    }
  };

  if (seed.storage) {
    Object.entries(seed.storage).forEach(([k, v]) => {
      localStorage.setItem(k, typeof v === 'string' ? v : JSON.stringify(v));
    });
  }

  let copiedText = '';
  let toastMessage = '';
  let lastGoPage = '';
  let printed = false;

  const win = {
    localStorage,
    sessionStorage,
    document: mockDocument,
    navigator: {
      clipboard: {
        writeText: (txt) => { copiedText = txt; }
      }
    },
    print: () => { printed = true; },
    showToast: (msg) => { toastMessage = msg; },
    goPage: (p) => { lastGoPage = p; if (p === 'emp360' && win.ATPL360Profile) win.ATPL360Profile.renderPage(); },
    setTimeout,
    clearTimeout,
    EM: {
      data: seed.emData || [
        {
          emp_id: '25006',
          name: 'BHAGIRATH NAYAK',
          father: 'RAMESHWAR NAYAK',
          dept: 'WEAVING',
          desig: 'OPERATOR',
          cat1: 'SKILLED',
          doj: '2023-04-10',
          dob: '1994-06-15',
          gender: 'MALE',
          phone_no: '9876543210',
          aadhaar_no: '123456789012',
          pf_no: '101234567890',
          esi_no: '2200123456',
          bank_name: 'SBI',
          account_no: '30987654321',
          ifsc: 'SBIN0001234',
          gross: 22500,
          basic: 15000,
          present_address: 'Sector 25, Panipat'
        },
        {
          emp_id: '25559',
          name: 'RANJEET',
          father: 'SURESH',
          dept: 'FINISHING',
          doj: '2024-01-12',
          dol: '2026-11-30',
          left_reason: 'RESIGNED',
          pf_no: 'NA',
          esi_no: '',
          bank_name: '',
          account_no: ''
        }
      ]
    },
    ATPLAdvanceManager: seed.ATPLAdvanceManager,
    ATPLSalaryPayout: seed.ATPLSalaryPayout,
    ATPLLettersManager: seed.ATPLLettersManager,
    hrDocGetDocs: seed.hrDocGetDocs,
    ATPLServiceHistoryV1: seed.ATPLServiceHistoryV1
  };
  win.window = win;
  win.globalThis = win;

  vm.createContext(win);
  vm.runInContext(moduleSrc, win);

  return {
    win,
    els,
    bodyClasses,
    docListeners,
    getStateMeta: () => ({ copiedText, toastMessage, lastGoPage, printed })
  };
}

test('HTML, permission guard, Employee Master buttons, and sw.js wiring for 360° Employee Profile', () => {
  assert.ok(htmlSrc.includes('id="vn-emp360"'), 'sidebar vn-emp360 missing');
  assert.ok(htmlSrc.includes('id="page-emp360"'), 'page-emp360 container missing');
  assert.ok(htmlSrc.includes('id="emp360Container"'), 'emp360Container missing');
  assert.ok(htmlSrc.includes("'emp360':'cat-emp'"), 'catMap missing emp360');
  assert.ok(htmlSrc.includes("if(name==='emp360')"), 'goPage missing emp360 hook');
  assert.ok(htmlSrc.includes('atpl-employee-360-v1.js'), 'script tag missing in index.html');
  assert.ok(htmlSrc.includes('ATPL360Profile.openDrawer('), 'Employee Master 360° drawer button missing');
  assert.ok(guardSrc.includes('emp360:1'), 'permission guard MASTER_READ missing emp360:1');
  assert.ok(!swSrc.includes("atpl-cache-v20261216-v29'"), 'sw.js cache version should be bumped');
});

test('Aggregates cross-module live ERP data cleanly for an employee', async () => {
  const { win } = createEnv({
    storage: {
      ATPL_AdvanceRecordsV2: [
        { id: 'adv_1', empCode: '25006', empName: 'BHAGIRATH NAYAK', advanceDate: '2026-12-05', amount: 15000, recoveredAmount: 10000, balanceAmount: 5000, status: 'Active', remarks: 'Cash Voucher' }
      ],
      ATPL_AdvanceDeductionsV2: [
        { id: 'ded_1', advanceId: 'adv_1', empCode: '25006', deductionDate: '2026-12-10', monthKey: '2026-12', deductedAmount: 10000, sourceType: 'Manual' }
      ],
      ATPL_PendingDiffVouchersV1: [
        { id: 'pd_1', empCode: '25006', entryDate: '2026-12-12', diffAmount: 2000, paidAmount: 0, pendingBalance: 2000, category: 'Sheet diff' }
      ]
    },
    ATPLAdvanceManager: {
      getEmployeeOutstandingBalance: (code) => (code === '25006' ? 5000 : 0)
    },
    ATPLSalaryPayout: {
      getState: () => ({
        points: { pt_1: { id: 'pt_1', empCode: '25006', monthKey: '2026-12', direction: 'ADD', amount: 500, reason: 'Overtime diff' } },
        returns: { ret_1: { id: 'ret_1', empCode: '25006', monthKey: '2026-12', amount: 1200, status: 'PENDING', reason: 'Bank Return' } },
        diffBatches: { b1: { id: 'b1', monthKey: '2026-12', entries: [{ empCode: '25006', amount: 750 }] } }
      })
    },
    ATPLLettersManager: {
      getEmployeeHistory: () => [
        { id: 'ltr_1', empCode: '25006', letterType: 'LEAVE', startDate: '2026-11-01', endDate: '2026-11-03', days: 3, status: 'APPROVED' }
      ]
    },
    hrDocGetDocs: () => [
      { id: 'doc_1', empCode: '25006', docType: 'Aadhaar Copy', title: 'Bhagirath KYC', uploadedAt: '2026-01-10T10:00:00Z' }
    ],
    ATPLServiceHistoryV1: {
      scanAsync: async (code) => ({
        empCode: code,
        months: [
          {
            period: '2026-11',
            status: 'FOUND',
            records: [
              {
                fileName: 'Salary_Nov_2026.xlsx',
                sheetName: 'Sheet1',
                values: { days: 26, gross: 22500, net: 19800, pf: 1800, esic: 169 }
              }
            ]
          }
        ],
        summary: { monthsPresent: 1, totalGross: 22500, totalNet: 19800, totalPF: 1800, totalESIC: 169 }
      })
    }
  });

  const data = win.ATPL360Profile.buildEmployee360Data('25006');
  assert.equal(data.empName, 'BHAGIRATH NAYAK');
  assert.equal(data.readyCount, 3);
  assert.equal(data.leftFlag, false);
  assert.equal(data.advance.totalGiven, 15000);
  assert.equal(data.advance.totalRecovered, 10000);
  assert.equal(data.advance.totalOutstanding, 5000);
  assert.equal(data.advance.totalPendingDiffBal, 2000);
  assert.equal(data.payout.netPoints, 500);
  assert.equal(data.payout.pendingReturnAmount, 1200);
  assert.equal(data.payout.diffBatches.length, 1);
  assert.equal(data.letters.length, 1);
  assert.equal(data.hrDocs.length, 1);

  win.ATPL360Profile.openPage('25006');
  await new Promise((r) => setTimeout(r, 25));

  const updated = win.ATPL360Profile.buildEmployee360Data('25006');
  assert.equal(updated.salaryMonths.length, 1);
  assert.equal(updated.salaryMonths[0].values.net, 19800);
  assert.ok(updated.timeline.length >= 6);
});

test('Directory filters, drawer open/close, Escape handling, Aadhaar toggle, copySummary, and printProfile work', () => {
  const { win, els, bodyClasses, docListeners, getStateMeta } = createEnv({
    storage: {
      ATPL_AdvanceRecordsV2: [
        { id: 'adv_1', empCode: '25006', empName: 'BHAGIRATH NAYAK', advanceDate: '2026-12-05', amount: 5000, balanceAmount: 5000, status: 'Active' }
      ]
    }
  });

  win.ATPL360Profile.renderPage();
  assert.ok(els.emp360Container.innerHTML.includes('BHAGIRATH NAYAK'));
  assert.ok(els.emp360Container.innerHTML.includes('RANJEET'));

  win.ATPL360Profile.setDirFilter('LEFT');
  assert.ok(!els.emp360Container.innerHTML.includes('BHAGIRATH NAYAK'));
  assert.ok(els.emp360Container.innerHTML.includes('RANJEET'));

  win.ATPL360Profile.setDirFilter('MISSING_STATUTORY');
  assert.ok(els.emp360Container.innerHTML.includes('RANJEET'));

  win.ATPL360Profile.resetDirFilters();
  win.ATPL360Profile.setDirSearch('25006');
  assert.ok(els.emp360Container.innerHTML.includes('BHAGIRATH NAYAK'));
  assert.ok(!els.emp360Container.innerHTML.includes('RANJEET'));

  // Drawer open + Aadhaar toggle + Escape close
  win.ATPL360Profile.openDrawer('25006');
  assert.ok(els.emp360DrawerRoot.innerHTML.includes('BHAGIRATH NAYAK'));
  assert.ok(els.emp360DrawerRoot.innerHTML.includes('XXXX-XXXX-9012'));

  win.ATPL360Profile.toggleAadhaar();
  assert.ok(els.emp360DrawerRoot.innerHTML.includes('123456789012'));

  docListeners.keydown.forEach((fn) => fn({ key: 'Escape' }));
  assert.equal(win.ATPL360Profile.state.drawerOpen, false);
  assert.equal(els.emp360DrawerRoot.innerHTML, '');

  // Copy summary & print
  win.ATPL360Profile.copySummary('25006');
  const meta = getStateMeta();
  assert.ok(meta.copiedText.includes('BHAGIRATH NAYAK'));
  assert.ok(meta.copiedText.includes('25006'));
  assert.ok(meta.toastMessage.includes('BHAGIRATH NAYAK'));

  win.ATPL360Profile.printProfile();
  assert.equal(getStateMeta().printed, true);
  assert.ok(bodyClasses.has('e360-printing'));
});

test('Tracks exact Sheet & Card placement and Card movement (Card No. 01 -> Card No. 03) across stacked, tab, banner & loc sheets', () => {
  const { win, els, getStateMeta } = createEnv();

  win.FILES = [
    // Oct 2026: Tab-level Card No. 01 + non-card Main Sheet
    {
      name: 'Mam_Oct_2026.xlsx',
      sheets: {
        'CARD NO 1': [
          ['Emp Code', 'Emp Name', '1', '2', '3', '4', '5', 'Paid Days', 'Total'],
          ['25006', 'BHAGIRATH NAYAK', 1, 1, 1, 1, 1, 25, 18500],
          ['', 'CARD TOTAL', '', '', '', '', '', 25, 18500]
        ],
        'Main Sheet': [
          ['Emp Code', 'Emp Name', 'Paid Days', 'Gross', 'Net Payable'],
          ['25006', 'BHAGIRATH NAYAK', 25, 22000, 19800]
        ]
      }
    },
    // Nov 2026: Combined sheet with stacked CARD NO 01 (0-day old row) + CARD NO 03 (27-day active row)
    // plus a different employee with same name on different code (must NOT cross-match!)
    {
      name: 'Manisha_Mam_Nov_2026.xlsx',
      sheets: {
        'Manisha Mam': [
          ['CODE', 'CARD NO 01', 'LOCTATION', '1', '2', '3', '4', '5', 'TOTAL'],
          ['25006', 'BHAGIRATH NAYAK', '', 0, 0, 0, 0, 0, 0],
          ['99901', 'BHAGIRATH NAYAK', '', 1, 1, 1, 1, 1, 12000],
          ['', 'Sub Total', '', '', '', '', '', '', 12000],
          ['CODE', 'CARD NO 03', 'LOCTATION', '1', '2', '3', '4', '5', 'TOTAL'],
          ['025006', 'BHAGIRATH NAYAK', '', 1, 1, 1, 1, 1, 21000],
          ['', 'Grand Total', '', '', '', '', '', '', 21000]
        ]
      }
    },
    // Dec 2026: Standalone Card banner + explicit C-03 Location column
    {
      name: 'ERP_Attendance_Dec_2026.xlsx',
      sheets: {
        'Attendance': [
          ['EMP CODE', 'EMP NAME', 'LOCTATION', '1', '2', '3', '4', '5', 'PAID DAYS'],
          ['CARD NO 02', '', '', '', '', '', '', '', ''],
          ['25007', 'OTHER WORKER', 'C-02', 1, 1, 1, 1, 1, 26],
          ['25006', 'BHAGIRATH NAYAK', 'C-03', 1, 1, 1, 1, 1, 26]
        ]
      }
    }
  ];

  // Clear cache and build 360 profile
  const d = win.ATPL360Profile.buildEmployee360Data('25006');
  assert.ok(d.cardSummary, 'cardSummary must exist');
  assert.equal(d.cardSummary.hasChanged, true, 'Must detect Card change from 01 to 03');
  assert.deepEqual(Array.from(d.cardSummary.distinctCards), ['Card No. 01', 'Card No. 03']);
  assert.equal(d.cardSummary.latestCard.cardLabel, 'Card No. 03');
  assert.equal(d.cardSummary.latestCard.period, '2026-12');
  assert.equal(d.cardSummary.latestCard.sheetName, 'Attendance');
  assert.equal(d.cardSummary.latestCard.rowNo, 4);

  // Check Nov 2026 picked active Card No. 03 over 0-day Card No. 01 and ignored 99901 same-name collision
  const novRows = d.cardSummary.locations.filter((x) => x.period === '2026-11');
  assert.equal(novRows.length, 2, 'Should find exact 2 rows for 25006 in Nov 2026 (0-day C-01 + active C-03), NOT 99901');
  const novActive = novRows.find((x) => x.isActiveRow);
  assert.equal(novActive.cardLabel, 'Card No. 03');
  assert.equal(novActive.rowNo, 6);

  // Transitions must accurately show Card No. 01 (2026-10) -> Card No. 03 (2026-11 to 2026-12)
  assert.equal(d.cardSummary.transitions.length, 2);
  assert.equal(d.cardSummary.transitions[0].cardLabel, 'Card No. 01');
  assert.equal(d.cardSummary.transitions[0].fromPeriod, '2026-10');
  assert.equal(d.cardSummary.transitions[1].cardLabel, 'Card No. 03');
  assert.equal(d.cardSummary.transitions[1].fromPeriod, '2026-11');
  assert.equal(d.cardSummary.transitions[1].toPeriod, '2026-12');

  // UI renders Sheet & Card info on Overview and Salary tab + Timeline + Copy Summary
  win.ATPL360Profile.openPage('25006');
  assert.ok(els.emp360Container.innerHTML.includes('Card No. 03'), 'Overview must show latest Card No. 03');
  assert.ok(els.emp360Container.innerHTML.includes('Card Changed: Card No. 01 → Card No. 03'), 'Overview must show transition path');

  win.ATPL360Profile.setPageTab('salary');
  assert.ok(els.emp360Container.innerHTML.includes('Sheet &amp; Card Placement Ledger (5 matches)'), 'Salary tab must list all 5 sheet/card matches');
  assert.ok(els.emp360Container.innerHTML.includes('Manisha_Mam_Nov_2026.xlsx'), 'Must display Excel filename');
  assert.ok(els.emp360Container.innerHTML.includes('#6'), 'Must display exact row number #6');

  win.ATPL360Profile.setPageTab('timeline');
  assert.ok(els.emp360Container.innerHTML.includes('Card Shifted: Card No. 01 → Card No. 03'), 'Timeline must record Card shift');

  win.ATPL360Profile.copySummary('25006');
  assert.ok(getStateMeta().copiedText.includes('Card No. 01 -> Card No. 03'));
});

test('Accuracy hardening: prevents Card banner leakage, repeating CARD NO false code matches, fixed-vs-earned gross bias, and parses P/HD/Lot cells', () => {
  const { win } = createEnv({
    emData: [
      { emp_id: '3', name: 'RAMESH KUMAR', dept: 'STAFF' },
      { emp_id: '25006', name: 'BHAGIRATH NAYAK', dept: 'WEAVING' }
    ]
  });

  win.FILES = [
    // Sheet 1: Card No. 01 banner followed by non-card STAFF header + repeating CARD NO column (1..3) that must NOT match emp_id '3'
    {
      name: 'Salary_Nov_2026.xlsx',
      sheets: {
        'Combined': [
          ['CARD NO 01', '', '', '', '', '', '', ''],
          ['EMP CODE', 'EMP NAME', 'Working Days', 'Gross', 'Paid Days', 'Total Gross Earned Salary', 'Net Payable'],
          ['25006', 'BHAGIRATH NAYAK', 30, 30000, 25, 25000, 23200],
          ['EMP CODE', 'EMP NAME', 'Working Days', 'Paid Days', 'Gross'],
          ['3', 'RAMESH KUMAR', 30, 30, 18000]
        ],
        'CardSheetNoEmpCode': [
          ['CARD NO', 'EMP NAME', '1', '2', '3', '4', '5'],
          ['3', 'SURESH YADAV', 'P', 'HD', '1 (Lot 99)', 'A', 'P'],
          ['NA', 'BHAGIRATH NAYAK', 'P', 'P', 'HD', 'WO', '1 (Lot 4)']
        ]
      }
    }
  ];

  // 1. Emp Code '3' (RAMESH KUMAR) must ONLY match his STAFF row (NOT 'SURESH YADAV' in CardSheetNoEmpCode!)
  // and must NOT inherit CARD NO 01 banner from the upper table!
  const d3 = win.ATPL360Profile.buildEmployee360Data('3');
  assert.equal(d3.cardSummary.locations.length, 1, 'Emp Code 3 must NOT match SURESH YADAV row where CARD NO=3');
  assert.equal(d3.cardSummary.locations[0].cardTag, '', 'STAFF header after CARD NO 01 block must NOT inherit Card No. 01');
  assert.equal(d3.cardSummary.locations[0].sheetName, 'Combined');

  // 2. Emp Code '25006' must get earned Gross 25000 (not fixed 30000) and Paid Days 25 (not Working Days 30),
  // PLUS NA-code Name-matched row in CardSheetNoEmpCode with P(1) + P(1) + HD(0.5) + WO(0) + 1(Lot 4)(1) = 3.5 days & Card No. 03? Wait: NA row has no Card col, wait Card No in that row is NA
  const d25006 = win.ATPL360Profile.buildEmployee360Data('25006');
  assert.equal(d25006.cardSummary.locations.length, 2);
  const combRow = d25006.cardSummary.locations.find((x) => x.sheetName === 'Combined');
  assert.equal(combRow.days, 25);
  assert.equal(combRow.gross, 25000);
  assert.equal(combRow.cardLabel, 'Card No. 01');

  const pRow = d25006.cardSummary.locations.find((x) => x.sheetName === 'CardSheetNoEmpCode');
  assert.equal(pRow.matchedBy, 'By Name');
  assert.equal(pRow.days, 3.5, 'Must parse P=1, HD=0.5, WO=0, 1(Lot 4)=1 accurately');
});
