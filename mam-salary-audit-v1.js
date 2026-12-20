/* ATPL MAM Salary Audit V1
   Dedicated standalone Card-Wise MAM Attendance & Salary Audit module.
   Features:
   1. Employee Multi-Place / Multi-Entry Audit (e.g. Raju Kumar 3 places -> ₹25,925: verifies all entries added, no entry skipped, exact + Excel SUM formula check).
   2. Advance Deduction & Section Block Inclusion Audit (e.g. Ring ₹1,54,830: verifies Adv deducted accurately + all employees in block included).
   3. Card Grand Total vs Side Total Match (verifies sum of all employees' totals matches Sheet Grand Total & Side Total Amt. with clear MATCHED / MISMATCH verdict).
   4. Card-Wise Master Summary, Row Math Check (1..31 Days & Salry/30*Days or Rate*Qty), Search/Filters, and Excel Audit Export.
   100% isolated from All Files and existing sync pipelines.
*/
(function (root) {
  'use strict';

  var VERSION = '2026.12.20-mam-salary-audit-v1';
  if (root && typeof window !== 'undefined' && root === window && root.__ATPL_MAM_SALARY_AUDIT_V1__ === VERSION) {
    return;
  }
  if (root && typeof window !== 'undefined' && root === window) {
    root.__ATPL_MAM_SALARY_AUDIT_V1__ = VERSION;
  }

  // ---------------- Pure Formatting & Math Helpers ----------------
  function cleanText(v) {
    return v == null ? '' : String(v).replace(/\s+/g, ' ').trim();
  }

  function normHeader(v) {
    return cleanText(v).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  }

  function normName(v) {
    return cleanText(v).toLowerCase().replace(/[^a-z0-9]+/g, '');
  }

  function normCode(v) {
    var s = cleanText(v).toUpperCase().replace(/\s+/g, '');
    if (!s || s === '-' || s === 'NA' || s === 'N/A' || s === 'NIL' || /^TEMP/i.test(s)) return '';
    if (/^\d+\.0+$/.test(s)) s = s.replace(/\.0+$/, '');
    return s;
  }

  function toNum(v) {
    if (v == null || v === '') return null;
    if (typeof v === 'number') return isFinite(v) ? v : null;
    var s = String(v).replace(/[₹,\s]/g, '').trim();
    if (!s || s === '-' || s === '--') return null;
    if (!/^[+-]?\d+(\.\d+)?$/.test(s)) return null;
    var n = parseFloat(s);
    return isFinite(n) ? n : null;
  }

  function round2(n) {
    return Math.round((Number(n) || 0) * 100) / 100;
  }

  function round0(n) {
    return Math.round(Number(n) || 0);
  }

  function fmtMoney(v) {
    if (v == null || !isFinite(Number(v))) return '—';
    var n = Number(v);
    var sign = n < 0 ? '-' : '';
    var abs = Math.abs(n);
    var hasDec = Math.abs(abs - Math.round(abs)) > 0.009;
    try {
      return sign + '₹' + abs.toLocaleString('en-IN', {
        minimumFractionDigits: hasDec ? 2 : 0,
        maximumFractionDigits: 2
      });
    } catch (_) {
      return sign + '₹' + abs.toFixed(hasDec ? 2 : 0);
    }
  }

  function fmtSignedDiff(v) {
    if (v == null || !isFinite(Number(v))) return '—';
    var n = round2(v);
    if (Math.abs(n) < 0.005) return '₹0';
    return (n > 0 ? '+' : '') + fmtMoney(n);
  }

  function colToLetters(colIdx) {
    var c = Number(colIdx);
    if (!isFinite(c) || c < 0) return '';
    var s = '';
    var n = c + 1;
    while (n > 0) {
      var rem = (n - 1) % 26;
      s = String.fromCharCode(65 + rem) + s;
      n = Math.floor((n - 1) / 26);
    }
    return s;
  }

  function lettersToCol(letters) {
    var s = String(letters || '').toUpperCase().replace(/[^A-Z]/g, '');
    var n = 0;
    for (var i = 0; i < s.length; i++) {
      n = n * 26 + (s.charCodeAt(i) - 64);
    }
    return n - 1;
  }

  function parseFormulaRefs(formulaStr, targetColIdx) {
    var f = cleanText(formulaStr);
    if (!f) return { hasFormula: false, formula: '', targetColRows: [], foreignColRefs: [], crossColRanges: [] };
    var targetLetter = colToLetters(targetColIdx);
    var cleaned = f.replace(/(?:'[^']+'|[A-Za-z0-9_]+)!/g, '').replace(/\$/g, '').toUpperCase();
    var rowSet = {};
    var foreignCols = {};
    var crossColRanges = [];

    var rangeRe = /([A-Z]{1,3})(\d+)\s*:\s*([A-Z]{1,3})(\d+)/g;
    var stripped = cleaned.replace(rangeRe, function (_full, c1, r1Str, c2, r2Str) {
      var r1 = parseInt(r1Str, 10);
      var r2 = parseInt(r2Str, 10);
      var lo = Math.min(r1, r2);
      var hi = Math.max(r1, r2);
      if (hi - lo > 50000) hi = lo;
      if (c1 === targetLetter && c2 === targetLetter) {
        for (var r = lo; r <= hi; r++) rowSet[r] = true;
      } else {
        crossColRanges.push(c1 + r1Str + ':' + c2 + r2Str);
        var idx1 = lettersToCol(c1);
        var idx2 = lettersToCol(c2);
        var tIdx = targetColIdx;
        if (Math.min(idx1, idx2) <= tIdx && tIdx <= Math.max(idx1, idx2)) {
          for (var rr = lo; rr <= hi; rr++) rowSet[rr] = true;
        }
      }
      return ' ';
    });

    var cellRe = /\b([A-Z]{1,3})(\d+)\b/g;
    var m;
    while ((m = cellRe.exec(stripped)) !== null) {
      var col = m[1];
      var row = parseInt(m[2], 10);
      if (col === targetLetter) {
        rowSet[row] = true;
      } else {
        foreignCols[col + row] = true;
      }
    }

    return {
      hasFormula: true,
      formula: '=' + f.replace(/^=/, ''),
      targetColRows: Object.keys(rowSet).map(Number).sort(function (a, b) { return a - b; }),
      foreignColRefs: Object.keys(foreignCols),
      crossColRanges: crossColRanges
    };
  }

  function inferMonthDaysFromName(name) {
    var s = cleanText(name).toLowerCase();
    if (!s) return null;
    if (/(jan|january)/.test(s)) return 31;
    if (/(feb|february)/.test(s)) {
      var ym = s.match(/\b(20\d\d)\b/);
      if (ym) {
        var yr = parseInt(ym[1], 10);
        return (yr % 4 === 0 && (yr % 100 !== 0 || yr % 400 === 0)) ? 29 : 28;
      }
      return 28;
    }
    if (/(mar|march)/.test(s)) return 31;
    if (/(apr|april)/.test(s)) return 30;
    if (/\bmay\b/.test(s)) return 31;
    if (/(jun|june)/.test(s)) return 30;
    if (/(jul|july)/.test(s)) return 31;
    if (/(aug|august)/.test(s)) return 31;
    if (/(sep|sept|september)/.test(s)) return 30;
    if (/(oct|october)/.test(s)) return 31;
    if (/(nov|november)/.test(s)) return 30;
    if (/(dec|december)/.test(s)) return 31;
    return null;
  }

  function isTotalLabel(v) {
    var h = normHeader(v);
    if (!h) return false;
    return /^(grand\s*total|sub\s*total|subtotal|card\s*total|net\s*total|final\s*total|total|g\s*total)$/.test(h);
  }

  function isGrandTotalLabel(v) {
    var h = normHeader(v);
    if (!h) return false;
    return /(grand\s*total|g\s*total|card\s*total|net\s*payable|final\s*total)/.test(h);
  }

  function extractCardTag(headerText) {
    var s = cleanText(headerText);
    if (!s) return '';
    var m = s.match(/card\s*(?:no\.?|number|#|-)?\s*0*(\d+)/i);
    if (m) return 'CARD_' + m[1];
    var m2 = s.match(/^card[-_\s]*([a-z0-9]+)/i);
    if (m2) return 'CARD_' + m2[1].toUpperCase();
    return '';
  }

  function pickCardLabel(sheetName, nameHeaderText, idx) {
    var sn = cleanText(sheetName);
    var nh = cleanText(nameHeaderText);
    var mNh = nh.match(/card\s*(?:no\.?|number|#|-)?\s*0*(\d+)(?:\s+(.+))?/i);
    var mSn = sn.match(/card\s*(?:no\.?|number|#|-)?\s*0*(\d+)/i);
    if (mSn) {
      var n = parseInt(mSn[1], 10);
      return 'Card No. ' + (n < 10 ? '0' + n : String(n));
    }
    if (mNh) {
      var n2 = parseInt(mNh[1], 10);
      var suffix = mNh[2] ? ' (' + cleanText(mNh[2]) + ')' : '';
      return 'Card No. ' + (n2 < 10 ? '0' + n2 : String(n2)) + suffix;
    }
    if (sn && !/^sheet\s*\d*$/i.test(sn)) return sn;
    if (nh && !/^(name|emp name|employee name)$/i.test(nh)) return nh;
    return 'Card ' + (idx + 1);
  }

  function readCellRaw(ws, r, c, XLSXLib) {
    var addr = XLSXLib.utils.encode_cell({ r: r, c: c });
    var cell = ws[addr];
    if (!cell) return { text: '', num: null, formula: '' };
    var formula = cell.f ? String(cell.f).trim() : '';
    var numVal = typeof cell.v === 'number' && isFinite(cell.v) ? cell.v : null;
    var txtVal = '';
    if (cell.w != null && cleanText(cell.w) !== '') {
      txtVal = cleanText(cell.w);
    } else if (cell.v != null) {
      txtVal = cleanText(cell.v);
    }
    if (numVal == null && txtVal) {
      var p = toNum(txtVal);
      if (p != null) numVal = p;
    }
    if (numVal == null && cell.w != null) {
      var wn = toNum(cell.w);
      if (wn != null) numVal = wn;
    }
    return { text: txtVal, num: numVal, formula: formula };
  }

  function matchHeaderAtRow(ws, r, maxC, XLSXLib) {
    var codeCol = -1;
    var nameCol = -1;
    var locCol = -1;
    var daysCol = -1;
    var salCol = -1;
    var advCol = -1;
    var netCol = -1;
    var totalCandidates = [];
    var netCandidates = [];
    var dayCols = [];
    var nameHeaderText = '';

    for (var c = 0; c <= maxC; c++) {
      var cell = readCellRaw(ws, r, c, XLSXLib);
      var rawTxt = cell.text;
      if (!rawTxt) continue;
      var h = normHeader(rawTxt);

      if (/^(?:[1-9]|[12]\d|3[01])$/.test(rawTxt)) {
        dayCols.push({ day: parseInt(rawTxt, 10), col: c });
        continue;
      }
      if (codeCol < 0 && (h === 'code' || h === 'emp code' || h === 'empcode' || h === 'e code' || h === 'id' || h === 'employee code')) {
        codeCol = c;
        continue;
      }
      if (nameCol < 0 && (
        /^card\s*(no|number|#)?\s*\d*/.test(h) ||
        h === 'name' || h === 'emp name' || h === 'employee name' || h === 'staff name' || h === 'worker name' || h === 'worker'
      )) {
        nameCol = c;
        nameHeaderText = rawTxt;
        continue;
      }
      if (locCol < 0 && (
        h === 'loctation' || h === 'location' || h === 'loc' || h === 'machine' || h === 'dept' || h === 'department' || h === 'work location' || h === 'place'
      )) {
        locCol = c;
        continue;
      }
      if (daysCol < 0 && (h === 'days' || h === 'day' || h === 'total days' || h === 'working days' || h === 'present' || h === 'p days' || h === 'wd' || h === 'qty')) {
        daysCol = c;
        continue;
      }
      if (salCol < 0 && (h === 'salry' || h === 'salary' || h === 'rate' || h === 'sal' || h === 'wage' || h === 'basic')) {
        salCol = c;
        continue;
      }
      if (advCol < 0 && (h === 'adv' || h === 'advance' || h === 'adv amt' || h === 'advance amt')) {
        advCol = c;
        continue;
      }
      if (h === 'total amot' || h === 'total amount' || h === 'total amt' || h === 'net' || h === 'net amt' || h === 'net amount' || h === 'net payable' || h === 'final amount' || h === 'payable') {
        netCandidates.push({ col: c, h: h });
        continue;
      }
      if (h === 'total' || h === 'gross' || h === 'earning' || h === 'amount' || h === 'amt' || h === 'total earning' || h === 'gross total') {
        totalCandidates.push({ col: c, h: h });
        continue;
      }
    }

    // Disambiguate duplicate "Total" columns (e.g. AI="Total" [Days before Salry], AK="Total" [Salary after Salry])
    if (daysCol < 0 && salCol >= 0 && totalCandidates.length >= 2) {
      var beforeSal = totalCandidates.filter(function (t) { return t.col < salCol; });
      if (beforeSal.length) {
        daysCol = beforeSal[beforeSal.length - 1].col;
      }
    } else if (daysCol < 0 && salCol >= 0 && totalCandidates.length === 1 && totalCandidates[0].col < salCol && netCandidates.length > 0) {
      daysCol = totalCandidates[0].col;
    }

    var totalCol = -1;
    if (salCol >= 0) {
      var afterSal = totalCandidates.filter(function (t) { return t.col > salCol; });
      if (afterSal.length) {
        totalCol = afterSal[0].col;
      }
    }
    if (totalCol < 0) {
      var nonDaysTotals = totalCandidates.filter(function (t) { return t.col !== daysCol; });
      if (nonDaysTotals.length) totalCol = nonDaysTotals[0].col;
    }
    if (totalCol < 0 && netCandidates.length) {
      totalCol = netCandidates[0].col;
    }

    if (netCandidates.length) {
      var afterTotalOrAdv = netCandidates.filter(function (t) {
        return t.col !== totalCol && (advCol < 0 || t.col > advCol || t.col > totalCol);
      });
      if (afterTotalOrAdv.length) {
        netCol = afterTotalOrAdv[afterTotalOrAdv.length - 1].col;
      } else {
        var nonPrimary = netCandidates.filter(function (t) { return t.col !== totalCol; });
        if (nonPrimary.length) netCol = nonPrimary[nonPrimary.length - 1].col;
      }
    }

    if (totalCol < 0) return null;
    if (nameCol < 0 && codeCol >= 0 && codeCol + 1 < totalCol) {
      nameCol = codeCol + 1;
      nameHeaderText = readCellRaw(ws, r, nameCol, XLSXLib).text;
    }

    var hasIdentity = nameCol >= 0 || codeCol >= 0 || locCol >= 0;
    var hasSalaryStructure = daysCol >= 0 || salCol >= 0 || dayCols.length >= 10 || (codeCol >= 0 && nameCol >= 0);
    if (!hasIdentity || !hasSalaryStructure) return null;

    return {
      row: r,
      code: codeCol,
      name: nameCol,
      loc: locCol,
      days: daysCol,
      salary: salCol,
      total: totalCol,
      adv: advCol,
      net: netCol,
      dayCols: dayCols,
      nameHeaderText: nameHeaderText
    };
  }

  // ---------------- Core Audit Logic for One Card Block ----------------
  function inferBestMonthDays(rows, fileName, sheetName, overrideMonthDays) {
    var ov = Number(overrideMonthDays);
    if (isFinite(ov) && ov >= 20 && ov <= 31) return ov;
    var byName = inferMonthDaysFromName(sheetName) || inferMonthDaysFromName(fileName);
    var monthlyRows = rows.filter(function (r) {
      return !r.isZeroBlank && r.salary != null && r.salary >= 500 && r.days != null && r.days > 0 && r.total != null && r.total > 0;
    });
    if (!monthlyRows.length) return byName || 30;
    var candidates = [30, 31, 28, 29];
    var bestMd = byName || 30;
    var bestScore = Infinity;
    candidates.forEach(function (md) {
      var err = 0;
      for (var i = 0; i < monthlyRows.length; i++) {
        var r = monthlyRows[i];
        err += Math.abs((r.days * r.salary) / md - r.total);
      }
      if (byName && md === byName) err -= 0.01;
      if (err < bestScore) {
        bestScore = err;
        bestMd = md;
      }
    });
    return bestMd;
  }

  function evaluateToleranceStatus(diff, tolerance, forceError) {
    if (forceError) return 'ERROR';
    var absD = Math.abs(Number(diff) || 0);
    if (absD < 0.01) return 'EXACT';
    if (absD <= tolerance + 0.0001) return 'ROUNDING_OK';
    return 'ERROR';
  }

  // Find if a strict subset of rows matches sheetVal (to detect missed entry even without Excel formulas!)
  function detectSubsetMiss(rows, targetVal, useNet) {
    if (!rows || rows.length < 2 || rows.length > 18) return null;
    var vals = rows.map(function (r) {
      var base = r.expectedRowTotal != null ? r.expectedRowTotal : (r.total || 0);
      if (useNet) {
        if (r.net != null) return r.net;
        if (r.adv != null) return base - r.adv;
      }
      return base;
    });
    // First check single missed row (most common case: 3 me se 2 add hui!)
    for (var i = 0; i < rows.length; i++) {
      var sumWithoutI = 0;
      for (var j = 0; j < rows.length; j++) {
        if (j !== i) sumWithoutI += vals[j];
      }
      if (Math.abs(sumWithoutI - targetVal) <= 2.5) {
        return [rows[i]];
      }
    }
    return null;
  }

  function finalizeCardBlock(block, opts) {
    opts = opts || {};
    var tolerance = opts.tolerance != null && isFinite(Number(opts.tolerance)) ? Math.max(0, Number(opts.tolerance)) : 20;
    var monthDays = inferBestMonthDays(block.detailRows, opts.fileName, block.sheetName, opts.monthDays);

    // 1. Evaluate Row-Level Math & Advance Math
    var rowIssues = [];
    var advanceChecks = [];
    for (var i = 0; i < block.detailRows.length; i++) {
      var row = block.detailRows[i];
      row.monthDays = monthDays;
      row.daySumDiff = null;
      row.expectedRowExact = null;
      row.expectedRowTotal = null;
      row.rowTotalDiff = null;
      row.rowIssues = [];
      row.advStatus = null;
      row.advNote = '';

      if (row.isZeroBlank) continue;

      if (row.hasDailyEntries && row.days != null) {
        var dDiff = round2(row.days - row.daySum1to31);
        row.daySumDiff = dDiff;
        if (Math.abs(dDiff) > 0.05) {
          row.rowIssues.push('Days mismatch: Col Total/Days=' + row.days + ' vs 1..31 Sum=' + round2(row.daySum1to31) + ' (' + (dDiff > 0 ? '+' : '') + dDiff + ')');
        }
      }

      if (row.days != null && row.salary != null && row.salary > 0 && row.hasTotalValue) {
        var exact = row.salary >= 500
          ? (row.days * row.salary) / monthDays
          : (row.days * row.salary);
        row.expectedRowExact = exact;
        row.expectedRowTotal = round2(exact);
        row.rowTotalDiff = round2(row.total - exact);
        if (Math.abs(row.rowTotalDiff) > 2) {
          row.rowIssues.push('Row Total mismatch: Sheet=' + fmtMoney(row.total) + ' vs Expected=' + fmtMoney(round0(exact)) + ' (Diff ' + fmtSignedDiff(row.rowTotalDiff) + ')');
        }
      } else if (row.hasTotalValue) {
        row.expectedRowExact = row.total;
        row.expectedRowTotal = row.total;
      }

      // Row-level Advance Check (when Adv or Net Total Amt. is present)
      var grossBase = row.expectedRowExact != null ? row.expectedRowExact : (row.total || 0);
      if ((row.adv != null && Math.abs(row.adv) > 0) || row.net != null) {
        var advAmt = row.adv || 0;
        var expectedNetDeducted = round2(grossBase - advAmt);
        var expectedNetAdded = round2(grossBase + advAmt);
        var actualNet = row.net;
        var advKind = 'DEDUCTED';
        var advOk = true;
        var advMsg = '';
        if (actualNet == null) {
          advOk = false;
          advKind = 'NO_NET_COL';
          advMsg = 'Adv ' + fmtMoney(advAmt) + ' diya hai par Total Amt. column blank hai';
        } else if (Math.abs(actualNet - expectedNetDeducted) <= 2) {
          advKind = 'DEDUCTED';
          advOk = true;
          advMsg = 'Adv -' + fmtMoney(advAmt) + ' deduct hokar Total Amt. ' + fmtMoney(actualNet) + ' sahi bana';
        } else if (Math.abs(actualNet - expectedNetAdded) <= 2 && advAmt > 0) {
          advKind = 'ADJUSTED_ADD';
          advOk = true;
          advMsg = 'Adv +' + fmtMoney(advAmt) + ' card head/adjustment add hokar ' + fmtMoney(actualNet) + ' bana';
        } else {
          advKind = 'ERROR';
          advOk = false;
          advMsg = 'Total Amt. mismatch: Gross ' + fmtMoney(round0(grossBase)) + ' - Adv ' + fmtMoney(advAmt) + ' = ' + fmtMoney(expectedNetDeducted) + ' expected, Sheet me ' + fmtMoney(actualNet);
          row.rowIssues.push(advMsg);
        }
        row.advStatus = advKind;
        row.advNote = advMsg;
        advanceChecks.push({
          rowNo: row.rowNo,
          code: row.code,
          name: row.name,
          loc: row.loc,
          section: row.section,
          gross: round2(row.total),
          adv: advAmt,
          expectedNetDeducted: expectedNetDeducted,
          sheetNet: actualNet,
          kind: advKind,
          ok: advOk,
          note: advMsg
        });
      }

      if (row.rowIssues.length) rowIssues.push(row);
    }

    // 2. Canonical Employee Grouping (handles multi-place entries across the card)
    var nameToUniqueCode = {};
    var nameCodeSet = {};
    var activeDetailRows = block.detailRows.filter(function (r) { return !r.isZeroBlank; });
    var inactiveBlankRows = block.detailRows.filter(function (r) { return r.isZeroBlank; });

    for (var j = 0; j < activeDetailRows.length; j++) {
      var dr = activeDetailRows[j];
      var nn = normName(dr.name);
      if (!nn || !dr.code) continue;
      if (!nameCodeSet[nn]) nameCodeSet[nn] = {};
      nameCodeSet[nn][dr.code] = true;
    }
    Object.keys(nameCodeSet).forEach(function (nn) {
      var codes = Object.keys(nameCodeSet[nn]);
      if (codes.length === 1) nameToUniqueCode[nn] = codes[0];
    });

    for (var k = 0; k < activeDetailRows.length; k++) {
      var dr2 = activeDetailRows[k];
      var effCode = dr2.code;
      if (!effCode && dr2.name && nameToUniqueCode[normName(dr2.name)]) {
        effCode = nameToUniqueCode[normName(dr2.name)];
      }
      dr2.empKey = effCode ? ('C:' + effCode) : ('N:' + normName(dr2.name));
    }

    var empMap = {};
    var empOrder = [];
    for (var a = 0; a < activeDetailRows.length; a++) {
      var ar = activeDetailRows[a];
      if (!empMap[ar.empKey]) {
        empMap[ar.empKey] = {
          empKey: ar.empKey,
          code: ar.code,
          name: ar.name,
          rows: [],
          grossExactSum: 0,
          grossDispSum: 0,
          advSum: 0,
          netExactSum: 0,
          netDispSum: 0
        };
        empOrder.push(ar.empKey);
      }
      var empRec = empMap[ar.empKey];
      if (!empRec.code && ar.code) empRec.code = ar.code;
      if (!empRec.name && ar.name) empRec.name = ar.name;
      empRec.rows.push(ar);

      var rowExactGross = ar.expectedRowExact != null ? ar.expectedRowExact : (ar.total || 0);
      var rowDispGross = ar.total || 0;
      var rowAdv = ar.adv || 0;
      var rowExactNet = ar.net != null ? ar.net : (rowExactGross - rowAdv);
      var rowDispNet = ar.net != null ? ar.net : (rowDispGross - rowAdv);

      empRec.grossExactSum += rowExactGross;
      empRec.grossDispSum += rowDispGross;
      empRec.advSum += rowAdv;
      empRec.netExactSum += rowExactNet;
      empRec.netDispSum += rowDispNet;
    }

    var detailByRowNo = {};
    for (var dIdx = 0; dIdx < block.detailRows.length; dIdx++) {
      detailByRowNo[block.detailRows[dIdx].rowNo] = block.detailRows[dIdx];
    }

    // 3. Classify Total Events -> Card Grand Total, Employee Subtotals, Section/Block Subtotals
    var totalEvents = block.totalEvents.slice();
    var allExactGrossSum = round2(activeDetailRows.reduce(function (s, r) {
      return s + (r.expectedRowExact != null ? r.expectedRowExact : (r.total || 0));
    }, 0));
    var allDispGrossSum = round2(activeDetailRows.reduce(function (s, r) { return s + (r.total || 0); }, 0));
    var allAdvSum = round2(activeDetailRows.reduce(function (s, r) { return s + (r.adv || 0); }, 0));
    var allExactNetSum = round2(activeDetailRows.reduce(function (s, r) {
      var g = r.expectedRowExact != null ? r.expectedRowExact : (r.total || 0);
      return s + (r.net != null ? r.net : (g - (r.adv || 0)));
    }, 0));
    var allDispNetSum = round2(activeDetailRows.reduce(function (s, r) {
      return s + (r.net != null ? r.net : ((r.total || 0) - (r.adv || 0)));
    }, 0));

    // Locate Card Grand Total row cleanly
    var grandTotalIdx = -1;
    for (var ti = totalEvents.length - 1; ti >= 0; ti--) {
      if (isGrandTotalLabel(totalEvents[ti].label)) {
        grandTotalIdx = ti;
        break;
      }
    }
    if (grandTotalIdx < 0 && totalEvents.length > 0) {
      for (var ti2 = totalEvents.length - 1; ti2 >= 0; ti2--) {
        var tev = totalEvents[ti2];
        var pbSum = round2((tev.precedingBlock || []).reduce(function (s, r) { return s + (r.total || 0); }, 0));
        var isBottomNoBlock = tev.precedingBlock.length === 0 && (tev.blankGapBefore >= 1 || tev.sheetNetTotal != null);
        var isBottomAfterGap = tev.blankGapBefore >= 1 && (tev.sheetNetTotal != null || (tev.sheetTotal != null && tev.sheetTotal >= allExactGrossSum * 0.5 && tev.sheetTotal > pbSum * 1.5));
        var refsMultiple = tev.formulaInfo && tev.formulaInfo.targetColRows.length >= 2 && tev.precedingBlock.length === 0;
        var lastEventLarge = (ti2 === totalEvents.length - 1) && tev.precedingBlock.length === 0 && tev.sheetTotal != null && tev.sheetTotal >= allExactGrossSum * 0.5;
        if (isBottomNoBlock || isBottomAfterGap || refsMultiple || lastEventLarge) {
          grandTotalIdx = ti2;
          break;
        }
      }
    }
    if (grandTotalIdx < 0 && totalEvents.length >= 2) {
      var lastTe = totalEvents[totalEvents.length - 1];
      if (lastTe.precedingBlock.length === 0 && lastTe.sheetTotal != null && lastTe.sheetTotal > 0) {
        grandTotalIdx = totalEvents.length - 1;
      }
    }

    var employeeSubtotals = [];
    var sectionSubtotals = [];
    var coveredRowNosByEmployeeSub = {};
    var coveredRowNosBySection = {};
    var subtotalRowCoverage = {};

    for (var tIdx = 0; tIdx < totalEvents.length; tIdx++) {
      if (tIdx === grandTotalIdx) continue;
      var te = totalEvents[tIdx];
      var grp = te.precedingBlock || [];
      if (!grp.length) continue;

      var empKeysInGrp = {};
      grp.forEach(function (r) { empKeysInGrp[r.empKey] = true; });
      var uniqueEmpKeys = Object.keys(empKeysInGrp);

      var blockGrossExact = round2(grp.reduce(function (s, r) {
        return s + (r.expectedRowExact != null ? r.expectedRowExact : (r.total || 0));
      }, 0));
      var blockGrossDisp = round2(grp.reduce(function (s, r) { return s + (r.total || 0); }, 0));
      var blockAdvSum = round2(grp.reduce(function (s, r) { return s + (r.adv || 0); }, 0));
      var blockNetExact = round2(grp.reduce(function (s, r) {
        var g = r.expectedRowExact != null ? r.expectedRowExact : (r.total || 0);
        return s + (r.net != null ? r.net : (g - (r.adv || 0)));
      }, 0));
      var blockNetDisp = round2(grp.reduce(function (s, r) {
        return s + (r.net != null ? r.net : ((r.total || 0) - (r.adv || 0)));
      }, 0));

      var blockRowSet = {};
      grp.forEach(function (r) { blockRowSet[r.rowNo] = true; });
      subtotalRowCoverage[te.rowNo] = grp.map(function (r) { return r.rowNo; });

      // Formula verification if Excel formulas exist
      var fInfo = te.formulaInfo || { hasFormula: false, formula: '', targetColRows: [], foreignColRefs: [], crossColRanges: [] };
      var missingFormulaRows = [];
      var extraFormulaRows = [];
      var formulaMismatchMsg = '';
      if (fInfo.hasFormula) {
        var fSet = {};
        fInfo.targetColRows.forEach(function (rn) { fSet[rn] = true; });
        grp.forEach(function (r) {
          if (!fSet[r.rowNo]) missingFormulaRows.push(r.rowNo);
        });
        fInfo.targetColRows.forEach(function (rn) {
          if (!blockRowSet[rn] && detailByRowNo[rn] && !detailByRowNo[rn].isZeroBlank) {
            extraFormulaRows.push(rn);
          }
        });
        if (missingFormulaRows.length) {
          formulaMismatchMsg = 'Formula ' + fInfo.formula + ' me Row ' + missingFormulaRows.join(', ') + ' miss ho gayi!';
        } else if (extraFormulaRows.length) {
          formulaMismatchMsg = 'Formula ' + fInfo.formula + ' me extra Row ' + extraFormulaRows.join(', ') + ' jud gayi!';
        }
      }

      if (uniqueEmpKeys.length === 1) {
        // ---- EMPLOYEE MULTI-PLACE SUBTOTAL ----
        var ek = uniqueEmpKeys[0];
        var empRecord = empMap[ek];
        grp.forEach(function (r) { coveredRowNosByEmployeeSub[r.rowNo] = te.rowNo; });

        var sheetVal = te.sheetTotal != null ? round2(te.sheetTotal) : 0;
        var expectedRef = blockAdvSum > 0 && Math.abs(sheetVal - blockNetExact) < Math.abs(sheetVal - blockGrossExact)
          ? blockNetExact
          : blockGrossExact;
        var diff = round2(sheetVal - expectedRef);
        // If displayed integer sum matches sheetVal even closer than exact, keep exact diff for audit clarity
        if (Math.abs(sheetVal - blockGrossDisp) < 0.01 && Math.abs(diff) <= 2) {
          diff = round2(sheetVal - blockGrossExact);
        }

        var hasFormulaProblem = Boolean(formulaMismatchMsg);
        var missedSubset = (!fInfo.hasFormula && Math.abs(diff) > tolerance) ? detectSubsetMiss(grp, sheetVal, blockAdvSum > 0) : null;
        var status = evaluateToleranceStatus(diff, tolerance, hasFormulaProblem || Boolean(missedSubset));
        var note = '';
        if (hasFormulaProblem && missingFormulaRows.length) {
          note = grp.length + ' me se sirf ' + (grp.length - missingFormulaRows.length) + ' entry add hui (' + formulaMismatchMsg + ')';
        } else if (hasFormulaProblem) {
          note = formulaMismatchMsg;
        } else if (missedSubset && missedSubset.length) {
          var mRow = missedSubset[0];
          note = grp.length + ' me se ' + (grp.length - 1) + ' entries add hui — Row ' + mRow.rowNo + ' (' + (mRow.loc || mRow.name) + ', ' + fmtMoney(mRow.total) + ') chut gayi!';
        } else if (Math.abs(diff) > tolerance) {
          note = grp.length + ' entries ka sum ' + fmtMoney(expectedRef) + ' vs Sheet ' + fmtMoney(sheetVal) + ' (Diff ' + fmtSignedDiff(diff) + ')';
        } else {
          note = grp.length + '/' + grp.length + ' entries add hui — ' + (Math.abs(diff) < 0.01 ? 'Exact Match' : 'Rounding ' + fmtSignedDiff(diff));
        }

        employeeSubtotals.push({
          kind: 'EMPLOYEE_SUBTOTAL',
          rowNo: te.rowNo,
          empKey: ek,
          code: empRecord.code || grp[0].code,
          name: empRecord.name || grp[0].name,
          entryCount: grp.length,
          totalCardEntriesForEmp: empRecord.rows.length,
          entries: grp,
          softwareExactSum: expectedRef,
          softwareDispSum: blockGrossDisp,
          advTotal: blockAdvSum,
          sheetTotal: sheetVal,
          diff: diff,
          status: status,
          formula: fInfo.formula,
          missingFormulaRows: missingFormulaRows,
          missedSubsetRows: missedSubset || [],
          orphanCount: 0,
          orphanAmount: 0,
          note: note
        });
      } else {
        // ---- SECTION / GROUP SUBTOTAL (e.g. Ring ₹1,54,830 with Adv deduction, Block R8-R10 ₹40,122) ----
        grp.forEach(function (r) { coveredRowNosBySection[r.rowNo] = te.rowNo; });

        var secSheetVal = te.sheetTotal != null ? round2(te.sheetTotal) : 0;
        var hasAdvInBlock = blockAdvSum > 0;
        var usesAdvDeduction = false;
        var secExpected = blockGrossExact;

        if (hasAdvInBlock) {
          if (Math.abs(secSheetVal - blockNetExact) <= Math.abs(secSheetVal - blockGrossExact)) {
            usesAdvDeduction = true;
            secExpected = blockNetExact;
          } else {
            // Adv existed in block, but sheet subtotal equals Gross without Adv deduction
            usesAdvDeduction = false;
            secExpected = blockNetExact;
          }
        }

        var secDiff = round2(secSheetVal - secExpected);
        var missedSecSubset = (!fInfo.hasFormula && Math.abs(secDiff) > tolerance)
          ? detectSubsetMiss(grp, secSheetVal, usesAdvDeduction || hasAdvInBlock)
          : null;

        var secHasFormulaProblem = Boolean(formulaMismatchMsg);
        var secStatus = evaluateToleranceStatus(secDiff, tolerance, secHasFormulaProblem || Boolean(missedSecSubset));
        var secNote = '';
        if (secHasFormulaProblem && missingFormulaRows.length) {
          secNote = grp.length + ' me se sirf ' + (grp.length - missingFormulaRows.length) + ' bando ki entry add hui (' + formulaMismatchMsg + ')';
        } else if (secHasFormulaProblem) {
          secNote = formulaMismatchMsg;
        } else if (missedSecSubset && missedSecSubset.length) {
          var sm = missedSecSubset[0];
          secNote = grp.length + ' me se 1 entry chut gayi: Row ' + sm.rowNo + ' ' + (sm.name || sm.code) + ' (' + fmtMoney(sm.total) + ')';
        } else if (hasAdvInBlock && !usesAdvDeduction && Math.abs(secSheetVal - blockGrossExact) <= tolerance) {
          secStatus = 'ERROR';
          secNote = 'Adv ' + fmtMoney(blockAdvSum) + ' deduct nahi hua! Gross ' + fmtMoney(blockGrossExact) + ' dikhaya hai, Net ' + fmtMoney(blockNetExact) + ' hona chahiye.';
        } else if (Math.abs(secDiff) > tolerance) {
          secNote = 'Block Sum ' + fmtMoney(secExpected) + ' vs Sheet ' + fmtMoney(secSheetVal) + ' (Diff ' + fmtSignedDiff(secDiff) + ')';
        } else {
          secNote = grp.length + '/' + grp.length + ' bando ki entry included' +
            (hasAdvInBlock ? (' · Adv -' + fmtMoney(blockAdvSum) + ' deduct hokar Net ' + fmtMoney(secSheetVal) + ' verified') : '');
        }

        sectionSubtotals.push({
          kind: 'SECTION_SUBTOTAL',
          rowNo: te.rowNo,
          sectionName: te.sectionName || te.label || ('Group (Rows ' + grp[0].rowNo + '–' + grp[grp.length - 1].rowNo + ')'),
          entryCount: grp.length,
          employeeCount: uniqueEmpKeys.length,
          entries: grp,
          grossExactSum: blockGrossExact,
          grossDispSum: blockGrossDisp,
          advSum: blockAdvSum,
          netExactSum: blockNetExact,
          usesAdvDeduction: usesAdvDeduction,
          softwareExpectedSum: secExpected,
          sheetTotal: secSheetVal,
          diff: secDiff,
          status: secStatus,
          formula: fInfo.formula,
          missingFormulaRows: missingFormulaRows,
          missedSubsetRows: missedSecSubset || [],
          note: secNote
        });
      }
    }

    // Check orphan entries for employees who had an employee subtotal row
    employeeSubtotals.forEach(function (es) {
      var empRecord = empMap[es.empKey];
      if (!empRecord) return;
      var trulyUncovered = empRecord.rows.filter(function (r) {
        return !coveredRowNosByEmployeeSub[r.rowNo] && !coveredRowNosBySection[r.rowNo];
      });
      if (trulyUncovered.length > 0) {
        var extraAmt = round2(trulyUncovered.reduce(function (s, r) {
          return s + (r.expectedRowExact != null ? r.expectedRowExact : (r.total || 0));
        }, 0));
        es.orphanCount = trulyUncovered.length;
        es.orphanAmount = extraAmt;
        es.status = 'ERROR';
        es.note = (es.note ? es.note + ' | ' : '') +
          'Is employee ki ' + empRecord.rows.length + ' entries me se ' + trulyUncovered.length +
          ' entry (Row ' + trulyUncovered.map(function (x) { return x.rowNo; }).join(', ') + ', ' + fmtMoney(extraAmt) + ') subtotal me cover nahi hui!';
      }
    });

    // Build Complete Employee-Wise Summary (every employee on this Card!)
    var employeeAuditList = [];
    empOrder.forEach(function (ek) {
      var emp = empMap[ek];
      var subRows = employeeSubtotals.filter(function (s) { return s.empKey === ek; });
      var inSections = [];
      sectionSubtotals.forEach(function (sec) {
        if (sec.entries.some(function (r) { return r.empKey === ek; })) {
          inSections.push(sec.sectionName);
        }
      });

      var hasSubRow = subRows.length > 0;
      var sheetVal = hasSubRow
        ? round2(subRows.reduce(function (s, x) { return s + x.sheetTotal; }, 0))
        : round2(emp.netDispSum);
      var softGross = round2(emp.grossExactSum);
      var softNet = round2(emp.netExactSum);
      var advAmt = round2(emp.advSum);
      var refSoft = (hasSubRow && advAmt === 0) ? softGross : softNet;
      var diff = round2(sheetVal - refSoft);

      var st = 'EXACT';
      var note = '';
      if (hasSubRow) {
        var errSub = subRows.find(function (s) { return s.status === 'ERROR'; });
        var rndSub = subRows.find(function (s) { return s.status === 'ROUNDING_OK'; });
        st = errSub ? 'ERROR' : (rndSub ? 'ROUNDING_OK' : 'EXACT');
        note = subRows.map(function (s) { return s.note; }).filter(Boolean).join(' | ');
      } else if (emp.rows.length >= 2) {
        st = 'WARNING';
        note = emp.rows.length + ' alag entries hain par alag subtotal row nahi mila (Section: ' + (inSections.join(', ') || 'Direct') + ')';
      } else {
        var singleRow = emp.rows[0];
        if (singleRow.rowIssues && singleRow.rowIssues.length) {
          st = 'ERROR';
          note = singleRow.rowIssues.join('; ');
        } else if (advAmt > 0 && singleRow.advNote) {
          st = 'EXACT';
          note = singleRow.advNote;
        } else if (inSections.length) {
          st = 'EXACT';
          note = 'Included in ' + inSections[0] + ' block';
        } else {
          st = 'EXACT';
          note = 'Single entry verified';
        }
      }

      var locs = [];
      emp.rows.forEach(function (r) {
        var tag = (r.loc || 'Direct') + ' (' + fmtMoney(r.total) + ')';
        locs.push(tag);
      });

      employeeAuditList.push({
        empKey: ek,
        code: emp.code,
        name: emp.name,
        entryCount: emp.rows.length,
        isMultiEntry: emp.rows.length >= 2,
        locationsText: locs.join(' + '),
        entries: emp.rows,
        hasSubtotalRow: hasSubRow,
        subtotalRowNos: subRows.map(function (s) { return s.rowNo; }),
        sectionNames: inSections,
        softwareGrossExact: softGross,
        softwareGrossDisp: round2(emp.grossDispSum),
        advTotal: advAmt,
        softwareNetExact: softNet,
        sheetDisplayTotal: sheetVal,
        diff: diff,
        status: st,
        note: note
      });
    });

    // 4. Card Grand Total & Side Total Match Evaluation
    var gtEvent = grandTotalIdx >= 0 ? totalEvents[grandTotalIdx] : null;
    var sheetGrandTotal = gtEvent && gtEvent.sheetTotal != null ? round2(gtEvent.sheetTotal) : null;
    var sheetSideTotal = gtEvent && gtEvent.sheetNetTotal != null ? round2(gtEvent.sheetNetTotal) : null;

    // Compare software totals cleanly against Sheet Grand Total (AK) & Side Total (AM)
    var softCardGross = allExactGrossSum;
    var softCardNet = allExactNetSum;

    // Which software figure corresponds to AK (Grand Total) and AM (Side Total)?
    var grandTargetSoft = (allAdvSum > 0 && sheetGrandTotal != null && Math.abs(sheetGrandTotal - softCardNet) < Math.abs(sheetGrandTotal - softCardGross))
      ? softCardNet
      : softCardGross;

    var grandDiff = sheetGrandTotal != null ? round2(sheetGrandTotal - grandTargetSoft) : null;
    var sideTargetSoft = (sheetSideTotal != null && allAdvSum > 0 && Math.abs(sheetSideTotal - softCardNet) < Math.abs(sheetSideTotal - softCardGross))
      ? softCardNet
      : softCardGross;
    var sideDiff = sheetSideTotal != null ? round2(sheetSideTotal - sideTargetSoft) : null;

    // Sum of subtotals + standalone rows (how Mam's bottom formula typically sums)
    var subtotalPlusStandalone = 0;
    sectionSubtotals.forEach(function (ss) { subtotalPlusStandalone += ss.sheetTotal; });
    employeeSubtotals.forEach(function (es) { subtotalPlusStandalone += es.sheetTotal; });
    var standaloneRows = activeDetailRows.filter(function (r) {
      return !coveredRowNosBySection[r.rowNo] && !coveredRowNosByEmployeeSub[r.rowNo];
    });
    standaloneRows.forEach(function (r) {
      subtotalPlusStandalone += (r.net != null ? r.net : ((r.total || 0) - (r.adv || 0)));
    });
    subtotalPlusStandalone = round2(subtotalPlusStandalone);

    var gtFormulaIssues = [];
    if (gtEvent && gtEvent.formulaInfo && gtEvent.formulaInfo.hasFormula && activeDetailRows.length > 0) {
      var gtFormula = gtEvent.formulaInfo;
      var coveredDetailSet = {};
      var doubleCountedDetailSet = {};
      var markDetail = function (rn) {
        if (coveredDetailSet[rn]) doubleCountedDetailSet[rn] = true;
        coveredDetailSet[rn] = true;
      };
      gtFormula.targetColRows.forEach(function (refRowNo) {
        if (detailByRowNo[refRowNo] && !detailByRowNo[refRowNo].isZeroBlank) {
          markDetail(refRowNo);
        } else if (subtotalRowCoverage[refRowNo]) {
          subtotalRowCoverage[refRowNo].forEach(function (subDetailRn) {
            if (detailByRowNo[subDetailRn] && !detailByRowNo[subDetailRn].isZeroBlank) {
              markDetail(subDetailRn);
            }
          });
        }
      });
      var missedActiveRows = activeDetailRows.filter(function (r) { return !coveredDetailSet[r.rowNo]; });
      var doubleRows = Object.keys(doubleCountedDetailSet).map(Number);
      if (missedActiveRows.length > 0 && gtFormula.targetColRows.length > 0) {
        var missedAmt = round2(missedActiveRows.reduce(function (s, r) { return s + (r.total || 0); }, 0));
        gtFormulaIssues.push(
          'Grand Total formula me ' + missedActiveRows.length + ' employee row(s) missing hain (' +
          missedActiveRows.slice(0, 4).map(function (r) { return (r.name || r.code || ('Row ' + r.rowNo)) + ' R' + r.rowNo; }).join(', ') +
          (missedActiveRows.length > 4 ? ' +' + (missedActiveRows.length - 4) + ' more' : '') +
          ', Missed: ' + fmtMoney(missedAmt) + ')'
        );
      }
      if (doubleRows.length > 0) {
        gtFormulaIssues.push('Grand Total formula me ' + doubleRows.length + ' row(s) double-count ho rahi hain (Row ' + doubleRows.slice(0, 5).join(', ') + ')');
      }
    }

    var gtStatus = 'MISSING';
    if (sheetGrandTotal != null) {
      gtStatus = evaluateToleranceStatus(grandDiff, tolerance, gtFormulaIssues.length > 0);
    } else if (sheetSideTotal != null) {
      gtStatus = evaluateToleranceStatus(sideDiff, tolerance, gtFormulaIssues.length > 0);
    }

    var sideStatus = sheetSideTotal != null ? evaluateToleranceStatus(sideDiff, tolerance, false) : 'NONE';

    var empSubErrors = employeeSubtotals.filter(function (x) { return x.status === 'ERROR'; }).length;
    var secSubErrors = sectionSubtotals.filter(function (x) { return x.status === 'ERROR'; }).length;
    var advErrors = advanceChecks.filter(function (x) { return !x.ok; }).length;
    var criticalErrors = (gtStatus === 'ERROR' || gtStatus === 'MISSING' ? 1 : 0) +
      (sideStatus === 'ERROR' ? 1 : 0) +
      empSubErrors + secSubErrors + rowIssues.length;

    var cardVerdict = 'EXACT';
    if (gtStatus === 'ERROR' || sideStatus === 'ERROR' || empSubErrors > 0 || secSubErrors > 0 || rowIssues.length > 0) {
      cardVerdict = 'ERROR';
    } else if (gtStatus === 'MISSING') {
      cardVerdict = 'WARNING';
    } else if (
      gtStatus === 'ROUNDING_OK' ||
      sideStatus === 'ROUNDING_OK' ||
      employeeSubtotals.some(function (x) { return x.status === 'ROUNDING_OK'; }) ||
      sectionSubtotals.some(function (x) { return x.status === 'ROUNDING_OK'; })
    ) {
      cardVerdict = 'ROUNDING_OK';
    }

    return {
      cardKey: block.cardKey,
      cardLabel: block.cardLabel,
      sheetName: block.sheetName,
      monthDays: monthDays,
      tolerance: tolerance,
      activeRowCount: activeDetailRows.length,
      inactiveBlankCount: inactiveBlankRows.length,
      employeeCount: empOrder.length,
      multiPlaceEmpCount: employeeAuditList.filter(function (e) { return e.isMultiEntry; }).length,
      softwareGrossTotal: softCardGross,
      softwareDisplayedTotal: allDispGrossSum,
      softwareNetTotal: softCardNet,
      totalAdvOnCard: allAdvSum,
      subtotalPlusStandalone: subtotalPlusStandalone,
      sheetGrandTotal: sheetGrandTotal,
      sheetSideTotal: sheetSideTotal,
      grandTotalRowNo: gtEvent ? gtEvent.rowNo : null,
      grandTotalFormula: gtEvent && gtEvent.formulaInfo ? gtEvent.formulaInfo.formula : '',
      grandDiff: grandDiff,
      sideDiff: sideDiff,
      grandStatus: gtStatus,
      sideStatus: sideStatus,
      grandFormulaIssues: gtFormulaIssues,
      employees: employeeAuditList,
      employeeSubtotals: employeeSubtotals,
      sectionSubtotals: sectionSubtotals,
      advanceChecks: advanceChecks,
      rowIssues: rowIssues,
      detailRows: activeDetailRows,
      counts: {
        empSubTotal: employeeSubtotals.length,
        empSubErrors: empSubErrors,
        secSubTotal: sectionSubtotals.length,
        secSubErrors: secSubErrors,
        advCount: advanceChecks.length,
        advErrors: advErrors,
        rowIssues: rowIssues.length,
        criticalErrors: criticalErrors
      },
      verdict: cardVerdict
    };
  }

  // ---------------- Workbook & Worksheet Parser ----------------
  function auditWorksheet(ws, sheetName, opts, cardCounterStart) {
    opts = opts || {};
    var XLSXLib = opts.XLSX || (typeof XLSX !== 'undefined' ? XLSX : null);
    if (!ws || !ws['!ref'] || !XLSXLib || !XLSXLib.utils) return [];
    var range = XLSXLib.utils.decode_range(ws['!ref']);
    if (!range || range.e.r < 1) return [];

    var firstHdr = null;
    var scanLimit = Math.min(25, range.e.r);
    for (var hr = range.s.r; hr <= scanLimit; hr++) {
      firstHdr = matchHeaderAtRow(ws, hr, range.e.c, XLSXLib);
      if (firstHdr) break;
    }
    if (!firstHdr) return [];

    var blocks = [];
    function newBlock(hdr, idx) {
      var label = pickCardLabel(sheetName, hdr.nameHeaderText, idx);
      return {
        cardKey: sheetName + '::' + idx + '::' + label,
        cardLabel: label,
        sheetName: sheetName,
        hdr: hdr,
        detailRows: [],
        totalEvents: [],
        precedingBlock: [],
        activeSection: '',
        blankGap: 0
      };
    }

    var current = newBlock(firstHdr, cardCounterStart || 0);
    blocks.push(current);

    for (var r = firstHdr.row + 1; r <= range.e.r; r++) {
      var hdr = current.hdr;

      // Repeated page-break header OR new Card mid-sheet
      var maybeHdr = matchHeaderAtRow(ws, r, range.e.c, XLSXLib);
      if (maybeHdr) {
        var newTag = extractCardTag(maybeHdr.nameHeaderText);
        var curTag = extractCardTag(current.hdr.nameHeaderText);
        if (newTag && curTag && newTag !== curTag) {
          current = newBlock(maybeHdr, (cardCounterStart || 0) + blocks.length);
          blocks.push(current);
        } else {
          current.hdr = maybeHdr;
        }
        current.blankGap = 0;
        continue;
      }

      var codeCell = hdr.code >= 0 ? readCellRaw(ws, r, hdr.code, XLSXLib) : { text: '', num: null, formula: '' };
      var nameCell = hdr.name >= 0 ? readCellRaw(ws, r, hdr.name, XLSXLib) : { text: '', num: null, formula: '' };
      var locCell = hdr.loc >= 0 ? readCellRaw(ws, r, hdr.loc, XLSXLib) : { text: '', num: null, formula: '' };
      var daysCell = hdr.days >= 0 ? readCellRaw(ws, r, hdr.days, XLSXLib) : { text: '', num: null, formula: '' };
      var salCell = hdr.salary >= 0 ? readCellRaw(ws, r, hdr.salary, XLSXLib) : { text: '', num: null, formula: '' };
      var totCell = hdr.total >= 0 ? readCellRaw(ws, r, hdr.total, XLSXLib) : { text: '', num: null, formula: '' };
      var advCell = hdr.adv >= 0 ? readCellRaw(ws, r, hdr.adv, XLSXLib) : { text: '', num: null, formula: '' };
      var netCell = hdr.net >= 0 ? readCellRaw(ws, r, hdr.net, XLSXLib) : { text: '', num: null, formula: '' };

      var daySum = 0;
      var dayCount = 0;
      for (var dc = 0; dc < hdr.dayCols.length; dc++) {
        var dCell = readCellRaw(ws, r, hdr.dayCols[dc].col, XLSXLib);
        if (dCell.num != null) {
          daySum += dCell.num;
          dayCount++;
        }
      }

      var rawCode = codeCell.text;
      var code = normCode(rawCode);
      var name = nameCell.text;
      var loc = locCell.text;
      var daysVal = daysCell.num;
      var salVal = salCell.num;
      var totVal = totCell.num;
      var totFormula = totCell.formula;
      var advVal = advCell.num;
      var netVal = netCell.num;
      var netFormula = netCell.formula;

      var allBlank = !rawCode && !name && !loc && daysVal == null && salVal == null &&
        totVal == null && !totFormula && advVal == null && netVal == null && !netFormula && dayCount === 0;
      if (allBlank) {
        current.blankGap++;
        continue;
      }

      // Total / Subtotal / Grand Total Row
      var explicitTotal = (isTotalLabel(name) || isTotalLabel(rawCode) || isTotalLabel(loc)) &&
        (totVal != null || netVal != null || Boolean(totFormula || netFormula));
      var blankLeftTotal = !rawCode && !name && !loc && daysVal == null && salVal == null && dayCount === 0 &&
        (totVal != null || netVal != null || Boolean(totFormula || netFormula));

      if (explicitTotal || blankLeftTotal) {
        if (blankLeftTotal && current.blankGap >= 2) {
          current.precedingBlock = [];
          current.activeSection = "";
        }
        var fInfo = totFormula
          ? parseFormulaRefs(totFormula, hdr.total)
          : (netFormula ? parseFormulaRefs(netFormula, hdr.net) : { hasFormula: false, formula: '', targetColRows: [], foreignColRefs: [], crossColRanges: [] });

        current.totalEvents.push({
          rowNo: r + 1,
          label: name || rawCode || loc || '',
          sheetTotal: totVal != null ? totVal : netVal,
          sheetNetTotal: netVal,
          formulaInfo: fInfo,
          precedingBlock: current.precedingBlock.slice(),
          sectionName: current.activeSection,
          blankGapBefore: current.blankGap
        });
        current.precedingBlock = [];
        current.activeSection = '';
        current.blankGap = 0;
        continue;
      }

      // Section Header Row (e.g. "Card", "Ring", "Reeling")
      var isSectionHeader = !rawCode && !loc && daysVal == null && salVal == null &&
        totVal == null && !totFormula && advVal == null && netVal == null && dayCount === 0 &&
        Boolean(name) && !isTotalLabel(name);
      if (isSectionHeader) {
        current.precedingBlock = [];
        current.activeSection = name;
        current.blankGap = 0;
        continue;
      }

      // Employee Detail Row
      if (name || rawCode || totVal != null || salVal != null || daysVal != null || dayCount > 0) {
        if (current.blankGap >= 1 && current.precedingBlock.length > 0) {
          current.precedingBlock = [];
          current.activeSection = '';
        }
        var isZeroBlank = (daysVal == null && salVal == null && (totVal == null || totVal === 0) &&
          !totFormula && advVal == null && netVal == null && dayCount === 0);

        var rec = {
          rowNo: r + 1,
          code: code,
          rawCode: rawCode,
          name: name,
          loc: loc,
          section: current.activeSection,
          daySum1to31: round2(daySum),
          hasDailyEntries: dayCount > 0,
          days: daysVal,
          salary: salVal,
          total: totVal != null ? round2(totVal) : 0,
          hasTotalValue: totVal != null,
          totalFormula: totFormula,
          adv: advVal,
          net: netVal,
          isZeroBlank: isZeroBlank
        };
        current.detailRows.push(rec);
        if (!isZeroBlank) {
          current.precedingBlock.push(rec);
        }
        current.blankGap = 0;
      }
    }

    return blocks
      .filter(function (b) {
        return b.detailRows.some(function (r) { return !r.isZeroBlank; }) || b.totalEvents.length > 0;
      })
      .map(function (b) { return finalizeCardBlock(b, opts); });
  }

  function auditWorkbook(wb, opts) {
    opts = opts || {};
    var XLSXLib = opts.XLSX || (typeof XLSX !== 'undefined' ? XLSX : null);
    if (!wb || !Array.isArray(wb.SheetNames)) {
      throw new Error('Workbook valid nahi hai ya sheets nahi mili.');
    }
    var cards = [];
    var warnings = [];
    for (var i = 0; i < wb.SheetNames.length; i++) {
      var sn = wb.SheetNames[i];
      var ws = wb.Sheets[sn];
      var parsed = auditWorksheet(ws, sn, opts, cards.length);
      if (parsed.length) {
        for (var j = 0; j < parsed.length; j++) cards.push(parsed[j]);
      } else {
        warnings.push('Sheet "' + sn + '" me Attendance/Salary structure nahi mila (skip kiya gaya).');
      }
    }

    var totals = {
      cardCount: cards.length,
      softwareGrossTotal: round2(cards.reduce(function (s, c) { return s + c.softwareGrossTotal; }, 0)),
      sheetGrandTotal: round2(cards.reduce(function (s, c) { return s + (c.sheetGrandTotal || 0); }, 0)),
      sheetSideTotal: round2(cards.reduce(function (s, c) { return s + (c.sheetSideTotal || 0); }, 0)),
      totalErrors: cards.reduce(function (s, c) { return s + c.counts.criticalErrors; }, 0)
    };
    totals.totalDiff = round2(totals.sheetGrandTotal - totals.softwareGrossTotal);

    return {
      fileName: opts.fileName || 'Attendance_Sheet',
      tolerance: opts.tolerance != null ? Number(opts.tolerance) : 20,
      monthDays: opts.monthDays || 'auto',
      cards: cards,
      warnings: warnings,
      totals: totals
    };
  }

  function auditArrayBuffer(buffer, opts) {
    opts = opts || {};
    var XLSXLib = opts.XLSX || (typeof XLSX !== 'undefined' ? XLSX : null);
    if (!XLSXLib || typeof XLSXLib.read !== 'function') {
      throw new Error('XLSX library load nahi hui.');
    }
    var readType = (typeof Uint8Array !== 'undefined' && buffer instanceof Uint8Array) ? 'array'
      : (typeof ArrayBuffer !== 'undefined' && buffer instanceof ArrayBuffer) ? 'array'
      : 'buffer';
    var wb = XLSXLib.read(buffer, {
      type: readType,
      cellFormula: true,
      cellDates: false,
      cellNF: false,
      cellStyles: false
    });
    return auditWorkbook(wb, opts);
  }

  function buildAuditExportWorkbook(result, XLSXLib) {
    XLSXLib = XLSXLib || (typeof XLSX !== 'undefined' ? XLSX : null);
    if (!XLSXLib || !XLSXLib.utils || !result) return null;
    var wb = XLSXLib.utils.book_new();

    var cardRows = [[
      'Card', 'Sheet', 'Month Days', 'Employees', 'Multi-Place Emp', 'Active Entries',
      'Software Card Salary Total', 'Sheet Grand Total (AK)', 'Sheet Side Total (AM)',
      'Grand Diff', 'Side Diff', 'Total Adv Deducted', 'Emp Sub Errors', 'Section/Adv Errors', 'Row Math Errors', 'Verdict'
    ]];
    var empRows = [[
      'Card', 'Emp Code', 'Employee Name', 'Places / Entries Count', 'Places Breakdown',
      'Software Gross', 'Adv', 'Software Net', 'Sheet Total / Subtotal', 'Diff', 'Status', 'Remarks'
    ]];
    var secRows = [[
      'Card', 'Section / Block', 'Subtotal Row', 'Employees Included', 'Gross Sum', 'Adv Deducted',
      'Net After Adv (Expected)', 'Sheet Subtotal', 'Diff', 'Status', 'Remarks'
    ]];
    var advRows = [[
      'Card', 'Row', 'Code', 'Name', 'Section', 'Gross Total', 'Adv', 'Sheet Total Amt.', 'Status', 'Remarks'
    ]];

    result.cards.forEach(function (c) {
      cardRows.push([
        c.cardLabel, c.sheetName, c.monthDays, c.employeeCount, c.multiPlaceEmpCount, c.activeRowCount,
        c.softwareGrossTotal, c.sheetGrandTotal != null ? c.sheetGrandTotal : 'MISSING',
        c.sheetSideTotal != null ? c.sheetSideTotal : '—',
        c.grandDiff != null ? c.grandDiff : '—',
        c.sideDiff != null ? c.sideDiff : '—',
        c.totalAdvOnCard, c.counts.empSubErrors, c.counts.secSubErrors, c.counts.rowIssues, c.verdict
      ]);
      c.employees.forEach(function (e) {
        empRows.push([
          c.cardLabel, e.code || '—', e.name, e.entryCount, e.locationsText,
          e.softwareGrossExact, e.advTotal, e.softwareNetExact, e.sheetDisplayTotal, e.diff, e.status, e.note
        ]);
      });
      c.sectionSubtotals.forEach(function (s) {
        secRows.push([
          c.cardLabel, s.sectionName, s.rowNo, s.entryCount, s.grossExactSum, s.advSum,
          s.netExactSum, s.sheetTotal, s.diff, s.status, s.note
        ]);
      });
      c.advanceChecks.forEach(function (a) {
        advRows.push([
          c.cardLabel, a.rowNo, a.code || '—', a.name, a.section || '—',
          a.gross, a.adv, a.sheetNet != null ? a.sheetNet : '—', a.kind, a.note
        ]);
      });
    });

    XLSXLib.utils.book_append_sheet(wb, XLSXLib.utils.aoa_to_sheet(cardRows), 'Card Summary');
    XLSXLib.utils.book_append_sheet(wb, XLSXLib.utils.aoa_to_sheet(empRows), 'Employee Audit');
    XLSXLib.utils.book_append_sheet(wb, XLSXLib.utils.aoa_to_sheet(secRows), 'Section & Adv');
    XLSXLib.utils.book_append_sheet(wb, XLSXLib.utils.aoa_to_sheet(advRows), 'Advance Check');
    return wb;
  }

  // ---------------- Browser UI ----------------
  var state = {
    file: null,
    buffer: null,
    result: null,
    activeCard: 'ALL',
    filter: 'all',
    search: '',
    tolerance: 20,
    monthDays: 'auto'
  };

  function q(id) {
    return typeof document !== 'undefined' ? document.getElementById(id) : null;
  }

  function esc(v) {
    return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) {
      return c === '&' ? '&amp;' : c === '<' ? '&lt;' : c === '>' ? '&gt;' : c === '"' ? '&quot;' : '&#39;';
    });
  }

  function addCss() {
    if (typeof document === 'undefined' || q('msaAuditStyles')) return;
    var s = document.createElement('style');
    s.id = 'msaAuditStyles';
    s.textContent =
      '#page-mamsalaryaudit{font-family:Inter,system-ui,-apple-system,sans-serif}' +
      '#page-mamsalaryaudit.active{display:flex!important;flex-direction:column!important;flex:1 1 auto!important;min-height:0!important;height:100%!important;overflow-y:auto!important;overflow-x:hidden!important;background:#f8fafc!important}' +
      '.msa-wrap{padding:18px 20px;max-width:1420px;width:100%;margin:0 auto;box-sizing:border-box}' +
      '.msa-head{display:flex;justify-content:space-between;align-items:flex-start;gap:14px;flex-wrap:wrap;margin-bottom:14px}' +
      '.msa-title{font-size:20px;font-weight:900;color:#0f172a;letter-spacing:-0.02em}' +
      '.msa-sub{font-size:12px;color:#64748b;margin-top:3px;max-width:760px;line-height:1.45}' +
      '.msa-actions{display:flex;gap:8px;align-items:center;flex-wrap:wrap}' +
      '.msa-ctrl{display:flex;align-items:center;gap:6px;background:#fff;border:1px solid #cbd5e1;border-radius:8px;padding:4px 9px;font-size:11px;font-weight:700;color:#334155}' +
      '.msa-ctrl select{border:0;background:transparent;font-weight:800;color:#0f172a;outline:none;cursor:pointer}' +
      '.msa-btn{height:35px;border-radius:8px;border:0;padding:0 14px;font-size:12px;font-weight:800;cursor:pointer;display:inline-flex;align-items:center;gap:6px}' +
      '.msa-btn.primary{background:#1d4ed8;color:#fff}.msa-btn.primary:hover{background:#1e40af}' +
      '.msa-btn.export{background:#0f766e;color:#fff}.msa-btn.export:disabled{opacity:.4;cursor:not-allowed}' +
      '.msa-filebar{display:flex;align-items:center;gap:10px;background:#eef2ff;border:1px solid #c7d2fe;border-radius:10px;padding:8px 12px;margin-bottom:12px;font-size:11px;color:#1e1b4b}' +
      '.msa-iso{margin-left:auto;background:#fff;color:#1e40af;border:1px solid #bfdbfe;padding:2px 8px;border-radius:999px;font-size:10px;font-weight:800}' +
      '.msa-kpis{display:grid;grid-template-columns:repeat(4,1fr);gap:10px;margin-bottom:12px}' +
      '.msa-kpi{background:#fff;border:1px solid #e2e8f0;border-radius:10px;padding:12px 14px}' +
      '.msa-kpi small{display:block;font-size:10px;font-weight:800;text-transform:uppercase;color:#64748b;letter-spacing:.04em}' +
      '.msa-kpi b{display:block;font-size:21px;font-weight:900;color:#0f172a;margin-top:4px}' +
      '.msa-kpi span{display:block;font-size:11px;color:#64748b;margin-top:2px}' +
      '.msa-kpi.ok{border-color:#86efac;background:#f0fdf4}.msa-kpi.ok b{color:#15803d}' +
      '.msa-kpi.warn{border-color:#fde68a;background:#fffbeb}.msa-kpi.warn b{color:#b45309}' +
      '.msa-kpi.bad{border-color:#fecaca;background:#fef2f2}.msa-kpi.bad b{color:#dc2626}' +
      '.msa-cardbar{display:flex;gap:6px;flex-wrap:wrap;margin-bottom:12px}' +
      '.msa-cbtn{border:1px solid #cbd5e1;background:#fff;color:#334155;border-radius:999px;padding:5px 12px;font-size:11px;font-weight:800;cursor:pointer}' +
      '.msa-cbtn.active{background:#0f172a;color:#fff;border-color:#0f172a}' +
      '.msa-cbtn.err{border-color:#fca5a5;color:#b91c1c}.msa-cbtn.err.active{background:#dc2626;color:#fff;border-color:#dc2626}' +
      '.msa-cbtn.rnd{border-color:#fcd34d;color:#92400e}.msa-cbtn.rnd.active{background:#d97706;color:#fff;border-color:#d97706}' +
      '.msa-toolbar{display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;background:#fff;border:1px solid #e2e8f0;border-radius:10px 10px 0 0;padding:10px 14px}' +
      '.msa-filters{display:flex;gap:6px;flex-wrap:wrap}' +
      '.msa-fbtn{border:1px solid #cbd5e1;background:#f8fafc;color:#475569;border-radius:7px;padding:6px 10px;font-size:11px;font-weight:800;cursor:pointer}' +
      '.msa-fbtn.active{background:#1d4ed8;color:#fff;border-color:#1d4ed8}' +
      '.msa-search{height:32px;border:1px solid #cbd5e1;border-radius:7px;padding:0 10px;font-size:12px;width:240px;background:#fff;color:#0f172a}' +
      '.msa-body{background:#fff;border:1px solid #e2e8f0;border-top:0;border-radius:0 0 10px 10px;padding:14px;min-height:240px}' +
      '.msa-matchbox{border-radius:10px;padding:14px 16px;margin-bottom:14px;border:1.5px solid;display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap}' +
      '.msa-matchbox.ok{background:#f0fdf4;border-color:#86efac;color:#14532d}' +
      '.msa-matchbox.warn{background:#fffbeb;border-color:#fde68a;color:#78350f}' +
      '.msa-matchbox.bad{background:#fef2f2;border-color:#fecaca;color:#7f1d1d}' +
      '.msa-sec{margin-bottom:16px;border:1px solid #e2e8f0;border-radius:10px;overflow:hidden}' +
      '.msa-sech{background:#f8fafc;padding:10px 14px;border-bottom:1px solid #e2e8f0;display:flex;justify-content:space-between;align-items:center;font-size:12px;font-weight:900;color:#1e293b}' +
      '.msa-tbl{width:100%;border-collapse:collapse}' +
      '.msa-tbl th{background:#fff!important;color:#64748b!important;font-size:10px!important;text-transform:uppercase;letter-spacing:.04em;text-align:left;padding:8px 10px!important;border-bottom:1px solid #e2e8f0!important}' +
      '.msa-tbl td{padding:8px 10px!important;font-size:11.5px!important;color:#1e293b;border-bottom:1px solid #f1f5f9!important;vertical-align:top}' +
      '.msa-tbl tr.bad td{background:#fff5f5!important}.msa-tbl tr.warn td{background:#fffbeb!important}' +
      '.msa-pill{display:inline-flex;padding:3px 9px;border-radius:999px;font-size:10px;font-weight:900;white-space:nowrap}' +
      '.msa-pill.ok{background:#dcfce7;color:#15803d}.msa-pill.warn{background:#fef3c7;color:#b45309}.msa-pill.bad{background:#fee2e2;color:#dc2626}.msa-pill.info{background:#e0f2fe;color:#0369a1}' +
      '.msa-empty{min-height:220px;display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center;color:#64748b;gap:7px}' +
      '.msa-note{font-size:11px;font-weight:700;margin-top:2px}' +
      '.msa-note.bad{color:#b91c1c}.msa-note.ok{color:#15803d}.msa-note.warn{color:#b45309}' +
      '.msa-chips{display:flex;gap:4px;flex-wrap:wrap;margin-top:4px}' +
      '.msa-chip{font-size:10px;background:#f1f5f9;border:1px solid #e2e8f0;color:#334155;border-radius:5px;padding:2px 6px;font-weight:700}' +
      '@media(max-width:900px){.msa-kpis{grid-template-columns:repeat(2,1fr)}.msa-search{width:100%}}';
    document.head.appendChild(s);
  }

  function makePage() {
    if (typeof document === 'undefined') return;
    var pg = q('page-mamsalaryaudit');
    if (!pg) {
      var container = document.querySelector('.main') || document.body;
      pg = document.createElement('div');
      pg.className = 'page';
      pg.id = 'page-mamsalaryaudit';
      container.appendChild(pg);
    }
    if (pg.getAttribute('data-msa-built') === '1') return;
    pg.setAttribute('data-msa-built', '1');
    pg.innerHTML =
      '<div class="msa-wrap">' +
        '<div class="msa-head">' +
          '<div>' +
            '<div class="msa-title">🧾 MAM Salary Audit (Card-Wise)</div>' +
            '<div class="msa-sub">Attendance / Mam Salary Sheet upload karo — Software har employee ka multi-place total (e.g. 3 entries = 25,925), Advance deduction + sabhi bando ki entry (e.g. Ring 1,54,830), aur Card Grand Total vs Side Total MATCH check karega.</div>' +
          '</div>' +
          '<div class="msa-actions">' +
            '<div class="msa-ctrl"><label>Rounding</label>' +
              '<select id="msaTolSelect">' +
                '<option value="0">₹0 Strict</option>' +
                '<option value="10">₹10 OK</option>' +
                '<option value="20" selected>₹20 OK</option>' +
                '<option value="50">₹50 OK</option>' +
              '</select>' +
            '</div>' +
            '<div class="msa-ctrl"><label>Month Days</label>' +
              '<select id="msaMonthDaysSelect">' +
                '<option value="auto" selected>Auto Detect</option>' +
                '<option value="30">30 Days</option>' +
                '<option value="31">31 Days</option>' +
                '<option value="28">28 Days</option>' +
                '<option value="29">29 Days</option>' +
              '</select>' +
            '</div>' +
            '<input type="file" id="msaFileInput" accept=".xlsx,.xls,.csv" hidden>' +
            '<button class="msa-btn primary" id="msaUploadBtn" data-upload="1">⬆ Upload Attendance Sheet</button>' +
            '<button class="msa-btn export" id="msaExportBtn" disabled>⬇ Export Audit Excel</button>' +
          '</div>' +
        '</div>' +
        '<div class="msa-filebar" id="msaFileBar" style="display:none"></div>' +
        '<div class="msa-kpis">' +
          '<div class="msa-kpi" id="msaKpiSoft"><small>Card Salary Total (Software)</small><b id="msaValSoft">₹0</b><span id="msaSubSoft">Upload sheet to verify</span></div>' +
          '<div class="msa-kpi" id="msaKpiSheet"><small>Sheet Grand / Side Total</small><b id="msaValSheet">₹0</b><span id="msaSubSheet">—</span></div>' +
          '<div class="msa-kpi" id="msaKpiMatch"><small>Side Total Match Status</small><b id="msaValMatch">—</b><span id="msaSubMatch">Tolerance ±₹20</span></div>' +
          '<div class="msa-kpi" id="msaKpiErr"><small>Audit Findings / Errors</small><b id="msaValErr">0</b><span id="msaSubErr">Multi-place · Adv · Row Math</span></div>' +
        '</div>' +
        '<div class="msa-cardbar" id="msaCardBar" style="display:none"></div>' +
        '<div class="msa-toolbar">' +
          '<div class="msa-filters" id="msaFilters">' +
            '<button class="msa-fbtn active" data-filter="all">All Card Details</button>' +
            '<button class="msa-fbtn" data-filter="errors">❌ Mismatch / Errors Only</button>' +
            '<button class="msa-fbtn" data-filter="multi">👥 Multi-Place Employees</button>' +
            '<button class="msa-fbtn" data-filter="adv">💳 Adv &amp; Section Blocks</button>' +
            '<button class="msa-fbtn" data-filter="rows">🔢 Row Math Issues</button>' +
          '</div>' +
          '<input class="msa-search" id="msaSearch" type="text" placeholder="Search Code / Name / Location...">' +
        '</div>' +
        '<div class="msa-body" id="msaResults"></div>' +
      '</div>';

    if (q('msaUploadBtn')) q('msaUploadBtn').onclick = function () {
      var inp = q('msaFileInput');
      if (inp) { inp.value = ''; inp.click(); }
    };
    if (q('msaFileInput')) q('msaFileInput').onchange = function (e) {
      var f = e.target.files && e.target.files[0];
      if (f) scanFile(f);
    };
    if (q('msaTolSelect')) q('msaTolSelect').onchange = function () {
      state.tolerance = Number(this.value || 20);
      reAuditCached();
    };
    if (q('msaMonthDaysSelect')) q('msaMonthDaysSelect').onchange = function () {
      state.monthDays = this.value || 'auto';
      reAuditCached();
    };
    if (q('msaExportBtn')) q('msaExportBtn').onclick = exportExcel;
    if (q('msaSearch')) q('msaSearch').oninput = function () {
      state.search = cleanText(this.value).toLowerCase();
      render();
    };
    Array.prototype.forEach.call(pg.querySelectorAll('.msa-fbtn'), function (b) {
      b.onclick = function () {
        state.filter = this.getAttribute('data-filter') || 'all';
        Array.prototype.forEach.call(pg.querySelectorAll('.msa-fbtn'), function (x) {
          x.classList.toggle('active', x === b);
        });
        render();
      };
    });
    render();
  }

  function ensureNav() {
    if (typeof document === 'undefined') return;
    var sub = q('cat-sal');
    if (!sub) return;
    if (!q('vn-mamsalaryaudit')) {
      var item = document.createElement('div');
      item.className = 'vitem';
      item.id = 'vn-mamsalaryaudit';
      item.setAttribute('onclick', "goPage('mamsalaryaudit')");
      item.innerHTML = '<span class="vi">🧾</span>MAM Salary Audit <span class="vbadge vbadge-green">NEW</span>';
      var cta = q('vn-cardtotalaudit') || q('vn-machineaudit') || q('vn-audit');
      if (cta && cta.parentNode === sub) {
        sub.insertBefore(item, cta.nextSibling);
      } else {
        sub.appendChild(item);
      }
    }
  }

  function patchGo() {
    if (typeof root === 'undefined' || typeof root.goPage !== 'function' || root.goPage.__msaWrapped) return;
    var orig = root.goPage;
    function wrapped(name) {
      var r = orig.apply(this, arguments);
      if (name === 'mamsalaryaudit') {
        ensureNav();
        makePage();
        var sub = q('cat-sal');
        if (sub) sub.classList.remove('collapsed');
        var arr = q('arr-sal');
        if (arr) arr.style.transform = 'rotate(0deg)';
        var vn = q('vn-mamsalaryaudit');
        if (vn) vn.classList.add('active');
        var pg = q('page-mamsalaryaudit');
        if (pg) pg.classList.add('active');
      }
      return r;
    }
    wrapped.__msaWrapped = true;
    wrapped.__original = orig;
    root.goPage = wrapped;
  }

  function reAuditCached() {
    if (!state.buffer) return;
    try {
      state.result = auditArrayBuffer(state.buffer, {
        fileName: state.file ? state.file.name : 'Sheet',
        tolerance: state.tolerance,
        monthDays: state.monthDays
      });
      render();
    } catch (err) {
      console.error('[MAMSalaryAudit] Re-audit error:', err);
    }
  }

  function scanFile(file) {
    if (!file) return;
    state.file = file;
    var reader = new FileReader();
    reader.onload = function (ev) {
      try {
        var buf = ev.target.result;
        state.buffer = buf;
        state.result = auditArrayBuffer(buf, {
          fileName: file.name,
          tolerance: state.tolerance,
          monthDays: state.monthDays
        });
        state.activeCard = 'ALL';
        var fb = q('msaFileBar');
        if (fb) {
          fb.style.display = 'flex';
          fb.innerHTML = '<span>📊</span><div><b>' + esc(file.name) + '</b> · ' + state.result.cards.length + ' card(s) scanned</div><span class="msa-iso">🔒 Isolated Audit — All Files untouched</span>';
        }
        if (q('msaExportBtn')) q('msaExportBtn').disabled = !state.result.cards.length;
        render();
      } catch (err) {
        console.error('[MAMSalaryAudit] Scan failed:', err);
        var box = q('msaResults');
        if (box) {
          box.innerHTML = '<div class="msa-empty"><div>⚠</div><b>Sheet scan nahi ho payi</b><span>' + esc(err && err.message ? err.message : String(err)) + '</span></div>';
        }
      }
    };
    reader.readAsArrayBuffer(file);
  }

  function exportExcel() {
    if (!state.result || typeof XLSX === 'undefined') return;
    var wb = buildAuditExportWorkbook(state.result, XLSX);
    if (!wb) return;
    var base = (state.file && state.file.name ? state.file.name : 'MAM_Sheet').replace(/\.[^.]+$/, '');
    XLSX.writeFile(wb, base + '_MAM_Salary_Audit.xlsx');
  }

  function statusPill(st, diff) {
    if (st === 'EXACT') return '<span class="msa-pill ok">✅ MATCHED</span>';
    if (st === 'ROUNDING_OK') return '<span class="msa-pill warn">✅ MATCHED (' + esc(fmtSignedDiff(diff)) + ' rounding)</span>';
    if (st === 'WARNING') return '<span class="msa-pill warn">🟡 CHECK</span>';
    if (st === 'MISSING') return '<span class="msa-pill bad">❌ MISSING</span>';
    return '<span class="msa-pill bad">❌ MISMATCH (' + esc(fmtSignedDiff(diff)) + ')</span>';
  }

  function matchesSearch(txt) {
    if (!state.search) return true;
    return String(txt || '').toLowerCase().indexOf(state.search) >= 0;
  }

  function renderCardDetails(card) {
    var html = '';

    // 1. Grand Total vs Side Total Match Banner (Photo 3)
    var cls = card.grandStatus === 'ERROR' || card.sideStatus === 'ERROR' || card.grandStatus === 'MISSING'
      ? 'bad'
      : (card.grandStatus === 'ROUNDING_OK' || card.sideStatus === 'ROUNDING_OK' ? 'warn' : 'ok');

    var grandMatchText = card.sheetGrandTotal == null && card.sheetSideTotal == null
      ? 'Sheet ke niche Grand Total row nahi mili'
      : (cls === 'bad'
        ? ('MISMATCH — Card Salary Total ' + fmtMoney(card.softwareGrossTotal) + ' vs Sheet ' + fmtMoney(card.sheetGrandTotal))
        : ('MATCHED — Card ki Salary Total ' + fmtMoney(card.softwareGrossTotal) + ' · Sheet Total ' +
            (card.sheetGrandTotal != null ? fmtMoney(card.sheetGrandTotal) : '—') +
            (card.sheetSideTotal != null ? (' · Side Total Amt. ' + fmtMoney(card.sheetSideTotal) + ' MATCHED') : '')));

    html += '<div class="msa-matchbox ' + cls + '">' +
      '<div>' +
        '<div style="font-size:14px;font-weight:900">' + esc(card.cardLabel) + ' — ' + esc(grandMatchText) + '</div>' +
        '<div style="font-size:11.5px;margin-top:4px">' +
          'Employees: <b>' + card.employeeCount + '</b> (' + card.multiPlaceEmpCount + ' multi-place) · Active Entries: <b>' + card.activeRowCount + '</b>' +
          (card.inactiveBlankCount ? (' · Blank/0 Roster Rows skipped: <b>' + card.inactiveBlankCount + '</b>') : '') +
          ' · Month Days: <b>' + card.monthDays + '</b>' +
          (card.totalAdvOnCard > 0 ? (' · Total Adv Entries: <b>' + fmtMoney(card.totalAdvOnCard) + '</b>') : '') +
        '</div>' +
        (card.grandFormulaIssues.length ? ('<div class="msa-note bad">⚠ ' + esc(card.grandFormulaIssues.join(' | ')) + '</div>') : '') +
      '</div>' +
      '<div style="text-align:right">' + statusPill(card.grandStatus, card.grandDiff) + '</div>' +
    '</div>';

    // 2. Employee Multi-Place & Individual Audit Table (Photo 1: Raju Kumar 3 places -> 25925)
    if (state.filter === 'all' || state.filter === 'errors' || state.filter === 'multi') {
      var emps = card.employees.filter(function (e) {
        if (state.filter === 'errors' && e.status !== 'ERROR' && e.status !== 'WARNING') return false;
        if (state.filter === 'multi' && !e.isMultiEntry) return false;
        return matchesSearch(e.code + ' ' + e.name + ' ' + e.locationsText + ' ' + e.note);
      });

      html += '<div class="msa-sec">' +
        '<div class="msa-sech">' +
          '<span>👥 Employee-Wise &amp; Multi-Place Total Audit (' + emps.length + ' / ' + card.employees.length + ' Employees)</span>' +
          '<span style="font-size:11px;color:#64748b">Har employee ke sabhi places ki entries + hui ya koi entry chut gayi</span>' +
        '</div>';

      if (!emps.length) {
        html += '<div style="padding:12px;font-size:12px;color:#15803d;font-weight:700">✅ Is filter me koi mismatch ya issue nahi mila.</div>';
      } else {
        html += '<table class="msa-tbl"><thead><tr>' +
          '<th>Code</th><th>Employee</th><th>Entries / Places Worked</th><th>Software Total</th><th>Adv</th><th>Sheet Total</th><th>Diff</th><th>Status &amp; Verification</th>' +
          '</tr></thead><tbody>';
        emps.forEach(function (e) {
          var rc = e.status === 'ERROR' ? 'bad' : (e.status === 'WARNING' ? 'warn' : '');
          var chips = e.entries.map(function (r) {
            return '<span class="msa-chip">R' + r.rowNo + ' · ' + esc(r.loc || 'Direct') + ': ' + fmtMoney(r.total) + '</span>';
          }).join('');
          html += '<tr class="' + rc + '">' +
            '<td><b>' + esc(e.code || '—') + '</b></td>' +
            '<td><b>' + esc(e.name || '—') + '</b>' + (e.subtotalRowNos.length ? ('<div style="font-size:10px;color:#64748b">Subtotal Row: R' + e.subtotalRowNos.join(', R') + '</div>') : '') + '</td>' +
            '<td><b>' + e.entryCount + (e.entryCount >= 2 ? ' Places' : ' Entry') + '</b><div class="msa-chips">' + chips + '</div></td>' +
            '<td><b>' + fmtMoney(e.advTotal > 0 && !e.hasSubtotalRow ? e.softwareNetExact : e.softwareGrossExact) + '</b></td>' +
            '<td>' + (e.advTotal > 0 ? fmtMoney(e.advTotal) : '—') + '</td>' +
            '<td><b>' + fmtMoney(e.sheetDisplayTotal) + '</b></td>' +
            '<td style="font-weight:900">' + esc(fmtSignedDiff(e.diff)) + '</td>' +
            '<td>' + statusPill(e.status, e.diff) + '<div class="msa-note ' + (e.status === 'ERROR' ? 'bad' : (e.status === 'WARNING' ? 'warn' : 'ok')) + '">' + esc(e.note) + '</div></td>' +
            '</tr>';
        });
        html += '</tbody></table>';
      }
      html += '</div>';
    }

    // 3. Section / Block Total + Advance Deduction Audit (Photo 2: Ring 1,54,830 + Adv 10,000 & 5,000)
    if (state.filter === 'all' || state.filter === 'errors' || state.filter === 'adv') {
      var secs = card.sectionSubtotals.filter(function (s) {
        if (state.filter === 'errors' && s.status !== 'ERROR') return false;
        return matchesSearch(s.sectionName + ' ' + s.note + ' ' + s.entries.map(function (r) { return r.name + ' ' + r.code; }).join(' '));
      });
      var advs = card.advanceChecks.filter(function (a) {
        if (state.filter === 'errors' && a.ok) return false;
        return matchesSearch(a.code + ' ' + a.name + ' ' + a.section + ' ' + a.note);
      });

      html += '<div class="msa-sec">' +
        '<div class="msa-sech">' +
          '<span>💳 Section Blocks &amp; Advance Deduction Audit (' + secs.length + ' Sections · ' + advs.length + ' Adv Rows)</span>' +
          '<span style="font-size:11px;color:#64748b">Adv deduct hokar amount sahi bana + sabhi bando ki entry aayi ya nahi</span>' +
        '</div>';

      if (secs.length) {
        html += '<table class="msa-tbl"><thead><tr>' +
          '<th>Row</th><th>Section / Group</th><th>Workers</th><th>Gross Sum</th><th>Adv Deducted</th><th>Net Expected</th><th>Sheet Total</th><th>Status &amp; Verification</th>' +
          '</tr></thead><tbody>';
        secs.forEach(function (s) {
          var rc = s.status === 'ERROR' ? 'bad' : (s.status === 'ROUNDING_OK' ? 'warn' : '');
          html += '<tr class="' + rc + '">' +
            '<td>R' + s.rowNo + '</td>' +
            '<td><b>' + esc(s.sectionName) + '</b></td>' +
            '<td><b>' + s.entryCount + ' / ' + s.entryCount + '</b></td>' +
            '<td>' + fmtMoney(s.grossExactSum) + '</td>' +
            '<td style="color:#b45309;font-weight:800">' + (s.advSum > 0 ? '-' + fmtMoney(s.advSum) : '—') + '</td>' +
            '<td><b>' + fmtMoney(s.netExactSum) + '</b></td>' +
            '<td><b>' + fmtMoney(s.sheetTotal) + '</b></td>' +
            '<td>' + statusPill(s.status, s.diff) + '<div class="msa-note ' + (s.status === 'ERROR' ? 'bad' : 'ok') + '">' + esc(s.note) + '</div></td>' +
            '</tr>';
        });
        html += '</tbody></table>';
      }

      if (advs.length) {
        html += '<table class="msa-tbl"><thead><tr>' +
          '<th>Row</th><th>Code / Name</th><th>Section</th><th>Gross (Total)</th><th>Adv</th><th>Sheet Total Amt.</th><th>Advance Verification</th>' +
          '</tr></thead><tbody>';
        advs.forEach(function (a) {
          html += '<tr class="' + (a.ok ? '' : 'bad') + '">' +
            '<td>R' + a.rowNo + '</td>' +
            '<td><b>' + esc(a.code || '—') + '</b> · ' + esc(a.name || '—') + '</td>' +
            '<td>' + esc(a.section || '—') + '</td>' +
            '<td>' + fmtMoney(a.gross) + '</td>' +
            '<td style="font-weight:800;color:#b45309">' + fmtMoney(a.adv) + '</td>' +
            '<td><b>' + (a.sheetNet != null ? fmtMoney(a.sheetNet) : '—') + '</b></td>' +
            '<td><span class="msa-pill ' + (a.ok ? 'ok' : 'bad') + '">' + (a.ok ? '✅ VERIFIED' : '❌ ERROR') + '</span> <span style="font-size:11px">' + esc(a.note) + '</span></td>' +
            '</tr>';
        });
        html += '</tbody></table>';
      }

      if (!secs.length && !advs.length) {
        html += '<div style="padding:12px;font-size:12px;color:#64748b">Koi Section subtotal ya Advance entry nahi mili.</div>';
      }
      html += '</div>';
    }

    // 4. Row Math Audit (Days 1..31 vs Total Days & Salry Formula)
    if (state.filter === 'all' || state.filter === 'errors' || state.filter === 'rows') {
      var rIssues = card.rowIssues.filter(function (r) {
        return matchesSearch(r.code + ' ' + r.name + ' ' + r.loc + ' ' + r.rowIssues.join(' '));
      });
      html += '<div class="msa-sec">' +
        '<div class="msa-sech">' +
          '<span>🔢 Row Calculation Audit (Days 1..31 Sum &amp; Salary Formula)</span>' +
          '<span>' + rIssues.length + ' Issue(s)</span>' +
        '</div>';
      if (!rIssues.length) {
        html += '<div style="padding:12px;font-size:12px;color:#15803d;font-weight:700">✅ Sabhi ' + card.activeRowCount + ' active rows ke Days (1..31 sum) aur Salary calculation bilkul sahi hain.</div>';
      } else {
        html += '<table class="msa-tbl"><thead><tr><th>Row</th><th>Code / Name</th><th>Loc</th><th>1..31 vs Total</th><th>Salry</th><th>Expected</th><th>Sheet</th><th>Issue</th></tr></thead><tbody>';
        rIssues.forEach(function (r) {
          html += '<tr class="bad">' +
            '<td>R' + r.rowNo + '</td>' +
            '<td><b>' + esc(r.code || '—') + '</b> · ' + esc(r.name || '—') + '</td>' +
            '<td>' + esc(r.loc || '—') + '</td>' +
            '<td>' + (r.hasDailyEntries ? (r.daySum1to31 + ' vs ' + (r.days == null ? '—' : r.days)) : (r.days == null ? '—' : r.days)) + '</td>' +
            '<td>' + (r.salary == null ? '—' : r.salary) + '</td>' +
            '<td><b>' + (r.expectedRowTotal == null ? '—' : fmtMoney(r.expectedRowTotal)) + '</b></td>' +
            '<td><b>' + fmtMoney(r.total) + '</b></td>' +
            '<td class="msa-note bad">' + esc(r.rowIssues.join('; ')) + '</td></tr>';
        });
        html += '</tbody></table>';
      }
      html += '</div>';
    }

    return html;
  }

  function render() {
    var box = q('msaResults');
    if (!box) return;
    var bar = q('msaCardBar');

    if (!state.result) {
      if (bar) bar.style.display = 'none';
      if (q('msaValSoft')) q('msaValSoft').textContent = '₹0';
      if (q('msaValSheet')) q('msaValSheet').textContent = '₹0';
      if (q('msaValMatch')) q('msaValMatch').textContent = '—';
      if (q('msaValErr')) q('msaValErr').textContent = '0';
      box.innerHTML = '<div class="msa-empty"><div style="font-size:38px">🧾</div><b>MAM Salary Audit Ready</b><span>Attendance / Salary Sheet (.xlsx, .xls, .csv) upload karo — har employee ke multi-place totals, Advance deduction aur Card Grand Total vs Side Total match turant check hoga.</span></div>';
      return;
    }

    var res = state.result;
    if (!res.cards.length) {
      if (bar) bar.style.display = 'none';
      box.innerHTML = '<div class="msa-empty"><div>⚠</div><b>Sheet me valid Card / Salary data nahi mila</b><span>' + esc(res.warnings.join(' | ') || 'Code / Name / Salry / Total columns check karo.') + '</span></div>';
      return;
    }

    if (bar) {
      bar.style.display = 'flex';
      var bHtml = '<button class="msa-cbtn ' + (state.activeCard === 'ALL' ? 'active' : '') + '" data-card="ALL">All Cards (' + res.cards.length + ')</button>';
      res.cards.forEach(function (c) {
        var cls = c.verdict === 'ERROR' ? 'err' : (c.verdict === 'ROUNDING_OK' || c.verdict === 'WARNING' ? 'rnd' : '');
        var icon = c.verdict === 'ERROR' ? '❌' : (c.verdict === 'ROUNDING_OK' || c.verdict === 'WARNING' ? '🟡' : '✅');
        bHtml += '<button class="msa-cbtn ' + cls + ' ' + (state.activeCard === c.cardKey ? 'active' : '') + '" data-card="' + esc(c.cardKey) + '">' +
          icon + ' ' + esc(c.cardLabel) + ' (' + fmtMoney(c.softwareGrossTotal) + ')</button>';
      });
      bar.innerHTML = bHtml;
      Array.prototype.forEach.call(bar.querySelectorAll('.msa-cbtn'), function (btn) {
        btn.onclick = function () {
          state.activeCard = this.getAttribute('data-card') || 'ALL';
          render();
        };
      });
    }

    var selectedCards = state.activeCard === 'ALL'
      ? res.cards
      : res.cards.filter(function (c) { return c.cardKey === state.activeCard; });
    if (!selectedCards.length) selectedCards = res.cards;

    var softSum = round2(selectedCards.reduce(function (s, c) { return s + c.softwareGrossTotal; }, 0));
    var sheetSum = round2(selectedCards.reduce(function (s, c) { return s + (c.sheetGrandTotal != null ? c.sheetGrandTotal : (c.sheetSideTotal || 0)); }, 0));
    var sideSum = round2(selectedCards.reduce(function (s, c) { return s + (c.sheetSideTotal || 0); }, 0));
    var hasSide = selectedCards.some(function (c) { return c.sheetSideTotal != null; });
    var diffSum = round2(sheetSum - softSum);
    var errSum = selectedCards.reduce(function (s, c) { return s + c.counts.criticalErrors; }, 0);
    var allMissing = selectedCards.some(function (c) { return c.sheetGrandTotal == null && c.sheetSideTotal == null; });

    if (q('msaValSoft')) q('msaValSoft').textContent = fmtMoney(softSum);
    if (q('msaSubSoft')) q('msaSubSoft').textContent = selectedCards.reduce(function (s, c) { return s + c.employeeCount; }, 0) + ' employees · ' + selectedCards.reduce(function (s, c) { return s + c.activeRowCount; }, 0) + ' active entries';
    if (q('msaValSheet')) q('msaValSheet').textContent = allMissing ? 'MISSING' : fmtMoney(sheetSum);
    if (q('msaSubSheet')) q('msaSubSheet').textContent = hasSide ? ('Side Total Amt.: ' + fmtMoney(sideSum)) : (selectedCards.length === 1 ? ('Row ' + (selectedCards[0].grandTotalRowNo || '—')) : (selectedCards.length + ' cards'));

    var isMatched = !allMissing && Math.abs(diffSum) <= state.tolerance;
    if (q('msaValMatch')) q('msaValMatch').textContent = allMissing ? 'MISSING' : (isMatched ? 'MATCHED' : 'MISMATCH');
    if (q('msaSubMatch')) q('msaSubMatch').textContent = allMissing ? 'Grand Total row missing' : ('Diff: ' + fmtSignedDiff(diffSum) + ' (Tolerance ±' + fmtMoney(state.tolerance) + ')');
    if (q('msaValErr')) q('msaValErr').textContent = String(errSum);
    if (q('msaSubErr')) q('msaSubErr').textContent = selectedCards.reduce(function (s, c) { return s + c.counts.empSubErrors; }, 0) + ' emp · ' + selectedCards.reduce(function (s, c) { return s + c.counts.secSubErrors; }, 0) + ' sec/adv · ' + selectedCards.reduce(function (s, c) { return s + c.counts.rowIssues; }, 0) + ' row math';

    if (q('msaKpiMatch')) q('msaKpiMatch').className = 'msa-kpi ' + (isMatched ? (Math.abs(diffSum) > 0.01 ? 'warn' : 'ok') : 'bad');
    if (q('msaKpiErr')) q('msaKpiErr').className = 'msa-kpi ' + (errSum > 0 ? 'bad' : 'ok');

    var html = '';
    if (selectedCards.length > 1) {
      html += '<div class="msa-sec"><div class="msa-sech"><span>📋 Card-Wise Master Summary (' + selectedCards.length + ' Cards)</span><span>Click any Card tab above</span></div>' +
        '<table class="msa-tbl"><thead><tr><th>Card</th><th>Employees</th><th>Multi-Place</th><th>Software Card Total</th><th>Sheet Total</th><th>Side Total</th><th>Diff</th><th>Errors</th><th>Verdict</th></tr></thead><tbody>';
      selectedCards.forEach(function (c) {
        var rc = c.verdict === 'ERROR' ? 'bad' : (c.verdict === 'ROUNDING_OK' || c.verdict === 'WARNING' ? 'warn' : '');
        html += '<tr class="' + rc + '"><td><b>' + esc(c.cardLabel) + '</b></td><td>' + c.employeeCount + '</td><td>' + c.multiPlaceEmpCount + '</td>' +
          '<td><b>' + fmtMoney(c.softwareGrossTotal) + '</b></td>' +
          '<td><b>' + (c.sheetGrandTotal != null ? fmtMoney(c.sheetGrandTotal) : 'MISSING') + '</b></td>' +
          '<td>' + (c.sheetSideTotal != null ? fmtMoney(c.sheetSideTotal) : '—') + '</td>' +
          '<td style="font-weight:900">' + esc(fmtSignedDiff(c.grandDiff)) + '</td>' +
          '<td>' + c.counts.criticalErrors + '</td>' +
          '<td>' + statusPill(c.grandStatus, c.grandDiff) + '</td></tr>';
      });
      html += '</tbody></table></div>';
    }

    selectedCards.forEach(function (c) {
      html += renderCardDetails(c);
    });
    box.innerHTML = html;
  }

  function boot() {
    if (typeof document === 'undefined') return;
    addCss();
    ensureNav();
    makePage();
    patchGo();
    setTimeout(function () { ensureNav(); patchGo(); }, 800);
  }

  var api = {
    version: VERSION,
    auditWorkbook: auditWorkbook,
    auditWorksheet: auditWorksheet,
    auditArrayBuffer: auditArrayBuffer,
    buildAuditExportWorkbook: buildAuditExportWorkbook,
    parseFormulaRefs: parseFormulaRefs,
    inferMonthDaysFromName: inferMonthDaysFromName,
    colToLetters: colToLetters,
    render: render,
    scanFile: scanFile,
    status: function () {
      return {
        version: VERSION,
        hasResult: Boolean(state.result),
        cardCount: state.result ? state.result.cards.length : 0,
        activeCard: state.activeCard,
        tolerance: state.tolerance
      };
    }
  };

  if (root && typeof window !== 'undefined' && root === window) {
    root.ATPLMamSalaryAuditV1 = api;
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
