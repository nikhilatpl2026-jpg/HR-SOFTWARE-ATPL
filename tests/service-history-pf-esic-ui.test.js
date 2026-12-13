const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

test('Service History Module - PF No, ESIC No, Monthly Deductions & UI Upgrade', async (t) => {
  const rootDir = path.resolve(__dirname, '..');
  const shCode = fs.readFileSync(path.join(rootDir, 'service-history-v1.js'), 'utf8');

  function makeDomCtx(masterList, filesList) {
    const ids = {};
    const headChildren = [];
    const navChildren = [];
    const containerChildren = [];

    function makeNode(tag, id) {
      return {
        tagName: tag,
        id: id || '',
        className: '',
        innerHTML: '',
        textContent: '',
        value: '',
        style: {},
        children: [],
        appendChild(el) {
          this.children.push(el);
          if (el.id) ids[el.id] = el;
          if (el.innerHTML && el.innerHTML.includes('atpl-sh-results')) {
            for (const nestedId of ['atpl-sh-code', 'atpl-sh-search', 'atpl-sh-notice', 'atpl-sh-results', 'atpl-sh-suggest', 'atpl-sh-back']) {
              ids[nestedId] = makeNode('div', nestedId);
            }
          }
          return el;
        },
        querySelector() { return null; },
        querySelectorAll() { return []; },
        getAttribute() { return null; }
      };
    }

    const pageSync = makeNode('div', 'page-sync');
    const parentBox = {
      appendChild(el) {
        containerChildren.push(el);
        if (el.id) ids[el.id] = el;
        if (el.innerHTML && el.innerHTML.includes('atpl-sh-results')) {
          for (const nestedId of ['atpl-sh-code', 'atpl-sh-search', 'atpl-sh-notice', 'atpl-sh-results', 'atpl-sh-suggest', 'atpl-sh-back']) {
            ids[nestedId] = makeNode('div', nestedId);
          }
        }
      }
    };
    pageSync.parentNode = parentBox;
    ids['page-sync'] = pageSync;

    const vnEmp = makeNode('div', 'vn-empmaster');
    vnEmp.parentNode = {
      appendChild(el) {
        navChildren.push(el);
        if (el.id) ids[el.id] = el;
      }
    };
    ids['vn-empmaster'] = vnEmp;

    const mockWindow = {
      localStorage: { getItem: () => null, setItem: () => {} },
      sessionStorage: { getItem: () => null },
      document: {
        readyState: 'complete',
        head: { appendChild: (el) => { headChildren.push(el); if (el.id) ids[el.id] = el; } },
        body: { appendChild: () => {} },
        createElement: (tag) => makeNode(tag, ''),
        getElementById: (id) => ids[id] || null,
        querySelector: () => null,
        addEventListener: () => {}
      },
      EM: { data: masterList || [] },
      FILES: filesList || [],
      goPage: () => {},
      showToast: () => {}
    };
    mockWindow.window = mockWindow;
    return { mockWindow, ids, headChildren, navChildren };
  }

  await t.test('1. Extracts PF No & ESIC No from Employee Master and PF@12% / ESIC@0.75% across 2025 + 2026 sheets', () => {
    const master = [
      {
        emp_id: '25924',
        name: 'Ram Kumar Sharma',
        father: 'Mohan Lal',
        dept: 'Spinning',
        desig: 'Senior Operator',
        doj: '2023-04-01',
        pf_no: '101456789012',
        esi_no: '3112345678',
        gross: 24000,
        basic: 15000
      }
    ];
    const files = [
      {
        name: 'Salary_Jun_2025.xlsx',
        sheets: {
          'Fourmala Sheet': [
            ['Emp Code', 'Employee Name', 'Gross', 'Basic', 'PF@12%', 'ESIC @0.75%', 'Manual Amount', 'Net Payable'],
            ['25924', 'Ram Kumar Sharma', '22000', '14000', '1680', '165', '20155', '20155']
          ]
        }
      },
      {
        name: 'Final Salary March 2026.xlsx',
        sheets: {
          'Formula Sheet': [
            ['Emp Code', 'Employee Name', 'Gross Salary', 'Basic Salary', 'Employee PF', 'Employee ESIC', 'Manual Amount', 'Net Payable'],
            ['25924', 'Ram Kumar Sharma', '24000', '15000', '1800', '180', '22020', '22020']
          ]
        }
      }
    ];

    const { mockWindow, ids } = makeDomCtx(master, files);
    const ctx = vm.createContext(mockWindow);
    vm.runInContext(shCode, ctx);

    const res = mockWindow.ATPLServiceHistoryV1.scan('25924');
    assert.equal(res.profile.name, 'Ram Kumar Sharma');
    assert.equal(res.profile.pfNo, '101456789012');
    assert.equal(res.profile.esicNo, '3112345678');
    assert.equal(res.profile.pfNoSource, 'Employee Master');
    assert.equal(res.profile.esicNoSource, 'Employee Master');
    assert.equal(res.totals.monthsFound, 2);
    assert.equal(res.totals.pfTotal, 3480);
    assert.equal(res.totals.pfMonths, 2);
    assert.equal(res.totals.esicTotal, 345);
    assert.equal(res.totals.esicMonths, 2);
    assert.equal(res.totals.manualTotal, 42175);

    // Search via Employee Name triggers UI render with PF No, ESIC No & totals
    ids['atpl-sh-code'].value = 'Ram Kumar Sharma';
    ids['atpl-sh-search'].onclick();
    const html = ids['atpl-sh-results'].innerHTML;
    assert(html.includes('101456789012'), 'Rendered UI must display PF / UAN Number');
    assert(html.includes('3112345678'), 'Rendered UI must display ESIC / IP Number');
    assert(html.includes('3,480'), 'Rendered UI must display Total PF Deducted');
    assert(html.includes('345'), 'Rendered UI must display Total ESIC Deducted');
    assert(html.includes('June 2025'), 'Rendered UI must include 2025 historical salary month');
    assert(html.includes('March 2026'), 'Rendered UI must include 2026 salary month');
  });

  await t.test('2. Falls back to Salary Sheet PF No / ESIC No if Employee Master has blank statutory IDs', () => {
    const files = [
      {
        name: 'Salary_Feb_2026.xlsx',
        sheets: {
          'Main Sheet': [
            ['Emp Code', 'Employee Name', 'PF No', 'ESIC No', 'EPF 12%', 'ESI 0.75%', 'Manual Amount', 'Net Pay'],
            ['901', 'Suresh Singh', '101999888777', '3198765432', '1440', '135', '16425', '16425']
          ]
        }
      }
    ];
    const { mockWindow } = makeDomCtx([], files);
    const ctx = vm.createContext(mockWindow);
    vm.runInContext(shCode, ctx);

    const res = mockWindow.ATPLServiceHistoryV1.scan('901');
    assert.equal(res.profile.name, 'Suresh Singh');
    assert.equal(res.profile.pfNo, '101999888777');
    assert.equal(res.profile.esicNo, '3198765432');
    assert.equal(res.profile.pfNoSource, 'Salary Sheet');
    assert.equal(res.profile.esicNoSource, 'Salary Sheet');
    assert.equal(res.totals.pfTotal, 1440);
    assert.equal(res.totals.esicTotal, 135);
  });
  await t.test('3. Reads flexible filenames (2-digit year, spaces), ATPLCentralFileSync.fileMap, merged 2-row headers, multi-tab PF/ESIC consolidation & leading-zero IDs (Sampat Lal)', () => {
    const master = [
      {
        emp_id: '00135',
        name: 'SAMPAT LAL',
        father: 'SOHAN LAL',
        dept: 'PRODUCTION',
        desig: 'PRODUCTION',
        pf_no: '100330064649',
        esi_no: '2706516566',
        gross: 27660,
        basic: 19915
      }
    ];
    const files = [
      // Flexible filename with words between month and year + multi-tab where Fourmala Sheet has Gross/Manual and PF ESIC sheet has deductions
      {
        name: 'Final March Salary 2026.xlsx',
        sheets: {
          'Fourmala Sheet': [
            ['Emp Code', 'Employee Name', 'Gross', 'Manual Amount', 'Net Payable'],
            ['135', 'SAMPAT  LAL', '27660', '25652', '25652']
          ],
          'Compliance PF Sheet': [
            ['', '', 'Statutory Deductions', ''],
            ['S.No', 'Employee Name', 'PF @ 12%', 'ESIC @0.75%'],
            ['1', 'SAMPAT LAL', '-1800', '-208']
          ]
        }
      },
      // 2-digit year filename (Apr-25) with 2-row merged header & ATPL/135 code format
      {
        name: 'Salary_Apr-25.xlsx',
        sheets: {
          'Sheet1': [
            ['', '', '', 'Deductions', ''],
            ['Emp ID', 'Name of employee', 'Total Gross salary', 'PF', 'ESIC'],
            ['ATPL/00135', 'SAMPAT LAL', '27660', '1800', '208']
          ]
        }
      }
    ];

    const { mockWindow } = makeDomCtx(master, []);
    // Simulate Google Drive / UnifiedSyncEngine storing files only in ATPLCentralFileSync.fileMap
    mockWindow.ATPLCentralFileSync = {
      fileMap: new Map(files.map((f) => [f.name, f]))
    };
    const ctx = vm.createContext(mockWindow);
    vm.runInContext(shCode, ctx);

    const res = mockWindow.ATPLServiceHistoryV1.scan('Sampat  Lal');
    assert.equal(res.employeeCode, '00135');
    assert.equal(res.profile.pfNo, '100330064649');
    assert.equal(res.profile.esicNo, '2706516566');
    assert.equal(res.totals.monthsFound, 2);
    assert.equal(res.totals.pfTotal, 3600);
    assert.equal(res.totals.pfMonths, 2);
    assert.equal(res.totals.esicTotal, 416);
    assert.equal(res.totals.esicMonths, 2);
    assert.equal(res.totals.grossTotal, 55320);
  });

  await t.test('4. Caches decoded workbook sheets so repeat searches avoid XLSX.sheet_to_json, and invalidates when wb changes', () => {
    let sheetToJsonCalls = 0;
    const rowsA = [
      ['Emp Code', 'Employee Name', 'Gross Salary', 'PF @ 12%', 'ESIC @0.75%', 'Manual Amount', 'Net Payable'],
      ['101', 'Ramesh Kumar', '18000', '1440', '135', '16425', '16425'],
      ['102', 'Mahesh Verma', '20000', '1600', '150', '18250', '18250']
    ];
    const rowsB = [
      ['Emp Code', 'Employee Name', 'Gross Salary', 'PF @ 12%', 'ESIC @0.75%', 'Manual Amount', 'Net Payable'],
      ['101', 'Ramesh Kumar', '19000', '1500', '143', '17357', '17357']
    ];
    const wb1 = { SheetNames: ['Formula Sheet'], Sheets: { 'Formula Sheet': { tag: 'v1' } } };
    const wb2 = { SheetNames: ['Formula Sheet'], Sheets: { 'Formula Sheet': { tag: 'v2' } } };
    const files = [{ name: 'Salary_Jan_2026.xlsx', wb: wb1 }];

    const { mockWindow } = makeDomCtx([], files);
    mockWindow.XLSX = {
      utils: {
        sheet_to_json(ws) {
          sheetToJsonCalls++;
          return ws.tag === 'v2' ? rowsB : rowsA;
        }
      }
    };
    const ctx = vm.createContext(mockWindow);
    vm.runInContext(shCode, ctx);

    const r1 = mockWindow.ATPLServiceHistoryV1.scan('101');
    assert.equal(r1.totals.pfTotal, 1440);
    assert.equal(sheetToJsonCalls, 1, 'First scan decodes workbook once');

    // Search a DIFFERENT employee on the same workbook — must use cached index (0 extra sheet_to_json calls)
    const r2 = mockWindow.ATPLServiceHistoryV1.scan('102');
    assert.equal(r2.totals.pfTotal, 1600);
    assert.equal(r2.profile.name, 'Mahesh Verma');
    assert.equal(sheetToJsonCalls, 1, 'Second scan must reuse cached index without calling sheet_to_json');

    // Mutate wb reference (e.g. file re-uploaded) — cache must invalidate cleanly
    files[0].wb = wb2;
    const r3 = mockWindow.ATPLServiceHistoryV1.scan('101');
    assert.equal(r3.totals.pfTotal, 1500);
    assert.equal(sheetToJsonCalls, 2, 'Replacing wb must invalidate cache and re-read updated sheet');
  });

  await t.test('5. scanAsync & UI search yield cleanly across chunks, report progress, match sync output, and cancel stale searches', async () => {
    const files = [
      {
        name: 'Salary_Jan_2026.xlsx',
        sheets: {
          'Formula Sheet': [
            ['Emp Code', 'Employee Name', 'Gross', 'PF', 'ESIC', 'Manual Amount', 'Net Payable'],
            ['501', 'Vikas Sharma', '20000', '1800', '150', '18050', '18050'],
            ['502', 'Anita Devi', '15000', '1200', '113', '13687', '13687']
          ]
        }
      },
      {
        name: 'Salary_Feb_2026.xlsx',
        sheets: {
          'Formula Sheet': [
            ['Emp Code', 'Employee Name', 'Gross', 'PF', 'ESIC', 'Manual Amount', 'Net Payable'],
            ['501', 'Vikas Sharma', '20000', '1800', '150', '18050', '18050'],
            ['502', 'Anita Devi', '15000', '1200', '113', '13687', '13687']
          ]
        }
      }
    ];

    const { mockWindow, ids } = makeDomCtx([], files);
    mockWindow.setTimeout = setTimeout;
    mockWindow.clearTimeout = clearTimeout;
    const ctx = vm.createContext(mockWindow);
    vm.runInContext(shCode, ctx);

    const progressEvents = [];
    const asyncRes = await mockWindow.ATPLServiceHistoryV1.scanAsync('501', {
      deferStart: true,
      yieldPerUncachedFile: true,
      onProgress: (p) => progressEvents.push(p)
    });
    const syncRes = mockWindow.ATPLServiceHistoryV1.scan('501');
    assert.deepEqual(asyncRes.totals, syncRes.totals);
    assert.equal(asyncRes.totals.pfTotal, 3600);
    assert.equal(progressEvents.length, 1);

    // Test UI click with fresh uncached file: immediate scanning banner + stale search cancellation
    const freshFiles = [
      {
        name: 'Salary_Mar_2026.xlsx',
        sheets: {
          'Formula Sheet': [
            ['Emp Code', 'Employee Name', 'Gross', 'PF', 'ESIC', 'Manual Amount', 'Net Payable'],
            ['501', 'Vikas Sharma', '21000', '1800', '158', '19042', '19042'],
            ['502', 'Anita Devi', '16000', '1200', '120', '14680', '14680']
          ]
        }
      }
    ];
    mockWindow.FILES = freshFiles;
    ids['atpl-sh-code'].value = '501';
    ids['atpl-sh-search'].onclick();
    assert(ids['atpl-sh-results'].innerHTML.includes('Scanning Salary Workbooks'), 'UI must immediately show non-blocking scanning state');

    // Immediately supersede with search for 502 — final UI must show Anita Devi, never overwritten by stale 501 scan
    ids['atpl-sh-code'].value = '502';
    ids['atpl-sh-search'].onclick();
    await new Promise((r) => setTimeout(r, 40));
    assert(ids['atpl-sh-results'].innerHTML.includes('Anita Devi'), 'Latest search must win after async completion');
    assert(!ids['atpl-sh-results'].innerHTML.includes('Vikas Sharma'), 'Cancelled search must not overwrite results');
  });

  await t.test('6. Regression: handles duplicate copy suffixes, ignores Chart/8.33%/DOJ fake dates, filters utility/attendance sheets, reads PFAmt/Earned Salary aliases & multi-section sub-headers', () => {
    const master = [
      { emp_id: '00387', name: 'SURENDRA KUMAR', father: 'UDMI RAM', doj: '2010-04-01', pf_no: '100372880934', gross: 34100 }
    ];
    const files = [
      // Duplicate suffix (2) on Dec 2025 -> must map to 2025-12, NOT 2025-02
      {
        name: 'final salary sheet dec 2025 (2).xls',
        sheets: {
          'Fourmala Sheet': [
            ['Emp ID', 'Name of employee', 'Total Gross salary', 'Manual Amount', 'PF@12%', 'ESIC @0.75%', 'Net Payable'],
            ['00387', 'SURENDRA KUMAR', '34100', '34100', '1800', '0', '32300']
          ]
        }
      },
      // 2024 split tabs with PFAmt / ESIAmt + Manisha Mam column
      {
        name: 'final salary sheet nov 2024 atpl.xlsx',
        sheets: {
          'Manisha Mam': [
            ['Code', 'Name', 'Manisha Mam'],
            ['387', 'Surendra Kumar', '34100']
          ],
          'Sheet1': [
            ['EmpCode', 'EmpName', 'Total Earned Salary', 'PFAmt', 'ESIAmt', 'Net Payable Amount'],
            ['00387', 'SURENDRA KUMAR', '34100', '1800', '0', '32300']
          ]
        }
      },
      // Chart1 numeric numbers (9, 21) must NOT create 2021-09; Main Sheet title "June-26" resolves 2026-06
      {
        name: 'june salary lokesh ji.xlsx',
        sheets: {
          'Chart1': [['Summary'], [25247, 9, 21, 500]],
          'Main Sheet': [
            ['Salary Sheet Month of June-26'],
            ['S.No.', 'Employee ID', 'Name of employee', 'D-O-J', 'Total Gross salary', 'Manual Amount', 'PF@12%', 'Net Payable'],
            [1, '00387', 'SURENDRA KUMAR', '01/04/2002', 34100, 34100, 1800, 32300]
          ]
        }
      },
      // Header containing "Earned Bonus 8.33%" must NOT become 2033-08; month-only "sep" infers 2026 from savedAt
      {
        name: 'revised sent atpl-sep.xlsx',
        savedAt: '2026-10-26T10:00:00.000Z',
        sheets: {
          'Main Sheet': [
            ['S.No.', 'Employee ID', 'Name of employee', 'Earned Bonus 8.33%', 'Total Gross salary', 'Manual Amount', 'PF@12%', 'Net Payable'],
            [1, '00387', 'SURENDRA KUMAR', 1543, 34090, 34100, 2223, 31867]
          ]
        }
      },
      // Embedded section sub-header with shifted columns (april-25 worker -> staff section)
      {
        name: 'salary sheet april-25 (1).xlsx',
        sheets: {
          'Sheet1': [
            ['Code', 'Card No. 1', 'Days', 'Salry', 'Total', 'Adv', 'Total amot'],
            ['25492', 'Gulab Chand', 44, 16500, 24200, '', 24200],
            ['Code', 'Staff Name', 'Post', 'Rate', 'Days', 'Total', 'PF', 'Adv.', 'Total Amount'],
            ['387', 'Surendra kumar', 'Blend Master', 34100, 30, 34100, 'PF', '', 34100]
          ]
        }
      },
      // Embedded section sub-header inheriting parent "Total" column when blank (aug-26 new)
      {
        name: 'salary sheet aug-26 new (1).xlsx',
        sheets: {
          'Sheet1': [
            ['Code', 'Card No. 1', 'Total'],
            ['25114', 'Sukumar Barman', 22298],
            ['Code', 'Staff Name', ''],
            ['00387', 'Surendra kumar', 34100]
          ]
        }
      },
      // Non-salary utility & attendance sheets must be excluded cleanly
      {
        name: 'atpl_machine_rate_audit.xlsx',
        savedAt: '2026-10-15T00:00:00.000Z',
        sheets: { 'REVIEW ROWS': [['A', 'B'], [1, 2]] }
      },
      {
        name: 'offline_reconcile_file.xlsx',
        sheets: { 'Sheet1': [['A', 'B'], [1, 2]] }
      },
      {
        name: 'attendence sheet oct-26.xlsx',
        sheets: {
          'office dep.': [
            ['Code', 'Staff Name', 'Rate', 'Days', 'Total', 'Total Amount'],
            ['387', 'Surendra kumar', 34100, '', 0, 0]
          ]
        }
      }
    ];

    const { mockWindow } = makeDomCtx(master, files);
    const ctx = vm.createContext(mockWindow);
    vm.runInContext(shCode, ctx);

    const res = mockWindow.ATPLServiceHistoryV1.scan('00387');
    const byPeriod = {};
    for (const m of res.months) {
      if (m.status !== 'SALARY FILE UNAVAILABLE') byPeriod[m.period] = m;
    }

    assert(!byPeriod['2021-09'], 'Must not misclassify Chart1 numbers as Sep 2021');
    assert(!byPeriod['2033-08'], 'Must not misclassify 8.33% as Aug 2033');
    assert(!byPeriod['2025-02'], 'Duplicate suffix (2) on Dec 2025 must not map to Feb 2025');
    assert(!byPeriod['UNDATED'], 'Utility reconcile file must be filtered');
    assert(!byPeriod['2026-10'], 'Attendance/audit files without salary must be filtered');

    assert.equal(byPeriod['2024-11'].records[0].values.pf, 1800);
    assert.equal(byPeriod['2024-11'].records[0].values.manual, 34100);
    assert.equal(byPeriod['2024-11'].records[0].values.gross, 34100);
    assert.equal(byPeriod['2025-04'].records[0].values.manual, 34100);
    assert.equal(byPeriod['2025-12'].records[0].values.pf, 1800);
    assert.equal(byPeriod['2026-06'].records[0].values.pf, 1800);
    assert.equal(byPeriod['2026-08'].status, 'RECORD FOUND');
    assert.equal(byPeriod['2026-08'].records[0].values.gross, 34100);
    assert.equal(byPeriod['2026-09'].records[0].values.pf, 2223);
    assert.equal(res.totals.monthsFound, 6);
    assert.equal(res.totals.pfMonths, 4);
    assert.equal(res.totals.pfTotal, 7623);
  });

  await t.test('7. #page-servicehistory sets overflow-y:auto so long 36-month ledgers scroll smoothly', () => {
    const shSrc = fs.readFileSync(path.join(rootDir, 'service-history-v1.js'), 'utf8');
    assert.ok(shSrc.includes('overflow-y:auto!important'), 'CSS rule must override .page overflow:hidden');
    assert.ok(shSrc.includes("p.style.overflowY = 'auto'"), 'Mounted section must allow vertical scroll');
  });

  await t.test('8. Regression: prefers earned Basic/HRA/Gross over fixed Salary Structure / Package columns across 2024-2026 layouts', () => {
    const files = [
      // April 2024 Sheet1: duplicate "Basic Salary" & "House Rent Allowance" before/after PDays + Gross Salary vs Total Gross Salary
      {
        name: 'Final Salary Sheet April 2024.xlsx',
        sheets: {
          'Sheet1': [
            ['Emp Code', 'Emp Name', 'PDays', 'Basic Salary', 'House Rent Allowance', 'Salary Package', 'Basic Salary', 'House Rent Allowance', 'Gross Salary', 'Bonus', 'OverTime', 'Total Gross Salary', 'PFAmt', 'ESIAmt', 'Total Deduction', 'Net Salary Payable', 'Manual Amount'],
            ['25009', 'Ashok Shah', 26, 15000, 1000, 16000, 11000, 0, 11000, 617, 846, 12463, 1320, 89, 1409, 11054, 13400]
          ]
        }
      },
      // June 2025 Master: Package - Basic and DA vs Gross Earnings (Basic + DA) + Manisha Mam - Draft ignored
      {
        name: 'Salary Sheet June-25 Master (2).xlsx',
        sheets: {
          'Manisha Mam - Draft': [
            ['Code', 'Card No. 1', 'Amount', 'Dept'],
            ['25002', 'Iqbal Shah', 7600, 'KW']
          ],
          'Salary Sheet Final': [
            ['Emp Code', 'Emp Name', 'Package - Basic and DA', 'HRA', 'Gross Package', 'TOTAL PAID DAYS', 'Gross Earnings (Basic + DA)', 'Earning HRA', 'Total Earned Salary', 'PF 12%', 'ESIC 0.75%', 'Total Ded', 'Net Payable Amount', 'Manisha Mam'],
            ['25002', 'Iqbal Shah', 10890, 0, 10890, 15, 6283, 0, 6283, 754, 47, 801, 5482, 7600]
          ]
        }
      },
      // March 2026 Fourmala Sheet: Basic Salary / GROSS SALARY (fixed) vs EARNING BASIC+DA / NET EARNING (earned)
      {
        name: 'March 2026 Salary Sheet Atpl Final.xls',
        sheets: {
          'Fourmala Sheet': [
            ['Emp Code', 'Emp Name', 'Basic Salary', 'House Rent Allowance', 'GROSS SALARY', 'TOTAL PAID DAYS', 'EARNING BASIC+DA', 'Earning HRA', 'NET EARNING', 'PF 12%', 'ESIC 0.75%', 'Total Deduction', 'NET PAYMENT', 'MANUAL AMOUNT'],
            ['25002', 'Iqbal Shah', 10890, 0, 10890, 26, 9680, 0, 10788.844, 1161.6, 80.916, 1242.516, 9546.328, 10839]
          ]
        }
      },
      // July 2026 Main Sheet: duplicate Basic/HRA before & after Paid Days + Gross Total Salary vs Total Gross salary + Differance Sheet demoted
      {
        name: 'Sent Compilance Sheet July-26 (12).xlsx',
        sheets: {
          'Differance Sheet': [
            ['Emp. ID', 'Name of employee', 'Total Gross salary', 'Manual Amount', 'Diff. Amount', 'Net Payable'],
            ['00135', 'SAMPAT LAL', 27427, 27660, 233, 233]
          ],
          'Main Sheet': [
            ['', '', 'Salary Structure', '', '', 'Attendance', '', 'Earn Salary Structure', '', '', '', '', '', 'Employee Contribution', '', 'Employer Contribution', ''],
            ['Employee ID', 'Name of employee', 'Basic', 'HRA', 'Gross \r\nTotal \r\nSalary', 'Month Of Days', 'Paid Days', 'Basic', 'HRA', 'Gross Earned Salary', 'Earned Bonus 8.33%', 'Earned OverTime Hours ', 'Total Gross salary', 'PF@12%', 'ESIC @0.75%', 'Total Deduction', 'Net Payable', 'Manual Amount', 'PF @13%', 'ESI @3.25%'],
            ['00135', 'SAMPAT LAL', 19915, 7745, 27660, 31, 29, 18630, 7245, 25875, 1552, 0, 27427, 1800, 140, 1940, 25487, 27660, 1950, 605],
            ['99999', 'ZERO EARNED', 13043, 1957, 15000, 31, 0, '', '', '', '', '', '', 0, 0, 0, 0, 0, 0, 0]
          ]
        }
      },
      // Oct 2026 Main Sheet: "Eran Salary Structure" typos (Eran Basic, Earn  HRA, Eran Gross Salary, Total Gross Earned Salary)
      {
        name: 'Salary Sheet October-26 (1).xlsx',
        sheets: {
          'Main Sheet': [
            ['Empolyee Master', '', 'Attendance', '', 'Salary Structure', '', '', 'Eran Salary Structure', '', '', '', '', '', 'Total Deduction', '', '', ''],
            ['Emp. ID', 'Name of employee', 'Month Of Days', 'Paid Days', 'Basic', 'HRA', 'Gross \r\nTotal \r\nSalary', 'Eran Basic', 'Earn  HRA', 'Eran Gross Salary', 'Earned Bonus 8.33%', 'Earned Over   Time Amount', 'Total Gross Earned Salary', 'PF       @12%', 'ESIC     @0.75%', 'Total Deduction', 'Net Payable'],
            ['00135', 'SAMPAT LAL', 31, 28, 20489, 7171, 27660, 19167, 6708, 25875, 1597, 0, 27472, 2300, 144, 2444, 25028]
          ]
        }
      },
      // Nov 2026 Main Sheet: Earn Basic + Total Gross salary + Catagory wise pivot sheet demoted
      {
        name: 'Sent Salary Sheet November-26 (1).xlsx',
        sheets: {
          'Catagory wise': [
            ['Employee ID', 'Name of employee', 'Sum of Total Gross salary', 'Sum of Net Payable'],
            ['00135', 'SAMPAT LAL', 99999, 99999]
          ],
          'Main Sheet': [
            ['Employee ID', 'Name of employee', 'Basic', 'Gross \r\nTotal \r\nSalary', 'Paid Days', 'Earn Basic', 'Total Gross salary', 'Manual Amount', 'PF@12%', 'ESIC @0.75%', 'Total Deduction', 'Net Payable'],
            ['00135', 'SAMPAT LAL', 20489, 27660, 28, 19123, 27409, 27660, 2295, 143, 2438, 24971]
          ]
        }
      }
    ];

    const { mockWindow } = makeDomCtx([], files);
    const ctx = vm.createContext(mockWindow);
    vm.runInContext(shCode, ctx);

    const r135 = mockWindow.ATPLServiceHistoryV1.scan('00135');
    const m135 = Object.fromEntries(r135.months.filter((m) => m.records && m.records.length).map((m) => [m.period, m.records[0]]));
    assert.equal(m135['2026-07'].sheet, 'Main Sheet');
    assert.equal(m135['2026-07'].values.basic, 18630);
    assert.equal(m135['2026-07'].values.hra, 7245);
    assert.equal(m135['2026-07'].values.gross, 27427);
    assert.equal(m135['2026-07'].values.pf, 1800);
    assert.equal(m135['2026-07'].values.esic, 140);
    assert.equal(m135['2026-07'].values.net, 25487);

    assert.equal(m135['2026-10'].values.basic, 19167);
    assert.equal(m135['2026-10'].values.hra, 6708);
    assert.equal(m135['2026-10'].values.gross, 27472);
    assert.equal(m135['2026-10'].values.pf, 2300);

    assert.equal(m135['2026-11'].sheet, 'Main Sheet');
    assert.equal(m135['2026-11'].values.basic, 19123);
    assert.equal(m135['2026-11'].values.gross, 27409);

    // Blank earned cell must NOT fall back to fixed 15000 Salary Structure rate
    const rZero = mockWindow.ATPLServiceHistoryV1.scan('99999');
    const mZero = rZero.months.find((m) => m.period === '2026-07');
    assert.equal(mZero.records[0].values.gross, null);
    assert.equal(mZero.records[0].values.basic, null);

    const r25002 = mockWindow.ATPLServiceHistoryV1.scan('25002');
    const m25002 = Object.fromEntries(r25002.months.filter((m) => m.records && m.records.length).map((m) => [m.period, m.records[0]]));
    assert.equal(m25002['2025-06'].sheet, 'Salary Sheet Final');
    assert.equal(m25002['2025-06'].values.basic, 6283);
    assert.equal(m25002['2025-06'].values.gross, 6283);
    assert.equal(m25002['2026-03'].values.basic, 9680);
    assert.equal(m25002['2026-03'].values.gross, 10788.84);
    assert.equal(m25002['2026-03'].values.pf, 1161.6);
    assert.equal(m25002['2026-03'].values.esic, 80.92);

    const r25009 = mockWindow.ATPLServiceHistoryV1.scan('25009');
    const m25009 = r25009.months.find((m) => m.period === '2024-04');
    assert.equal(m25009.records[0].values.basic, 11000);
    assert.equal(m25009.records[0].values.hra, 0);
    assert.equal(m25009.records[0].values.gross, 12463);
  });

  await t.test('9. Regression: AGE PROBLEM zeroed Main Sheet yields to active Sheet2, while balanced ESIC=0 is preserved against shifted Total sheet', () => {
    const files = [
      {
        name: '01-ARORA TEXTILES PVT. LTD. MAY-25  DUGAR JI (1).xlsx',
        sheets: {
          'Total': [
            ['Emp Code', 'Emp Name', 'EARNING BASIC+DA', 'Earning HRA', 'EARNING AMOUNT', 'PF 12%', 'ESIC 0.75%', 'TOTAL DEDUCTION', 'PAYABLE AMOUNT'],
            ['00439', 'SIKHADI PRASAD', 23600, 3500, 27100, 0, 1800, 1800, 25300]
          ],
          'LABOUR WAGES MAY-25': [
            ['Emp Code', 'Emp Name', 'EARNING BASIC+DA', 'Earning HRA', 'EARNING AMOUNT', 'PF 12%', 'ESIC 0.75%', 'TOTAL DEDUCTION', 'PAYABLE AMOUNT'],
            ['00439', 'SIKHADI PRASAD', 23600, 3500, 27100, 1800, 0, 1800, 25300]
          ]
        }
      },
      {
        name: 'Sent 02 Sheet Aug-26 (2).xlsx',
        sheets: {
          'Main Sheet': [
            ['Employee ID', 'Name of employee', 'Basic', 'Total Gross salary', 'Manual Amount', 'PF@12%', 'ESIC @0.75%', 'Total Deduction', 'Net Payable', 'Remarks'],
            ['00439', 'SHIKARI PRASAD', 0, 0, 0, 0, 0, 0, 0, 'AGE PROBLEM']
          ],
          'Sheet2': [
            ['Employee ID', 'Name of employee', 'Basic', 'Gross \r\nTotal \r\nSalary', 'Manual Amount', 'PF@12%', 'ESIC @0.75%', 'Total Deduction', 'Net Payable', 'Remarks'],
            ['00439', 'SHIKARI PRASAD', 21960, 30500, 27100, 1800, 0, 1800, 25247, 'AGE PROBLEM']
          ]
        }
      }
    ];

    const { mockWindow } = makeDomCtx([], files);
    const ctx = vm.createContext(mockWindow);
    vm.runInContext(shCode, ctx);

    const res = mockWindow.ATPLServiceHistoryV1.scan('00439');
    const may25 = res.months.find((m) => m.period === '2025-05');
    assert.equal(may25.records[0].sheet, 'LABOUR WAGES MAY-25');
    assert.equal(may25.records[0].values.pf, 1800);
    assert.equal(may25.records[0].values.esic, 0, 'Balanced statutory zero ESIC must NOT be overwritten by shifted Total sheet');

    const aug26 = res.months.find((m) => m.period === '2026-08');
    assert.equal(aug26.records[0].sheet, 'Sheet2', 'Active payout on Sheet2 must beat zeroed AGE PROBLEM row on Main Sheet');
    assert.equal(aug26.records[0].values.pf, 1800);
    assert.equal(aug26.records[0].values.net, 25247);
    assert.equal(aug26.records[0].values.gross, 30500);
  });
});
