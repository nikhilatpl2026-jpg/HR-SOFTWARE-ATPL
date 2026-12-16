const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

test('Advance Cash Voucher, Month-Wise Feed, All Files Search & Sidebar Removal', async (t) => {
  const rootDir = path.resolve(__dirname, '..');
  const htmlContent = fs.readFileSync(path.join(rootDir, 'index.html'), 'utf8');
  const advanceJsContent = fs.readFileSync(path.join(rootDir, 'atpl-advance-management.js'), 'utf8');
  const cleanupJsContent = fs.readFileSync(path.join(rootDir, 'erp-ui-cleanup-v1.js'), 'utf8');
  const enterpriseUiContent = fs.readFileSync(path.join(rootDir, 'erp-enterprise-ui-v1.js'), 'utf8');
  const serverJsContent = fs.readFileSync(path.join(rootDir, 'server.js'), 'utf8');

  function makeDomCtx() {
    const mockStorage = {};
    const elements = {};
    const container = { innerHTML: '' };
    const modal = { id: 'advModal', innerHTML: '' };
    const fetchCalls = [];
    elements['advanceModuleContainer'] = container;
    elements['advModal'] = modal;

    const mockWindow = {
      localStorage: {
        getItem: (k) => (Object.prototype.hasOwnProperty.call(mockStorage, k) ? mockStorage[k] : null),
        setItem: (k, v) => { mockStorage[k] = String(v); },
        removeItem: (k) => { delete mockStorage[k]; }
      },
      fetch: async (url, opts) => {
        fetchCalls.push({ url, method: (opts && opts.method) || 'GET', body: opts && opts.body });
        return { ok: true, json: async () => ({ ok: true }) };
      },
      document: {
        addEventListener: () => {},
        getElementById: (id) => elements[id] || null,
        body: { appendChild: () => {} },
        readyState: 'complete',
        hidden: false
      },
      addEventListener: () => {},
      BroadcastChannel: class { postMessage() {} close() {} },
      EM: {
        data: [
          { emp_id: '25924', name: 'Ram Kumar Sharma', dept: 'Spinning', gross: 24000 },
          { emp_id: '26002', name: 'Lokesh Verma', dept: 'Dyeing', gross: 18000 }
        ]
      },
      showToast: () => {}
    };
    mockWindow.window = mockWindow;
    return { mockWindow, elements, container, modal, fetchCalls };
  }

  await t.test('1. Four yellow-highlighted sidebar items are hidden across index.html & UI cleanup scripts', () => {
    for (const id of ['vn-ai-commander', 'vn-challan', 'vn-dol', 'vn-dolverify']) {
      assert(
        htmlContent.includes(`id="${id}"`) &&
          new RegExp(`id="${id}"[^>]*display:none!important`).test(htmlContent),
        `${id} must be hidden in index.html`
      );
      assert(cleanupJsContent.includes(`#${id}`), `${id} must be hidden in erp-ui-cleanup-v1.js`);
      assert(enterpriseUiContent.includes(`#${id}`), `${id} must be hidden in erp-enterprise-ui-v1.js`);
    }
  });

  await t.test('2. All Files page has search box and in-place filter functions without losing file indices', () => {
    assert(htmlContent.includes('id="allFilesSearchInput"'), 'All Files search input must exist');
    assert(htmlContent.includes('oninput="filterAllFilesList(this.value)"'), 'All Files search input must call filterAllFilesList');
    assert(htmlContent.includes('id="allFilesSearchClearBtn"'), 'Clear search button must exist');
    assert(htmlContent.includes('data-search-text='), 'File cards must expose data-search-text');
    assert(htmlContent.includes('id="allFilesNoMatch"'), 'No-match empty state must exist');
  });

  await t.test('3. Cash Voucher modal includes Date, Amount deduction & Signed By (Ayush ji, Sarthak ji, Manish ji)', () => {
    const { mockWindow, elements, modal, fetchCalls } = makeDomCtx();
    const ctx = vm.createContext(mockWindow);
    vm.runInContext(advanceJsContent, ctx);

    mockWindow.ATPLAdvanceManager.addOrUpdateAdvance({
      id: 'adv_cv_1',
      empCode: '25924',
      amount: 10000,
      advanceDate: '2026-03-05',
      remarks: 'March Advance'
    });

    mockWindow.ATPLAdvanceManager.openCashVoucherModal('25924', 'adv_cv_1');
    assert(modal.innerHTML.includes('id="advCvDate"'), 'Cash Voucher modal must include date input');
    assert(modal.innerHTML.includes('id="advCvAmount"'), 'Cash Voucher modal must include amount input');
    assert(modal.innerHTML.includes('id="advCvSignedBy"'), 'Cash Voucher modal must include Signed By dropdown');
    assert(modal.innerHTML.includes('value="Ayush ji"'), 'Signed By dropdown must include Ayush ji');
    assert(modal.innerHTML.includes('value="Sarthak ji"'), 'Signed By dropdown must include Sarthak ji');
    assert(modal.innerHTML.includes('value="Manish ji"'), 'Signed By dropdown must include Manish ji');

    // Simulate submitting Cash Voucher form
    elements['advCvCode'] = { value: '25924' };
    elements['advCvTarget'] = { value: 'adv_cv_1' };
    elements['advCvDate'] = { value: '2026-04-12' };
    elements['advCvAmount'] = { value: '3500' };
    elements['advCvSignedBy'] = { value: 'Sarthak ji' };
    elements['advCvRemarks'] = { value: 'Cash Voucher #21' };
    elements['advCvError'] = { textContent: '', style: { display: 'none' } };

    const submitRes = mockWindow.ATPLAdvanceManager.submitCashVoucher();
    assert.equal(submitRes.ok, true);
    assert.equal(submitRes.deductions[0].isCashVoucher, true);
    assert.equal(submitRes.deductions[0].signedBy, 'Sarthak ji');
    assert.equal(submitRes.deductions[0].deductionDate, '2026-04-12');
    assert.equal(mockWindow.ATPLAdvanceManager.getEmployeeOutstandingBalance('25924'), 6500);

    // Reverse Cash Voucher must restore balance and call DELETE /api/sync/advance-deduction/:id
    const dedId = submitRes.deductions[0].id;
    assert.equal(mockWindow.ATPLAdvanceManager.deleteDeduction(dedId), true);
    assert.equal(mockWindow.ATPLAdvanceManager.getEmployeeOutstandingBalance('25924'), 10000);
    assert(
      fetchCalls.some((c) => c.method === 'DELETE' && c.url.includes('/api/sync/advance-deduction/' + encodeURIComponent(dedId))),
      'deleteDeduction must notify /api/sync/advance-deduction/:id DELETE endpoint'
    );
    assert(serverJsContent.includes("app.delete('/api/sync/advance-deduction/:id'"), 'server.js must handle DELETE /api/sync/advance-deduction/:id');
  });

  await t.test('4. Month-Wise Feed & Selected/Previous Month (Pichla Mahina) + Date Analytics', () => {
    const { mockWindow, container, modal } = makeDomCtx();
    const ctx = vm.createContext(mockWindow);
    vm.runInContext(advanceJsContent, ctx);

    mockWindow.ATPLAdvanceManager.openMonthFeedModal('2026-03');
    assert(modal.innerHTML.includes('id="advFeedMonth"'), 'Month feed modal must include month input');
    assert(modal.innerHTML.includes('id="advFeedDate"'), 'Month feed modal must include date input');

    // Feed March 2026 (Previous Month relative to April 2026)
    const marchFeed = mockWindow.ATPLAdvanceManager.submitMonthFeedBatch(
      [
        { empCode: '25924', givenAmount: '8000', recoveredAmount: '2000', mode: 'Salary Sheet Recovery', remarks: 'March Feed' },
        { empCode: '26002', givenAmount: '4000', recoveredAmount: '0', mode: 'Salary Sheet Recovery', remarks: 'March Feed' }
      ],
      '2026-03-10',
      '2026-03'
    );
    assert.equal(marchFeed.ok, true);
    assert.equal(marchFeed.advancesCount, 2);
    assert.equal(marchFeed.deductionsCount, 1);

    // Feed April 2026 via Cash Voucher by Manish ji
    const aprilFeed = mockWindow.ATPLAdvanceManager.submitMonthFeedBatch(
      [
        { empCode: '25924', givenAmount: '1000', recoveredAmount: '1500', mode: 'Cash Voucher', signedBy: 'Manish ji', remarks: 'April CV' }
      ],
      '2026-04-15',
      '2026-04'
    );
    assert.equal(aprilFeed.ok, true);

    mockWindow.ATPLAdvanceManager.setSelectedDate('2026-04-15');
    const analytics = mockWindow.ATPLAdvanceManager.getMonthAnalytics('2026-04', '2026-04-15');
    assert.equal(analytics.selected.monthKey, '2026-04');
    assert.equal(analytics.selected.givenTotal, 1000);
    assert.equal(analytics.selected.voucherRecovered, 1500);
    assert.equal(analytics.previous.monthKey, '2026-03');
    assert.equal(analytics.previous.givenTotal, 12000, 'Previous month must aggregate March given advances (8000+4000)');
    assert.equal(analytics.previous.recoveredTotal, 2000, 'Previous month must aggregate March recovery (2000)');
    assert.equal(analytics.exactDate.givenTotal, 1000);
    assert.equal(analytics.exactDate.recoveredTotal, 1500);
    assert(container.innerHTML.includes('Pichla Mahina'), 'Rendered UI must display Pichla Mahina comparison');
  });

  await t.test('5. All-Months Total Outstanding & Month Filter for Given / Recovered Advances', () => {
    const { mockWindow, container } = makeDomCtx();
    const ctx = vm.createContext(mockWindow);
    vm.runInContext(advanceJsContent, ctx);

    // Feed Feb, Mar, Apr 2026 data
    mockWindow.ATPLAdvanceManager.submitMonthFeedBatch(
      [{ empCode: '25924', givenAmount: '5000', recoveredAmount: '1000', mode: 'Salary Sheet Recovery', remarks: 'Feb' }],
      '2026-02-10',
      '2026-02'
    );
    mockWindow.ATPLAdvanceManager.submitMonthFeedBatch(
      [{ empCode: '26002', givenAmount: '8000', recoveredAmount: '2500', mode: 'Cash Voucher', signedBy: 'Ayush ji', remarks: 'Mar' }],
      '2026-03-14',
      '2026-03'
    );
    mockWindow.ATPLAdvanceManager.submitMonthFeedBatch(
      [{ empCode: '25924', givenAmount: '2000', recoveredAmount: '500', mode: 'Manual Deduction', remarks: 'Apr' }],
      '2026-04-05',
      '2026-04'
    );

    const summary = mockWindow.ATPLAdvanceManager.getAllMonthsSummary();
    assert.equal(summary.totals.monthCount, 3);
    assert.equal(summary.totals.totalGiven, 15000);
    assert.equal(summary.totals.totalRecovered, 4000);
    assert.equal(summary.totals.totalSalaryRecovered, 0);
    assert.equal(summary.totals.totalVoucherRecovered, 2500);
    assert.equal(summary.totals.totalManualOtherRecovered, 1500);
    assert.equal(summary.totals.totalOutstanding, 11000);

    // Switch to monthly tab -> verify All-Months consolidated box & Grand Total Outstanding
    mockWindow.ATPLAdvanceManager.setTab('monthly');
    assert(container.innerHTML.includes('id="advAllMonthsTableBox"'), 'Monthly tab must render All Months consolidated table');
    assert(container.innerHTML.includes('GRAND TOTAL (ALL 3 MONTHS)'), 'All Months table must show Grand Total row');
    assert(container.innerHTML.includes('id="advMonthFilterSelect"'), 'Header must expose Month Filter dropdown');

    // Filter to 2026-03 -> KPI cards, tab counts, and table strip must ONLY show March 2026 numbers
    mockWindow.ATPLAdvanceManager.setTab('deductions');
    mockWindow.ATPLAdvanceManager.setMonthFilterSelection('2026-03');
    assert(container.innerHTML.includes('id="advDedTabMonthFilter"'), 'Deductions tab must expose month filter select');
    assert(container.innerHTML.includes('id="advMonthSummaryStrip"'), 'Deductions tab must show selected month given/recovered strip');
    assert(container.innerHTML.includes('Total Disbursed · March 2026'), 'KPI card must scope to March 2026 when March is selected');
    assert(container.innerHTML.includes('1 advances in March 2026'), 'KPI count must reflect March 2026 advances only');
    assert(container.innerHTML.includes('March 2026 Outstanding:'), 'Summary strip must show March 2026 Outstanding when March is selected');
    assert(!container.innerHTML.includes('3 lifetime advances'), 'Lifetime advances subtitle must NOT appear when single month is selected');
    assert(container.innerHTML.includes('Advances Register (1)'), 'Tab badge must reflect March 2026 count only');
    assert(container.innerHTML.includes('All Deductions (1)'), 'Deductions tab badge must reflect March 2026 count only');
    assert(container.innerHTML.includes('26002'), 'March deduction for 26002 must appear when filtered to 2026-03');

    // Reset filter back to All Months -> KPI cards, tab counts, and summary strip must show All Months totals
    mockWindow.ATPLAdvanceManager.setMonthFilterSelection('ALL');
    assert(container.innerHTML.includes('All Months Combined (3 Months)'), 'Resetting filter to ALL must show All Months Combined summary');
    assert(container.innerHTML.includes('3 lifetime advances'), 'Resetting filter to ALL must restore lifetime advances KPI count');
    assert(container.innerHTML.includes('Advances Register (3)'), 'Resetting filter to ALL must restore all-months Advances count');
    assert(container.innerHTML.includes('All Deductions (3)'), 'Resetting filter to ALL must restore all-months Deductions count');
    assert(container.innerHTML.includes('Saare Mahine Total Outstanding:'), 'Resetting filter to ALL must restore Saare Mahine Total Outstanding pill');
  });

  await t.test('6. Cross-month deduction (Nov advance recovered in Dec) scopes Dec Total Recovered KPI strictly to Dec advances while All Months shows combined total', () => {
    const { mockWindow, container } = makeDomCtx();
    const ctx = vm.createContext(mockWindow);
    vm.runInContext(advanceJsContent, ctx);

    // November 2026 advance: 635872, recovered 245506 in December 2026
    mockWindow.ATPLAdvanceManager.addOrUpdateAdvance({
      id: 'adv_nov_1',
      empCode: '25924',
      empName: 'NOV EMP',
      advanceDate: '2026-11-15',
      amount: 635872
    });
    mockWindow.ATPLAdvanceManager.deductAdvanceManually({
      empCode: '25924',
      advanceId: 'adv_nov_1',
      amount: 245506,
      deductionDate: '2026-12-05',
      mode: 'Manual Deduction',
      remarks: 'Nov recovery in Dec'
    });

    // December 2026 advances: 35000 (open) + 22350 (recovered in Dec) = 57350
    mockWindow.ATPLAdvanceManager.addOrUpdateAdvance({
      id: 'adv_dec_1',
      empCode: '26002',
      empName: 'DEC OPEN',
      advanceDate: '2026-12-10',
      amount: 35000
    });
    mockWindow.ATPLAdvanceManager.addOrUpdateAdvance({
      id: 'adv_dec_2',
      empCode: '25006',
      empName: 'DEC REPAID',
      advanceDate: '2026-12-05',
      amount: 22350
    });
    mockWindow.ATPLAdvanceManager.deductAdvanceManually({
      empCode: '25006',
      advanceId: 'adv_dec_2',
      amount: 22350,
      deductionDate: '2026-12-06',
      mode: 'Cash Voucher',
      signedBy: 'Ayush ji',
      remarks: 'Dec voucher'
    });

    // Select December 2026 -> Total Disbursed 57,350, Total Recovered 22,350, Outstanding 35,000
    mockWindow.ATPLAdvanceManager.setTab('advances');
    mockWindow.ATPLAdvanceManager.setMonthFilterSelection('2026-12');
    const decHtml = container.innerHTML;
    assert(decHtml.includes('Total Disbursed · December 2026'), 'Must show December Total Disbursed card');
    assert(decHtml.includes('57,350'), 'December Total Disbursed must be 57,350');
    assert(/Total Recovered · December 2026<\/span>\s*<b[^>]*>₹22,350<\/b>/.test(decHtml), 'December Total Recovered KPI card must be 22,350 (only Dec advances recovery)');
    assert(/Sheet: ₹0 · Voucher: ₹22,350 · Manual: ₹0/.test(decHtml), 'December Total Recovered breakdown must reflect only Dec advances deductions');
    assert(/Outstanding Balance · December 2026<\/span>\s*<b[^>]*>₹35,000<\/b>/.test(decHtml), 'December Outstanding Balance must be 35,000');

    // Select All Months -> Total Disbursed 6,93,222, Total Recovered 2,67,856, Outstanding 4,25,366
    mockWindow.ATPLAdvanceManager.setMonthFilterSelection('ALL');
    const allHtml = container.innerHTML;
    assert(/Total Recovered<\/span>\s*<b[^>]*>₹2,67,856<\/b>/.test(allHtml), 'All Months Total Recovered KPI card must be 2,67,856');
    assert(/Sheet: ₹0 · Voucher: ₹22,350 · Manual: ₹2,45,506/.test(allHtml), 'All Months breakdown must include all months deductions');
    assert(/Outstanding Balance<\/span>\s*<b[^>]*>₹4,25,366<\/b>/.test(allHtml), 'All Months Outstanding Balance must be 4,25,366');
  });
});
