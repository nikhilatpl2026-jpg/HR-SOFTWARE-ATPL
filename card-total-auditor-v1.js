/* ATPL Card-Wise Sheet Total & Subtotal Auditor V1
   Features:
   1. Card-wise Grand Total verification: Software sum of ALL employee earning rows vs Sheet Grand Total (₹10-₹20 rounding tolerance configurable, default ₹20).
   2. Employee Multi-Entry Subtotal Audit: verifies employees with multiple entries (e.g., 3 entries -> subtotal only counted 2, or stale SUM formula range =SUM(AK23:AK24)) catching both value mismatches and Excel formula skipped rows.
   3. Section Subtotal Audit: verifies section subtotals (e.g., CARD, OP-TE, Ring).
   4. Row Math Audit: verifies Days vs 1..31 attendance sum and row Total vs Days * Rate / monthDays.
   Works in Browser (sidebar + page #page-cardtotalaudit) and exports audit checks for Node/automated verification.
*/
(function (root) {
  'use strict';

  var VERSION = '2026.12.02-card-total-v1';

  // ---------------- Pure Helper & Parsing Utilities ----------------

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
    // Strip sheet prefixes like 'Card 1'! or Card1!
    var cleaned = f.replace(/(?:'[^']+'|[A-Za-z0-9_]+)!/g, '').replace(/\$/g, '').toUpperCase();
    var rowSet = {};
    var foreignCols = {};
    var crossColRanges = [];

    // First expand A1:B5 ranges and replace them so single-ref pass doesn't double match endpoints
    var rangeRe = /([A-Z]{1,3})(\d+)\s*:\s*([A-Z]{1,3})(\d+)/g;
    var stripped = cleaned.replace(rangeRe, function (_full, c1, r1Str, c2, r2Str) {
      var r1 = parseInt(r1Str, 10);
      var r2 = parseInt(r2Str, 10);
      var lo = Math.min(r1, r2);
      var hi = Math.max(r1, r2);
      if (hi - lo > 50000) hi = lo; // Guard runaway whole-column bounds
      if (c1 === targetLetter && c2 === targetLetter) {
        for (var r = lo; r <= hi; r++) rowSet[r] = true;
      } else {
        crossColRanges.push(c1 + r1Str + ':' + c2 + r2Str);
        var idx1 = lettersToCol(c1);
        var idx2 = lettersToCol(c2);
        if (targetColIdx >= Math.min(idx1, idx2) && targetColIdx <= Math.max(idx1, idx2)) {
          for (var r2x = lo; r2x <= hi; r2x++) rowSet[r2x] = true;
        }
      }
      return ' ';
    });

    // Next capture standalone cell references like AK23
    var singleRe = /\b([A-Z]{1,3})(\d+)\b/g;
    var m;
    while ((m = singleRe.exec(stripped)) !== null) {
      var colL = m[1];
      var rowN = parseInt(m[2], 10);
      if (!rowN) continue;
      if (colL === targetLetter) {
        rowSet[rowN] = true;
      } else {
        foreignCols[colL + rowN] = true;
      }
    }

    var targetColRows = Object.keys(rowSet).map(function (k) { return parseInt(k, 10); }).sort(function (a, b) { return a - b; });
    return {
      hasFormula: true,
      formula: f,
      targetColLetter: targetLetter,
      targetColRows: targetColRows,
      foreignColRefs: Object.keys(foreignCols),
      crossColRanges: crossColRanges
    };
  }

  function isTotalLabel(txt) {
    var s = normHeader(txt);
    if (!s) return false;
    return /^(total|grand total|g total|gtotal|sub total|subtotal|card total|net total|final total|total amt|total amount|amount total)$/.test(s) ||
      /\bgrand\s*total\b|\bsub\s*total\b|\bcard\s*total\b/.test(s);
  }

  function isGrandTotalLabel(txt) {
    var s = normHeader(txt);
    if (!s) return false;
    return /\b(grand total|g total|gtotal|card total|final total|sheet total|net payable total)\b/.test(s);
  }

  function extractCardTag(txt) {
    var s = cleanText(txt);
    if (!s) return '';
    var m = s.match(/card\s*(?:no\.?|number|#|-)?\s*0*(\d+)/i);
    if (m) return 'Card No. ' + String(parseInt(m[1], 10)).padStart(2, '0');
    return '';
  }

  function pickCardLabel(sheetName, nameColHeader, cardIndex) {
    var hTag = extractCardTag(nameColHeader);
    var sTag = extractCardTag(sheetName);
    if (hTag) return hTag;
    if (sTag) return sTag;
    var sn = cleanText(sheetName);
    if (sn && !/^sheet\s*\d+$/i.test(sn)) return sn;
    var nh = cleanText(nameColHeader);
    if (nh && !/^(name|emp\s*name|employee\s*name|worker\s*name|staff\s*name)$/i.test(nh)) return nh;
    return sn || ('Card ' + (cardIndex + 1));
  }

  function inferMonthDaysFromName(text) {
    var s = String(text || '').toLowerCase();
    if (!s) return null;
    if (/\b(jan|january)\b/.test(s)) return 31;
    if (/\b(feb|february)\b/.test(s)) {
      var ym = s.match(/feb[^\d]*(\d{2,4})/);
      if (ym) {
        var yr = parseInt(ym[1], 10);
        if (yr < 100) yr += 2000;
        return (yr % 4 === 0 && (yr % 100 !== 0 || yr % 400 === 0)) ? 29 : 28;
      }
      return 28;
    }
    if (/\b(mar|march)\b/.test(s)) return 31;
    if (/\b(apr|april)\b/.test(s)) return 30;
    if (/\b(may)\b/.test(s)) return 31;
    if (/\b(jun|june)\b/.test(s)) return 30;
    if (/\b(jul|july)\b/.test(s)) return 31;
    if (/\b(aug|august)\b/.test(s)) return 31;
    if (/\b(sep|sept|september)\b/.test(s)) return 30;
    if (/\b(oct|october)\b/.test(s)) return 31;
    if (/\b(nov|november)\b/.test(s)) return 30;
    if (/\b(dec|december)\b/.test(s)) return 31;
    return null;
  }

  // ---------------- Worksheet Cell Extraction ----------------

  function readCellRaw(ws, r, c, XLSXLib) {
    var addr = (XLSXLib && XLSXLib.utils && XLSXLib.utils.encode_cell)
      ? XLSXLib.utils.encode_cell({ r: r, c: c })
      : (colToLetters(c) + (r + 1));
    var cell = ws ? ws[addr] : null;
    if (!cell) return { text: '', num: null, formula: '' };
    var val = cell.v;
    if (val == null && cell.w != null) val = cell.w;
    var formula = cell.f ? cleanText(cell.f) : '';
    var numVal = typeof val === 'number' ? (isFinite(val) ? val : null) : toNum(val);
    var txtVal = val == null ? '' : cleanText(val);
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
    var totalCols = [];
    var advCol = -1;
    var netCol = -1;
    var dayCols = [];
    var nameHeaderText = '';

    for (var c = 0; c <= maxC; c++) {
      var cell = readCellRaw(ws, r, c, XLSXLib);
      var rawTxt = cell.text;
      if (!rawTxt) continue;
      var h = normHeader(rawTxt);

      // Day columns 1..31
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
        h === 'loctation' || h === 'location' || h === 'loc' || h === 'machine' || h === 'dept' || h === 'department' || h === 'work location'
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
      if (advCol < 0 && (h === 'adv' || h === 'advance')) {
        advCol = c;
        continue;
      }
      if (h === 'total amot' || h === 'total amount' || h === 'net' || h === 'net amt' || h === 'net amount' || h === 'net payable' || h === 'final amount') {
        if (netCol < 0) netCol = c;
        totalCols.push({ col: c, kind: 'net', h: h });
        continue;
      }
      if (h === 'total' || h === 'gross' || h === 'earning' || h === 'amount' || h === 'amt' || h === 'total amt' || h === 'total earning' || h === 'gross total') {
        totalCols.push({ col: c, kind: 'primary', h: h });
        continue;
      }
    }

    // Choose primary total column: prefer 'primary' (and right after salary/days if multiple), fallback to 'net'
    var totalCol = -1;
    var primaries = totalCols.filter(function (t) { return t.kind === 'primary'; });
    if (primaries.length) {
      totalCol = primaries[0].col;
    } else if (totalCols.length) {
      totalCol = totalCols[0].col;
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
      return r.salary != null && r.salary >= 500 && r.days != null && r.days > 0 && r.total != null && r.total > 0;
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
      // Small tie-breaker bias toward filename month if difference is tiny
      if (byName && md === byName) err -= 0.01;
      if (err < bestScore) {
        bestScore = err;
        bestMd = md;
      }
    });
    return bestMd;
  }

  function evaluateToleranceStatus(diff, tolerance, formulaBad) {
    if (formulaBad) return 'ERROR';
    var absD = Math.abs(Number(diff) || 0);
    if (absD < 0.005) return 'EXACT';
    if (absD <= tolerance + 0.0001) return 'ROUNDING_OK';
    return 'ERROR';
  }

  function finalizeCardBlock(block, opts) {
    opts = opts || {};
    var tolerance = opts.tolerance != null && isFinite(Number(opts.tolerance)) ? Math.max(0, Number(opts.tolerance)) : 20;
    var monthDays = inferBestMonthDays(block.detailRows, opts.fileName, block.sheetName, opts.monthDays);

    // 1. Evaluate Row-Level Math (Days vs 1..31 sum, and Total vs Days * Salary)
    var rowIssues = [];
    for (var i = 0; i < block.detailRows.length; i++) {
      var row = block.detailRows[i];
      row.monthDays = monthDays;
      row.daySumDiff = null;
      row.expectedRowTotal = null;
      row.rowTotalDiff = null;
      row.rowIssues = [];

      if (row.hasDailyEntries && row.days != null) {
        var dDiff = round2(row.days - row.daySum1to31);
        row.daySumDiff = dDiff;
        if (Math.abs(dDiff) > 0.05) {
          row.rowIssues.push('Days mismatch: Col Days=' + row.days + ' vs Daily Sum=' + round2(row.daySum1to31) + ' (' + (dDiff > 0 ? '+' : '') + dDiff + ')');
        }
      }

      if (row.days != null && row.salary != null && row.salary > 0 && row.total != null) {
        var expected = row.salary >= 500
          ? (row.days * row.salary) / monthDays
          : (row.days * row.salary);
        row.expectedRowTotal = round2(expected);
        row.rowTotalDiff = round2(row.total - expected);
        // Allow up to ₹2 rounding on row level (sheet uses rounded integers)
        if (Math.abs(row.rowTotalDiff) > 2) {
          row.rowIssues.push('Row Total mismatch: Sheet=' + fmtMoney(row.total) + ' vs Expected=' + fmtMoney(round0(expected)) + ' (Diff ' + fmtSignedDiff(row.rowTotalDiff) + ')');
        }
      }

      if (row.rowIssues.length) rowIssues.push(row);
    }

    // 2. Assign canonical employee keys (also linking blank-code row when exact unique name exists on same card)
    var nameToUniqueCode = {};
    var nameCodeSet = {};
    for (var j = 0; j < block.detailRows.length; j++) {
      var dr = block.detailRows[j];
      var nn = normName(dr.name);
      if (!nn || !dr.code) continue;
      if (!nameCodeSet[nn]) nameCodeSet[nn] = {};
      nameCodeSet[nn][dr.code] = true;
    }
    Object.keys(nameCodeSet).forEach(function (nn) {
      var codes = Object.keys(nameCodeSet[nn]);
      if (codes.length === 1) nameToUniqueCode[nn] = codes[0];
    });

    for (var k = 0; k < block.detailRows.length; k++) {
      var dr2 = block.detailRows[k];
      var effCode = dr2.code;
      if (!effCode && dr2.name && nameToUniqueCode[normName(dr2.name)]) {
        // Note: only link blank-code row to a unique coded employee if they share same/adjacent block OR unique on card
        effCode = nameToUniqueCode[normName(dr2.name)];
      }
      dr2.empKey = effCode ? ('C:' + effCode) : ('N:' + normName(dr2.name));
    }

    // Group ALL active rows on this Card by employee
    var empMap = {};
    var activeDetailRows = block.detailRows.filter(function (r) { return !r.isZeroBlank; });
    for (var a = 0; a < activeDetailRows.length; a++) {
      var ar = activeDetailRows[a];
      if (!empMap[ar.empKey]) {
        empMap[ar.empKey] = {
          empKey: ar.empKey,
          code: ar.code,
          name: ar.name,
          rows: [],
          softwareSum: 0
        };
      }
      if (!empMap[ar.empKey].code && ar.code) empMap[ar.empKey].code = ar.code;
      if (!empMap[ar.empKey].name && ar.name) empMap[ar.empKey].name = ar.name;
      empMap[ar.empKey].rows.push(ar);
      empMap[ar.empKey].softwareSum = round2(empMap[ar.empKey].softwareSum + (ar.total || 0));
    }

    // Track rowNo -> detail row lookup
    var detailByRowNo = {};
    for (var dIdx = 0; dIdx < block.detailRows.length; dIdx++) {
      detailByRowNo[block.detailRows[dIdx].rowNo] = block.detailRows[dIdx];
    }

    // 3. Classify Total Events -> Employee Subtotals, Section Subtotals, and Card Grand Total
    var totalEvents = block.totalEvents.slice();
    var allDetailSum = round2(activeDetailRows.reduce(function (s, r) { return s + (r.total || 0); }, 0));

    // Pick Grand Total Event cleanly
    var grandTotalIdx = -1;
    // Pass A: Explicit Grand Total keyword near bottom
    for (var ti = totalEvents.length - 1; ti >= 0; ti--) {
      if (isGrandTotalLabel(totalEvents[ti].label)) {
        grandTotalIdx = ti;
        break;
      }
    }
    // Pass B: Mam-style bottom Grand Total detection (with or without blank gap above it)
    if (grandTotalIdx < 0 && totalEvents.length > 0) {
      var prevTotalRowSet = {};
      for (var tPrev = 0; tPrev < totalEvents.length; tPrev++) {
        prevTotalRowSet[totalEvents[tPrev].rowNo] = true;
      }

      for (var ti2 = totalEvents.length - 1; ti2 >= 0; ti2--) {
        var ev = totalEvents[ti2];
        var evBlockSum = round2(ev.precedingBlock.reduce(function (acc, r) { return acc + (r.total || 0); }, 0));
        var evBlockRowSet = {};
        ev.precedingBlock.forEach(function (r) { evBlockRowSet[r.rowNo] = true; });

        var fRows = (ev.formulaInfo && ev.formulaInfo.hasFormula) ? ev.formulaInfo.targetColRows : [];
        var referencesEarlierSubtotal = fRows.some(function (rn) { return Boolean(prevTotalRowSet[rn]) && rn !== ev.rowNo; });
        var referencesOutsideBlock = fRows.some(function (rn) { return !evBlockRowSet[rn] && rn !== ev.rowNo; });
        var closerToGrandThanBlock =
          Math.abs((ev.sheetTotal || 0) - allDetailSum) < Math.abs((ev.sheetTotal || 0) - evBlockSum);
        var isCardScaleValue =
          activeDetailRows.length > ev.precedingBlock.length &&
          Math.abs(allDetailSum - evBlockSum) > Math.max(tolerance, 100) &&
          Math.abs(ev.sheetTotal || 0) >= Math.abs(allDetailSum) * 0.45 &&
          (Math.abs(ev.sheetTotal || 0) > Math.max(Math.abs(evBlockSum) * 1.35, Math.abs(evBlockSum) + tolerance + 100) || closerToGrandThanBlock);

        var looksLikeBottomGrand =
          referencesEarlierSubtotal ||
          (referencesOutsideBlock && isCardScaleValue) ||
          (!ev.sectionName && isCardScaleValue && (ti2 === totalEvents.length - 1 || ev.blankGapBefore >= 1)) ||
          (ev.blankGapBefore >= 1 && ev.precedingBlock.length === 0) ||
          (ev.blankGapBefore >= 1 && ev.precedingBlock.length <= 1 && (
            Math.abs(ev.sheetTotal || 0) >= Math.abs(allDetailSum) * 0.45 ||
            (ev.precedingBlock.length === 1 && Math.abs(ev.sheetTotal || 0) > Math.abs(ev.precedingBlock[0].total || 0) * 1.05) ||
            (ti2 === totalEvents.length - 1 && activeDetailRows.length >= 2)
          )) ||
          (ti2 === totalEvents.length - 1 && ev.precedingBlock.length === 0 && totalEvents.length >= 2);
        if (looksLikeBottomGrand) {
          grandTotalIdx = ti2;
          break;
        }
      }
      // Fallback: if single event at the very bottom covering the whole card
      if (grandTotalIdx < 0 && totalEvents.length === 1) {
        var onlyEv = totalEvents[0];
        var coveredUnique = {};
        onlyEv.precedingBlock.forEach(function (r) { coveredUnique[r.empKey] = true; });
        var moreEmpsOutsideBlock = activeDetailRows.length > onlyEv.precedingBlock.length;
        if (!moreEmpsOutsideBlock && Object.keys(coveredUnique).length > 1 && !onlyEv.sectionName) {
          grandTotalIdx = 0;
        } else if (Math.abs((onlyEv.sheetTotal || 0) - allDetailSum) <= Math.max(tolerance, allDetailSum * 0.15) && moreEmpsOutsideBlock) {
          grandTotalIdx = 0;
        }
      }
    }

    var employeeSubtotals = [];
    var sectionSubtotals = [];
    var coveredRowNosBySection = {};
    var coveredRowNosByEmployeeSub = {};
    var subtotalRowCoverage = {}; // rowNo -> [covered detail rowNos]

    for (var ei = 0; ei < totalEvents.length; ei++) {
      if (ei === grandTotalIdx) continue;
      var te = totalEvents[ei];
      var grp = te.precedingBlock.filter(function (r) { return !r.isZeroBlank; });
      if (!grp.length && te.precedingBlock.length) grp = te.precedingBlock.slice();

      var uniqueEmps = {};
      grp.forEach(function (r) { uniqueEmps[r.empKey] = true; });
      var uniqueEmpKeys = Object.keys(uniqueEmps);

      var blockSum = round2(grp.reduce(function (s, r) { return s + (r.total || 0); }, 0));
      var blockRowNos = grp.map(function (r) { return r.rowNo; });
      var blockRowSet = {};
      blockRowNos.forEach(function (rn) { blockRowSet[rn] = true; });

      var isEmployeeSub = uniqueEmpKeys.length === 1 && !te.sectionName;
      // Note: if a named section happened to contain 1 employee with multiple rows, check if multiple vs 1
      if (uniqueEmpKeys.length === 1 && te.sectionName && grp.length === 1) {
        isEmployeeSub = false;
      }

      // Inspect formula if present
      var fInfo = te.formulaInfo || { hasFormula: false, targetColRows: [], foreignColRefs: [], crossColRanges: [] };
      var missingFormulaRows = [];
      var extraFormulaRows = [];
      var formulaMismatchMsg = '';

      if (fInfo.hasFormula) {
        missingFormulaRows = blockRowNos.filter(function (rn) { return fInfo.targetColRows.indexOf(rn) < 0; });
        extraFormulaRows = fInfo.targetColRows.filter(function (rn) {
          return !blockRowSet[rn] && rn !== te.rowNo;
        });
        if (missingFormulaRows.length || extraFormulaRows.length || fInfo.crossColRanges.length) {
          var parts = [];
          if (missingFormulaRows.length) parts.push('Formula missed row(s): ' + missingFormulaRows.join(', '));
          if (extraFormulaRows.length) parts.push('Formula included extra row(s): ' + extraFormulaRows.join(', '));
          if (fInfo.crossColRanges.length) parts.push('Formula spans multiple columns: ' + fInfo.crossColRanges.join(', '));
          formulaMismatchMsg = parts.join(' | ');
        }
      }

      subtotalRowCoverage[te.rowNo] = fInfo.hasFormula && fInfo.targetColRows.length
        ? fInfo.targetColRows.slice()
        : blockRowNos.slice();

      if (isEmployeeSub) {
        var ek = uniqueEmpKeys[0];
        var empRecord = empMap[ek] || { code: grp[0].code, name: grp[0].name, rows: grp, softwareSum: blockSum };
        grp.forEach(function (r) { coveredRowNosByEmployeeSub[r.rowNo] = te.rowNo; });

        var sheetVal = te.sheetTotal != null ? round2(te.sheetTotal) : 0;
        var diff = round2(sheetVal - blockSum);

        // Also check if employee has OTHER uncovered active rows elsewhere on the same Card!
        var orphanRowsForEmp = empRecord.rows.filter(function (r) {
          return !blockRowSet[r.rowNo] && !coveredRowNosByEmployeeSub[r.rowNo] && !coveredRowNosBySection[r.rowNo];
        });

        var hasFormulaProblem = Boolean(formulaMismatchMsg);
        var hasCountMismatch = fInfo.hasFormula && missingFormulaRows.length > 0;
        var st = evaluateToleranceStatus(diff, tolerance, hasFormulaProblem);

        var note = '';
        if (hasCountMismatch) {
          note = 'Formula me ' + grp.length + ' me se sirf ' + (grp.length - missingFormulaRows.length) + ' entry li gayi (' + formulaMismatchMsg + ').';
        } else if (hasFormulaProblem) {
          note = formulaMismatchMsg;
        } else if (Math.abs(diff) > tolerance) {
          // Explain possible missed rows when sheet value equals sum of strict subset of entries!
          var subsetHint = '';
          if (grp.length >= 2 && diff < 0) {
            var missingAmt = round2(-diff);
            var matchedMissed = grp.filter(function (r) { return Math.abs((r.total || 0) - missingAmt) <= 2; });
            if (matchedMissed.length) {
              subsetHint = ' (Lagta hai Row ' + matchedMissed.map(function (x) { return x.rowNo; }).join('/') + ' ka ' + fmtMoney(missingAmt) + ' subtotal me add nahi hua!)';
            }
          }
          note = 'Block sum ' + fmtMoney(blockSum) + ' (' + grp.length + ' entries) vs Sheet subtotal ' + fmtMoney(sheetVal) + ' — Diff ' + fmtSignedDiff(diff) + subsetHint;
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
          softwareSum: blockSum,
          sheetTotal: sheetVal,
          diff: diff,
          status: st,
          formula: fInfo.formula,
          formulaRows: fInfo.targetColRows,
          missingFormulaRows: missingFormulaRows,
          extraFormulaRows: extraFormulaRows,
          orphanCount: orphanRowsForEmp.length,
          note: note
        });
      } else {
        grp.forEach(function (r) { coveredRowNosBySection[r.rowNo] = te.rowNo; });
        var secSheetVal = te.sheetTotal != null ? round2(te.sheetTotal) : 0;
        var secDiff = round2(secSheetVal - blockSum);
        var secHasFormulaProblem = Boolean(formulaMismatchMsg);
        var secStatus = evaluateToleranceStatus(secDiff, tolerance, secHasFormulaProblem);

        sectionSubtotals.push({
          kind: 'SECTION_SUBTOTAL',
          rowNo: te.rowNo,
          sectionName: te.sectionName || te.label || ('Section (Rows ' + (grp.length ? grp[0].rowNo + '–' + grp[grp.length - 1].rowNo : te.rowNo) + ')'),
          entryCount: grp.length,
          employeeCount: uniqueEmpKeys.length,
          entries: grp,
          softwareSum: blockSum,
          sheetTotal: secSheetVal,
          diff: secDiff,
          status: secStatus,
          formula: fInfo.formula,
          formulaRows: fInfo.targetColRows,
          missingFormulaRows: missingFormulaRows,
          extraFormulaRows: extraFormulaRows,
          note: secHasFormulaProblem ? formulaMismatchMsg : (secStatus === 'ERROR' ? ('Section sum ' + fmtMoney(blockSum) + ' vs Sheet ' + fmtMoney(secSheetVal) + ' (' + fmtSignedDiff(secDiff) + ')') : '')
        });
      }
    }

    // Re-check cross-card split rows after all subtotals are finalized (so a later employee subtotal doesn't trigger a false orphan on an earlier block)
    employeeSubtotals.forEach(function (es) {
      var empRecord = empMap[es.empKey];
      if (!empRecord) return;
      var trulyUncovered = empRecord.rows.filter(function (r) {
        return !coveredRowNosByEmployeeSub[r.rowNo] && !coveredRowNosBySection[r.rowNo];
      });
      if (trulyUncovered.length > 0) {
        var extraAmt = round2(trulyUncovered.reduce(function (s, r) { return s + (r.total || 0); }, 0));
        es.orphanCount = trulyUncovered.length;
        es.orphanAmount = extraAmt;
        es.status = 'ERROR';
        es.note = (es.note ? es.note + ' | ' : '') +
          'Is employee ki ' + empRecord.rows.length + ' entries (' + fmtMoney(empRecord.softwareSum) + ') me se ' +
          trulyUncovered.length + ' entry (Row ' + trulyUncovered.map(function (x) { return x.rowNo; }).join(', ') + ', ' + fmtMoney(extraAmt) + ') kisi subtotal me cover nahi hui!';
      }
    });

    // Multi-entry employees who had NO Employee Subtotal row at all (e.g. split rows or un-subtotaled block)
    var multiEntryEmployees = [];
    Object.keys(empMap).forEach(function (ek) {
      var emp = empMap[ek];
      if (emp.rows.length >= 2) {
        var subRows = employeeSubtotals.filter(function (s) { return s.empKey === ek; });
        var totalSubSheet = round2(subRows.reduce(function (acc, s) { return acc + s.sheetTotal; }, 0));
        var hasSub = subRows.length > 0;
        var hasErr = subRows.some(function (s) { return s.status === 'ERROR'; });
        multiEntryEmployees.push({
          empKey: ek,
          code: emp.code,
          name: emp.name,
          entryCount: emp.rows.length,
          entries: emp.rows,
          softwareSum: emp.softwareSum,
          hasSubtotalRow: hasSub,
          sheetSubtotalSum: hasSub ? totalSubSheet : null,
          diff: hasSub ? round2(totalSubSheet - emp.softwareSum) : null,
          status: hasSub ? (hasErr ? 'ERROR' : evaluateToleranceStatus(totalSubSheet - emp.softwareSum, tolerance, false)) : 'NO_SUBTOTAL'
        });
      }
    });

    // 4. Card Grand Total Evaluation
    var gtEvent = grandTotalIdx >= 0 ? totalEvents[grandTotalIdx] : null;
    var sheetGrandTotal = gtEvent && gtEvent.sheetTotal != null ? round2(gtEvent.sheetTotal) : null;
    var grandDiff = sheetGrandTotal != null ? round2(sheetGrandTotal - allDetailSum) : null;
    var gtFormulaIssues = [];
    var gtStatus = 'MISSING';

    if (gtEvent) {
      var gtFormula = gtEvent.formulaInfo;
      if (gtFormula && gtFormula.hasFormula && activeDetailRows.length > 0) {
        // Compute transitive coverage: Grand Total direct refs + subtotal rows' covered detail rows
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
            ', Total missed: ' + fmtMoney(missedAmt) + ')'
          );
        }
        if (doubleRows.length > 0) {
          gtFormulaIssues.push('Grand Total formula me ' + doubleRows.length + ' row(s) double-count ho rahi hain (Row ' + doubleRows.slice(0, 5).join(', ') + ')');
        }
      }
      gtStatus = evaluateToleranceStatus(grandDiff, tolerance, gtFormulaIssues.length > 0);
    }

    // Check sum of top-level subtotals + standalone active rows (how Mam usually computes Grand Total)
    var topLevelSum = 0;
    sectionSubtotals.forEach(function (ss) { topLevelSum += ss.sheetTotal; });
    employeeSubtotals.forEach(function (es) { topLevelSum += es.sheetTotal; });
    var standaloneRows = activeDetailRows.filter(function (r) {
      return !coveredRowNosBySection[r.rowNo] && !coveredRowNosByEmployeeSub[r.rowNo];
    });
    standaloneRows.forEach(function (r) { topLevelSum += (r.total || 0); });
    topLevelSum = round2(topLevelSum);

    var empSubErrors = employeeSubtotals.filter(function (x) { return x.status === 'ERROR'; }).length;
    var secSubErrors = sectionSubtotals.filter(function (x) { return x.status === 'ERROR'; }).length;
    var roundingCount =
      (gtStatus === 'ROUNDING_OK' ? 1 : 0) +
      employeeSubtotals.filter(function (x) { return x.status === 'ROUNDING_OK'; }).length +
      sectionSubtotals.filter(function (x) { return x.status === 'ROUNDING_OK'; }).length;

    var criticalErrors = (gtStatus === 'ERROR' || gtStatus === 'MISSING' ? 1 : 0) + empSubErrors + secSubErrors + rowIssues.length;

    var cardVerdict = 'EXACT';
    if (gtStatus === 'ERROR' || empSubErrors > 0 || secSubErrors > 0 || rowIssues.length > 0) {
      cardVerdict = 'ERROR';
    } else if (gtStatus === 'MISSING') {
      cardVerdict = 'WARNING';
    } else if (roundingCount > 0) {
      cardVerdict = 'ROUNDING_OK';
    }

    return {
      cardKey: block.cardKey,
      cardLabel: block.cardLabel,
      sheetName: block.sheetName,
      monthDays: monthDays,
      tolerance: tolerance,
      activeRowCount: activeDetailRows.length,
      totalRowCount: block.detailRows.length,
      employeeCount: Object.keys(empMap).length,
      softwareGrandTotal: allDetailSum,
      sheetGrandTotal: sheetGrandTotal,
      grandTotalRowNo: gtEvent ? gtEvent.rowNo : null,
      grandTotalFormula: gtEvent && gtEvent.formulaInfo ? gtEvent.formulaInfo.formula : '',
      grandDiff: grandDiff,
      grandStatus: gtStatus,
      grandFormulaIssues: gtFormulaIssues,
      topLevelSubtotalPlusStandaloneSum: topLevelSum,
      standaloneEmployees: standaloneRows,
      employeeSubtotals: employeeSubtotals,
      sectionSubtotals: sectionSubtotals,
      multiEntryEmployees: multiEntryEmployees,
      rowIssues: rowIssues,
      detailRows: block.detailRows,
      counts: {
        empSubTotal: employeeSubtotals.length,
        empSubErrors: empSubErrors,
        secSubTotal: sectionSubtotals.length,
        secSubErrors: secSubErrors,
        rowIssues: rowIssues.length,
        roundingCount: roundingCount,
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

    // Locate first header row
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

      // Check if this row is a repeated header (like row 54 in Mam sheet, or a new Card block in a combined sheet!)
      var maybeHdr = matchHeaderAtRow(ws, r, range.e.c, XLSXLib);
      if (maybeHdr) {
        var newTag = extractCardTag(maybeHdr.nameHeaderText);
        var curTag = extractCardTag(current.hdr.nameHeaderText);
        if (newTag && curTag && newTag !== curTag) {
          // Different Card started mid-sheet -> split into separate Card audit!
          current = newBlock(maybeHdr, (cardCounterStart || 0) + blocks.length);
          blocks.push(current);
        } else {
          // Same Card repeated page-break header -> refresh column mapping only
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

      var allBlank = !rawCode && !name && !loc && daysVal == null && salVal == null && totVal == null && !totFormula && dayCount === 0;
      if (allBlank) {
        current.blankGap++;
        continue;
      }

      // Check Total / Subtotal Row:
      // Case 1: Explicit keyword label ('Grand Total', 'Total', 'Sub Total') with numeric total or formula
      // Case 2: Blank-left Mam subtotal/grand total row (only Total col populated)
      var explicitTotal = (isTotalLabel(name) || isTotalLabel(rawCode) || isTotalLabel(loc)) && (totVal != null || Boolean(totFormula));
      var blankLeftTotal = !rawCode && !name && !loc && daysVal == null && salVal == null && dayCount === 0 && (totVal != null || Boolean(totFormula));

      if (explicitTotal || blankLeftTotal) {
        var fInfo = totFormula ? parseFormulaRefs(totFormula, hdr.total) : { hasFormula: false, formula: '', targetColRows: [], foreignColRefs: [], crossColRanges: [] };
        current.totalEvents.push({
          rowNo: r + 1,
          label: name || rawCode || loc || '',
          sheetTotal: totVal,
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

      // Check Section Header Row (e.g. "CARD", "OP-TE", "Ring"): no code, no loc, no days/sal/total, only Name
      var isSectionHeader = !rawCode && !loc && daysVal == null && salVal == null && totVal == null && !totFormula && dayCount === 0 && Boolean(name) && !isTotalLabel(name);
      if (isSectionHeader) {
        current.precedingBlock = [];
        current.activeSection = name;
        current.blankGap = 0;
        continue;
      }

      // Employee Detail Row
      if (name || rawCode || totVal != null || salVal != null || daysVal != null || dayCount > 0) {
        // If there was a blank separator gap after a standalone employee without subtotal, start a fresh precedingBlock
        if (current.blankGap >= 1 && current.precedingBlock.length > 0) {
          current.precedingBlock = [];
          current.activeSection = '';
        }
        var isZeroBlank = (daysVal == null && salVal == null && (totVal == null || totVal === 0) && !totFormula && dayCount === 0);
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
          adv: advCell.num,
          net: netCell.num,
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
      .filter(function (b) { return b.detailRows.length > 0 || b.totalEvents.length > 0; })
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
        warnings.push('Sheet "' + sn + '" me Total/Employee structure nahi mila (skip kiya gaya).');
      }
    }

    var totals = {
      cardCount: cards.length,
      softwareGrandTotal: round2(cards.reduce(function (s, c) { return s + c.softwareGrandTotal; }, 0)),
      sheetGrandTotal: round2(cards.reduce(function (s, c) { return s + (c.sheetGrandTotal || 0); }, 0)),
      hasAllGrandTotals: cards.every(function (c) { return c.sheetGrandTotal != null; }),
      totalDiff: 0,
      totalErrors: cards.reduce(function (s, c) { return s + c.counts.criticalErrors; }, 0),
      cardsWithErrors: cards.filter(function (c) { return c.verdict === 'ERROR'; }).length,
      cardsRoundingOnly: cards.filter(function (c) { return c.verdict === 'ROUNDING_OK'; }).length,
      cardsExact: cards.filter(function (c) { return c.verdict === 'EXACT'; }).length
    };
    totals.totalDiff = round2(totals.sheetGrandTotal - totals.softwareGrandTotal);

    return {
      fileName: opts.fileName || 'Sheet',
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

    // Sheet 1: Card Summary
    var cardRows = [[
      'Card', 'Sheet', 'Month Days', 'Employees', 'Active Entries',
      'Software Grand Total', 'Sheet Grand Total', 'Diff (Sheet - Software)',
      'Grand Total Status', 'Emp Subtotal Errors', 'Section Subtotal Errors',
      'Row Math Issues', 'Rounding Diffs (<= Tolerance)', 'Verdict', 'Notes'
    ]];
    result.cards.forEach(function (c) {
      cardRows.push([
        c.cardLabel, c.sheetName, c.monthDays, c.employeeCount, c.activeRowCount,
        c.softwareGrandTotal, c.sheetGrandTotal == null ? 'MISSING' : c.sheetGrandTotal,
        c.grandDiff == null ? '—' : c.grandDiff,
        c.grandStatus, c.counts.empSubErrors, c.counts.secSubErrors,
        c.counts.rowIssues, c.counts.roundingCount, c.verdict,
        c.grandFormulaIssues.join('; ')
      ]);
    });
    var ws1 = XLSXLib.utils.aoa_to_sheet(cardRows);
    XLSXLib.utils.book_append_sheet(wb, ws1, 'Card_Summary');

    // Sheet 2: Employee Multi-Entry Subtotals
    var empRows = [[
      'Card', 'Subtotal Row', 'Emp Code', 'Employee Name', 'Entries in Block',
      'Total Entries on Card', 'Software Sum', 'Sheet Subtotal', 'Diff',
      'Status', 'Excel Formula', 'Formula Rows Used', 'Issue Details'
    ]];
    result.cards.forEach(function (c) {
      c.employeeSubtotals.forEach(function (es) {
        empRows.push([
          c.cardLabel, es.rowNo, es.code || '—', es.name || '—', es.entryCount,
          es.totalCardEntriesForEmp, es.softwareSum, es.sheetTotal, es.diff,
          es.status, es.formula ? '=' + es.formula : '', es.formulaRows.join(', '), es.note || ''
        ]);
      });
    });
    var ws2 = XLSXLib.utils.aoa_to_sheet(empRows);
    XLSXLib.utils.book_append_sheet(wb, ws2, 'Employee_Subtotals');

    // Sheet 3: Section Subtotals
    var secRows = [[
      'Card', 'Subtotal Row', 'Section', 'Employees', 'Entries',
      'Software Sum', 'Sheet Subtotal', 'Diff', 'Status', 'Excel Formula', 'Issue Details'
    ]];
    result.cards.forEach(function (c) {
      c.sectionSubtotals.forEach(function (ss) {
        secRows.push([
          c.cardLabel, ss.rowNo, ss.sectionName, ss.employeeCount, ss.entryCount,
          ss.softwareSum, ss.sheetTotal, ss.diff, ss.status,
          ss.formula ? '=' + ss.formula : '', ss.note || ''
        ]);
      });
    });
    var ws3 = XLSXLib.utils.aoa_to_sheet(secRows);
    XLSXLib.utils.book_append_sheet(wb, ws3, 'Section_Subtotals');

    // Sheet 4: Row Calculation Issues
    var rowErrs = [[
      'Card', 'Row', 'Emp Code', 'Employee Name', 'Location',
      'Daily 1..31 Sum', 'Sheet Days', 'Rate/Salry', 'Expected Total', 'Sheet Total', 'Diff', 'Issue'
    ]];
    result.cards.forEach(function (c) {
      c.rowIssues.forEach(function (r) {
        rowErrs.push([
          c.cardLabel, r.rowNo, r.code || '—', r.name || '—', r.loc || '—',
          r.hasDailyEntries ? r.daySum1to31 : '—', r.days == null ? '—' : r.days,
          r.salary == null ? '—' : r.salary, r.expectedRowTotal == null ? '—' : r.expectedRowTotal,
          r.total, r.rowTotalDiff == null ? '—' : r.rowTotalDiff, r.rowIssues.join('; ')
        ]);
      });
    });
    var ws4 = XLSXLib.utils.aoa_to_sheet(rowErrs);
    XLSXLib.utils.book_append_sheet(wb, ws4, 'Row_Math_Issues');

    return wb;
  }

  // ---------------- Browser UI Layer (ATPL ERP Integration) ----------------

  var state = {
    file: null,
    buffer: null,
    result: null,
    activeCard: 'ALL',
    filter: 'all',
    search: '',
    tolerance: 20,
    monthDays: 'auto',
    showAllRows: false
  };

  function q(id) { return typeof document !== 'undefined' ? document.getElementById(id) : null; }

  function esc(v) {
    return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) {
      return c === '&' ? '&amp;' : c === '<' ? '&lt;' : c === '>' ? '&gt;' : c === '"' ? '&quot;' : '&#39;';
    });
  }

  function statusBadge(status, diff) {
    if (status === 'EXACT') return '<span class="cta-pill ok">EXACT ₹0</span>';
    if (status === 'ROUNDING_OK') return '<span class="cta-pill warn">ROUNDING OK (' + esc(fmtSignedDiff(diff)) + ')</span>';
    if (status === 'NO_SUBTOTAL') return '<span class="cta-pill info">NO SUBTOTAL ROW</span>';
    if (status === 'MISSING') return '<span class="cta-pill warn">GRAND TOTAL MISSING</span>';
    return '<span class="cta-pill bad">ERROR (' + esc(fmtSignedDiff(diff)) + ')</span>';
  }

  function addCss() {
    if (typeof document === 'undefined' || q('ctaStyle')) return;
    var s = document.createElement('style');
    s.id = 'ctaStyle';
    s.textContent =
      '#page-cardtotalaudit{font-family:Inter,system-ui,-apple-system,sans-serif}' +
      '.cta-wrap{max-width:1440px;margin:0 auto;padding:12px 4px 36px}' +
      '.cta-head{display:flex;justify-content:space-between;align-items:center;gap:14px;flex-wrap:wrap;background:#fff;border:1px solid #e2e8f0;border-radius:12px;padding:14px 18px;margin-bottom:12px;box-shadow:0 1px 3px rgba(15,23,42,.04)}' +
      '.cta-title{font-size:17px;font-weight:900;color:#0f172a;display:flex;align-items:center;gap:8px}' +
      '.cta-sub{font-size:11px;color:#64748b;margin-top:3px;line-height:1.45}' +
      '.cta-actions{display:flex;align-items:center;gap:8px;flex-wrap:wrap}' +
      '.cta-ctrl{display:flex;flex-direction:column;gap:2px}' +
      '.cta-ctrl label{font-size:9px;font-weight:800;color:#64748b;text-transform:uppercase;letter-spacing:.04em}' +
      '.cta-ctrl select,.cta-ctrl input{height:34px;border:1px solid #cbd5e1;border-radius:8px;padding:0 10px;font-size:11px;font-weight:700;color:#1e293b;background:#fff}' +
      '.cta-btn{height:34px;border-radius:8px;padding:0 14px;font-size:11px;font-weight:800;border:1px solid transparent;cursor:pointer;display:inline-flex;align-items:center;gap:6px}' +
      '.cta-btn.primary{background:#1d4ed8;color:#fff}.cta-btn.primary:hover{background:#1e40af}' +
      '.cta-btn.export{background:#0f766e;color:#fff}.cta-btn.export:disabled{opacity:.4;cursor:not-allowed}' +
      '.cta-kpis{display:grid;grid-template-columns:repeat(4,1fr);gap:10px;margin-bottom:12px}' +
      '.cta-kpi{background:#fff;border:1px solid #e2e8f0;border-radius:10px;padding:12px 14px}' +
      '.cta-kpi small{display:block;font-size:10px;font-weight:800;color:#64748b;text-transform:uppercase;letter-spacing:.04em}' +
      '.cta-kpi b{display:block;font-size:20px;font-weight:900;color:#0f172a;margin-top:4px}' +
      '.cta-kpi span{display:block;font-size:10px;color:#64748b;margin-top:2px}' +
      '.cta-kpi.ok b{color:#15803d}.cta-kpi.warn b{color:#b45309}.cta-kpi.bad b{color:#dc2626}' +
      '.cta-cardbar{display:flex;gap:6px;flex-wrap:wrap;margin-bottom:10px;background:#fff;border:1px solid #e2e8f0;border-radius:10px;padding:8px 10px}' +
      '.cta-cbtn{border:1px solid #cbd5e1;background:#f8fafc;color:#334155;border-radius:8px;padding:6px 11px;font-size:11px;font-weight:800;cursor:pointer;display:inline-flex;align-items:center;gap:5px}' +
      '.cta-cbtn.active{background:#1e293b;color:#fff;border-color:#1e293b}' +
      '.cta-cbtn.err{border-color:#fca5a5;background:#fef2f2;color:#991b1b}.cta-cbtn.err.active{background:#dc2626;color:#fff;border-color:#dc2626}' +
      '.cta-cbtn.rnd{border-color:#fcd34d;background:#fffbeb;color:#92400e}.cta-cbtn.rnd.active{background:#d97706;color:#fff;border-color:#d97706}' +
      '.cta-toolbar{display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;background:#f8fafc;border:1px solid #e2e8f0;border-radius:10px 10px 0 0;padding:10px 14px}' +
      '.cta-filters{display:flex;gap:6px;flex-wrap:wrap}' +
      '.cta-fbtn{border:1px solid #cbd5e1;background:#fff;color:#475569;border-radius:7px;padding:5px 10px;font-size:10px;font-weight:800;cursor:pointer}' +
      '.cta-fbtn.active{background:#1d4ed8;color:#fff;border-color:#1d4ed8}' +
      '.cta-search{height:30px;border:1px solid #cbd5e1;border-radius:7px;padding:0 10px;font-size:11px;width:230px;background:#fff;color:#0f172a}' +
      '.cta-body{background:#fff;border:1px solid #e2e8f0;border-top:0;border-radius:0 0 10px 10px;padding:14px;min-height:240px}' +
      '.cta-verdict{border-radius:10px;padding:12px 15px;margin-bottom:14px;border:1px solid;display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap}' +
      '.cta-verdict.ok{background:#f0fdf4;border-color:#86efac;color:#14532d}' +
      '.cta-verdict.warn{background:#fffbeb;border-color:#fde68a;color:#78350f}' +
      '.cta-verdict.bad{background:#fef2f2;border-color:#fecaca;color:#7f1d1d}' +
      '.cta-sec{margin-bottom:16px;border:1px solid #e2e8f0;border-radius:10px;overflow:hidden}' +
      '.cta-sech{background:#f8fafc;padding:9px 12px;border-bottom:1px solid #e2e8f0;display:flex;justify-content:space-between;align-items:center;font-size:12px;font-weight:900;color:#1e293b}' +
      '.cta-tbl{width:100%;border-collapse:collapse}' +
      '.cta-tbl th{background:#fff!important;color:#64748b!important;font-size:9px!important;text-transform:uppercase;letter-spacing:.04em;text-align:left;padding:7px 10px!important;border-bottom:1px solid #e2e8f0!important}' +
      '.cta-tbl td{padding:8px 10px!important;font-size:11px!important;color:#1e293b;border-bottom:1px solid #f1f5f9!important;vertical-align:top}' +
      '.cta-tbl tr.bad td{background:#fff5f5!important}.cta-tbl tr.warn td{background:#fffbeb!important}' +
      '.cta-pill{display:inline-flex;padding:3px 8px;border-radius:999px;font-size:9px;font-weight:900;white-space:nowrap}' +
      '.cta-pill.ok{background:#dcfce7;color:#15803d}.cta-pill.warn{background:#fef3c7;color:#b45309}.cta-pill.bad{background:#fee2e2;color:#dc2626}.cta-pill.info{background:#e0f2fe;color:#0369a1}' +
      '.cta-empty{min-height:220px;display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center;color:#64748b;gap:6px}' +
      '.cta-note{font-size:10px;color:#b91c1c;font-weight:700;margin-top:3px}' +
      '.cta-formula{font-family:ui-monospace,Consolas,monospace;font-size:10px;color:#475569;background:#f1f5f9;padding:1px 5px;border-radius:4px}' +
      '@media(max-width:900px){.cta-kpis{grid-template-columns:repeat(2,1fr)}.cta-search{width:100%}}';
    document.head.appendChild(s);
  }

  function makePage() {
    if (typeof document === 'undefined') return;
    var pg = q('page-cardtotalaudit');
    if (!pg) {
      var container = document.querySelector('.main') || document.body;
      pg = document.createElement('div');
      pg.className = 'page';
      pg.id = 'page-cardtotalaudit';
      container.appendChild(pg);
    }
    if (pg.getAttribute('data-cta-built') === '1') return;
    pg.setAttribute('data-cta-built', '1');
    pg.innerHTML =
      '<div class="cta-wrap">' +
        '<div class="cta-head">' +
          '<div>' +
            '<div class="cta-title">🧮 Card-Wise Sheet Total &amp; Subtotal Audit</div>' +
            '<div class="cta-sub">Mam sheet upload karo — Software card-wise check karega: (1) Sabhi employees ka Grand Total match, (2) Multi-entry employees (e.g. 3 me se 2 liya?) &amp; SUM formula, (3) Section subtotals, (4) Row calculation.</div>' +
          '</div>' +
          '<div class="cta-actions">' +
            '<div class="cta-ctrl"><label>Rounding Tolerance</label>' +
              '<select id="ctaTolSelect">' +
                '<option value="0">₹0 (Strict)</option>' +
                '<option value="10">₹10 OK</option>' +
                '<option value="20" selected>₹20 OK (Recommended)</option>' +
                '<option value="50">₹50 OK</option>' +
              '</select>' +
            '</div>' +
            '<div class="cta-ctrl"><label>Month Days</label>' +
              '<select id="ctaMonthDaysSelect">' +
                '<option value="auto" selected>Auto Detect</option>' +
                '<option value="30">30 Days</option>' +
                '<option value="31">31 Days</option>' +
                '<option value="28">28 Days</option>' +
                '<option value="29">29 Days</option>' +
              '</select>' +
            '</div>' +
            '<input type="file" id="ctaFileInput" accept=".xlsx,.xls,.csv" hidden>' +
            '<button class="cta-btn primary" id="ctaUploadBtn" data-upload="1">⬆ Upload Mam Sheet</button>' +
            '<button class="cta-btn export" id="ctaExportBtn" disabled>⬇ Export Audit Excel</button>' +
          '</div>' +
        '</div>' +
        '<div class="cta-kpis">' +
          '<div class="cta-kpi" id="ctaKpiSoft"><small>Software Sum (Active View)</small><b id="ctaValSoft">₹0</b><span id="ctaSubSoft">Upload sheet to verify</span></div>' +
          '<div class="cta-kpi" id="ctaKpiSheet"><small>Sheet Grand Total</small><b id="ctaValSheet">₹0</b><span id="ctaSubSheet">—</span></div>' +
          '<div class="cta-kpi" id="ctaKpiDiff"><small>Difference (Sheet - Software)</small><b id="ctaValDiff">₹0</b><span id="ctaSubDiff">Tolerance ±₹20</span></div>' +
          '<div class="cta-kpi" id="ctaKpiErr"><small>Errors / Formula Mismatch</small><b id="ctaValErr">0</b><span id="ctaSubErr">Multi-entry &amp; section checks</span></div>' +
        '</div>' +
        '<div class="cta-cardbar" id="ctaCardBar" style="display:none"></div>' +
        '<div class="cta-toolbar">' +
          '<div class="cta-filters" id="ctaFilters">' +
            '<button class="cta-fbtn active" data-filter="all">All Checks</button>' +
            '<button class="cta-fbtn" data-filter="errors">❌ Errors Only (&gt;Tolerance)</button>' +
            '<button class="cta-fbtn" data-filter="rounding">🟡 Rounding Diffs</button>' +
            '<button class="cta-fbtn" data-filter="multi">👥 Multi-Entry Employees</button>' +
            '<button class="cta-fbtn" data-filter="rows">🔢 Row Math Issues</button>' +
          '</div>' +
          '<input class="cta-search" id="ctaSearch" type="text" placeholder="Search Emp Code / Name / Section...">' +
        '</div>' +
        '<div class="cta-body" id="ctaResults"></div>' +
      '</div>';

    if (q('ctaUploadBtn')) q('ctaUploadBtn').onclick = function () { var inp = q('ctaFileInput'); if (inp) { inp.value = ''; inp.click(); } };
    if (q('ctaFileInput')) q('ctaFileInput').onchange = function (e) {
      var f = e.target.files && e.target.files[0];
      if (f) scanFile(f);
    };
    if (q('ctaTolSelect')) q('ctaTolSelect').onchange = function () {
      state.tolerance = Number(this.value || 20);
      reAuditCached();
    };
    if (q('ctaMonthDaysSelect')) q('ctaMonthDaysSelect').onchange = function () {
      state.monthDays = this.value || 'auto';
      reAuditCached();
    };
    if (q('ctaExportBtn')) q('ctaExportBtn').onclick = exportExcel;
    if (q('ctaSearch')) q('ctaSearch').oninput = function () { state.search = cleanText(this.value).toLowerCase(); render(); };
    Array.prototype.forEach.call(pg.querySelectorAll('.cta-fbtn'), function (b) {
      b.onclick = function () {
        state.filter = this.getAttribute('data-filter') || 'all';
        Array.prototype.forEach.call(pg.querySelectorAll('.cta-fbtn'), function (x) {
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
    if (!q('vn-cardtotalaudit')) {
      var item = document.createElement('div');
      item.className = 'vitem';
      item.id = 'vn-cardtotalaudit';
      item.setAttribute('onclick', "goPage('cardtotalaudit')");
      item.innerHTML = '<span class="vi">🧮</span>Card Total Audit <span class="vbadge vbadge-green">NEW</span>';
      var ma = q('vn-machineaudit');
      if (ma && ma.parentNode === sub) sub.insertBefore(item, ma.nextSibling);
      else sub.appendChild(item);
    }
  }

  function patchGo() {
    if (typeof root === 'undefined' || typeof root.goPage !== 'function' || root.goPage.__ctaWrapped) return;
    var old = root.goPage;
    function wrapped(name) {
      var r = old.apply(this, arguments);
      if (name === 'cardtotalaudit') {
        var sub = q('cat-sal');
        if (sub) sub.classList.remove('collapsed');
        var arr = q('arr-sal');
        if (arr) arr.style.transform = 'rotate(0deg)';
        makePage();
        render();
      }
      return r;
    }
    wrapped.__ctaWrapped = true;
    root.goPage = wrapped;
  }

  function reAuditCached() {
    if (!state.buffer || !state.file) { render(); return; }
    try {
      state.result = auditArrayBuffer(state.buffer, {
        fileName: state.file.name,
        tolerance: state.tolerance,
        monthDays: state.monthDays
      });
      if (state.activeCard !== 'ALL' && !state.result.cards.some(function (c) { return c.cardKey === state.activeCard; })) {
        state.activeCard = state.result.cards.length === 1 ? state.result.cards[0].cardKey : 'ALL';
      }
      render();
    } catch (err) {
      console.error(err);
    }
  }

  async function scanFile(file) {
    if (!file) return;
    state.file = file;
    var box = q('ctaResults');
    if (box) box.innerHTML = '<div class="cta-empty"><div>⏳</div><b>Scanning ' + esc(file.name) + '…</b><span>Card-wise totals, multi-entry formulas aur section subtotals check ho rahe hain.</span></div>';
    try {
      var buf = await file.arrayBuffer();
      state.buffer = new Uint8Array(buf);
      state.result = auditArrayBuffer(state.buffer, {
        fileName: file.name,
        tolerance: state.tolerance,
        monthDays: state.monthDays
      });
      state.activeCard = state.result.cards.length === 1 ? state.result.cards[0].cardKey : 'ALL';
      state.showAllRows = false;
      if (q('ctaExportBtn')) q('ctaExportBtn').disabled = !state.result.cards.length;
      render();
    } catch (err) {
      console.error(err);
      if (box) box.innerHTML = '<div class="cta-empty"><div>⚠️</div><b>File scan nahi ho payi</b><span>' + esc(err && err.message ? err.message : String(err)) + '</span></div>';
    }
  }

  function exportExcel() {
    if (!state.result || typeof XLSX === 'undefined') return;
    var wb = buildAuditExportWorkbook(state.result, XLSX);
    if (!wb) return;
    var base = String(state.result.fileName || 'Mam_Sheet').replace(/\.[^.]+$/, '');
    XLSX.writeFile(wb, 'Card_Total_Audit_' + base + '.xlsx');
  }

  function matchesSearch(txt) {
    if (!state.search) return true;
    return String(txt || '').toLowerCase().indexOf(state.search) >= 0;
  }

  function filterItemsByMode(list, kind) {
    return list.filter(function (item) {
      var s = kind === 'emp'
        ? [item.code, item.name, item.note].join(' ')
        : kind === 'sec'
        ? [item.sectionName, item.note].join(' ')
        : kind === 'row'
        ? [item.code, item.name, item.loc, (item.rowIssues || []).join(' ')].join(' ')
        : '';
      if (!matchesSearch(s)) return false;
      if (state.filter === 'errors') return item.status === 'ERROR' || (kind === 'row' && (item.rowIssues || []).length > 0);
      if (state.filter === 'rounding') return item.status === 'ROUNDING_OK';
      if (state.filter === 'multi') return kind === 'emp';
      if (state.filter === 'rows') return kind === 'row';
      return true;
    });
  }

  function renderCardDetails(card) {
    var html = '';
    // Verdict Banner
    var vCls = card.grandStatus === 'EXACT' ? 'ok' : (card.grandStatus === 'ROUNDING_OK' ? 'warn' : (card.grandStatus === 'MISSING' ? 'warn' : 'bad'));
    var vTitle =
      card.grandStatus === 'EXACT' ? '✅ Grand Total EXACT MATCH (' + fmtMoney(card.softwareGrandTotal) + ')' :
      card.grandStatus === 'ROUNDING_OK' ? '🟡 Grand Total ROUNDING OK (Diff ' + fmtSignedDiff(card.grandDiff) + ' — Tolerance ₹' + card.tolerance + ' ke andar)' :
      card.grandStatus === 'MISSING' ? '⚠ Sheet me bottom Grand Total row nahi mila (Software Sum = ' + fmtMoney(card.softwareGrandTotal) + ')' :
      '❌ Grand Total MISMATCH / FORMULA ERROR!';

    html += '<div class="cta-verdict ' + vCls + '"><div><b>' + esc(card.cardLabel) + ' — ' + esc(vTitle) + '</b>' +
      '<div style="font-size:11px;margin-top:3px">Software Total (' + card.activeRowCount + ' active rows, ' + card.employeeCount + ' employees): <b>' + fmtMoney(card.softwareGrandTotal) + '</b> · Sheet Total' + (card.grandTotalRowNo ? ' (Row ' + card.grandTotalRowNo + ')' : '') + ': <b>' + (card.sheetGrandTotal == null ? 'Missing' : fmtMoney(card.sheetGrandTotal)) + '</b> · Month Days Basis: <b>' + card.monthDays + 'd</b>' +
      (card.grandTotalFormula ? ' · Formula: <span class="cta-formula">=' + esc(card.grandTotalFormula) + '</span>' : '') +
      '</div>' +
      (card.grandFormulaIssues.length ? '<div class="cta-note">⚠ ' + esc(card.grandFormulaIssues.join(' | ')) + '</div>' : '') +
      '</div>' + statusBadge(card.grandStatus, card.grandDiff) + '</div>';

    // 1. Employee Multi-Entry Subtotals
    var empSubs = filterItemsByMode(card.employeeSubtotals, 'emp');
    if (state.filter !== 'rows' && (empSubs.length || state.filter === 'all' || state.filter === 'multi')) {
      html += '<div class="cta-sec"><div class="cta-sech"><span>👥 Employee Multi-Entry Subtotals (' + empSubs.length + ')</span>' +
        '<span style="font-size:10px;color:#64748b">Check: e.g. 3 entries me se 2 toh nahi liye gaye?</span></div>';
      if (!empSubs.length) {
        html += '<div style="padding:12px;font-size:11px;color:#64748b">Is filter ke liye koi multi-entry subtotal issue nahi hai.</div>';
      } else {
        html += '<table class="cta-tbl"><thead><tr><th>Code</th><th>Employee</th><th>Rows</th><th>Entries Breakdown</th><th>Software Sum</th><th>Sheet Subtotal</th><th>Diff</th><th>Status</th></tr></thead><tbody>';
        empSubs.forEach(function (es) {
          var rc = es.status === 'ERROR' ? 'bad' : (es.status === 'ROUNDING_OK' ? 'warn' : '');
          var breakdown = es.entries.map(function (e) { return 'R' + e.rowNo + (e.loc ? ' [' + e.loc + ']' : '') + ': ' + fmtMoney(e.total); }).join(' + ');
          html += '<tr class="' + rc + '">' +
            '<td><b>' + esc(es.code || '—') + '</b></td>' +
            '<td><b>' + esc(es.name || '—') + '</b><div style="font-size:10px;color:#64748b">Subtotal Row ' + es.rowNo + '</div></td>' +
            '<td>' + es.entryCount + (es.totalCardEntriesForEmp > es.entryCount ? ' / ' + es.totalCardEntriesForEmp + ' on card' : '') + '</td>' +
            '<td style="font-size:10px">' + esc(breakdown) +
              (es.formula ? '<div style="margin-top:2px"><span class="cta-formula">=' + esc(es.formula) + '</span></div>' : '') +
              (es.note ? '<div class="cta-note">⚠ ' + esc(es.note) + '</div>' : '') +
            '</td>' +
            '<td><b>' + fmtMoney(es.softwareSum) + '</b></td>' +
            '<td><b>' + fmtMoney(es.sheetTotal) + '</b></td>' +
            '<td style="font-weight:900;color:' + (es.status === 'ERROR' ? '#dc2626' : '#475569') + '">' + esc(fmtSignedDiff(es.diff)) + '</td>' +
            '<td>' + statusBadge(es.status, es.diff) + '</td>' +
          '</tr>';
        });
        html += '</tbody></table>';
      }
      html += '</div>';
    }

    // 2. Section Subtotals (CARD, OP-TE, Ring, etc.)
    var secSubs = filterItemsByMode(card.sectionSubtotals, 'sec');
    if (state.filter !== 'rows' && state.filter !== 'multi' && secSubs.length) {
      html += '<div class="cta-sec"><div class="cta-sech"><span>🏭 Section / Group Subtotals (' + secSubs.length + ')</span></div>' +
        '<table class="cta-tbl"><thead><tr><th>Section</th><th>Subtotal Row</th><th>Employees / Rows</th><th>Software Sum</th><th>Sheet Subtotal</th><th>Diff</th><th>Status</th></tr></thead><tbody>';
      secSubs.forEach(function (ss) {
        var rc = ss.status === 'ERROR' ? 'bad' : (ss.status === 'ROUNDING_OK' ? 'warn' : '');
        html += '<tr class="' + rc + '">' +
          '<td><b>' + esc(ss.sectionName) + '</b>' + (ss.note ? '<div class="cta-note">⚠ ' + esc(ss.note) + '</div>' : '') + '</td>' +
          '<td>Row ' + ss.rowNo + (ss.formula ? '<div><span class="cta-formula">=' + esc(ss.formula) + '</span></div>' : '') + '</td>' +
          '<td>' + ss.employeeCount + ' emp / ' + ss.entryCount + ' rows</td>' +
          '<td><b>' + fmtMoney(ss.softwareSum) + '</b></td>' +
          '<td><b>' + fmtMoney(ss.sheetTotal) + '</b></td>' +
          '<td style="font-weight:900;color:' + (ss.status === 'ERROR' ? '#dc2626' : '#475569') + '">' + esc(fmtSignedDiff(ss.diff)) + '</td>' +
          '<td>' + statusBadge(ss.status, ss.diff) + '</td>' +
        '</tr>';
      });
      html += '</tbody></table></div>';
    }

    // 3. Multi-entry employees WITHOUT subtotal rows
    var unsubMulti = card.multiEntryEmployees.filter(function (m) {
      return !m.hasSubtotalRow && matchesSearch([m.code, m.name].join(' '));
    });
    if (unsubMulti.length && (state.filter === 'all' || state.filter === 'multi')) {
      html += '<div class="cta-sec"><div class="cta-sech"><span>📌 Multi-Entry Employees Without Separate Subtotal Row (' + unsubMulti.length + ')</span></div>' +
        '<table class="cta-tbl"><thead><tr><th>Code</th><th>Employee</th><th>Entries</th><th>Row Details</th><th>Combined Software Sum</th><th>Status</th></tr></thead><tbody>';
      unsubMulti.forEach(function (m) {
        html += '<tr>' +
          '<td>' + esc(m.code || '—') + '</td><td><b>' + esc(m.name || '—') + '</b></td><td>' + m.entryCount + '</td>' +
          '<td style="font-size:10px">' + esc(m.entries.map(function (e) { return 'R' + e.rowNo + (e.loc ? ' [' + e.loc + ']' : '') + ': ' + fmtMoney(e.total); }).join(' + ')) + '</td>' +
          '<td><b>' + fmtMoney(m.softwareSum) + '</b></td><td>' + statusBadge(m.status, 0) + '</td></tr>';
      });
      html += '</tbody></table></div>';
    }

    // 4. Row Math Issues (Days vs 1..31 & Days * Rate)
    var rIssues = filterItemsByMode(card.rowIssues, 'row');
    if (rIssues.length || state.filter === 'rows') {
      html += '<div class="cta-sec"><div class="cta-sech"><span>🔢 Row-Level Calculation Audit (' + rIssues.length + ' issues)</span></div>';
      if (!rIssues.length) {
        html += '<div style="padding:12px;font-size:11px;color:#15803d;font-weight:700">✅ Sabhi rows ke Days (1..31 sum) aur Total (Days × Rate) bilkul sahi hain.</div>';
      } else {
        html += '<table class="cta-tbl"><thead><tr><th>Row</th><th>Code / Name</th><th>Loc</th><th>Daily Sum vs Days</th><th>Rate / Salry</th><th>Expected Total</th><th>Sheet Total</th><th>Issue</th></tr></thead><tbody>';
        rIssues.forEach(function (r) {
          html += '<tr class="bad">' +
            '<td>R' + r.rowNo + '</td>' +
            '<td><b>' + esc(r.code || '—') + '</b> · ' + esc(r.name || '—') + '</td>' +
            '<td>' + esc(r.loc || '—') + '</td>' +
            '<td>' + (r.hasDailyEntries ? (r.daySum1to31 + ' vs ' + (r.days == null ? '—' : r.days)) : (r.days == null ? '—' : r.days)) + '</td>' +
            '<td>' + (r.salary == null ? '—' : r.salary) + '</td>' +
            '<td><b>' + (r.expectedRowTotal == null ? '—' : fmtMoney(r.expectedRowTotal)) + '</b></td>' +
            '<td><b>' + fmtMoney(r.total) + '</b></td>' +
            '<td class="cta-note">' + esc(r.rowIssues.join('; ')) + '</td></tr>';
        });
        html += '</tbody></table>';
      }
      html += '</div>';
    }

    return html;
  }

  function render() {
    var box = q('ctaResults');
    if (!box) return;
    var bar = q('ctaCardBar');

    if (!state.result) {
      if (bar) bar.style.display = 'none';
      if (q('ctaValSoft')) q('ctaValSoft').textContent = '₹0';
      if (q('ctaValSheet')) q('ctaValSheet').textContent = '₹0';
      if (q('ctaValDiff')) q('ctaValDiff').textContent = '₹0';
      if (q('ctaValErr')) q('ctaValErr').textContent = '0';
      box.innerHTML = '<div class="cta-empty"><div style="font-size:36px">🧮</div><b>Card-Wise Sheet Total Audit Ready</b><span>Mam sheet (.xlsx, .xls ya .csv) upload karo — software turant card-wise Grand Total, 3-entry employee subtotals aur section totals verify karega.</span></div>';
      return;
    }

    var res = state.result;
    if (!res.cards.length) {
      if (bar) bar.style.display = 'none';
      box.innerHTML = '<div class="cta-empty"><div>⚠</div><b>Sheet me valid Card / Total data nahi mila</b><span>' + esc(res.warnings.join(' | ') || 'Code / Name / Total columns check karo.') + '</span></div>';
      return;
    }

    // Render Card Selector Bar
    if (bar) {
      bar.style.display = 'flex';
      var bHtml = '<button class="cta-cbtn ' + (state.activeCard === 'ALL' ? 'active' : '') + '" data-card="ALL">All Cards (' + res.cards.length + ')</button>';
      res.cards.forEach(function (c) {
        var cls = c.verdict === 'ERROR' ? 'err' : (c.verdict === 'ROUNDING_OK' || c.verdict === 'WARNING' ? 'rnd' : '');
        var icon = c.verdict === 'ERROR' ? '❌' : (c.verdict === 'ROUNDING_OK' || c.verdict === 'WARNING' ? '🟡' : '✅');
        bHtml += '<button class="cta-cbtn ' + cls + ' ' + (state.activeCard === c.cardKey ? 'active' : '') + '" data-card="' + esc(c.cardKey) + '">' + icon + ' ' + esc(c.cardLabel) + (c.grandDiff ? ' (' + esc(fmtSignedDiff(c.grandDiff)) + ')' : '') + '</button>';
      });
      bar.innerHTML = bHtml;
      Array.prototype.forEach.call(bar.querySelectorAll('.cta-cbtn'), function (btn) {
        btn.onclick = function () {
          state.activeCard = this.getAttribute('data-card') || 'ALL';
          render();
        };
      });
    }

    var selectedCards = state.activeCard === 'ALL' ? res.cards : res.cards.filter(function (c) { return c.cardKey === state.activeCard; });
    if (!selectedCards.length) selectedCards = res.cards;

    var softSum = round2(selectedCards.reduce(function (s, c) { return s + c.softwareGrandTotal; }, 0));
    var sheetSum = round2(selectedCards.reduce(function (s, c) { return s + (c.sheetGrandTotal || 0); }, 0));
    var diffSum = round2(sheetSum - softSum);
    var errSum = selectedCards.reduce(function (s, c) { return s + c.counts.criticalErrors; }, 0);
    var allMissing = selectedCards.some(function (c) { return c.sheetGrandTotal == null; });

    if (q('ctaValSoft')) q('ctaValSoft').textContent = fmtMoney(softSum);
    if (q('ctaSubSoft')) q('ctaSubSoft').textContent = selectedCards.reduce(function (s, c) { return s + c.activeRowCount; }, 0) + ' active entries / ' + selectedCards.reduce(function (s, c) { return s + c.employeeCount; }, 0) + ' employees';
    if (q('ctaValSheet')) q('ctaValSheet').textContent = allMissing && selectedCards.length === 1 ? 'MISSING' : fmtMoney(sheetSum);
    if (q('ctaSubSheet')) q('ctaSubSheet').textContent = selectedCards.length === 1 ? ('Row ' + (selectedCards[0].grandTotalRowNo || '—')) : (selectedCards.length + ' cards total');
    if (q('ctaValDiff')) q('ctaValDiff').textContent = fmtSignedDiff(diffSum);
    if (q('ctaSubDiff')) q('ctaSubDiff').textContent = 'Allowed Tolerance: ±' + fmtMoney(state.tolerance);
    if (q('ctaValErr')) q('ctaValErr').textContent = String(errSum);
    if (q('ctaSubErr')) q('ctaSubErr').textContent = selectedCards.reduce(function (s, c) { return s + c.counts.empSubErrors; }, 0) + ' emp subtotal · ' + selectedCards.reduce(function (s, c) { return s + c.counts.secSubErrors; }, 0) + ' section · ' + selectedCards.reduce(function (s, c) { return s + c.counts.rowIssues; }, 0) + ' row math';

    var kpiDiff = q('ctaKpiDiff');
    var kpiErr = q('ctaKpiErr');
    if (kpiDiff) {
      kpiDiff.className = 'cta-kpi ' + (Math.abs(diffSum) > state.tolerance || allMissing ? 'bad' : (Math.abs(diffSum) > 0 ? 'warn' : 'ok'));
    }
    if (kpiErr) {
      kpiErr.className = 'cta-kpi ' + (errSum > 0 ? 'bad' : 'ok');
    }

    var html = '';
    if (selectedCards.length > 1) {
      html += '<div class="cta-sec"><div class="cta-sech"><span>📋 Card-Wise Master Summary (' + selectedCards.length + ' Cards)</span><span>Click any Card tab above for deep dive</span></div>' +
        '<table class="cta-tbl"><thead><tr><th>Card</th><th>Employees</th><th>Active Rows</th><th>Software Total</th><th>Sheet Total</th><th>Diff</th><th>Emp Sub Err</th><th>Sec Sub Err</th><th>Row Err</th><th>Verdict</th></tr></thead><tbody>';
      selectedCards.forEach(function (c) {
        var rc = c.verdict === 'ERROR' ? 'bad' : (c.verdict === 'ROUNDING_OK' || c.verdict === 'WARNING' ? 'warn' : '');
        html += '<tr class="' + rc + '"><td><b>' + esc(c.cardLabel) + '</b></td><td>' + c.employeeCount + '</td><td>' + c.activeRowCount + '</td>' +
          '<td><b>' + fmtMoney(c.softwareGrandTotal) + '</b></td>' +
          '<td><b>' + (c.sheetGrandTotal == null ? 'MISSING' : fmtMoney(c.sheetGrandTotal)) + '</b></td>' +
          '<td style="font-weight:900">' + esc(fmtSignedDiff(c.grandDiff)) + '</td>' +
          '<td>' + c.counts.empSubErrors + '</td><td>' + c.counts.secSubErrors + '</td><td>' + c.counts.rowIssues + '</td>' +
          '<td>' + statusBadge(c.grandStatus, c.grandDiff) + '</td></tr>';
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
    root.ATPLCardTotalAuditorV1 = api;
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
