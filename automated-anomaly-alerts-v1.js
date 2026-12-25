/* ATPL Automated Anomaly Alerts V1
 * Real-time payroll, bank fraud, duplicate ID, MoM jump, OT, statutory & DOL conflict scanner.
 * Scans live ERP data (Mam -> Compliance sheets, Employee Master, Advance Records)
 * or any uploaded .xlsx/.xls/.csv salary sheet — 100% read-only, zero mutation to source data.
 */
(function (root) {
  'use strict';

  var VERSION = '2026.12.25-anomaly-alerts-v1';
  if (root && typeof window !== 'undefined' && root === window && root.__ATPL_ANOMALY_ALERTS_V1__ === VERSION) {
    return;
  }
  if (root && typeof window !== 'undefined' && root === window) {
    root.__ATPL_ANOMALY_ALERTS_V1__ = VERSION;
  }

  var SETTINGS_KEY = 'ATPL_AnomalySettings_V1';
  var DISMISSED_KEY = 'ATPL_AnomalyDismissed_V1';
  var TOAST_SEEN_KEY = 'ATPL_AnomalyToastSeen_V1';

  var DEFAULT_RULES = {
    otHoursLimit: 48,
    salaryJumpAmount: 10000,
    salaryJumpPct: 40,
    diffThreshold: 5000,
    advancePctLimit: 70,
    ageAlertThreshold: 58,
    highNetMultiplier: 2
  };

  var RULE_META = {
    DUPLICATE_PAYMENT: { label: 'Duplicate Payment / Emp ID', severity: 'CRITICAL', icon: '🛑' },
    DUPLICATE_BANK_ACCOUNT: { label: 'Duplicate Bank Account', severity: 'CRITICAL', icon: '🏦' },
    NEGATIVE_OR_EXCESS_NET: { label: 'Negative / Excess Net Pay', severity: 'CRITICAL', icon: '⚠️' },
    DOL_ACTIVE_CONFLICT: { label: 'Left (DOL) Still Paid', severity: 'CRITICAL', icon: '🚫' },
    DUPLICATE_STATUTORY_ID: { label: 'Duplicate PF / ESIC No.', severity: 'HIGH', icon: '🆔' },
    MISSING_BANK_OR_IFSC: { label: 'Missing Bank A/C or IFSC', severity: 'HIGH', icon: '💳' },
    SALARY_JUMP_MOM: { label: 'Month-over-Month Jump', severity: 'HIGH', icon: '📈' },
    HIGH_OVERTIME: { label: 'High Overtime Hours', severity: 'WARNING', icon: '⏱️' },
    LARGE_DIFF_AMOUNT: { label: 'Large Diff. Amount', severity: 'WARNING', icon: '⚖️' },
    STATUTORY_GAP: { label: 'PF / ESIC Deduction Gap', severity: 'WARNING', icon: '📋' },
    AGE_PROBLEM_OR_58: { label: 'Age Problem / 58+ EPS', severity: 'WARNING', icon: '🎂' },
    UNCODED_PAYABLE: { label: 'No Code With Amount', severity: 'WARNING', icon: '❓' },
    HIGH_ADVANCE_CUT: { label: 'High Advance vs Gross', severity: 'WARNING', icon: '💸' }
  };

  // ---------- Pure Helpers ----------
  function txt(v) {
    return v == null ? '' : String(v).replace(/^\uFEFF/, '').replace(/\s+/g, ' ').trim();
  }
  function norm(v) {
    return txt(v).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  }
  function codeKey(v) {
    var s = txt(v).toUpperCase().replace(/\.0+$/, '').replace(/\s+/g, '');
    if (!s || /^(NA|N\/A|NIL|NONE|NULL|0+|-|WITHOUTCODE|NOCODE|TEMP.*)$/.test(s)) return '';
    return /^\d+$/.test(s) ? (s.replace(/^0+/, '') || '0') : s;
  }
  function isValidStatId(v) {
    var s = txt(v).toUpperCase().replace(/\s+/g, '');
    if (!s || /^(NA|N\/A|NIL|NONE|NULL|0+|-|NOTAVAILABLE)$/.test(s)) return false;
    return s.length >= 6;
  }
  function isValidBankAc(v) {
    var s = txt(v).replace(/[\s\-]/g, '');
    if (!s || /^(NA|N\/A|NIL|NONE|MISSING|0+)$/i.test(s)) return false;
    return s.length >= 6;
  }
  function toNum(v) {
    if (typeof v === 'number') return isFinite(v) ? v : 0;
    var s = txt(v).replace(/[₹,\s]/g, '');
    if (!s || s === '-' || /^#/.test(s)) return 0;
    var n = Number(s);
    return isFinite(n) ? n : 0;
  }
  function round0(v) {
    return Math.round((Number(v) || 0) + Number.EPSILON);
  }
  function esc(v) {
    return String(v == null ? '' : v)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }
  function fmtMoney(v) {
    var n = Number(v) || 0;
    var sign = n < 0 ? '-' : '';
    try {
      return sign + '₹' + Math.abs(Math.round(n)).toLocaleString('en-IN');
    } catch (_) {
      return sign + '₹' + Math.abs(Math.round(n));
    }
  }
  function parseAgeYears(dobStr, refDate) {
    var s = txt(dobStr);
    if (!s) return null;
    var d = null;
    var m1 = /^(\d{1,2})[\/.\-](\d{1,2})[\/.\-](\d{4})$/.exec(s);
    if (m1) {
      d = new Date(Date.UTC(+m1[3], +m1[2] - 1, +m1[1]));
    } else {
      var m2 = /^(\d{4})[\/.\-](\d{1,2})[\/.\-](\d{1,2})$/.exec(s);
      if (m2) d = new Date(Date.UTC(+m2[1], +m2[2] - 1, +m2[3]));
    }
    if (!d || isNaN(d.getTime())) return null;
    var ref = refDate instanceof Date ? refDate : new Date();
    var age = ref.getUTCFullYear() - d.getUTCFullYear();
    var mo = ref.getUTCMonth() - d.getUTCMonth();
    if (mo < 0 || (mo === 0 && ref.getUTCDate() < d.getUTCDate())) age--;
    return age >= 0 && age <= 120 ? age : null;
  }
  function alertFingerprint(a) {
    return [a.rule, a.empKey || norm(a.empId || a.name), a.month || ''].join('|');
  }

  function normalizeSettings(raw) {
    var s = Object.assign({}, DEFAULT_RULES, raw || {});
    Object.keys(DEFAULT_RULES).forEach(function (k) {
      var n = Number(s[k]);
      s[k] = isFinite(n) && n >= 0 ? n : DEFAULT_RULES[k];
    });
    return s;
  }

  // ---------- Core Pure Anomaly Scanner ----------
  function scanAnomalies(opts) {
    var o = opts || {};
    var rows = Array.isArray(o.rows) ? o.rows : [];
    var prevRows = Array.isArray(o.prevRows) ? o.prevRows : [];
    var masterList = Array.isArray(o.masterList) ? o.masterList : [];
    var month = txt(o.month || 'Current');
    var rules = normalizeSettings(o.settings);
    var dismissed = o.dismissed && typeof o.dismissed === 'object' ? o.dismissed : {};
    var refDate = o.refDate instanceof Date ? o.refDate : new Date();

    // Index Employee Master
    var masterByCode = {};
    var bankOwners = {};
    var pfOwners = {};
    var esiOwners = {};

    function addOwner(map, rawVal, id, name) {
      var k = txt(rawVal).toUpperCase().replace(/[\s\-]/g, '');
      if (!k) return;
      if (!map[k]) map[k] = [];
      if (!map[k].some(function (x) { return codeKey(x.id) === codeKey(id) && norm(x.name) === norm(name); })) {
        map[k].push({ id: id, name: name });
      }
    }

    masterList.forEach(function (emp) {
      if (!emp) return;
      var id = txt(emp.emp_id || emp.employee_id || emp.code);
      var ck = codeKey(id);
      var nm = txt(emp.name || emp.emp_name);
      if (ck && !masterByCode[ck]) masterByCode[ck] = emp;
      var dol = txt(emp.dol || emp.date_of_left || emp.exit_date);
      if (dol) return; // Skip already-left staff for duplicate bank collisions unless active in payroll
      var ac = txt(emp.account_no || emp.accountNo || emp.bank_account);
      if (isValidBankAc(ac)) addOwner(bankOwners, ac, id, nm);
      var pf = txt(emp.pf_no || emp.pfNo || emp.uan);
      if (isValidStatId(pf)) addOwner(pfOwners, pf, id, nm);
      var esi = txt(emp.esi_no || emp.esiNo || emp.esic);
      if (isValidStatId(esi)) addOwner(esiOwners, esi, id, nm);
    });

    // Build Previous Month lookup by codeKey
    var prevByCode = {};
    prevRows.forEach(function (pr) {
      if (!pr) return;
      var ck = codeKey(pr.empId || pr.emp_id || pr.code);
      if (ck) prevByCode[ck] = pr;
    });

    // Also count duplicates & bank/PF/ESIC inside current sheet rows
    var sheetCodeRows = {};
    var sheetNameFatherRows = {};
    var sheetBankOwners = {};
    var sheetPfOwners = {};
    var sheetEsiOwners = {};

    rows.forEach(function (r, idx) {
      if (!r) return;
      var rawId = txt(r.empId || r.emp_id || r.code);
      var ck = codeKey(rawId);
      var nm = txt(r.name || r.emp_name);
      var fa = txt(r.father || r.fathers_name);
      var emp = ck ? masterByCode[ck] : null;
      var ac = txt(r.accountNo || r.account_no || (emp && (emp.account_no || emp.accountNo)));
      var pf = txt(r.pfNo || r.pf_no || (emp && (emp.pf_no || emp.pfNo || emp.uan)));
      var esi = txt(r.esiNo || r.esi_no || (emp && (emp.esi_no || emp.esiNo || emp.esic)));

      if (ck) {
        (sheetCodeRows[ck] = sheetCodeRows[ck] || []).push({ r: r, idx: idx, name: nm, id: rawId });
      }
      if (nm && fa) {
        var nf = norm(nm) + '|' + norm(fa);
        if (norm(nm).length >= 3 && norm(fa).length >= 3) {
          (sheetNameFatherRows[nf] = sheetNameFatherRows[nf] || []).push({ r: r, idx: idx, name: nm, id: rawId, ck: ck });
        }
      }
      if (isValidBankAc(ac)) addOwner(sheetBankOwners, ac, rawId || 'WITHOUT CODE', nm);
      if (isValidStatId(pf)) addOwner(sheetPfOwners, pf, rawId || 'WITHOUT CODE', nm);
      if (isValidStatId(esi)) addOwner(sheetEsiOwners, esi, rawId || 'WITHOUT CODE', nm);
    });

    var alerts = [];
    var seenKeys = {};

    function pushAlert(ruleCode, data) {
      var meta = RULE_META[ruleCode] || { label: ruleCode, severity: 'WARNING', icon: '⚠️' };
      var item = {
        rule: ruleCode,
        ruleLabel: meta.label,
        severity: data.severity || meta.severity,
        icon: meta.icon,
        month: month,
        empId: txt(data.empId) || '—',
        empKey: txt(data.empKey || codeKey(data.empId) || norm(data.name)),
        name: txt(data.name) || '—',
        category: txt(data.category) || '—',
        amount: round0(data.amount || 0),
        metric: txt(data.metric),
        detail: txt(data.detail),
        suggestion: txt(data.suggestion)
      };
      item.fp = alertFingerprint(item);
      if (seenKeys[item.fp]) return;
      seenKeys[item.fp] = 1;
      item.dismissed = !!dismissed[item.fp];
      alerts.push(item);
    }

    // 1. Duplicate Employee IDs in current sheet
    Object.keys(sheetCodeRows).forEach(function (ck) {
      var grp = sheetCodeRows[ck];
      if (grp.length > 1) {
        var totalAmt = grp.reduce(function (s, x) { return s + toNum(x.r.netPayable || x.r.manualAmount || x.r.totalGross); }, 0);
        pushAlert('DUPLICATE_PAYMENT', {
          empId: grp[0].id,
          empKey: 'dup_code_' + ck,
          name: grp.map(function (x) { return x.name; }).filter(Boolean).slice(0, 2).join(' / '),
          category: txt(grp[0].r.category),
          amount: totalAmt,
          metric: grp.length + '× entries',
          detail: 'Employee ID ' + grp[0].id + ' is sheet me ' + grp.length + ' baar aa raha hai (double payment risk).',
          suggestion: 'Extra duplicate row hatao ya alag Employee ID confirm karo.'
        });
      }
    });

    // 1b. Same Name + Father under multiple codes
    Object.keys(sheetNameFatherRows).forEach(function (nf) {
      var grp = sheetNameFatherRows[nf];
      var uniqueCodes = {};
      grp.forEach(function (x) { if (x.ck) uniqueCodes[x.ck] = x.id; });
      var codeList = Object.keys(uniqueCodes).map(function (k) { return uniqueCodes[k]; });
      if (codeList.length > 1) {
        var totalAmt = grp.reduce(function (s, x) { return s + toNum(x.r.netPayable || x.r.manualAmount || x.r.totalGross); }, 0);
        pushAlert('DUPLICATE_PAYMENT', {
          empId: codeList.join(', '),
          empKey: 'dup_nf_' + nf,
          name: grp[0].name,
          category: txt(grp[0].r.category),
          amount: totalAmt,
          metric: codeList.length + ' IDs',
          detail: 'Same Name + Father ke 2 alag Employee IDs mile: ' + codeList.join(' & ') + '.',
          suggestion: 'Check karo ki ye ek hi worker ka duplicate code toh nahi bana.'
        });
      }
    });

    // 2. Duplicate Bank Account Numbers (sheet + master)
    Object.keys(sheetBankOwners).forEach(function (acKey) {
      var owners = sheetBankOwners[acKey];
      if (owners.length > 1) {
        pushAlert('DUPLICATE_BANK_ACCOUNT', {
          empId: owners.map(function (x) { return x.id; }).join(', '),
          empKey: 'dup_ac_' + acKey,
          name: owners.map(function (x) { return x.name; }).slice(0, 3).join(' / '),
          category: 'Bank Audit',
          amount: 0,
          metric: owners.length + ' employees',
          detail: 'Same Bank A/C (' + acKey.slice(-4).padStart(acKey.length, '•') + ') ' + owners.length + ' active employees me linked hai: ' + owners.map(function (x) { return x.id + ' ' + x.name; }).join(', ') + '.',
          suggestion: 'Fraud / wrong entry risk — Bank passbook verify karke alag account update karo.'
        });
      }
    });
    if (!rows.length) {
      Object.keys(bankOwners).forEach(function (acKey) {
        var owners = bankOwners[acKey];
        if (owners.length > 1) {
          pushAlert('DUPLICATE_BANK_ACCOUNT', {
            empId: owners.map(function (x) { return x.id; }).join(', '),
            empKey: 'dup_mac_' + acKey,
            name: owners.map(function (x) { return x.name; }).slice(0, 3).join(' / '),
            category: 'Employee Master',
            amount: 0,
            metric: owners.length + ' employees',
            detail: 'Employee Master me same Bank A/C (' + acKey.slice(-4).padStart(acKey.length, '•') + ') multiple active staff me hai.',
            suggestion: 'Master Sheet me passbook match karke duplicate A/C fix karo.'
          });
        }
      });
    }

    // 3. Duplicate PF/UAN & ESIC
    Object.keys(sheetPfOwners).forEach(function (pfKey) {
      var owners = sheetPfOwners[pfKey];
      if (owners.length > 1) {
        pushAlert('DUPLICATE_STATUTORY_ID', {
          empId: owners.map(function (x) { return x.id; }).join(', '),
          empKey: 'dup_pf_' + pfKey,
          name: owners.map(function (x) { return x.name; }).slice(0, 3).join(' / '),
          category: 'PF Audit',
          amount: 0,
          metric: 'UAN/PF ' + pfKey,
          detail: 'Same PF/UAN No. ' + pfKey + ' ' + owners.length + ' workers par assigned hai.',
          suggestion: 'EPFO portal se verify karke sahi worker ka UAN rakho.'
        });
      }
    });
    Object.keys(sheetEsiOwners).forEach(function (esiKey) {
      var owners = sheetEsiOwners[esiKey];
      if (owners.length > 1) {
        pushAlert('DUPLICATE_STATUTORY_ID', {
          empId: owners.map(function (x) { return x.id; }).join(', '),
          empKey: 'dup_esi_' + esiKey,
          name: owners.map(function (x) { return x.name; }).slice(0, 3).join(' / '),
          category: 'ESIC Audit',
          amount: 0,
          metric: 'ESIC ' + esiKey,
          detail: 'Same ESIC No. ' + esiKey + ' ' + owners.length + ' workers par assigned hai.',
          suggestion: 'ESIC portal se verify karke duplicate IP number hatao.'
        });
      }
    });

    // 4..13. Row-level checks on payroll sheet rows
    rows.forEach(function (r) {
      if (!r) return;
      var rawId = txt(r.empId || r.emp_id || r.code);
      var ck = codeKey(rawId);
      var name = txt(r.name || r.emp_name);
      var cat = txt(r.category || r.department);
      var emp = ck ? masterByCode[ck] : null;
      var remarksNorm = norm(r.remarks);
      var isUncoded = !!(r.isUncoded || !ck || norm(rawId) === 'without code');
      var isAgeProb = !!(r.ageProblem || norm(r.ageStatus || r.age_status) === 'age problem' || remarksNorm === 'age problem');

      var gross = toNum(r.gross);
      var totalGross = toNum(r.totalGross);
      var manual = toNum(r.manualAmount);
      var diff = ('diffAmount' in r) ? toNum(r.diffAmount) : (manual - totalGross);
      var paidDays = toNum(r.paidDays);
      var otHours = toNum(r.overtimeHours || r.otHours);
      var pfEmp = toNum(r.pfEmployee);
      var esiEmp = toNum(r.esiEmployee);
      var adv = toNum(r.advance);
      var totalDed = ('totalDeduction' in r) ? toNum(r.totalDeduction) : (pfEmp + esiEmp + adv);
      var net = ('netPayable' in r) ? toNum(r.netPayable) : (totalGross - totalDed);
      var pfNo = txt(r.pfNo || r.pf_no || (emp && (emp.pf_no || emp.pfNo || emp.uan)));
      var esiNo = txt(r.esiNo || r.esi_no || (emp && (emp.esi_no || emp.esiNo || emp.esic)));
      var ac = txt(r.accountNo || r.account_no || (emp && (emp.account_no || emp.accountNo)));
      var ifsc = txt(r.ifsc || (emp && emp.ifsc));
      var dob = txt(r.dob || (emp && emp.dob));
      var dol = txt(emp && (emp.dol || emp.date_of_left || emp.exit_date));

      // Negative or excessive net payable
      if (net < 0 || (totalGross > 0 && totalDed > totalGross)) {
        pushAlert('NEGATIVE_OR_EXCESS_NET', {
          empId: rawId || 'WITHOUT CODE',
          name: name,
          category: cat,
          amount: Math.abs(net < 0 ? net : totalDed - totalGross),
          metric: 'Net ' + fmtMoney(net),
          detail: 'Deductions (' + fmtMoney(totalDed) + ') earned gross (' + fmtMoney(totalGross) + ') se zyada hain.',
          suggestion: 'Advance ya PF/ESIC deduction check karke adjust karo.'
        });
      } else if (gross > 0 && net > gross * rules.highNetMultiplier) {
        pushAlert('NEGATIVE_OR_EXCESS_NET', {
          empId: rawId || 'WITHOUT CODE',
          name: name,
          category: cat,
          amount: net,
          metric: (Math.round((net / gross) * 10) / 10) + '× Gross',
          detail: 'Net Payable (' + fmtMoney(net) + ') base Gross (' + fmtMoney(gross) + ') ke ' + rules.highNetMultiplier + '× se zyada hai.',
          suggestion: 'Overtime hours, bonus ya typo check karo.'
        });
      }

      // DOL (Left) still getting paid
      if (dol && (paidDays > 0 || net > 0)) {
        pushAlert('DOL_ACTIVE_CONFLICT', {
          empId: rawId,
          name: name,
          category: cat,
          amount: net || manual,
          metric: 'DOL: ' + dol,
          detail: 'Employee Master me DOL (' + dol + ') marked hai, fir bhi salary (' + fmtMoney(net || manual) + ', ' + paidDays + ' days) ban rahi hai.',
          suggestion: 'Confirm karo ki employee wapas join hua ya galti se active rah gaya.'
        });
      }

      // Missing Bank A/C or IFSC on payable row
      if (net > 0 && (!isValidBankAc(ac) || !ifsc)) {
        var missParts = [];
        if (!isValidBankAc(ac)) missParts.push('Bank A/C');
        if (!ifsc) missParts.push('IFSC');
        pushAlert('MISSING_BANK_OR_IFSC', {
          empId: rawId || 'WITHOUT CODE',
          name: name,
          category: cat,
          amount: net,
          metric: 'Missing ' + missParts.join(' & '),
          detail: 'Net Payable ' + fmtMoney(net) + ' ready hai par ' + missParts.join(' & ') + ' missing hai (NEFT bounce hoga).',
          suggestion: 'Employee Master me passbook dekhkar ' + missParts.join(' & ') + ' update karo.'
        });
      }

      // Month-over-month sudden jump/drop
      if (ck && prevByCode[ck]) {
        var pr = prevByCode[ck];
        var prevNet = toNum(pr.netPayable || pr.totalGross);
        var currNet = net || totalGross;
        var delta = currNet - prevNet;
        var pct = prevNet > 0 ? Math.abs(delta / prevNet) * 100 : 0;
        if (prevNet > 0 && Math.abs(delta) >= rules.salaryJumpAmount && pct >= rules.salaryJumpPct) {
          pushAlert('SALARY_JUMP_MOM', {
            empId: rawId,
            name: name,
            category: cat,
            amount: Math.abs(delta),
            metric: (delta > 0 ? '+' : '') + fmtMoney(delta) + ' (' + Math.round(pct) + '%)',
            detail: 'Pichle mahine ' + fmtMoney(prevNet) + ' tha, is mahine ' + fmtMoney(currNet) + ' ho gaya.',
            suggestion: 'OT, Paid Days, Increment ya wrong manual amount verify karo.'
          });
        }
      }

      // High Overtime Hours
      if (otHours >= rules.otHoursLimit) {
        pushAlert('HIGH_OVERTIME', {
          empId: rawId || 'WITHOUT CODE',
          name: name,
          category: cat,
          amount: toNum(r.otAmount),
          metric: otHours + ' OT hrs',
          detail: 'Overtime (' + otHours + ' hrs) configured limit (' + rules.otHoursLimit + ' hrs) se zyada hai.',
          suggestion: 'Supervisor OT register & Factories Act cap verify karo.'
        });
      }

      // Large Diff. Amount on onroll
      if (remarksNorm !== 'off roll' && !isAgeProb && !isUncoded && Math.abs(diff) >= rules.diffThreshold) {
        pushAlert('LARGE_DIFF_AMOUNT', {
          empId: rawId,
          name: name,
          category: cat,
          amount: Math.abs(diff),
          metric: (diff > 0 ? '+' : '') + fmtMoney(diff),
          detail: 'Manual (' + fmtMoney(manual) + ') aur Total Gross (' + fmtMoney(totalGross) + ') me bada gap hai.',
          suggestion: 'Attendance/bonus/advance difference check karo.'
        });
      }

      // Statutory deduction gap (valid PF/ESIC on active paid row but ₹0 cut)
      if (!isAgeProb && !isUncoded && paidDays > 0 && totalGross > 0) {
        if (isValidStatId(pfNo) && pfEmp <= 0) {
          pushAlert('STATUTORY_GAP', {
            empId: rawId,
            empKey: 'pf_gap_' + (ck || norm(name)),
            name: name,
            category: cat,
            amount: totalGross,
            metric: 'PF = ₹0',
            detail: 'Valid PF/UAN (' + pfNo + ') hai par ' + paidDays + ' paid days par PF ₹0 kata hai.',
            suggestion: 'Check karo ki worker exempted hai ya PF formula off ho gaya.'
          });
        }
        if (isValidStatId(esiNo) && esiEmp <= 0 && gross > 0 && gross <= 21000) {
          pushAlert('STATUTORY_GAP', {
            empId: rawId,
            empKey: 'esi_gap_' + (ck || norm(name)),
            name: name,
            category: cat,
            amount: totalGross,
            metric: 'ESIC = ₹0',
            detail: 'Valid ESIC (' + esiNo + ') & Gross ≤ ₹21,000 hai par ESIC ₹0 kata hai.',
            suggestion: 'ESIC deduction eligibility verify karo.'
          });
        }
      }

      // Age problem or 58+ EPS cutoff
      var ageY = parseAgeYears(dob, refDate);
      if (isAgeProb || (ageY !== null && ageY >= rules.ageAlertThreshold)) {
        pushAlert('AGE_PROBLEM_OR_58', {
          empId: rawId || 'WITHOUT CODE',
          name: name,
          category: cat,
          amount: manual || net,
          metric: ageY !== null ? ('Age ' + ageY + ' yrs') : 'Age Problem',
          detail: isAgeProb
            ? 'Employee Age Problem flagged hai (amount: ' + fmtMoney(manual || net) + ').'
            : 'Employee age ' + ageY + ' yrs hai (EPS 58+ cutoff check karo).',
          suggestion: 'Aadhaar/DOB proof aur PF EPS eligibility verify karo.'
        });
      }

      // Uncoded / WITHOUT CODE carrying amount
      if (isUncoded && (manual > 0 || net > 0 || totalGross > 0)) {
        pushAlert('UNCODED_PAYABLE', {
          empId: 'WITHOUT CODE',
          empKey: 'uncoded_' + norm(name) + '_' + round0(manual || net),
          name: name,
          category: cat,
          amount: manual || net || totalGross,
          metric: fmtMoney(manual || net || totalGross),
          detail: 'Employee ka valid code nahi hai, par amount ' + fmtMoney(manual || net || totalGross) + ' pending hai.',
          suggestion: 'KYC lekar Employee Code generate karo ya off-roll settle karo.'
        });
      }

      // High Advance Deduction vs Gross
      if (totalGross > 0 && adv > 0 && (adv / totalGross) * 100 >= rules.advancePctLimit) {
        var advPct = Math.round((adv / totalGross) * 100);
        pushAlert('HIGH_ADVANCE_CUT', {
          empId: rawId || 'WITHOUT CODE',
          name: name,
          category: cat,
          amount: adv,
          metric: advPct + '% of Gross',
          detail: 'Advance (' + fmtMoney(adv) + ') is mahine ke earned gross (' + fmtMoney(totalGross) + ') ka ' + advPct + '% hai.',
          suggestion: 'Check karo ki worker ko EMI split chahiye ya full cut OK hai.'
        });
      }
    });

    // Sort: Open before Dismissed, CRITICAL -> HIGH -> WARNING, highest amount first
    var sevOrder = { CRITICAL: 0, HIGH: 1, WARNING: 2 };
    alerts.sort(function (a, b) {
      if (a.dismissed !== b.dismissed) return a.dismissed ? 1 : -1;
      var sa = sevOrder[a.severity] != null ? sevOrder[a.severity] : 9;
      var sb = sevOrder[b.severity] != null ? sevOrder[b.severity] : 9;
      if (sa !== sb) return sa - sb;
      return (b.amount || 0) - (a.amount || 0);
    });

    return {
      month: month,
      rules: rules,
      alerts: alerts,
      summary: computeSummary(alerts),
      scannedRows: rows.length,
      masterCount: masterList.length
    };
  }

  function computeSummary(alerts) {
    var s = { total: 0, open: 0, resolved: 0, critical: 0, high: 0, warning: 0, atRiskAmount: 0, byRule: {} };
    (alerts || []).forEach(function (a) {
      s.total++;
      if (a.dismissed) {
        s.resolved++;
        return;
      }
      s.open++;
      if (a.severity === 'CRITICAL') s.critical++;
      else if (a.severity === 'HIGH') s.high++;
      else s.warning++;
      s.atRiskAmount += Number(a.amount) || 0;
      s.byRule[a.rule] = (s.byRule[a.rule] || 0) + 1;
    });
    s.atRiskAmount = round0(s.atRiskAmount);
    return s;
  }

  // ---------- Uploaded File Parser (.xlsx/.xls/.csv) ----------
  function findCol(headers, patterns) {
    for (var p = 0; p < patterns.length; p++) {
      var re = patterns[p];
      for (var i = 0; i < headers.length; i++) {
        if (re.test(norm(headers[i]))) return i;
      }
    }
    return -1;
  }

  function parseUploadedSheetBuffer(XLSX, arrayBuf, fileName) {
    var wb = XLSX.read(arrayBuf, { type: 'array' });
    var sheetName = wb.SheetNames[0];
    var ws = wb.Sheets[sheetName];
    var aoa = XLSX.utils.sheet_to_json(ws, { header: 1, defval: '' });
    if (!aoa.length) return { month: fileName || 'Uploaded Sheet', rows: [] };

    // Detect header row in first 10 rows
    var hdrIdx = 0;
    for (var r = 0; r < Math.min(10, aoa.length); r++) {
      var joined = aoa[r].map(norm).join(' ');
      if (/(employee|emp id|name of employee)/.test(joined) && /(gross|net|paid|salary|manual)/.test(joined)) {
        hdrIdx = r;
        break;
      }
    }
    var hdrs = aoa[hdrIdx].map(txt);
    var cId = findCol(hdrs, [/^emp(loyee)?\s*(id|code|no)$/, /emp id/, /code/]);
    var cName = findCol(hdrs, [/name of employee/, /^emp(loyee)? name$/, /^name$/]);
    var cFather = findCol(hdrs, [/father/]);
    var cDob = findCol(hdrs, [/d ?o ?b/, /birth/]);
    var cPf = findCol(hdrs, [/pf ?no/, /uan/]);
    var cEsi = findCol(hdrs, [/esi(c)? ?no/]);
    var cCat = findCol(hdrs, [/catgr?or?y/, /department/, /^dept$/]);
    var cGross = findCol(hdrs, [/gross total/, /^gross$/]);
    var cTotGross = findCol(hdrs, [/total gross/, /earned.*gross/, /gross.*earned/]);
    var cManual = findCol(hdrs, [/manual amount/, /^manual$/]);
    var cDiff = findCol(hdrs, [/diff/]);
    var cPaid = findCol(hdrs, [/paid days/]);
    var cOt = findCol(hdrs, [/over ?time/, /\bot\b.*hr/, /\bot\b/]);
    var cPfAmt = findCol(hdrs, [/pf ?@ ?12/, /pf employee/, /pf amt/]);
    var cEsiAmt = findCol(hdrs, [/esi(c)? ?@ ?0?\.?75/, /esi employee/, /esic amt/]);
    var cAdv = findCol(hdrs, [/advance/]);
    var cDed = findCol(hdrs, [/total deduction/]);
    var cNet = findCol(hdrs, [/net payable/, /net pay/, /^net$/]);
    var cRem = findCol(hdrs, [/remark/]);
    var cAc = findCol(hdrs, [/account/, /a\/c/]);
    var cIfsc = findCol(hdrs, [/ifsc/]);

    var out = [];
    for (var i = hdrIdx + 1; i < aoa.length; i++) {
      var row = aoa[i];
      if (!row || !row.length) continue;
      var id = cId >= 0 ? txt(row[cId]) : '';
      var nm = cName >= 0 ? txt(row[cName]) : '';
      if (/^(grand total|total|sub total)$/i.test(id) || /^(grand total|total|sub total)$/i.test(nm)) continue;
      if (!id && !nm) continue;
      var gross = cGross >= 0 ? toNum(row[cGross]) : 0;
      var totGross = cTotGross >= 0 ? toNum(row[cTotGross]) : gross;
      var manual = cManual >= 0 ? toNum(row[cManual]) : totGross;
      var pfAmt = cPfAmt >= 0 ? toNum(row[cPfAmt]) : 0;
      var esiAmt = cEsiAmt >= 0 ? toNum(row[cEsiAmt]) : 0;
      var adv = cAdv >= 0 ? toNum(row[cAdv]) : 0;
      var ded = cDed >= 0 ? toNum(row[cDed]) : (pfAmt + esiAmt + adv);
      var net = cNet >= 0 ? toNum(row[cNet]) : (totGross - ded);
      var diff = cDiff >= 0 ? toNum(row[cDiff]) : (manual - totGross);
      out.push({
        empId: id,
        name: nm,
        father: cFather >= 0 ? txt(row[cFather]) : '',
        dob: cDob >= 0 ? txt(row[cDob]) : '',
        pfNo: cPf >= 0 ? txt(row[cPf]) : '',
        esiNo: cEsi >= 0 ? txt(row[cEsi]) : '',
        category: cCat >= 0 ? txt(row[cCat]) : '',
        gross: gross,
        totalGross: totGross,
        manualAmount: manual,
        diffAmount: diff,
        paidDays: cPaid >= 0 ? toNum(row[cPaid]) : 0,
        overtimeHours: cOt >= 0 ? toNum(row[cOt]) : 0,
        pfEmployee: pfAmt,
        esiEmployee: esiAmt,
        advance: adv,
        totalDeduction: ded,
        netPayable: net,
        remarks: cRem >= 0 ? txt(row[cRem]) : '',
        accountNo: cAc >= 0 ? txt(row[cAc]) : '',
        ifsc: cIfsc >= 0 ? txt(row[cIfsc]) : ''
      });
    }
    return { month: txt(fileName).replace(/\.(xlsx|xls|csv)$/i, '') || 'Uploaded Sheet', rows: out };
  }

  // ---------- Excel Export ----------
  function buildExportWorkbook(XLSX, report) {
    var wb = XLSX.utils.book_new();
    var rep = report || { month: 'Current', alerts: [], summary: computeSummary([]), rules: DEFAULT_RULES };
    var hdrs = ['S.No.', 'Severity', 'Rule', 'Emp. ID', 'Name', 'Category / Dept', 'Metric', 'Amount (₹)', 'Issue Details', 'Suggested Action', 'Status'];
    var aoa = [hdrs];
    (rep.alerts || []).forEach(function (a, i) {
      aoa.push([
        i + 1, a.severity, a.ruleLabel, a.empId, a.name, a.category,
        a.metric, a.amount || 0, a.detail, a.suggestion,
        a.dismissed ? 'Reviewed' : 'Open'
      ]);
    });
    if (!rep.alerts || !rep.alerts.length) {
      aoa.push([1, 'OK', 'No anomalies detected', '—', '—', '—', '—', 0, 'All checks passed cleanly.', '—', 'Clean']);
    }
    var ws = XLSX.utils.aoa_to_sheet(aoa);
    ws['!cols'] = [{ wch: 7 }, { wch: 11 }, { wch: 24 }, { wch: 14 }, { wch: 22 }, { wch: 16 }, { wch: 16 }, { wch: 14 }, { wch: 44 }, { wch: 38 }, { wch: 11 }];
    XLSX.utils.book_append_sheet(wb, ws, 'Anomaly Alerts');

    var sumAoa = [['Rule', 'Open Count']];
    var byRule = (rep.summary && rep.summary.byRule) || {};
    Object.keys(RULE_META).forEach(function (k) {
      sumAoa.push([RULE_META[k].label, byRule[k] || 0]);
    });
    sumAoa.push(['TOTAL OPEN', (rep.summary && rep.summary.open) || 0]);
    sumAoa.push(['AT-RISK AMOUNT', (rep.summary && rep.summary.atRiskAmount) || 0]);
    var wsSum = XLSX.utils.aoa_to_sheet(sumAoa);
    wsSum['!cols'] = [{ wch: 32 }, { wch: 16 }];
    XLSX.utils.book_append_sheet(wb, wsSum, 'Summary');

    var th = rep.rules || DEFAULT_RULES;
    var cfgAoa = [
      ['Setting', 'Value'],
      ['Month / Source', rep.month],
      ['OT Hours Alert Limit', th.otHoursLimit],
      ['MoM Salary Jump Amount (₹)', th.salaryJumpAmount],
      ['MoM Salary Jump (%)', th.salaryJumpPct],
      ['Diff. Amount Alert Threshold (₹)', th.diffThreshold],
      ['Advance % of Gross Alert Limit', th.advancePctLimit],
      ['Age / EPS Cutoff (Years)', th.ageAlertThreshold]
    ];
    var wsCfg = XLSX.utils.aoa_to_sheet(cfgAoa);
    wsCfg['!cols'] = [{ wch: 32 }, { wch: 22 }];
    XLSX.utils.book_append_sheet(wb, wsCfg, 'Thresholds');
    return wb;
  }

  // ---------- Browser Live Data Loaders & State ----------
  var state = {
    sourceMode: 'ERP', // ERP | UPLOAD
    selectedMonthKey: '',
    uploaded: null,
    severityFilter: 'ALL', // ALL | CRITICAL | HIGH | WARNING | RESOLVED
    ruleFilter: 'ALL',
    search: '',
    showSettings: false,
    settings: loadSettings(),
    dismissed: loadDismissed(),
    lastReport: null
  };

  function q(id) {
    return typeof document !== 'undefined' ? document.getElementById(id) : null;
  }
  function loadSettings() {
    try {
      var raw = JSON.parse(localStorage.getItem(SETTINGS_KEY) || 'null');
      return normalizeSettings(raw);
    } catch (_) {
      return normalizeSettings(null);
    }
  }
  function saveSettings() {
    try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(state.settings)); } catch (_) {}
  }
  function loadDismissed() {
    try {
      var raw = JSON.parse(localStorage.getItem(DISMISSED_KEY) || '{}');
      return raw && typeof raw === 'object' ? raw : {};
    } catch (_) {
      return {};
    }
  }
  function saveDismissed() {
    try { localStorage.setItem(DISMISSED_KEY, JSON.stringify(state.dismissed)); } catch (_) {}
  }

  function getErpMaster() {
    var out = [], seen = {};
    function pushList(list) {
      if (!Array.isArray(list)) return;
      list.forEach(function (e) {
        var k = codeKey(e && (e.emp_id || e.employee_id || e.code));
        if (k && !seen[k]) { seen[k] = 1; out.push(e); }
      });
    }
    try { if (root.EM && Array.isArray(root.EM.data)) pushList(root.EM.data); } catch (_) {}
    try { pushList(JSON.parse(localStorage.getItem('AroraTextilesEmployeeMasterV3') || '[]')); } catch (_) {}
    try { if (Array.isArray(root.EMP_MASTER_DATA)) pushList(root.EMP_MASTER_DATA); } catch (_) {}
    return out;
  }

  function getComplianceSheets() {
    try {
      var raw = JSON.parse(localStorage.getItem('ATPL_ComplianceSheets_V1') || '{}');
      if (!raw || typeof raw !== 'object') return [];
      return Object.keys(raw)
        .map(function (k) { return Object.assign({ _key: k }, raw[k] || {}); })
        .filter(function (s) { return Array.isArray(s.rows) && s.rows.length > 0; })
        .sort(function (a, b) {
          var ma = txt(a.month || a._key);
          var mb = txt(b.month || b._key);
          return mb.localeCompare(ma);
        });
    } catch (_) {
      return [];
    }
  }

  function runScan() {
    var masterList = getErpMaster();
    var sheets = getComplianceSheets();
    var rows = [], prevRows = [], month = 'Employee Master';

    if (state.sourceMode === 'UPLOAD' && state.uploaded) {
      rows = state.uploaded.rows || [];
      month = state.uploaded.month || 'Uploaded Sheet';
      if (sheets.length) prevRows = sheets[0].rows || [];
    } else if (sheets.length) {
      var idx = 0;
      if (state.selectedMonthKey) {
        var found = sheets.findIndex(function (s) { return s._key === state.selectedMonthKey; });
        if (found >= 0) idx = found;
      }
      var cur = sheets[idx];
      state.selectedMonthKey = cur._key;
      rows = cur.rows || [];
      month = txt(cur.month || cur._key);
      if (idx + 1 < sheets.length) prevRows = sheets[idx + 1].rows || [];
    }

    state.lastReport = scanAnomalies({
      rows: rows,
      prevRows: prevRows,
      masterList: masterList,
      month: month,
      settings: state.settings,
      dismissed: state.dismissed
    });
    updateNavBadge();
    return state.lastReport;
  }

  // ---------- Styles ----------
  function addCss() {
    if (typeof document === 'undefined' || q('aaa-styles')) return;
    var css = [
      '#page-anomalyalerts{padding:18px 22px 48px;background:#f8fafc;min-height:100vh;color:#0f172a;font-family:Inter,system-ui,-apple-system,sans-serif}',
      '.aaa-head{display:flex;align-items:flex-start;justify-content:space-between;gap:14px;flex-wrap:wrap;margin-bottom:16px}',
      '.aaa-title{font-size:20px;font-weight:800;color:#0f172a;display:flex;align-items:center;gap:8px;margin:0}',
      '.aaa-sub{font-size:12px;color:#64748b;margin-top:3px}',
      '.aaa-actions{display:flex;gap:8px;flex-wrap:wrap;align-items:center}',
      '.aaa-btn{height:34px;padding:0 12px;border-radius:8px;border:1px solid #cbd5e1;background:#fff;color:#1e293b;font-size:12px;font-weight:600;cursor:pointer;display:inline-flex;align-items:center;gap:6px}',
      '.aaa-btn:hover{background:#f1f5f9}',
      '.aaa-btn-pri{background:#4f46e5;border-color:#4f46e5;color:#fff}',
      '.aaa-btn-pri:hover{background:#4338ca}',
      '.aaa-btn-ok{background:#059669;border-color:#059669;color:#fff}',
      '.aaa-btn-ok:hover{background:#047857}',
      '.aaa-kpis{display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:12px;margin-bottom:16px}',
      '.aaa-kpi{background:#fff;border:1px solid #e2e8f0;border-radius:12px;padding:13px 16px;box-shadow:0 1px 2px rgba(15,23,42,.03)}',
      '.aaa-kpi-lbl{font-size:11px;font-weight:700;text-transform:uppercase;color:#64748b;letter-spacing:.4px}',
      '.aaa-kpi-val{font-size:24px;font-weight:800;margin-top:4px;color:#0f172a}',
      '.aaa-kpi.crit .aaa-kpi-val{color:#dc2626}.aaa-kpi.crit{border-left:4px solid #dc2626}',
      '.aaa-kpi.high .aaa-kpi-val{color:#d97706}.aaa-kpi.high{border-left:4px solid #d97706}',
      '.aaa-kpi.warn .aaa-kpi-val{color:#2563eb}.aaa-kpi.warn{border-left:4px solid #2563eb}',
      '.aaa-kpi.risk .aaa-kpi-val{color:#7c3aed}.aaa-kpi.risk{border-left:4px solid #7c3aed}',
      '.aaa-kpi.ok .aaa-kpi-val{color:#059669}.aaa-kpi.ok{border-left:4px solid #059669}',
      '.aaa-settings{background:#fff;border:1px solid #e2e8f0;border-radius:12px;padding:14px 16px;margin-bottom:14px;display:grid;grid-template-columns:repeat(auto-fit,minmax(175px,1fr));gap:12px;align-items:end}',
      '.aaa-field label{display:block;font-size:11px;font-weight:700;color:#475569;margin-bottom:4px}',
      '.aaa-field input,.aaa-select,.aaa-input{height:33px;border:1px solid #cbd5e1;border-radius:8px;padding:0 10px;font-size:12px;color:#0f172a;background:#fff;width:100%;box-sizing:border-box}',
      '.aaa-bar{display:flex;gap:8px;flex-wrap:wrap;align-items:center;justify-content:space-between;background:#fff;border:1px solid #e2e8f0;border-radius:12px;padding:10px 12px;margin-bottom:12px}',
      '.aaa-tabs{display:flex;gap:6px;flex-wrap:wrap}',
      '.aaa-tab{height:30px;padding:0 11px;border-radius:999px;border:1px solid #e2e8f0;background:#f8fafc;color:#475569;font-size:11.5px;font-weight:700;cursor:pointer}',
      '.aaa-tab.active{background:#1e293b;border-color:#1e293b;color:#fff}',
      '.aaa-filters{display:flex;gap:8px;flex-wrap:wrap;align-items:center}',
      '.aaa-tbl-wrap{background:#fff;border:1px solid #e2e8f0;border-radius:12px;overflow:auto}',
      '.aaa-tbl{width:100%;border-collapse:collapse;font-size:12px}',
      '.aaa-tbl th{background:#f1f5f9;color:#334155;font-weight:700;text-align:left;padding:10px 11px;border-bottom:1px solid #cbd5e1;white-space:nowrap;font-size:11px;text-transform:uppercase;letter-spacing:.3px}',
      '.aaa-tbl td{padding:9px 11px;border-bottom:1px solid #f1f5f9;vertical-align:top}',
      '.aaa-tbl tr:hover td{background:#f8fafc}',
      '.aaa-tbl tr.is-done td{opacity:.58;background:#f8fafc}',
      '.aaa-pill{display:inline-flex;align-items:center;gap:4px;padding:2px 8px;border-radius:999px;font-size:10.5px;font-weight:800;white-space:nowrap}',
      '.aaa-pill.CRITICAL{background:#fef2f2;color:#b91c1c;border:1px solid #fecaca}',
      '.aaa-pill.HIGH{background:#fffbeb;color:#b45309;border:1px solid #fde68a}',
      '.aaa-pill.WARNING{background:#eff6ff;color:#1d4ed8;border:1px solid #bfdbfe}',
      '.aaa-pill.RESOLVED{background:#ecfdf5;color:#047857;border:1px solid #a7f3d0}',
      '.aaa-empty{padding:42px 20px;text-align:center;color:#64748b}',
      '.aaa-empty b{display:block;font-size:15px;color:#0f172a;margin:8px 0 4px}',
      '#aaaToast{position:fixed;right:20px;bottom:20px;z-index:99990;background:#0f172a;color:#fff;padding:13px 16px;border-radius:12px;box-shadow:0 12px 32px rgba(15,23,42,.28);display:flex;align-items:center;gap:12px;max-width:390px;border-left:4px solid #ef4444;font-family:Inter,system-ui,sans-serif}',
      '#aaaToast button{border:none;border-radius:7px;padding:6px 10px;font-size:11.5px;font-weight:700;cursor:pointer}'
    ].join('\n');
    var st = document.createElement('style');
    st.id = 'aaa-styles';
    st.textContent = css;
    document.head.appendChild(st);
  }

  function ensureNav() {
    if (typeof document === 'undefined') return;
    var sub = q('cat-sal');
    if (!sub) return;
    if (!q('vn-anomalyalerts')) {
      var item = document.createElement('div');
      item.className = 'vitem';
      item.id = 'vn-anomalyalerts';
      item.setAttribute('onclick', "goPage('anomalyalerts')");
      item.innerHTML = '<span class="vi">🚨</span>Anomaly Alerts <span class="vbadge vbadge-red" id="vn-anomalyalerts-badge" style="display:none">0</span>';
      var anchor = q('vn-cardcosting') || q('vn-mamsalaryaudit') || q('vn-audit');
      if (anchor && anchor.parentNode === sub) {
        sub.insertBefore(item, anchor.nextSibling);
      } else {
        sub.appendChild(item);
      }
    }
  }

  function updateNavBadge() {
    var b = q('vn-anomalyalerts-badge');
    if (!b || !state.lastReport) return;
    var sum = state.lastReport.summary;
    var count = sum.critical > 0 ? sum.critical : sum.open;
    if (count > 0) {
      b.style.display = 'inline-block';
      b.textContent = sum.critical > 0 ? (sum.critical + '!') : String(sum.open);
      b.className = 'vbadge ' + (sum.critical > 0 ? 'vbadge-red' : 'vbadge-amber');
    } else {
      b.style.display = 'none';
    }
  }

  function makePage() {
    if (typeof document === 'undefined' || q('page-anomalyalerts')) return;
    var pg = document.createElement('div');
    pg.id = 'page-anomalyalerts';
    pg.className = 'page';
    var host = document.querySelector('.content') || (q('page-cmd') && q('page-cmd').parentNode) || document.body;
    host.appendChild(pg);
  }

  function filteredAlerts(rep) {
    var qStr = norm(state.search);
    return (rep.alerts || []).filter(function (a) {
      if (state.severityFilter === 'RESOLVED') {
        if (!a.dismissed) return false;
      } else if (state.severityFilter !== 'ALL') {
        if (a.dismissed || a.severity !== state.severityFilter) return false;
      }
      if (state.ruleFilter !== 'ALL' && a.rule !== state.ruleFilter) return false;
      if (qStr) {
        var hay = norm([a.empId, a.name, a.category, a.ruleLabel, a.detail, a.metric].join(' '));
        if (hay.indexOf(qStr) < 0) return false;
      }
      return true;
    });
  }

  function render() {
    makePage();
    var pg = q('page-anomalyalerts');
    if (!pg) return;
    var rep = runScan();
    var sum = rep.summary;
    var sheets = getComplianceSheets();
    var list = filteredAlerts(rep);

    var monthOpts = sheets.map(function (s) {
      var lbl = txt(s.month || s._key) + ' (' + s.rows.length + ' rows)';
      return '<option value="' + esc(s._key) + '"' + (state.sourceMode === 'ERP' && s._key === state.selectedMonthKey ? ' selected' : '') + '>' + esc(lbl) + '</option>';
    }).join('');
    if (state.uploaded) {
      monthOpts = '<option value="__UPLOAD__"' + (state.sourceMode === 'UPLOAD' ? ' selected' : '') + '>📄 ' + esc(state.uploaded.month) + ' (' + state.uploaded.rows.length + ' rows)</option>' + monthOpts;
    }

    var ruleOpts = '<option value="ALL">All Rules (' + sum.open + ' open)</option>' + Object.keys(RULE_META).map(function (rk) {
      var cnt = sum.byRule[rk] || 0;
      return '<option value="' + rk + '"' + (state.ruleFilter === rk ? ' selected' : '') + '>' + esc(RULE_META[rk].label) + ' (' + cnt + ')</option>';
    }).join('');

    var settingsHtml = state.showSettings ? (
      '<div class="aaa-settings">' +
        '<div class="aaa-field"><label>High OT Limit (hrs)</label><input type="number" id="aaaCfgOt" value="' + esc(state.settings.otHoursLimit) + '" min="1"></div>' +
        '<div class="aaa-field"><label>MoM Salary Jump (₹)</label><input type="number" id="aaaCfgJumpAmt" value="' + esc(state.settings.salaryJumpAmount) + '" min="500"></div>' +
        '<div class="aaa-field"><label>MoM Salary Jump (%)</label><input type="number" id="aaaCfgJumpPct" value="' + esc(state.settings.salaryJumpPct) + '" min="5"></div>' +
        '<div class="aaa-field"><label>Large Diff. Threshold (₹)</label><input type="number" id="aaaCfgDiff" value="' + esc(state.settings.diffThreshold) + '" min="100"></div>' +
        '<div class="aaa-field"><label>Advance % of Gross</label><input type="number" id="aaaCfgAdvPct" value="' + esc(state.settings.advancePctLimit) + '" min="10" max="100"></div>' +
        '<div class="aaa-field"><label>EPS Age Cutoff (yrs)</label><input type="number" id="aaaCfgAge" value="' + esc(state.settings.ageAlertThreshold) + '" min="40" max="75"></div>' +
        '<div><button type="button" class="aaa-btn aaa-btn-pri" id="aaaSaveCfg" style="width:100%;justify-content:center">Save &amp; Re-Scan</button></div>' +
      '</div>'
    ) : '';

    var tableRowsHtml = list.map(function (a, i) {
      var pillClass = a.dismissed ? 'RESOLVED' : a.severity;
      var pillText = a.dismissed ? 'REVIEWED' : a.severity;
      return (
        '<tr class="' + (a.dismissed ? 'is-done' : '') + '">' +
          '<td>' + (i + 1) + '</td>' +
          '<td><span class="aaa-pill ' + pillClass + '">' + esc(pillText) + '</span></td>' +
          '<td><b>' + esc(a.icon + ' ' + a.ruleLabel) + '</b></td>' +
          '<td style="font-family:monospace;font-weight:700">' + esc(a.empId) + '</td>' +
          '<td><b>' + esc(a.name) + '</b><div style="font-size:10.5px;color:#64748b">' + esc(a.category) + '</div></td>' +
          '<td><b style="white-space:nowrap">' + esc(a.metric) + '</b></td>' +
          '<td style="text-align:right;font-weight:700;white-space:nowrap">' + (a.amount > 0 ? fmtMoney(a.amount) : '—') + '</td>' +
          '<td style="max-width:300px">' + esc(a.detail) + '<div style="font-size:11px;color:#475569;margin-top:2px">👉 ' + esc(a.suggestion) + '</div></td>' +
          '<td style="white-space:nowrap"><button type="button" class="aaa-btn" style="height:28px;font-size:11px" data-aaa-toggle="' + esc(a.fp) + '">' + (a.dismissed ? 'Restore' : '✓ Mark OK') + '</button></td>' +
        '</tr>'
      );
    }).join('');

    pg.innerHTML =
      '<div class="aaa-head">' +
        '<div>' +
          '<h1 class="aaa-title">🚨 Automated Anomaly Alerts</h1>' +
          '<div class="aaa-sub">Auto-scans <b>' + esc(rep.month) + '</b> · ' + rep.scannedRows + ' payroll rows &amp; ' + rep.masterCount + ' Employee Master records (fraud, duplicate Bank/PF/ESIC, missing IFSC, MoM jump, OT, DOL &amp; statutory gaps)</div>' +
        '</div>' +
        '<div class="aaa-actions">' +
          '<input type="file" id="aaaFileIn" accept=".xlsx,.xls,.csv" style="display:none">' +
          '<button type="button" class="aaa-btn" id="aaaUploadBtn">📤 Scan Excel/CSV</button>' +
          '<button type="button" class="aaa-btn" id="aaaCfgBtn">⚙️ Rules</button>' +
          '<button type="button" class="aaa-btn" id="aaaRescanBtn">🔄 Re-Scan</button>' +
          '<button type="button" class="aaa-btn aaa-btn-ok" id="aaaExportBtn">⬇️ Export Excel</button>' +
        '</div>' +
      '</div>' +
      '<div class="aaa-kpis">' +
        '<div class="aaa-kpi crit"><div class="aaa-kpi-lbl">Critical Alerts</div><div class="aaa-kpi-val">' + sum.critical + '</div></div>' +
        '<div class="aaa-kpi high"><div class="aaa-kpi-lbl">High Risk</div><div class="aaa-kpi-val">' + sum.high + '</div></div>' +
        '<div class="aaa-kpi warn"><div class="aaa-kpi-lbl">Warnings</div><div class="aaa-kpi-val">' + sum.warning + '</div></div>' +
        '<div class="aaa-kpi risk"><div class="aaa-kpi-lbl">At-Risk Amount</div><div class="aaa-kpi-val">' + fmtMoney(sum.atRiskAmount) + '</div></div>' +
        '<div class="aaa-kpi ok"><div class="aaa-kpi-lbl">Reviewed / OK</div><div class="aaa-kpi-val">' + sum.resolved + '</div></div>' +
      '</div>' +
      settingsHtml +
      '<div class="aaa-bar">' +
        '<div class="aaa-tabs">' +
          '<button type="button" class="aaa-tab' + (state.severityFilter === 'ALL' ? ' active' : '') + '" data-aaa-sev="ALL">All (' + sum.total + ')</button>' +
          '<button type="button" class="aaa-tab' + (state.severityFilter === 'CRITICAL' ? ' active' : '') + '" data-aaa-sev="CRITICAL">Critical (' + sum.critical + ')</button>' +
          '<button type="button" class="aaa-tab' + (state.severityFilter === 'HIGH' ? ' active' : '') + '" data-aaa-sev="HIGH">High (' + sum.high + ')</button>' +
          '<button type="button" class="aaa-tab' + (state.severityFilter === 'WARNING' ? ' active' : '') + '" data-aaa-sev="WARNING">Warning (' + sum.warning + ')</button>' +
          '<button type="button" class="aaa-tab' + (state.severityFilter === 'RESOLVED' ? ' active' : '') + '" data-aaa-sev="RESOLVED">Reviewed (' + sum.resolved + ')</button>' +
        '</div>' +
        '<div class="aaa-filters">' +
          (monthOpts ? '<select class="aaa-select" id="aaaMonthSel" style="width:190px">' + monthOpts + '</select>' : '') +
          '<select class="aaa-select" id="aaaRuleSel" style="width:210px">' + ruleOpts + '</select>' +
          '<input type="text" class="aaa-input" id="aaaSearch" style="width:190px" placeholder="Search ID, name, issue..." value="' + esc(state.search) + '">' +
        '</div>' +
      '</div>' +
      '<div class="aaa-tbl-wrap">' +
        (list.length
          ? '<table class="aaa-tbl"><thead><tr><th>#</th><th>Severity</th><th>Rule</th><th>Emp. ID</th><th>Employee</th><th>Metric</th><th style="text-align:right">Amount</th><th>Issue &amp; Action</th><th>Status</th></tr></thead><tbody>' + tableRowsHtml + '</tbody></table>'
          : '<div class="aaa-empty"><div style="font-size:32px">' + (rep.scannedRows || rep.masterCount ? '✅' : '📂') + '</div><b>' + (rep.scannedRows || rep.masterCount ? 'No matching anomalies found!' : 'No payroll sheet loaded yet') + '</b><span>' + (rep.scannedRows || rep.masterCount ? 'Sabhi checks clean hain ya active filter me koi alert nahi hai.' : 'Mam → Compliance me sheet upload karo ya upar "Scan Excel/CSV" button dabao.') + '</span></div>'
        ) +
      '</div>';

    bindEvents(pg);
  }

  function bindEvents(pg) {
    var uploadBtn = q('aaaUploadBtn');
    var fileIn = q('aaaFileIn');
    if (uploadBtn && fileIn) {
      uploadBtn.onclick = function () { fileIn.click(); };
      fileIn.onchange = function (ev) {
        var f = ev.target.files && ev.target.files[0];
        if (!f || !root.XLSX) return;
        var reader = new FileReader();
        reader.onload = function (e) {
          try {
            state.uploaded = parseUploadedSheetBuffer(root.XLSX, e.target.result, f.name);
            state.sourceMode = 'UPLOAD';
            render();
          } catch (err) {
            console.error('Anomaly scan upload error:', err);
          }
        };
        reader.readAsArrayBuffer(f);
      };
    }
    var cfgBtn = q('aaaCfgBtn');
    if (cfgBtn) cfgBtn.onclick = function () { state.showSettings = !state.showSettings; render(); };
    var saveBtn = q('aaaSaveCfg');
    if (saveBtn) {
      saveBtn.onclick = function () {
        state.settings = normalizeSettings({
          otHoursLimit: toNum(q('aaaCfgOt') && q('aaaCfgOt').value),
          salaryJumpAmount: toNum(q('aaaCfgJumpAmt') && q('aaaCfgJumpAmt').value),
          salaryJumpPct: toNum(q('aaaCfgJumpPct') && q('aaaCfgJumpPct').value),
          diffThreshold: toNum(q('aaaCfgDiff') && q('aaaCfgDiff').value),
          advancePctLimit: toNum(q('aaaCfgAdvPct') && q('aaaCfgAdvPct').value),
          ageAlertThreshold: toNum(q('aaaCfgAge') && q('aaaCfgAge').value)
        });
        saveSettings();
        state.showSettings = false;
        render();
      };
    }
    var rescan = q('aaaRescanBtn');
    if (rescan) rescan.onclick = function () { render(); };
    var expBtn = q('aaaExportBtn');
    if (expBtn) {
      expBtn.onclick = function () {
        if (!root.XLSX || !state.lastReport) return;
        var wb = buildExportWorkbook(root.XLSX, state.lastReport);
        var safeM = txt(state.lastReport.month).replace(/[^a-zA-Z0-9_\-]/g, '_') || 'Report';
        root.XLSX.writeFile(wb, 'ATPL_Anomaly_Alerts_' + safeM + '.xlsx');
      };
    }
    var mSel = q('aaaMonthSel');
    if (mSel) {
      mSel.onchange = function () {
        if (mSel.value === '__UPLOAD__') state.sourceMode = 'UPLOAD';
        else { state.sourceMode = 'ERP'; state.selectedMonthKey = mSel.value; }
        render();
      };
    }
    var rSel = q('aaaRuleSel');
    if (rSel) rSel.onchange = function () { state.ruleFilter = rSel.value; render(); };
    var sIn = q('aaaSearch');
    if (sIn) {
      sIn.oninput = function () {
        state.search = sIn.value;
        var pos = sIn.selectionStart;
        render();
        var next = q('aaaSearch');
        if (next) { next.focus(); try { next.setSelectionRange(pos, pos); } catch (_) {} }
      };
    }
    pg.querySelectorAll('[data-aaa-sev]').forEach(function (btn) {
      btn.onclick = function () { state.severityFilter = btn.getAttribute('data-aaa-sev'); render(); };
    });
    pg.querySelectorAll('[data-aaa-toggle]').forEach(function (btn) {
      btn.onclick = function () {
        var fp = btn.getAttribute('data-aaa-toggle');
        if (state.dismissed[fp]) delete state.dismissed[fp];
        else state.dismissed[fp] = new Date().toISOString();
        saveDismissed();
        render();
      };
    });
  }

  function maybeShowSessionToast() {
    if (typeof document === 'undefined' || !state.lastReport) return;
    var crit = state.lastReport.summary.critical;
    if (crit <= 0) return;
    try {
      if (sessionStorage.getItem(TOAST_SEEN_KEY) === '1') return;
      sessionStorage.setItem(TOAST_SEEN_KEY, '1');
    } catch (_) {}
    if (q('aaaToast')) return;
    var toast = document.createElement('div');
    toast.id = 'aaaToast';
    toast.innerHTML =
      '<div style="flex:1"><div style="font-weight:800;font-size:13px">🚨 ' + crit + ' Critical Payroll Anomal' + (crit === 1 ? 'y' : 'ies') + '</div>' +
      '<div style="font-size:11.5px;color:#cbd5e1;margin-top:2px">Duplicate Bank/ID, DOL conflict ya negative net mila hai.</div></div>' +
      '<button type="button" id="aaaToastGo" style="background:#ef4444;color:#fff">Check</button>' +
      '<button type="button" id="aaaToastX" style="background:#334155;color:#fff">✕</button>';
    document.body.appendChild(toast);
    var goBtn = q('aaaToastGo'), xBtn = q('aaaToastX');
    if (goBtn) goBtn.onclick = function () { toast.remove(); if (typeof root.goPage === 'function') root.goPage('anomalyalerts'); };
    if (xBtn) xBtn.onclick = function () { toast.remove(); };
  }

  function patchGo() {
    if (typeof root === 'undefined' || typeof root.goPage !== 'function' || root.goPage.__aaaWrapped) return;
    var orig = root.goPage;
    function wrapped(name) {
      var r = orig.apply(this, arguments);
      if (name === 'anomalyalerts') {
        ensureNav();
        makePage();
        var vn = q('vn-anomalyalerts');
        if (vn) vn.classList.add('active');
        var pg = q('page-anomalyalerts');
        if (pg) pg.classList.add('active');
        render();
      }
      return r;
    }
    wrapped.__aaaWrapped = true;
    wrapped.__original = orig;
    root.goPage = wrapped;
  }

  function boot() {
    if (typeof document === 'undefined') return;
    addCss();
    ensureNav();
    makePage();
    patchGo();
    setTimeout(function () {
      ensureNav();
      patchGo();
      runScan();
      maybeShowSessionToast();
    }, 1100);
  }

  var api = {
    version: VERSION,
    DEFAULT_RULES: DEFAULT_RULES,
    RULE_META: RULE_META,
    scanAnomalies: scanAnomalies,
    computeSummary: computeSummary,
    parseUploadedSheetBuffer: parseUploadedSheetBuffer,
    buildExportWorkbook: buildExportWorkbook,
    runScan: runScan,
    render: render
  };

  if (root && typeof window !== 'undefined' && root === window) {
    root.ATPLAnomalyAlertsV1 = api;
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', boot, { once: true });
    } else {
      boot();
    }
  }
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})(typeof window !== 'undefined' ? window : globalThis);
