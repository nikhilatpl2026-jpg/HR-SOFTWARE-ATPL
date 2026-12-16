/* ============================================================================
 * ATPL360Profile — 360° Employee Profile Card & Unified Workforce Dossier
 * ----------------------------------------------------------------------------
 * Aggregates live ERP data for any employee across:
 *  - Employee Master (Identity, Family, Address, Statutory PF/ESIC, Bank)
 *  - Service History (Salary Sheets, Attendance, Earned Gross/Net/PF/ESIC)
 *  - Advance & Loan Management (Advances, Voucher/Manual/Sheet Cuts, Pending Diff)
 *  - Salary & Diff Payout (Adjustment Points, Bank Returns, Diff Batches)
 *  - HR Letters & HR Documents (Leave/Warning/Experience Letters + Uploaded Docs)
 *  - Chronological Lifecycle Timeline + A4 Printable 360° Dossier
 * Supports both full-page view (#page-emp360) and instant Slide-Over Drawer
 * from anywhere in the ERP via window.ATPL360Profile.openDrawer(empCode).
 * ============================================================================ */
(function(window) {
  'use strict';

  if (!window || window.__ATPL_EMPLOYEE_360_V1__) return;
  window.__ATPL_EMPLOYEE_360_V1__ = '1.0.0';

  var PAGE_CONTAINER_ID = 'emp360Container';
  var DRAWER_ROOT_ID = 'emp360DrawerRoot';
  var STYLE_ID = 'atpl-emp360-style';

  var state = {
    selectedCode: '',
    activeTab: 'overview', // 'overview' | 'salary' | 'advances' | 'docs' | 'timeline'
    dirSearch: '',
    dirFilter: 'ALL', // 'ALL' | 'ACTIVE' | 'LEFT' | 'HAS_ADVANCE' | 'MISSING_STATUTORY'
    dirPageSize: 30,
    drawerOpen: false,
    drawerCode: '',
    drawerTab: 'overview',
    showFullAadhaar: false,
    scanCache: {}, // normCode -> { status: 'loading'|'ready'|'error', data: null, ts: number }
    printMode: false
  };

  function esc(v) {
    if (v === null || v === undefined) return '';
    return String(v)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function jsAttr(v) {
    return esc(JSON.stringify(v == null ? "" : String(v)));
  }

  function round2(n) {
    return Math.round((Number(n) || 0) * 100) / 100;
  }

  function formatINR(val) {
    var n = Number(val) || 0;
    return '₹' + n.toLocaleString('en-IN', { maximumFractionDigits: 2 });
  }

  function normalizeCode(code) {
    if (code == null) return '';
    var s = String(code).trim().replace(/\.0+$/, '').toLowerCase();
    var stripped = s.replace(/^0+/, '');
    return stripped || s;
  }

  function safeParseJson(raw, fallback) {
    if (!raw || typeof raw !== 'string') return fallback;
    try {
      var parsed = JSON.parse(raw);
      return parsed == null ? fallback : parsed;
    } catch (_) {
      return fallback;
    }
  }

  function readLS(key, fallback) {
    try {
      if (!window.localStorage) return fallback;
      var raw = window.localStorage.getItem(key);
      return raw ? safeParseJson(raw, fallback) : fallback;
    } catch (_) {
      return fallback;
    }
  }

  function getMasterList() {
    if (window.EM && Array.isArray(window.EM.data) && window.EM.data.length) {
      return window.EM.data;
    }
    if (Array.isArray(window.EMP_MASTER_DATA) && window.EMP_MASTER_DATA.length) {
      return window.EMP_MASTER_DATA;
    }
    var keys = ['AroraTextilesEmployeeMasterV3', 'ATPL_EmployeeMaster_V3', 'EM_DATA'];
    for (var i = 0; i < keys.length; i++) {
      var arr = readLS(keys[i], null);
      if (Array.isArray(arr) && arr.length) return arr;
    }
    return [];
  }

  function isEmpLeft(e) {
    if (!e) return false;
    if (typeof window.emIsLeft === 'function') {
      try { return !!window.emIsLeft(e); } catch (_) {}
    }
    var st = String(e.status || '').toUpperCase().trim();
    if (st === 'LEFT' || st === 'EXITED' || st === 'RESIGNED' || st === 'TERMINATED' || st === 'DOL' || st === 'INACTIVE') return true;
    var dol = String(e.dol || e.leaving_date || e.dolField || e.date_of_leaving || '').trim();
    return !!(dol && dol !== 'NA' && dol !== '-' && dol !== '—');
  }

  function isEmpAgeProblem(e) {
    if (!e) return false;
    if (typeof window.emIsAgeProblem === 'function') {
      try { return !!window.emIsAgeProblem(e); } catch (_) {}
    }
    var st = String(e.age_status || '').toUpperCase().trim();
    return st === 'AGE_PROBLEM' || st === 'AGEPROBLEM';
  }

  function cleanStatVal(v) {
    var s = String(v == null ? '' : v).trim();
    if (!s || s === 'NA' || s === 'N/A' || s === '-' || s === '—' || s === '0') return '';
    return s;
  }

  function formatTenure(dojStr, dolStr) {
    var s = String(dojStr || '').trim();
    if (!s) return '';
    var d1 = parseFlexibleDate(s);
    if (!d1) return '';
    var d2 = dolStr ? parseFlexibleDate(dolStr) : null;
    if (!d2) d2 = new Date();
    if (d2.getTime() < d1.getTime()) return '';
    var months = (d2.getFullYear() - d1.getFullYear()) * 12 + (d2.getMonth() - d1.getMonth());
    if (d2.getDate() < d1.getDate()) months = Math.max(0, months - 1);
    var yrs = Math.floor(months / 12);
    var rem = months % 12;
    if (yrs > 0 && rem > 0) return yrs + 'y ' + rem + 'm';
    if (yrs > 0) return yrs + 'y';
    return Math.max(1, rem) + 'm';
  }

  function parseFlexibleDate(str) {
    var s = String(str || '').trim();
    if (!s || s === 'NA' || s === '-' || s === '—') return null;
    var iso = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (iso) {
      var d = new Date(Number(iso[1]), Number(iso[2]) - 1, Number(iso[3]));
      return isNaN(d.getTime()) ? null : d;
    }
    var dmy = s.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{2,4})$/);
    if (dmy) {
      var y = Number(dmy[3]);
      if (y < 100) y += 2000;
      var d2 = new Date(y, Number(dmy[2]) - 1, Number(dmy[1]));
      return isNaN(d2.getTime()) ? null : d2;
    }
    var parsed = Date.parse(s);
    return isNaN(parsed) ? null : new Date(parsed);
  }

  function maskAadhaar(val, reveal) {
    var raw = cleanStatVal(val);
    if (!raw) return '—';
    if (reveal) return raw;
    var digits = raw.replace(/\s+/g, '');
    if (digits.length <= 4) return raw;
    return 'XXXX-XXXX-' + digits.slice(-4);
  }

  function getInitials(name, code) {
    var parts = String(name || '').trim().split(/\s+/).filter(Boolean);
    if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase();
    if (parts.length === 1 && parts[0].length >= 2) return parts[0].slice(0, 2).toUpperCase();
    return String(code || 'AT').slice(0, 2).toUpperCase();
  }

  function getAdvanceDataForEmployee(normCode) {
    var tomb = readLS('ATPL_AdvanceTombstonesV2', {});
    var rawAdv = readLS('ATPL_AdvanceRecordsV2', []);
    var rawDed = readLS('ATPL_AdvanceDeductionsV2', []);
    var rawPd = readLS('ATPL_PendingDiffVouchersV1', []);

    var advances = (Array.isArray(rawAdv) ? rawAdv : []).filter(function(a) {
      return a && a.id && !(tomb && tomb[a.id]) && normalizeCode(a.empCode) === normCode;
    }).sort(function(a, b) {
      return (Date.parse(b.advanceDate || b.createdAt || 0) || 0) - (Date.parse(a.advanceDate || a.createdAt || 0) || 0);
    });

    var deductions = (Array.isArray(rawDed) ? rawDed : []).filter(function(d) {
      if (!d || !d.id) return false;
      if (tomb && (tomb[d.id] || tomb['ded:' + d.id] || (d.advanceId && tomb[d.advanceId]))) return false;
      return normalizeCode(d.empCode) === normCode;
    }).sort(function(a, b) {
      return (Date.parse(b.deductionDate || b.date || 0) || 0) - (Date.parse(a.deductionDate || a.date || 0) || 0);
    });

    var pendingDiffs = (Array.isArray(rawPd) ? rawPd : []).filter(function(p) {
      if (!p || !p.id) return false;
      if (tomb && (tomb[p.id] || tomb['pdiff:' + p.id])) return false;
      return normalizeCode(p.empCode) === normCode;
    }).sort(function(a, b) {
      return (Date.parse(b.entryDate || b.createdAt || 0) || 0) - (Date.parse(a.entryDate || a.createdAt || 0) || 0);
    });

    var totalGiven = 0;
    var totalRecovered = 0;
    var totalOutstanding = 0;
    var activeCount = 0;
    advances.forEach(function(a) {
      totalGiven = round2(totalGiven + (Number(a.amount) || 0));
      totalRecovered = round2(totalRecovered + (Number(a.recoveredAmount) || 0));
      var bal = Number(a.balanceAmount) || 0;
      totalOutstanding = round2(totalOutstanding + bal);
      if (bal > 0) activeCount++;
    });

    if (window.ATPLAdvanceManager && typeof window.ATPLAdvanceManager.getEmployeeOutstandingBalance === 'function' && advances.length === 0) {
      try {
        var liveBal = Number(window.ATPLAdvanceManager.getEmployeeOutstandingBalance(normCode)) || 0;
        if (liveBal > 0) totalOutstanding = round2(liveBal);
      } catch (_) {}
    }

    var totalSalaryCut = 0;
    var totalVoucherCut = 0;
    var totalManualCut = 0;
    deductions.forEach(function(d) {
      var amt = Number(d.deductedAmount) || 0;
      var st = String(d.sourceType || '').toLowerCase();
      var isMan = st === 'manual' || !!d.isCashVoucher || String(d.id || '').indexOf('ded_man_') === 0 || String(d.id || '').indexOf('ded_cv_') === 0;
      var isCv = !!d.isCashVoucher || String(d.deductionMode || d.columnName || '').toLowerCase().indexOf('cash voucher') >= 0;
      if (!isMan) totalSalaryCut = round2(totalSalaryCut + amt);
      else if (isCv) totalVoucherCut = round2(totalVoucherCut + amt);
      else totalManualCut = round2(totalManualCut + amt);
    });

    var totalPendingDiff = 0;
    var totalPendingDiffPaid = 0;
    var totalPendingDiffBal = 0;
    pendingDiffs.forEach(function(p) {
      totalPendingDiff = round2(totalPendingDiff + (Number(p.diffAmount) || 0));
      totalPendingDiffPaid = round2(totalPendingDiffPaid + (Number(p.paidAmount) || 0));
      totalPendingDiffBal = round2(totalPendingDiffBal + (Number(p.pendingBalance) || 0));
    });

    return {
      advances: advances,
      deductions: deductions,
      pendingDiffs: pendingDiffs,
      totalGiven: totalGiven,
      totalRecovered: totalRecovered,
      totalOutstanding: totalOutstanding,
      activeCount: activeCount,
      totalSalaryCut: totalSalaryCut,
      totalVoucherCut: totalVoucherCut,
      totalManualCut: totalManualCut,
      totalPendingDiff: totalPendingDiff,
      totalPendingDiffPaid: totalPendingDiffPaid,
      totalPendingDiffBal: totalPendingDiffBal
    };
  }

  function getPayoutDataForEmployee(normCode) {
    var st = null;
    try {
      if (window.ATPLSalaryPayout && typeof window.ATPLSalaryPayout.getState === 'function') {
        st = window.ATPLSalaryPayout.getState();
      }
    } catch (_) {}
    if (!st) st = readLS('ATPL_SalaryPayoutData_V1', {});
    var tombs = (st && st.tombstones) || {};

    var points = Object.values((st && st.points) || {}).filter(function(p) {
      return p && !tombs[p.id] && normalizeCode(p.empCode) === normCode;
    }).sort(function(a, b) {
      return String(b.monthKey || '').localeCompare(String(a.monthKey || ''));
    });

    var returns = Object.values((st && st.returns) || {}).filter(function(r) {
      return r && !tombs[r.id] && normalizeCode(r.empCode) === normCode;
    }).sort(function(a, b) {
      return String(b.monthKey || '').localeCompare(String(a.monthKey || ''));
    });

    var diffBatches = [];
    Object.values((st && st.diffBatches) || {}).forEach(function(b) {
      if (!b || tombs[b.id]) return;
      var entries = Array.isArray(b.entries) ? b.entries : [];
      var hit = entries.filter(function(er) { return er && normalizeCode(er.empCode) === normCode; });
      if (hit.length) {
        var sumAmt = 0;
        hit.forEach(function(er) { sumAmt = round2(sumAmt + (Number(er.amount) || 0)); });
        diffBatches.push({
          id: b.id,
          monthKey: b.monthKey || '',
          title: b.title || b.lotType || 'Diff Payout Lot',
          paidDate: b.paidDate || b.date || '',
          mode: b.mode || '',
          signedBy: b.signedBy || '',
          amount: sumAmt
        });
      }
    });

    var netPoints = 0;
    points.forEach(function(p) {
      var amt = Number(p.amount) || 0;
      if (p.direction === 'ADD') netPoints = round2(netPoints + amt);
      else if (p.direction === 'DEDUCT') netPoints = round2(netPoints - amt);
    });

    var pendingReturnAmount = 0;
    returns.forEach(function(r) {
      var status = String(r.status || '').toUpperCase();
      if (status !== 'RETRANSFERRED' && status !== 'SETTLED' && status !== 'CLEARED') {
        pendingReturnAmount = round2(pendingReturnAmount + (Number(r.amount) || 0));
      }
    });

    return {
      points: points,
      returns: returns,
      diffBatches: diffBatches,
      netPoints: netPoints,
      pendingReturnAmount: pendingReturnAmount
    };
  }

  function getLettersForEmployee(empCode) {
    if (window.ATPLLettersManager && typeof window.ATPLLettersManager.getEmployeeHistory === 'function') {
      try {
        var list = window.ATPLLettersManager.getEmployeeHistory(empCode);
        if (Array.isArray(list)) return list;
      } catch (_) {}
    }
    var norm = normalizeCode(empCode);
    var recs = readLS('ATPL_LeaveLettersV1', []);
    var tomb = readLS('ATPL_LeaveLettersTombstonesV1', {});
    return (Array.isArray(recs) ? recs : []).filter(function(r) {
      return r && r.id && !(tomb && tomb[r.id]) && normalizeCode(r.empCode) === norm;
    }).sort(function(a, b) {
      return (Date.parse(b.issueDate || b.createdAt || 0) || 0) - (Date.parse(a.issueDate || a.createdAt || 0) || 0);
    });
  }

  function getHrDocsForEmployee(normCode, empName) {
    var list = [];
    try {
      if (typeof window.hrDocGetDocs === 'function') {
        list = window.hrDocGetDocs() || [];
      } else {
        list = readLS('ATPL_HR_DOCS_STORE', []);
      }
    } catch (_) {
      list = [];
    }
    var nameLow = String(empName || '').trim().toLowerCase();
    return (Array.isArray(list) ? list : []).filter(function(d) {
      if (!d) return false;
      var codeMatch = d.empCode && normalizeCode(d.empCode) === normCode;
      var idMatch = d.emp_id && normalizeCode(d.emp_id) === normCode;
      if (codeMatch || idMatch) return true;
      var hay = [d.title, d.name, d.fileName, d.tags, d.notes, d.empName].join(' ').toLowerCase();
      if (normCode && hay.indexOf(normCode) >= 0) return true;
      if (nameLow && nameLow.length >= 4 && hay.indexOf(nameLow) >= 0) return true;
      return false;
    });
  }

  function buildEmployee360Data(rawCode) {
    var norm = normalizeCode(rawCode);
    var masterList = getMasterList();
    var master = null;
    for (var i = 0; i < masterList.length; i++) {
      var e = masterList[i];
      if (e && normalizeCode(e.emp_id || e.code || e.id) === norm) {
        master = e;
        break;
      }
    }

    var advData = getAdvanceDataForEmployee(norm);
    var payoutData = getPayoutDataForEmployee(norm);
    var letters = getLettersForEmployee(master ? master.emp_id : rawCode);

    var fallbackName = (master && master.name) ||
      (advData.advances[0] && advData.advances[0].empName) ||
      (advData.deductions[0] && advData.deductions[0].empName) ||
      (letters[0] && letters[0].empName) ||
      ('Employee ' + (rawCode || ''));

    var hrDocs = getHrDocsForEmployee(norm, fallbackName);
    var displayCode = (master && master.emp_id) ||
      (advData.advances[0] && advData.advances[0].empCode) ||
      (letters[0] && letters[0].empCode) ||
      String(rawCode || '').trim();

    var leftFlag = isEmpLeft(master);
    var ageFlag = isEmpAgeProblem(master);
    var pfNo = cleanStatVal(master && (master.pf_no || master.pfNo));
    var esicNo = cleanStatVal(master && (master.esi_no || master.esicNo));
    var bankAc = cleanStatVal(master && (master.account_no || master.accountNo));
    var bankIfsc = cleanStatVal(master && master.ifsc);
    var bankName = cleanStatVal(master && (master.bank_name || master.bankName));

    var readyChecks = [
      { key: 'pf', label: 'PF / UAN', ok: !!pfNo, value: pfNo || 'Missing' },
      { key: 'esic', label: 'ESIC IP', ok: !!esicNo, value: esicNo || 'Missing' },
      { key: 'bank', label: 'Bank A/C & IFSC', ok: !!(bankAc && bankIfsc), value: bankAc ? (bankAc + (bankIfsc ? ' · ' + bankIfsc : '')) : 'Missing' }
    ];
    var readyCount = readyChecks.filter(function(c) { return c.ok; }).length;

    var scanEntry = state.scanCache[norm] || null;
    var scanResult = (scanEntry && scanEntry.data) || null;
    var salaryMonths = [];
    if (scanResult && Array.isArray(scanResult.months)) {
      scanResult.months.forEach(function(m) {
        if (m && Array.isArray(m.records) && m.records.length > 0 && m.status !== 'EMPLOYEE CODE NOT FOUND') {
          var r = m.records[0];
          salaryMonths.push({
            period: m.period,
            status: m.status,
            fileName: r.fileName || '',
            sheetName: r.sheetName || '',
            values: r.values || {}
          });
        }
      });
    }

    var timeline = [];
    if (master && cleanStatVal(master.doj)) {
      timeline.push({
        date: String(master.doj).trim(),
        sortTs: (parseFlexibleDate(master.doj) || new Date(0)).getTime(),
        type: 'JOINED',
        title: 'Joined Arora Textiles',
        detail: [master.dept, master.desig, master.cat1].filter(Boolean).join(' · ') || 'Employee Master onboarding'
      });
    }
    if (master && leftFlag && cleanStatVal(master.dol)) {
      timeline.push({
        date: String(master.dol).trim(),
        sortTs: (parseFlexibleDate(master.dol) || new Date(0)).getTime(),
        type: 'LEFT',
        title: 'Marked Left / Exited (DOL)',
        detail: 'Date of Leaving recorded in Employee Master'
      });
    }
    advData.advances.forEach(function(a) {
      var dStr = String(a.advanceDate || a.createdAt || '').slice(0, 10);
      timeline.push({
        date: dStr || '-',
        sortTs: Date.parse(dStr || a.createdAt || 0) || 0,
        type: 'ADVANCE',
        title: 'Advance Disbursed: ' + formatINR(a.amount),
        detail: (a.remarks || 'Advance entry') + ' · Balance: ' + formatINR(a.balanceAmount)
      });
    });
    advData.deductions.forEach(function(d) {
      var dStr = String(d.deductionDate || d.date || '').slice(0, 10);
      var modeLbl = d.isCashVoucher ? ('Cash Voucher' + (d.signedBy ? ' (' + d.signedBy + ')' : '')) : (d.deductionMode || d.sheetName || 'Deduction');
      timeline.push({
        date: dStr || '-',
        sortTs: Date.parse(dStr || d.date || 0) || 0,
        type: 'DEDUCTION',
        title: 'Advance Recovered: ' + formatINR(d.deductedAmount),
        detail: modeLbl + ' · Remaining: ' + formatINR(d.remainingBalance)
      });
    });
    advData.pendingDiffs.forEach(function(p) {
      var dStr = String(p.entryDate || p.createdAt || '').slice(0, 10);
      timeline.push({
        date: dStr || '-',
        sortTs: Date.parse(dStr || p.createdAt || 0) || 0,
        type: 'PENDING_DIFF',
        title: (p.category || 'Pending Diff') + ': ' + formatINR(p.diffAmount),
        detail: 'Pending Bal: ' + formatINR(p.pendingBalance) + (p.signedBy ? ' · Signed: ' + p.signedBy : '')
      });
    });
    letters.forEach(function(l) {
      var dStr = String(l.issueDate || l.createdAt || '').slice(0, 10);
      timeline.push({
        date: dStr || '-',
        sortTs: Date.parse(dStr || l.createdAt || 0) || 0,
        type: 'LETTER',
        title: (l.letterType || 'HR Letter') + ' Issued',
        detail: (l.reason || l.remarks || 'Official HR letter') + (l.signedBy ? ' · ' + l.signedBy : '')
      });
    });
    salaryMonths.forEach(function(sm) {
      var net = sm.values.net != null ? sm.values.net : sm.values.manual;
      timeline.push({
        date: sm.period,
        sortTs: Date.parse(sm.period + '-28') || 0,
        type: 'SALARY',
        title: 'Salary Processed (' + sm.period + ')',
        detail: 'Net/Manual: ' + (net != null ? formatINR(net) : '—') + (sm.fileName ? ' · ' + sm.fileName : '')
      });
    });

    timeline.sort(function(a, b) {
      return (b.sortTs || 0) - (a.sortTs || 0);
    });

    return {
      normCode: norm,
      empCode: displayCode,
      empName: fallbackName,
      master: master,
      masterIdx: master ? masterList.indexOf(master) : -1,
      leftFlag: leftFlag,
      ageFlag: ageFlag,
      tenure: formatTenure(master && master.doj, leftFlag ? (master && master.dol) : ''),
      pfNo: pfNo,
      esicNo: esicNo,
      bankName: bankName,
      bankAc: bankAc,
      bankIfsc: bankIfsc,
      readyChecks: readyChecks,
      readyCount: readyCount,
      advance: advData,
      payout: payoutData,
      letters: letters,
      hrDocs: hrDocs,
      salaryScanStatus: scanEntry ? scanEntry.status : 'idle',
      salaryScanResult: scanResult,
      salaryMonths: salaryMonths,
      timeline: timeline
    };
  }

  function triggerSalaryScan(rawCode, force) {
    var norm = normalizeCode(rawCode);
    if (!norm) return;
    var existing = state.scanCache[norm];
    if (!force && existing && (existing.status === 'loading' || existing.status === 'ready')) {
      return;
    }
    if (!window.ATPLServiceHistoryV1) {
      state.scanCache[norm] = { status: 'unavailable', data: null, ts: Date.now() };
      return;
    }
    state.scanCache[norm] = { status: 'loading', data: existing ? existing.data : null, ts: Date.now() };
    var finish = function(res) {
      state.scanCache[norm] = { status: 'ready', data: res || null, ts: Date.now() };
      renderActiveViews();
    };
    try {
      if (typeof window.ATPLServiceHistoryV1.scanAsync === 'function') {
        window.ATPLServiceHistoryV1.scanAsync(rawCode, { deferStart: true }).then(finish).catch(function() {
          state.scanCache[norm] = { status: 'error', data: null, ts: Date.now() };
          renderActiveViews();
        });
      } else if (typeof window.ATPLServiceHistoryV1.scan === 'function') {
        finish(window.ATPLServiceHistoryV1.scan(rawCode));
      }
    } catch (_) {
      state.scanCache[norm] = { status: 'error', data: null, ts: Date.now() };
    }
  }

  function injectStyles() {
    if (!document || !document.head || document.getElementById(STYLE_ID)) return;
    var st = document.createElement('style');
    st.id = STYLE_ID;
    st.textContent = [
      '.e360-shell{padding:18px 22px;background:#f8fafc;min-height:100%;color:#0f172a;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif}',
      '.e360-tabular{font-variant-numeric:tabular-nums}',
      '.e360-card{background:#ffffff;border:1px solid #e2e8f0;border-radius:12px}',
      '.e360-btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;height:34px;padding:0 13px;border-radius:8px;border:1px solid #cbd5e1;background:#ffffff;color:#1e293b;font-size:12px;font-weight:700;cursor:pointer;white-space:nowrap;flex-shrink:0;transition:background .14s,border-color .14s}',
      '.e360-btn:hover{background:#f1f5f9;border-color:#94a3b8}',
      '.e360-btn-primary{background:#1e1b4b;border-color:#1e1b4b;color:#ffffff}',
      '.e360-btn-primary:hover{background:#312e81;border-color:#312e81}',
      '.e360-tabs{display:flex;align-items:center;gap:4px;background:#f1f5f9;padding:4px;border-radius:10px;overflow-x:auto}',
      '.e360-tab{border:0;background:transparent;color:#475569;padding:7px 14px;border-radius:7px;font-size:12px;font-weight:700;cursor:pointer;white-space:nowrap;flex-shrink:0;transition:background .14s,color .14s}',
      '.e360-tab.active{background:#ffffff;color:#0f172a;box-shadow:0 1px 2px rgba(15,23,42,0.08)}',
      '.e360-kv-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:16px}',
      '.e360-kv-row{display:flex;justify-content:space-between;align-items:baseline;gap:12px;padding:8px 0;border-bottom:1px solid #f1f5f9;font-size:12.5px}',
      '.e360-kv-row:last-child{border-bottom:0}',
      '.e360-kv-k{color:#64748b;font-weight:600;flex-shrink:0}',
      '.e360-kv-v{color:#0f172a;font-weight:700;text-align:right;word-break:break-word}',
      '.e360-tbl{width:100%;border-collapse:collapse;font-size:12px;text-align:left}',
      '.e360-tbl th{padding:9px 12px;background:#f8fafc;border-bottom:1px solid #e2e8f0;color:#475569;font-size:10.5px;font-weight:800;text-transform:uppercase;letter-spacing:.4px;white-space:nowrap}',
      '.e360-tbl td{padding:9px 12px;border-bottom:1px solid #f1f5f9;color:#0f172a}',
      '.e360-tbl tr:hover td{background:#f8fafc}',
      '.e360-drawer-backdrop{position:fixed;inset:0;background:rgba(15,23,42,0.48);z-index:9990;display:flex;justify-content:flex-end}',
      '.e360-drawer-panel{width:min(1040px,96vw);height:100%;background:#f8fafc;overflow-y:auto;box-shadow:-8px 0 32px rgba(15,23,42,0.22);display:flex;flex-direction:column}',
      '@media(max-width:840px){.e360-kv-grid{grid-template-columns:1fr}.e360-shell{padding:12px}}',
      '@media print{body.e360-printing *{visibility:hidden!important}body.e360-printing #emp360PrintSheet,body.e360-printing #emp360PrintSheet *{visibility:visible!important}body.e360-printing #emp360PrintSheet{position:fixed!important;left:0!important;top:0!important;width:100%!important;background:#fff!important;padding:16px!important}}'
    ].join('\n');
    document.head.appendChild(st);
  }

  function renderProfileMarkup(data, isDrawer) {
    var tabKey = isDrawer ? state.drawerTab : state.activeTab;
    var setTabFn = isDrawer ? 'ATPL360Profile.setDrawerTab' : 'ATPL360Profile.setPageTab';
    var m = data.master || {};

    var statusText = data.leftFlag
      ? ('Left' + (m.dol ? ' · DOL ' + esc(m.dol) : ''))
      : 'Active Employee';
    var statusColor = data.leftFlag ? '#dc2626' : '#15803d';

    var metaParts = [];
    if (m.dept) metaParts.push(esc(m.dept));
    if (m.desig) metaParts.push(esc(m.desig));
    if (m.cat1 || m.cat2) metaParts.push(esc(m.cat2 || m.cat1));
    if (m.doj) metaParts.push('Joined ' + esc(m.doj) + (data.tenure ? ' (' + esc(data.tenure) + ')' : ''));
    var metaLine = metaParts.join(' · ') || 'Record synced from ERP modules';

    var latestMonth = data.salaryMonths.length ? data.salaryMonths[data.salaryMonths.length - 1] : null;
    var latestNet = latestMonth ? (latestMonth.values.net != null ? latestMonth.values.net : latestMonth.values.manual) : null;

    var html = '';
    html += '<div id="emp360PrintSheet" style="display:flex;flex-direction:column;gap:14px">';

    // 1. Top Employee Header Card
    html += '  <div class="e360-card" style="padding:18px 20px;display:flex;justify-content:space-between;align-items:center;gap:16px;flex-wrap:wrap">';
    html += '    <div style="display:flex;align-items:center;gap:14px;min-width:0">';
    html += '      <div style="width:52px;height:52px;border-radius:12px;background:#1e1b4b;color:#ffffff;display:flex;align-items:center;justify-content:center;font-size:18px;font-weight:800;flex-shrink:0">' + esc(getInitials(data.empName, data.empCode)) + '</div>';
    html += '      <div style="min-width:0">';
    html += '        <div style="display:flex;align-items:baseline;gap:10px;flex-wrap:wrap">';
    html += '          <h2 style="margin:0;font-size:20px;font-weight:800;color:#0f172a;letter-spacing:-0.3px">' + esc(data.empName) + '</h2>';
    html += '          <span class="e360-tabular" style="font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:13px;font-weight:800;color:#4338ca">#' + esc(data.empCode) + '</span>';
    html += '          <span style="font-size:12px;font-weight:700;color:' + statusColor + '">' + statusText + '</span>';
    if (data.ageFlag) {
      html += '        <span style="font-size:12px;font-weight:700;color:#b45309">· Age Review Flagged</span>';
    }
    html += '        </div>';
    html += '        <div style="margin-top:4px;font-size:12.5px;color:#475569">' + metaLine + '</div>';
    html += '      </div>';
    html += '    </div>';

    // Action Bar
    html += '    <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">';
    html += '      <button type="button" class="e360-btn" onclick="ATPL360Profile.copySummary(' + jsAttr(data.empCode) + ')">Copy Summary</button>';
    html += '      <button type="button" class="e360-btn" onclick="ATPL360Profile.printProfile()">Print 360° Sheet</button>';
    if (data.masterIdx >= 0) {
      html += '    <button type="button" class="e360-btn" onclick="ATPL360Profile.openMasterEdit(' + data.masterIdx + ')">Edit Master</button>';
    }
    html += '      <button type="button" class="e360-btn e360-btn-primary" onclick="ATPL360Profile.jumpToAdvance(' + jsAttr(data.empCode) + ')">Open Advances</button>';
    if (isDrawer) {
      html += '    <button type="button" class="e360-btn" onclick="ATPL360Profile.openPage(' + jsAttr(data.empCode) + ')">Full View</button>';
      html += '    <button type="button" class="e360-btn" onclick="ATPL360Profile.closeDrawer()" aria-label="Close Drawer">Close</button>';
    } else {
      html += '    <button type="button" class="e360-btn" onclick="ATPL360Profile.clearSelection()">All Employees</button>';
    }
    html += '    </div>';
    html += '  </div>';

    // 2. 4-Column Executive KPI Strip
    html += '  <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:12px">';
    // KPI 1: Master Salary / Latest Net
    html += '    <div class="e360-card" style="padding:14px 16px">';
    html += '      <div style="font-size:11px;font-weight:700;color:#64748b">Master Gross / Latest Pay</div>';
    html += '      <div class="e360-tabular" style="font-size:20px;font-weight:800;color:#0f172a;margin-top:4px">' + (m.gross || m.new_gross ? formatINR(m.new_gross || m.gross) : (latestNet != null ? formatINR(latestNet) : '—')) + '</div>';
    html += '      <div style="font-size:11.5px;color:#64748b;margin-top:4px">' + (latestMonth ? ('Latest (' + esc(latestMonth.period) + '): ' + (latestNet != null ? formatINR(latestNet) : '—')) : (m.basic ? ('Basic: ' + formatINR(m.basic)) : 'Salary scan ready')) + '</div>';
    html += '    </div>';
    // KPI 2: Advance Balance
    html += '    <div class="e360-card" style="padding:14px 16px">';
    html += '      <div style="font-size:11px;font-weight:700;color:#64748b">Advance Outstanding</div>';
    html += '      <div class="e360-tabular" style="font-size:20px;font-weight:800;color:' + (data.advance.totalOutstanding > 0 ? '#dc2626' : '#15803d') + ';margin-top:4px">' + formatINR(data.advance.totalOutstanding) + '</div>';
    html += '      <div class="e360-tabular" style="font-size:11.5px;color:#64748b;margin-top:4px">Taken: ' + formatINR(data.advance.totalGiven) + ' · Recovered: ' + formatINR(data.advance.totalRecovered) + '</div>';
    html += '    </div>';
    // KPI 3: Pending Diff / Payout Adjustments
    html += '    <div class="e360-card" style="padding:14px 16px">';
    html += '      <div style="font-size:11px;font-weight:700;color:#64748b">Pending Diff &amp; Returns</div>';
    html += '      <div class="e360-tabular" style="font-size:20px;font-weight:800;color:' + ((data.advance.totalPendingDiffBal + data.payout.pendingReturnAmount) > 0 ? '#b45309' : '#0f172a') + ';margin-top:4px">' + formatINR(round2(data.advance.totalPendingDiffBal + data.payout.pendingReturnAmount)) + '</div>';
    html += '      <div class="e360-tabular" style="font-size:11.5px;color:#64748b;margin-top:4px">Pending Diff: ' + formatINR(data.advance.totalPendingDiffBal) + ' · Points: ' + (data.payout.netPoints >= 0 ? '+' : '') + formatINR(data.payout.netPoints) + '</div>';
    html += '    </div>';
    // KPI 4: Statutory & Records Readiness
    html += '    <div class="e360-card" style="padding:14px 16px">';
    html += '      <div style="font-size:11px;font-weight:700;color:#64748b">Statutory &amp; File Readiness</div>';
    html += '      <div class="e360-tabular" style="font-size:20px;font-weight:800;color:' + (data.readyCount === 3 ? '#15803d' : '#b45309') + ';margin-top:4px">' + data.readyCount + ' / 3 Verified</div>';
    html += '      <div style="font-size:11.5px;color:#64748b;margin-top:4px">' + data.letters.length + ' letters · ' + data.hrDocs.length + ' HR docs · ' + data.salaryMonths.length + ' salary months</div>';
    html += '    </div>';
    html += '  </div>';

    // 3. Tab Bar
    html += '  <div class="e360-card" style="overflow:hidden">';
    html += '    <div style="padding:10px 14px;border-bottom:1px solid #e2e8f0;display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap">';
    html += '      <div class="e360-tabs">';
    html += '        <button type="button" class="e360-tab ' + (tabKey === 'overview' ? 'active' : '') + '" onclick="' + setTabFn + '(\'overview\')">Overview &amp; Identity</button>';
    html += '        <button type="button" class="e360-tab ' + (tabKey === 'salary' ? 'active' : '') + '" onclick="' + setTabFn + '(\'salary\')">Salary &amp; Attendance (' + data.salaryMonths.length + ')</button>';
    html += '        <button type="button" class="e360-tab ' + (tabKey === 'advances' ? 'active' : '') + '" onclick="' + setTabFn + '(\'advances\')">Advances &amp; Diff (' + data.advance.advances.length + ')</button>';
    html += '        <button type="button" class="e360-tab ' + (tabKey === 'docs' ? 'active' : '') + '" onclick="' + setTabFn + '(\'docs\')">Letters &amp; Docs (' + (data.letters.length + data.hrDocs.length) + ')</button>';
    html += '        <button type="button" class="e360-tab ' + (tabKey === 'timeline' ? 'active' : '') + '" onclick="' + setTabFn + '(\'timeline\')">Timeline (' + data.timeline.length + ')</button>';
    html += '      </div>';
    html += '      <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">';
    html += '        <button type="button" class="e360-btn" style="height:30px;font-size:11.5px" onclick="ATPL360Profile.jumpToServiceHistory(' + jsAttr(data.empCode) + ')">Service History</button>';
    html += '        <button type="button" class="e360-btn" style="height:30px;font-size:11.5px" onclick="ATPL360Profile.jumpToLetter(' + jsAttr(data.empCode) + ')">Issue Letter</button>';
    html += '      </div>';
    html += '    </div>';

    // Tab Body
    html += '    <div style="padding:18px 20px">';
    if (tabKey === 'overview') {
      html += renderOverviewTab(data);
    } else if (tabKey === 'salary') {
      html += renderSalaryTab(data);
    } else if (tabKey === 'advances') {
      html += renderAdvancesTab(data);
    } else if (tabKey === 'docs') {
      html += renderDocsTab(data);
    } else if (tabKey === 'timeline') {
      html += renderTimelineTab(data);
    }
    html += '    </div>';
    html += '  </div>';

    html += '</div>';
    return html;
  }

  function kvRow(label, value, mono) {
    return '<div class="e360-kv-row">' +
      '<span class="e360-kv-k">' + esc(label) + '</span>' +
      '<span class="e360-kv-v' + (mono ? ' e360-tabular' : '') + '"' + (mono ? ' style="font-family:ui-monospace,SFMono-Regular,Menlo,monospace"' : '') + '>' + (value || '—') + '</span>' +
      '</div>';
  }

  function renderOverviewTab(data) {
    var m = data.master;
    if (!m) {
      return '<div style="padding:20px 0;color:#475569;font-size:13px">' +
        'Employee Master record not found for code <strong>' + esc(data.empCode) + '</strong>. ' +
        'Advance, Salary Sheet, or Letter records are still shown across the other tabs.' +
        '</div>';
    }
    var aadhaarHtml = cleanStatVal(m.aadhaar_no)
      ? '<span class="e360-tabular">' + esc(maskAadhaar(m.aadhaar_no, state.showFullAadhaar)) + '</span> ' +
        '<button type="button" onclick="ATPL360Profile.toggleAadhaar()" style="margin-left:6px;border:0;background:transparent;color:#4338ca;font-size:11px;font-weight:700;cursor:pointer;text-decoration:underline">' + (state.showFullAadhaar ? 'Hide' : 'Show') + '</button>'
      : '—';

    var presentAddr = [m.present_address, m.present_district, m.present_state].filter(cleanStatVal).join(', ');
    var permAddr = [m.permanent_address, m.permanent_district, m.permanent_state].filter(cleanStatVal).join(', ');

    var html = '<div class="e360-kv-grid">';
    // Left Column: Personal & Family
    html += '  <div>';
    html += '    <h3 style="margin:0 0 10px;font-size:13px;font-weight:800;color:#0f172a">Personal, Contact &amp; Family</h3>';
    html += kvRow('Father\'s Name', esc(m.father || '—'));
    html += kvRow('Date of Birth', esc(m.dob || '—'), true);
    html += kvRow('Gender / Marital', esc([m.gender, m.marital_status].filter(cleanStatVal).join(' · ') || '—'));
    html += kvRow('Mobile / Phone', esc(m.phone_no || '—'), true);
    html += kvRow('Aadhaar Number', aadhaarHtml, true);
    html += kvRow('PAN Number', esc(m.pan_no || '—'), true);
    html += kvRow('Qualification', esc(m.qualification || '—'));
    html += kvRow('Mother / Nominee', esc([m.mother_name, m.nominee_name].filter(cleanStatVal).join(' · ') || '—'));
    html += kvRow('Present Address', esc(presentAddr || '—'));
    html += kvRow('Permanent Address', esc(permAddr || '—'));
    html += '  </div>';

    // Right Column: Employment, Statutory & Bank
    html += '  <div>';
    html += '    <h3 style="margin:0 0 10px;font-size:13px;font-weight:800;color:#0f172a">Employment, Statutory &amp; Bank</h3>';
    html += kvRow('Date of Joining (DOJ)', esc(m.doj || '—') + (data.tenure ? ' (' + esc(data.tenure) + ')' : ''), true);
    html += kvRow('Date of Leaving (DOL)', data.leftFlag ? ('<span style="color:#dc2626">' + esc(m.dol || 'Marked Left') + '</span>') : 'Active', true);
    html += kvRow('Department / Desig', esc([m.dept, m.desig].filter(cleanStatVal).join(' · ') || '—'));
    html += kvRow('Category / Skill', esc([m.cat1, m.cat2, m.skill].filter(cleanStatVal).join(' · ') || '—'));
    html += kvRow('PF / UAN Number', data.pfNo ? ('<span style="color:#15803d">' + esc(data.pfNo) + '</span>') : '<span style="color:#dc2626">Missing</span>', true);
    html += kvRow('ESIC IP Number', data.esicNo ? ('<span style="color:#15803d">' + esc(data.esicNo) + '</span>') : '<span style="color:#dc2626">Missing</span>', true);
    html += kvRow('Bank Name', esc(data.bankName || '—'));
    html += kvRow('Bank A/C Number', data.bankAc ? esc(data.bankAc) : '<span style="color:#dc2626">Missing</span>', true);
    html += kvRow('IFSC Code', data.bankIfsc ? esc(data.bankIfsc) : '<span style="color:#dc2626">Missing</span>', true);
    html += kvRow('Master Gross / Basic', (m.gross || m.new_gross || m.basic) ? (formatINR(m.new_gross || m.gross || 0) + ' / Basic ' + formatINR(m.basic || 0)) : '—', true);
    html += '  </div>';
    html += '</div>';
    return html;
  }

  function renderSalaryTab(data) {
    var html = '';
    if (data.salaryScanStatus === 'loading') {
      html += '<div style="padding:18px 0;color:#475569;font-size:13px">Scanning uploaded salary &amp; compliance sheets for <strong>' + esc(data.empCode) + '</strong>...</div>';
    } else if (!data.salaryMonths.length) {
      html += '<div style="padding:16px 0;display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;border-bottom:1px solid #f1f5f9;margin-bottom:14px">';
      html += '  <div style="font-size:13px;color:#475569">No salary sheet rows matched yet across loaded files.</div>';
      html += '  <button type="button" class="e360-btn" onclick="ATPL360Profile.rescanSalary(' + jsAttr(data.empCode) + ')">Rescan Files</button>';
      html += '</div>';
    } else {
      var tots = (data.salaryScanResult && data.salaryScanResult.totals) || {};
      html += '<div style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;margin-bottom:12px">';
      html += '  <div class="e360-tabular" style="font-size:12.5px;color:#334155"><strong>' + data.salaryMonths.length + ' months</strong> found · Gross: <strong>' + formatINR(tots.grossTotal || 0) + '</strong> · Net: <strong>' + formatINR(tots.netTotal || 0) + '</strong> · PF: <strong>' + formatINR(tots.pfTotal || 0) + '</strong> · ESIC: <strong>' + formatINR(tots.esicTotal || 0) + '</strong></div>';
      html += '  <button type="button" class="e360-btn" style="height:30px;font-size:11.5px" onclick="ATPL360Profile.rescanSalary(' + jsAttr(data.empCode) + ')">Rescan</button>';
      html += '</div>';
      html += '<div style="overflow-x:auto"><table class="e360-tbl"><thead><tr>' +
        '<th>Month</th><th>File / Sheet</th><th style="text-align:right">Basic</th><th style="text-align:right">Gross</th><th style="text-align:right">PF</th><th style="text-align:right">ESIC</th><th style="text-align:right">Adv Cut</th><th style="text-align:right">Net / Manual</th>' +
        '</tr></thead><tbody>';
      data.salaryMonths.slice().reverse().forEach(function(sm) {
        var v = sm.values || {};
        var netVal = v.net != null ? v.net : v.manual;
        html += '<tr>' +
          '<td class="e360-tabular" style="font-weight:700">' + esc(sm.period) + '</td>' +
          '<td style="color:#475569">' + esc(sm.fileName || '—') + (sm.sheetName ? ' · ' + esc(sm.sheetName) : '') + '</td>' +
          '<td class="e360-tabular" style="text-align:right">' + (v.basic != null ? formatINR(v.basic) : '—') + '</td>' +
          '<td class="e360-tabular" style="text-align:right">' + (v.gross != null ? formatINR(v.gross) : '—') + '</td>' +
          '<td class="e360-tabular" style="text-align:right">' + (v.pf != null ? formatINR(v.pf) : '—') + '</td>' +
          '<td class="e360-tabular" style="text-align:right">' + (v.esic != null ? formatINR(v.esic) : '—') + '</td>' +
          '<td class="e360-tabular" style="text-align:right">' + (v.adv != null ? formatINR(v.adv) : '—') + '</td>' +
          '<td class="e360-tabular" style="text-align:right;font-weight:700">' + (netVal != null ? formatINR(netVal) : '—') + '</td>' +
          '</tr>';
      });
      html += '</tbody></table></div>';
    }

    // Payout Adjustments, Returns & Diff Batches
    if (data.payout.points.length || data.payout.returns.length || data.payout.diffBatches.length) {
      html += '<div style="margin-top:18px;padding-top:14px;border-top:1px solid #e2e8f0">';
      html += '<h3 style="margin:0 0 10px;font-size:13px;font-weight:800;color:#0f172a">Salary Payout Adjustments, Bank Returns &amp; Diff Batches</h3>';
      html += '<div style="overflow-x:auto"><table class="e360-tbl"><thead><tr><th>Month / Date</th><th>Type</th><th>Details</th><th style="text-align:right">Amount</th><th>Status</th></tr></thead><tbody>';
      data.payout.points.forEach(function(p) {
        html += '<tr><td class="e360-tabular">' + esc(p.monthKey || '-') + '</td><td>Adjustment Point (' + esc(p.direction || '') + ')</td><td>' + esc(p.reason || p.note || '-') + '</td><td class="e360-tabular" style="text-align:right;font-weight:700">' + formatINR(p.amount || 0) + '</td><td>' + esc(p.applyTo || 'DIFF') + '</td></tr>';
      });
      data.payout.returns.forEach(function(r) {
        html += '<tr><td class="e360-tabular">' + esc(r.monthKey || '-') + '</td><td>Bank Return</td><td>' + esc(r.reason || '-') + '</td><td class="e360-tabular" style="text-align:right;font-weight:700">' + formatINR(r.amount || 0) + '</td><td>' + esc(r.status || 'PENDING') + '</td></tr>';
      });
      data.payout.diffBatches.forEach(function(b) {
        html += '<tr><td class="e360-tabular">' + esc(b.paidDate || b.monthKey || '-') + '</td><td>Diff Batch</td><td>' + esc(b.title) + (b.signedBy ? ' · ' + esc(b.signedBy) : '') + '</td><td class="e360-tabular" style="text-align:right;font-weight:700">' + formatINR(b.amount) + '</td><td>' + esc(b.mode || 'Paid') + '</td></tr>';
      });
      html += '</tbody></table></div></div>';
    }
    return html;
  }

  function renderAdvancesTab(data) {
    var adv = data.advance;
    var html = '';
    html += '<div style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;margin-bottom:14px">';
    html += '  <div class="e360-tabular" style="font-size:12.5px;color:#334155">Disbursed: <strong>' + formatINR(adv.totalGiven) + '</strong> · Recovered: <strong style="color:#15803d">' + formatINR(adv.totalRecovered) + '</strong> (Sheet: ' + formatINR(adv.totalSalaryCut) + ' · Voucher: ' + formatINR(adv.totalVoucherCut) + ' · Manual: ' + formatINR(adv.totalManualCut) + ') · Outstanding: <strong style="color:' + (adv.totalOutstanding > 0 ? '#dc2626' : '#15803d') + '">' + formatINR(adv.totalOutstanding) + '</strong></div>';
    html += '  <div style="display:flex;gap:6px;flex-wrap:wrap">';
    html += '    <button type="button" class="e360-btn" style="height:30px;font-size:11.5px" onclick="ATPL360Profile.triggerCashVoucher(' + jsAttr(data.empCode) + ')">Cash Voucher</button>';
    html += '    <button type="button" class="e360-btn" style="height:30px;font-size:11.5px" onclick="ATPL360Profile.triggerManualCut(' + jsAttr(data.empCode) + ')">Manual Cut</button>';
    html += '  </div>';
    html += '</div>';

    if (!adv.advances.length && !adv.deductions.length && !adv.pendingDiffs.length) {
      html += '<div style="padding:18px 0;color:#64748b;font-size:13px">No advances, deductions, or pending diff vouchers recorded for this employee.</div>';
      return html;
    }

    if (adv.advances.length) {
      html += '<h3 style="margin:0 0 8px;font-size:13px;font-weight:800;color:#0f172a">Advances Register (' + adv.advances.length + ')</h3>';
      html += '<div style="overflow-x:auto;margin-bottom:16px"><table class="e360-tbl"><thead><tr><th>Date</th><th style="text-align:right">Advance</th><th style="text-align:right">Recovered</th><th style="text-align:right">Outstanding</th><th>Status</th><th>Remarks</th></tr></thead><tbody>';
      adv.advances.forEach(function(a) {
        var bal = Number(a.balanceAmount) || 0;
        html += '<tr>' +
          '<td class="e360-tabular">' + esc(String(a.advanceDate || a.createdAt || '').slice(0, 10)) + '</td>' +
          '<td class="e360-tabular" style="text-align:right;font-weight:700">' + formatINR(a.amount) + '</td>' +
          '<td class="e360-tabular" style="text-align:right;color:#15803d;font-weight:700">' + formatINR(a.recoveredAmount) + '</td>' +
          '<td class="e360-tabular" style="text-align:right;font-weight:700;color:' + (bal > 0 ? '#dc2626' : '#15803d') + '">' + formatINR(bal) + '</td>' +
          '<td style="font-weight:700;color:' + (bal > 0 ? '#b45309' : '#15803d') + '">' + esc(a.status || (bal > 0 ? 'ACTIVE' : 'REPAID')) + '</td>' +
          '<td style="color:#475569">' + esc(a.remarks || '—') + '</td>' +
          '</tr>';
      });
      html += '</tbody></table></div>';
    }

    if (adv.deductions.length) {
      html += '<h3 style="margin:0 0 8px;font-size:13px;font-weight:800;color:#0f172a">Deduction History (' + adv.deductions.length + ')</h3>';
      html += '<div style="overflow-x:auto;margin-bottom:16px"><table class="e360-tbl"><thead><tr><th>Date</th><th>Mode / Source</th><th style="text-align:right">Deducted</th><th style="text-align:right">Remaining</th><th>Remarks</th></tr></thead><tbody>';
      adv.deductions.forEach(function(d) {
        var src = d.isCashVoucher ? ('Cash Voucher' + (d.signedBy ? ' · ' + d.signedBy : '')) : (d.deductionMode || d.sheetName || d.fileName || 'Deduction');
        html += '<tr>' +
          '<td class="e360-tabular">' + esc(String(d.deductionDate || d.date || '').slice(0, 10)) + '</td>' +
          '<td>' + esc(src) + '</td>' +
          '<td class="e360-tabular" style="text-align:right;color:#15803d;font-weight:700">-' + formatINR(d.deductedAmount) + '</td>' +
          '<td class="e360-tabular" style="text-align:right">' + formatINR(d.remainingBalance) + '</td>' +
          '<td style="color:#475569">' + esc(d.remarks || '—') + '</td>' +
          '</tr>';
      });
      html += '</tbody></table></div>';
    }

    if (adv.pendingDiffs.length) {
      html += '<h3 style="margin:0 0 8px;font-size:13px;font-weight:800;color:#0f172a">Pending Diff / Cash Adv Vouchers (' + adv.pendingDiffs.length + ')</h3>';
      html += '<div style="overflow-x:auto"><table class="e360-tbl"><thead><tr><th>Date</th><th>Category</th><th style="text-align:right">Diff Amt</th><th style="text-align:right">Paid</th><th style="text-align:right">Pending Bal</th><th>Signed By</th></tr></thead><tbody>';
      adv.pendingDiffs.forEach(function(p) {
        html += '<tr>' +
          '<td class="e360-tabular">' + esc(String(p.entryDate || p.monthKey || '').slice(0, 10)) + '</td>' +
          '<td>' + esc(p.category || 'Pending Diff') + '</td>' +
          '<td class="e360-tabular" style="text-align:right">' + formatINR(p.diffAmount) + '</td>' +
          '<td class="e360-tabular" style="text-align:right;color:#15803d">' + formatINR(p.paidAmount) + '</td>' +
          '<td class="e360-tabular" style="text-align:right;font-weight:700;color:' + ((Number(p.pendingBalance) || 0) > 0 ? '#dc2626' : '#15803d') + '">' + formatINR(p.pendingBalance) + '</td>' +
          '<td>' + esc(p.signedBy || '—') + '</td>' +
          '</tr>';
      });
      html += '</tbody></table></div>';
    }
    return html;
  }

  function renderDocsTab(data) {
    var html = '';
    html += '<div style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;margin-bottom:12px">';
    html += '  <h3 style="margin:0;font-size:13px;font-weight:800;color:#0f172a">Issued HR Letters (' + data.letters.length + ')</h3>';
    html += '  <button type="button" class="e360-btn" style="height:30px;font-size:11.5px" onclick="ATPL360Profile.jumpToLetter(' + jsAttr(data.empCode) + ')">New Letter</button>';
    html += '</div>';

    if (!data.letters.length) {
      html += '<div style="padding:10px 0 18px;color:#64748b;font-size:12.5px;border-bottom:1px solid #f1f5f9">No HR letters issued for this employee yet.</div>';
    } else {
      html += '<div style="overflow-x:auto;margin-bottom:18px"><table class="e360-tbl"><thead><tr><th>Issue Date</th><th>Letter Type</th><th>Period / Reason</th><th>Signed By</th><th>Status</th><th style="text-align:right">Actions</th></tr></thead><tbody>';
      data.letters.forEach(function(l) {
        var period = [l.fromDate, l.toDate].filter(Boolean).join(' to ');
        html += '<tr>' +
          '<td class="e360-tabular">' + esc(String(l.issueDate || l.createdAt || '').slice(0, 10)) + '</td>' +
          '<td style="font-weight:700">' + esc(l.letterType || 'Letter') + '</td>' +
          '<td style="color:#475569">' + esc(period || l.reason || '—') + '</td>' +
          '<td>' + esc(l.signedBy || '—') + '</td>' +
          '<td>' + esc(l.status || 'ISSUED') + '</td>' +
          '<td style="text-align:right;white-space:nowrap">' +
          '  <button type="button" class="e360-btn" style="height:26px;padding:0 9px;font-size:11px;margin-right:4px" onclick="ATPL360Profile.printLetter(' + jsAttr(l.id) + ')">Print</button>' +
          '  <button type="button" class="e360-btn" style="height:26px;padding:0 9px;font-size:11px" onclick="ATPL360Profile.downloadLetter(' + jsAttr(l.id) + ')">Word</button>' +
          '</td></tr>';
      });
      html += '</tbody></table></div>';
    }

    html += '<h3 style="margin:14px 0 8px;font-size:13px;font-weight:800;color:#0f172a">Uploaded HR Documents (' + data.hrDocs.length + ')</h3>';
    if (!data.hrDocs.length) {
      html += '<div style="padding:8px 0;color:#64748b;font-size:12.5px">No matching documents found in HR Documents vault.</div>';
    } else {
      html += '<div style="overflow-x:auto"><table class="e360-tbl"><thead><tr><th>Date</th><th>Title</th><th>Category</th><th>File Name</th></tr></thead><tbody>';
      data.hrDocs.forEach(function(d) {
        html += '<tr>' +
          '<td class="e360-tabular">' + esc(String(d.date || d.createdAt || d.uploadedAt || '').slice(0, 10) || '—') + '</td>' +
          '<td style="font-weight:700">' + esc(d.title || d.name || 'Document') + '</td>' +
          '<td>' + esc(d.category || d.type || 'General') + '</td>' +
          '<td style="color:#475569">' + esc(d.fileName || '—') + '</td>' +
          '</tr>';
      });
      html += '</tbody></table></div>';
    }
    return html;
  }

  function renderTimelineTab(data) {
    if (!data.timeline.length) {
      return '<div style="padding:18px 0;color:#64748b;font-size:13px">No lifecycle events recorded yet for this employee.</div>';
    }
    var typeColors = {
      JOINED: '#15803d',
      LEFT: '#dc2626',
      ADVANCE: '#4338ca',
      DEDUCTION: '#0f766e',
      PENDING_DIFF: '#b45309',
      LETTER: '#7c3aed',
      SALARY: '#1e293b'
    };
    var html = '<div style="display:flex;flex-direction:column">';
    data.timeline.forEach(function(ev) {
      var col = typeColors[ev.type] || '#475569';
      html += '<div style="display:flex;align-items:baseline;justify-content:space-between;gap:14px;padding:10px 0;border-bottom:1px solid #f1f5f9;flex-wrap:wrap">' +
        '  <div style="min-width:0">' +
        '    <div style="font-size:13px;font-weight:700;color:#0f172a"><span style="color:' + col + ';font-size:11px;font-weight:800;margin-right:8px">' + esc(ev.type) + '</span>' + esc(ev.title) + '</div>' +
        '    <div style="font-size:12px;color:#64748b;margin-top:2px">' + esc(ev.detail) + '</div>' +
        '  </div>' +
        '  <div class="e360-tabular" style="font-size:12px;font-weight:600;color:#475569;flex-shrink:0">' + esc(ev.date) + '</div>' +
        '</div>';
    });
    html += '</div>';
    return html;
  }

  function getDirectoryEmployees() {
    var master = getMasterList();
    var tomb = readLS('ATPL_AdvanceTombstonesV2', {});
    var rawAdv = readLS('ATPL_AdvanceRecordsV2', []);
    var advBalMap = {};
    (Array.isArray(rawAdv) ? rawAdv : []).forEach(function(a) {
      if (!a || !a.id || (tomb && tomb[a.id])) return;
      var k = normalizeCode(a.empCode);
      if (!k) return;
      advBalMap[k] = round2((advBalMap[k] || 0) + (Number(a.balanceAmount) || 0));
    });

    var q = state.dirSearch.toLowerCase().trim();
    return master.filter(function(e) {
      if (!e) return false;
      var left = isEmpLeft(e);
      var k = normalizeCode(e.emp_id);
      var advBal = advBalMap[k] || 0;
      var missingStat = !cleanStatVal(e.pf_no) || !cleanStatVal(e.esi_no) || !cleanStatVal(e.account_no);

      if (state.dirFilter === 'ACTIVE' && left) return false;
      if (state.dirFilter === 'LEFT' && !left) return false;
      if (state.dirFilter === 'HAS_ADVANCE' && advBal <= 0) return false;
      if (state.dirFilter === 'MISSING_STATUTORY' && !missingStat) return false;

      if (!q) return true;
      var hay = [e.emp_id, e.name, e.father, e.dept, e.desig, e.phone_no, e.pf_no, e.esi_no, e.account_no].join(' ').toLowerCase();
      return hay.indexOf(q) >= 0;
    }).map(function(e) {
      var k = normalizeCode(e.emp_id);
      return {
        emp: e,
        left: isEmpLeft(e),
        advBal: advBalMap[k] || 0
      };
    });
  }

  function renderDirectoryView() {
    var list = getDirectoryEmployees();
    var masterCount = getMasterList().length;
    var slice = list.slice(0, state.dirPageSize);

    var html = '';
    html += '<div class="e360-card" style="padding:18px 20px;margin-bottom:14px">';
    html += '  <div style="display:flex;justify-content:space-between;align-items:center;gap:14px;flex-wrap:wrap;margin-bottom:14px">';
    html += '    <div>';
    html += '      <h1 style="margin:0;font-size:20px;font-weight:800;color:#0f172a;letter-spacing:-0.3px">360° Employee Profile Card</h1>';
    html += '      <div style="font-size:12.5px;color:#64748b;margin-top:3px">Search any employee to view Master KYC, Salary Sheets, Advances, Pending Diff, Letters &amp; Full Lifecycle Timeline in one place.</div>';
    html += '    </div>';
    html += '    <div class="e360-tabular" style="font-size:12px;font-weight:700;color:#475569">' + masterCount + ' employees in Master</div>';
    html += '  </div>';

    html += '  <div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap">';
    html += '    <input id="emp360DirSearchInput" type="search" value="' + esc(state.dirSearch) + '" placeholder="Search by Emp Code, Name, Father, Dept, Phone, PF, ESIC, Bank A/C..." oninput="ATPL360Profile.setDirSearch(this.value)" style="flex:1;min-width:240px;height:38px;padding:0 12px;border:1px solid #cbd5e1;border-radius:8px;font-size:13px;color:#0f172a;background:#ffffff;outline:none" />';
    html += '    <div class="e360-tabs">';
    [
      { k: 'ALL', l: 'All' },
      { k: 'ACTIVE', l: 'Active' },
      { k: 'LEFT', l: 'Left / DOL' },
      { k: 'HAS_ADVANCE', l: 'With Advance' },
      { k: 'MISSING_STATUTORY', l: 'Missing PF/ESIC/Bank' }
    ].forEach(function(f) {
      html += '<button type="button" class="e360-tab ' + (state.dirFilter === f.k ? 'active' : '') + '" onclick="ATPL360Profile.setDirFilter(\'' + f.k + '\')">' + f.l + '</button>';
    });
    html += '    </div>';
    html += '  </div>';
    html += '</div>';

    if (!slice.length) {
      html += '<div class="e360-card" style="padding:36px 20px;text-align:center">';
      html += '  <div style="font-size:15px;font-weight:700;color:#0f172a">No matching employee found</div>';
      html += '  <div style="font-size:12.5px;color:#64748b;margin-top:4px">Try another employee code, name, or reset the status filter.</div>';
      if (state.dirSearch || state.dirFilter !== 'ALL') {
        html += '  <button type="button" class="e360-btn" style="margin-top:12px" onclick="ATPL360Profile.resetDirFilters()">Reset Filters</button>';
      }
      html += '</div>';
      return html;
    }

    html += '<div class="e360-card" style="overflow:hidden">';
    html += '  <div style="overflow-x:auto"><table class="e360-tbl"><thead><tr>' +
      '<th>Emp Code</th><th>Employee Name</th><th>Department · Desig</th><th>Status</th><th>PF / ESIC / Bank</th><th style="text-align:right">Advance Bal</th><th style="text-align:right">Action</th>' +
      '</tr></thead><tbody>';
    slice.forEach(function(row) {
      var e = row.emp;
      var ready = (cleanStatVal(e.pf_no) ? 1 : 0) + (cleanStatVal(e.esi_no) ? 1 : 0) + (cleanStatVal(e.account_no) ? 1 : 0);
      html += '<tr style="cursor:pointer" onclick="ATPL360Profile.openPage(' + jsAttr(e.emp_id) + ')">' +
        '<td class="e360-tabular" style="font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-weight:800;color:#4338ca">' + esc(e.emp_id) + '</td>' +
        '<td><div style="font-weight:700;color:#0f172a">' + esc(e.name) + '</div>' + (e.father ? '<div style="font-size:11px;color:#64748b">S/o ' + esc(e.father) + '</div>' : '') + '</td>' +
        '<td style="color:#475569">' + esc([e.dept, e.desig].filter(Boolean).join(' · ') || '—') + '</td>' +
        '<td style="font-weight:700;color:' + (row.left ? '#dc2626' : '#15803d') + '">' + (row.left ? ('Left' + (e.dol ? ' · ' + esc(e.dol) : '')) : 'Active') + '</td>' +
        '<td class="e360-tabular" style="color:' + (ready === 3 ? '#15803d' : '#b45309') + ';font-weight:600">' + ready + ' / 3 ready</td>' +
        '<td class="e360-tabular" style="text-align:right;font-weight:700;color:' + (row.advBal > 0 ? '#dc2626' : '#64748b') + '">' + formatINR(row.advBal) + '</td>' +
        '<td style="text-align:right"><button type="button" class="e360-btn e360-btn-primary" style="height:28px;padding:0 11px;font-size:11.5px" onclick="event.stopPropagation();ATPL360Profile.openPage(' + jsAttr(e.emp_id) + ')">Open 360°</button></td>' +
        '</tr>';
    });
    html += '</tbody></table></div>';
    if (list.length > slice.length) {
      html += '<div style="padding:12px 16px;border-top:1px solid #e2e8f0;display:flex;justify-content:space-between;align-items:center">';
      html += '  <span class="e360-tabular" style="font-size:12px;color:#64748b">Showing ' + slice.length + ' of ' + list.length + ' employees</span>';
      html += '  <button type="button" class="e360-btn" style="height:30px;font-size:12px" onclick="ATPL360Profile.showMoreDir()">Show More</button>';
      html += '</div>';
    }
    html += '</div>';
    return html;
  }

  function renderPage() {
    injectStyles();
    var container = document.getElementById(PAGE_CONTAINER_ID);
    if (!container) return;

    var html = '<div class="e360-shell">';
    if (state.selectedCode) {
      var data = buildEmployee360Data(state.selectedCode);
      html += renderProfileMarkup(data, false);
    } else {
      html += renderDirectoryView();
    }
    html += '</div>';
    container.innerHTML = html;

    if (!state.selectedCode) {
      var inp = document.getElementById('emp360DirSearchInput');
      if (inp && state.dirSearch && document.activeElement !== inp) {
        // Keep focus natural only when typing triggers re-render
      }
    }
  }

  function renderDrawer() {
    injectStyles();
    var root = document.getElementById(DRAWER_ROOT_ID);
    if (!state.drawerOpen || !state.drawerCode) {
      if (root) root.innerHTML = '';
      return;
    }
    if (!root) {
      root = document.createElement('div');
      root.id = DRAWER_ROOT_ID;
      document.body.appendChild(root);
    }
    var data = buildEmployee360Data(state.drawerCode);
    root.innerHTML = '<div class="e360-drawer-backdrop" onclick="if(event.target===this)ATPL360Profile.closeDrawer()">' +
      '  <div class="e360-drawer-panel">' +
      '    <div class="e360-shell">' + renderProfileMarkup(data, true) + '</div>' +
      '  </div>' +
      '</div>';
  }

  function renderActiveViews() {
    if (document.getElementById(PAGE_CONTAINER_ID) && state.selectedCode) {
      renderPage();
    }
    if (state.drawerOpen && state.drawerCode) {
      renderDrawer();
    }
  }

  function openPage(empCode) {
    state.drawerOpen = false;
    renderDrawer();
    if (empCode) {
      state.selectedCode = String(empCode).trim();
      state.activeTab = 'overview';
      triggerSalaryScan(state.selectedCode, false);
    } else {
      state.selectedCode = '';
    }
    if (typeof window.goPage === 'function') {
      window.goPage('emp360');
    } else {
      renderPage();
    }
  }

  function openDrawer(empCode) {
    if (!empCode) return;
    state.drawerCode = String(empCode).trim();
    state.drawerTab = 'overview';
    state.drawerOpen = true;
    triggerSalaryScan(state.drawerCode, false);
    renderDrawer();
  }

  function closeDrawer() {
    state.drawerOpen = false;
    renderDrawer();
  }

  function copySummary(empCode) {
    var d = buildEmployee360Data(empCode);
    var m = d.master || {};
    var lines = [
      'Arora Textiles — 360° Employee Summary',
      'Name: ' + d.empName + ' (Code: #' + d.empCode + ')',
      'Status: ' + (d.leftFlag ? ('Left' + (m.dol ? ' (' + m.dol + ')' : '')) : 'Active'),
      'Dept / Desig: ' + ([m.dept, m.desig].filter(Boolean).join(' · ') || '—'),
      'DOJ: ' + (m.doj || '—') + (d.tenure ? ' (' + d.tenure + ')' : ''),
      'PF: ' + (d.pfNo || 'Missing') + ' | ESIC: ' + (d.esicNo || 'Missing'),
      'Bank: ' + (d.bankName || '—') + ' | A/C: ' + (d.bankAc || 'Missing') + ' | IFSC: ' + (d.bankIfsc || '—'),
      'Advance Disbursed: ' + formatINR(d.advance.totalGiven) + ' | Recovered: ' + formatINR(d.advance.totalRecovered) + ' | Balance: ' + formatINR(d.advance.totalOutstanding),
      'Pending Diff Balance: ' + formatINR(d.advance.totalPendingDiffBal)
    ];
    var txt = lines.join('\n');
    try {
      if (window.navigator && window.navigator.clipboard && typeof window.navigator.clipboard.writeText === 'function') {
        window.navigator.clipboard.writeText(txt);
      }
      if (typeof window.showToast === 'function') {
        window.showToast('360° Summary copied for ' + d.empName);
      }
    } catch (_) {}
  }

  function printProfile() {
    if (!document || !document.body) return;
    document.body.classList.add('e360-printing');
    try {
      if (typeof window.print === 'function') window.print();
    } finally {
      setTimeout(function() {
        document.body.classList.remove('e360-printing');
      }, 300);
    }
  }

  function jumpToAdvance(empCode) {
    closeDrawer();
    if (typeof window.goPage === 'function') window.goPage('advance');
    if (window.ATPLAdvanceManager && typeof window.ATPLAdvanceManager.setSearch === 'function') {
      window.ATPLAdvanceManager.setTab('advances');
      window.ATPLAdvanceManager.setSearch(empCode);
    }
  }

  function jumpToServiceHistory(empCode) {
    closeDrawer();
    if (typeof window.goPage === 'function') window.goPage('servicehistory');
    setTimeout(function() {
      var inp = document.getElementById('atpl-sh-code') || document.querySelector('#page-servicehistory input');
      if (inp) {
        inp.value = empCode;
        var btn = document.getElementById('atpl-sh-search');
        if (btn && typeof btn.click === 'function') btn.click();
      }
    }, 60);
  }

  function jumpToLetter(empCode) {
    closeDrawer();
    if (typeof window.goPage === 'function') window.goPage('letter');
    setTimeout(function() {
      if (window.ATPLLettersManager && typeof window.ATPLLettersManager.setFormField === 'function') {
        window.ATPLLettersManager.setFormField('empCode', empCode);
      }
    }, 40);
  }

  function openMasterEdit(idx) {
    closeDrawer();
    if (typeof window.goPage === 'function') window.goPage('empmaster');
    setTimeout(function() {
      if (typeof window.emOpenEdit === 'function') window.emOpenEdit(idx);
    }, 60);
  }

  function triggerCashVoucher(empCode) {
    closeDrawer();
    if (typeof window.goPage === 'function') window.goPage('advance');
    setTimeout(function() {
      if (window.ATPLAdvanceManager && typeof window.ATPLAdvanceManager.openCashVoucherModal === 'function') {
        window.ATPLAdvanceManager.openCashVoucherModal(empCode);
      }
    }, 40);
  }

  function triggerManualCut(empCode) {
    closeDrawer();
    if (typeof window.goPage === 'function') window.goPage('advance');
    setTimeout(function() {
      if (window.ATPLAdvanceManager && typeof window.ATPLAdvanceManager.openManualDeductionModal === 'function') {
        window.ATPLAdvanceManager.openManualDeductionModal(empCode);
      }
    }, 40);
  }

  function printLetter(id) {
    if (window.ATPLLettersManager && typeof window.ATPLLettersManager.printRecordLetter === 'function') {
      window.ATPLLettersManager.printRecordLetter(id);
    }
  }

  function downloadLetter(id) {
    if (window.ATPLLettersManager && typeof window.ATPLLettersManager.downloadRecordDoc === 'function') {
      window.ATPLLettersManager.downloadRecordDoc(id);
    }
  }

  // Close 360° drawer on Escape without interfering with existing app shortcuts
  if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
    document.addEventListener('keydown', function(e) {
      if (e.key === 'Escape' && state.drawerOpen) {
        closeDrawer();
      }
    });
  }

  window.ATPL360Profile = {
    version: '1.0.0',
    state: state,
    buildEmployee360Data: buildEmployee360Data,
    renderPage: renderPage,
    renderDrawer: renderDrawer,
    openPage: openPage,
    openDrawer: openDrawer,
    closeDrawer: closeDrawer,
    clearSelection: function() {
      state.selectedCode = '';
      renderPage();
    },
    setPageTab: function(tab) {
      state.activeTab = tab || 'overview';
      renderPage();
    },
    setDrawerTab: function(tab) {
      state.drawerTab = tab || 'overview';
      renderDrawer();
    },
    setDirSearch: function(q) {
      state.dirSearch = String(q || '');
      state.dirPageSize = 30;
      renderPage();
      var inp = document.getElementById('emp360DirSearchInput');
      if (inp) {
        inp.focus();
        try { inp.selectionStart = inp.selectionEnd = inp.value.length; } catch (_) {}
      }
    },
    setDirFilter: function(f) {
      state.dirFilter = f || 'ALL';
      state.dirPageSize = 30;
      renderPage();
    },
    resetDirFilters: function() {
      state.dirSearch = '';
      state.dirFilter = 'ALL';
      state.dirPageSize = 30;
      renderPage();
    },
    showMoreDir: function() {
      state.dirPageSize += 30;
      renderPage();
    },
    toggleAadhaar: function() {
      state.showFullAadhaar = !state.showFullAadhaar;
      renderActiveViews();
    },
    rescanSalary: function(empCode) {
      triggerSalaryScan(empCode, true);
      renderActiveViews();
    },
    copySummary: copySummary,
    printProfile: printProfile,
    jumpToAdvance: jumpToAdvance,
    jumpToServiceHistory: jumpToServiceHistory,
    jumpToLetter: jumpToLetter,
    openMasterEdit: openMasterEdit,
    triggerCashVoucher: triggerCashVoucher,
    triggerManualCut: triggerManualCut,
    printLetter: printLetter,
    downloadLetter: downloadLetter
  };
})(typeof window !== 'undefined' ? window : globalThis);
