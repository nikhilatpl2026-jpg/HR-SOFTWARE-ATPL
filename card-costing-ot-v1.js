/* ATPL Card / Section Costing & Overtime Tracker V1
   Standalone Payroll Costing, Location/Machine Breakdown & Overtime (OT) Analytics module.
   Analyzes uploaded Excel/CSV files or read-only loaded All Files sheets to calculate:
   1. Card-wise Payroll Cost, Advance, Net Payable, Regular vs Extra/OT Shift Cost & Headcount.
   2. Section & Location/Machine Costing (e.g. Card, Ring, Winding, C13C, C13R, C11R, C13W).
   3. Employee Overtime Leaderboard (days > 1.0 shifts like 1.25 / 1.5 / 2.0 / 2.5 / 2.9, OT Cost, Max Shift).
   4. Multi-File / Month Comparison + Multi-Sheet Excel Export.
   100% isolated from All Files mutations and existing sync pipelines.
*/
(function (root) {
  'use strict';

  var VERSION = '2026.12.21-card-costing-ot-v1';
  if (root && typeof window !== 'undefined' && root === window && root.__ATPL_CARD_COSTING_OT_V1__ === VERSION) {
    return;
  }
  if (root && typeof window !== 'undefined' && root === window) {
    root.__ATPL_CARD_COSTING_OT_V1__ = VERSION;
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

  function round1(n) {
    return Math.round((Number(n) || 0) * 10) / 10;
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

  function fmtPct(v) {
    if (v == null || !isFinite(Number(v))) return '0%';
    return round1(v) + '%';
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

  function extractCardKey(headerText, sheetName, idx) {
    var s = cleanText(headerText) || cleanText(sheetName);
    var m = s.match(/card\s*(?:no\.?|number|#|-)?\s*0*(\d+)/i);
    if (m) return 'CARD_' + m[1];
    var m2 = s.match(/^card[-_\s]*([a-z0-9]+)/i);
    if (m2) return 'CARD_' + m2[1].toUpperCase();
    return 'SHEET_' + (idx + 1);
  }

  function readCellRaw(ws, r, c, XLSXLib) {
    var addr = XLSXLib.utils.encode_cell({ r: r, c: c });
    var cell = ws[addr];
    if (!cell) return { text: '', num: null };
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
    return { text: txtVal, num: numVal };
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

    if (daysCol < 0 && salCol >= 0 && totalCandidates.length >= 2) {
      var beforeSal = totalCandidates.filter(function (t) { return t.col < salCol; });
      if (beforeSal.length) daysCol = beforeSal[beforeSal.length - 1].col;
    } else if (daysCol < 0 && salCol >= 0 && totalCandidates.length === 1 && totalCandidates[0].col < salCol && netCandidates.length > 0) {
      daysCol = totalCandidates[0].col;
    }

    var totalCol = -1;
    if (salCol >= 0) {
      var afterSal = totalCandidates.filter(function (t) { return t.col > salCol; });
      if (afterSal.length) totalCol = afterSal[0].col;
    }
    if (totalCol < 0) {
      var nonDaysTotals = totalCandidates.filter(function (t) { return t.col !== daysCol; });
      if (nonDaysTotals.length) totalCol = nonDaysTotals[0].col;
    }
    if (totalCol < 0 && netCandidates.length) totalCol = netCandidates[0].col;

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

  function inferBestMonthDays(rows, fileName, sheetName, overrideMonthDays) {
    var ov = Number(overrideMonthDays);
    if (isFinite(ov) && ov >= 20 && ov <= 31) return ov;
    var byName = inferMonthDaysFromName(sheetName) || inferMonthDaysFromName(fileName);
    var monthlyRows = rows.filter(function (r) {
      return !r.isProduction && r.salary != null && r.salary >= 500 && r.days != null && r.days > 0 && r.gross > 0;
    });
    if (!monthlyRows.length) return byName || 30;
    var candidates = [30, 31, 28, 29];
    var bestMd = byName || 30;
    var bestScore = Infinity;
    candidates.forEach(function (md) {
      var err = 0;
      for (var i = 0; i < monthlyRows.length; i++) {
        var r = monthlyRows[i];
        err += Math.abs((r.days * r.salary) / md - r.gross);
      }
      if (byName && md === byName) err -= 0.01;
      if (err < bestScore) {
        bestScore = err;
        bestMd = md;
      }
    });
    return bestMd;
  }

  // ---------------- Core Costing & OT Extraction ----------------
  function parseWorksheetBlocks(ws, sheetName, fileName, opts, XLSXLib) {
    var ref = ws && ws['!ref'];
    if (!ref) return [];
    var range = XLSXLib.utils.decode_range(ref);
    var maxR = range.e.r;
    var maxC = Math.min(range.e.c, 60);

    var blocks = [];
    var hdr = null;
    var curBlock = null;
    var currentSection = 'General';
    var baseShiftDays = opts && opts.baseShiftDays ? Number(opts.baseShiftDays) : 26;

    for (var r = range.s.r; r <= maxR; r++) {
      var maybeHdr = matchHeaderAtRow(ws, r, maxC, XLSXLib);
      if (maybeHdr) {
        hdr = maybeHdr;
        curBlock = {
          sheetName: sheetName,
          fileName: fileName,
          cardIdx: blocks.length,
          cardKey: extractCardKey(hdr.nameHeaderText, sheetName, blocks.length),
          cardLabel: pickCardLabel(sheetName, hdr.nameHeaderText, blocks.length),
          hdr: hdr,
          rows: []
        };
        blocks.push(curBlock);
        currentSection = 'General';
        continue;
      }
      if (!hdr || !curBlock) continue;

      var cCode = hdr.code >= 0 ? readCellRaw(ws, r, hdr.code, XLSXLib) : { text: '', num: null };
      var cName = hdr.name >= 0 ? readCellRaw(ws, r, hdr.name, XLSXLib) : { text: '', num: null };
      var cLoc = hdr.loc >= 0 ? readCellRaw(ws, r, hdr.loc, XLSXLib) : { text: '', num: null };
      var cDays = hdr.days >= 0 ? readCellRaw(ws, r, hdr.days, XLSXLib) : { text: '', num: null };
      var cSal = hdr.salary >= 0 ? readCellRaw(ws, r, hdr.salary, XLSXLib) : { text: '', num: null };
      var cTot = hdr.total >= 0 ? readCellRaw(ws, r, hdr.total, XLSXLib) : { text: '', num: null };
      var cAdv = hdr.adv >= 0 ? readCellRaw(ws, r, hdr.adv, XLSXLib) : { text: '', num: null };
      var cNet = hdr.net >= 0 ? readCellRaw(ws, r, hdr.net, XLSXLib) : { text: '', num: null };

      var rawCode = cleanText(cCode.text);
      var code = normCode(rawCode);
      var name = cleanText(cName.text);
      var loc = cleanText(cLoc.text);
      var days = cDays.num;
      var sal = cSal.num;
      var tot = cTot.num;
      var adv = cAdv.num;
      var net = cNet.num;

      // Read 1..31 daily attendance cells
      var daySum1to31 = 0;
      var presentDayCount = 0;
      var regularFromDays = 0;
      var otFromDays = 0;
      var otDaysCount = 0;
      var maxSingleDay = 0;
      var hasDaily = false;

      for (var d = 0; d < hdr.dayCols.length; d++) {
        var dc = readCellRaw(ws, r, hdr.dayCols[d].col, XLSXLib);
        if (dc.num != null && dc.num > 0) {
          hasDaily = true;
          daySum1to31 += dc.num;
          presentDayCount += 1;
          if (dc.num > maxSingleDay) maxSingleDay = dc.num;
          // Ignore piece-rate production quantities (e.g. > 5 units per day) when computing shift OT
          if (dc.num <= 5) {
            if (dc.num > 1.001) {
              regularFromDays += 1;
              otFromDays += (dc.num - 1);
              otDaysCount += 1;
            } else {
              regularFromDays += dc.num;
            }
          }
        }
      }

      var hasAnyNum = (days != null && days !== 0) || (sal != null && sal !== 0) || (tot != null && tot !== 0) || (adv != null && adv !== 0) || (net != null && net !== 0) || hasDaily;
      var isCompletelyBlank = !rawCode && !name && !loc && !hasAnyNum;
      if (isCompletelyBlank) continue;

      // Section header row (e.g., "Card", "Ring", "Winding" with no Code/Totals)
      if (!rawCode && name && !isTotalLabel(name) && !hasAnyNum && !loc) {
        currentSection = name;
        continue;
      }

      // Skip total/subtotal summary rows from detail aggregation
      var labelTxt = name || rawCode || loc;
      if (!code && (!name || isTotalLabel(labelTxt))) continue;
      if (isTotalLabel(name) && (days == null && sal == null)) continue;
      if (!code && !name) continue;

      var gross = tot != null ? tot : 0;
      if (gross === 0 && (adv == null || adv === 0) && (net == null || net === 0) && !hasDaily) continue;

      var effDays = days != null ? days : (hasDaily ? daySum1to31 : 0);
      var isProduction = Boolean(
        (sal != null && sal > 0 && sal < 100 && effDays >= 35) ||
        (sal != null && sal > 0 && sal < 100 && maxSingleDay > 5)
      );

      curBlock.rows.push({
        rowNo: r + 1,
        code: code,
        name: name || ('Row ' + (r + 1)),
        loc: loc || currentSection || 'Unassigned',
        section: currentSection || 'General',
        days: effDays,
        salary: sal != null ? sal : 0,
        gross: gross,
        adv: adv != null ? adv : 0,
        net: net != null ? net : round2(gross - (adv || 0)),
        hasDaily: hasDaily,
        daySum1to31: round2(daySum1to31),
        presentDayCount: presentDayCount,
        regularFromDays: round2(regularFromDays),
        otFromDays: round2(otFromDays),
        otDaysCount: otDaysCount,
        maxSingleDay: round2(maxSingleDay),
        isProduction: isProduction,
        baseShiftDays: baseShiftDays
      });
    }

    return blocks.filter(function (b) { return b.rows.length > 0; });
  }

  function analyzeWorkbook(wb, opts, XLSXLib) {
    opts = opts || {};
    var fileName = cleanText(opts.fileName || 'Attendance.xlsx');
    var allBlocks = [];

    (wb.SheetNames || []).forEach(function (sn) {
      var ws = wb.Sheets[sn];
      if (!ws) return;
      var parsed = parseWorksheetBlocks(ws, sn, fileName, opts, XLSXLib);
      parsed.forEach(function (b) { allBlocks.push(b); });
    });

    var cards = [];
    var locMap = {};
    var empMap = {};

    allBlocks.forEach(function (blk) {
      var monthDays = inferBestMonthDays(blk.rows, fileName, blk.sheetName, opts.monthDays);
      var cRec = {
        cardKey: blk.cardKey,
        cardLabel: blk.cardLabel,
        sheetName: blk.sheetName,
        fileName: fileName,
        monthDays: monthDays,
        entryCount: blk.rows.length,
        workerSet: {},
        workerCount: 0,
        regularShifts: 0,
        otShifts: 0,
        otDaysCount: 0,
        regularCost: 0,
        otCost: 0,
        productionCost: 0,
        grossTotal: 0,
        advTotal: 0,
        netTotal: 0,
        otPct: 0,
        avgCostPerWorker: 0,
        topOtWorker: ''
      };

      var cardTopOtCost = -1;
      var nameToCode = {};
      blk.rows.forEach(function (r) {
        if (r.code && r.name) nameToCode[normName(r.name)] = r.code;
      });

      blk.rows.forEach(function (r) {
        var effCode = r.code || nameToCode[normName(r.name)] || '';
        var wKey = effCode ? ('C:' + effCode) : ('N:' + normName(r.name));
        cRec.workerSet[wKey] = true;

        var regShifts = 0;
        var otShifts = 0;
        var regCost = 0;
        var otCost = 0;
        var prodCost = 0;

        if (r.isProduction) {
          prodCost = r.gross;
        } else {
          var dailyRate = r.salary >= 500 ? (r.salary / monthDays) : (r.salary > 0 ? r.salary : (r.days > 0 ? r.gross / r.days : 0));
          if (r.hasDaily && (r.regularFromDays > 0 || r.otFromDays > 0)) {
            regShifts = r.regularFromDays;
            otShifts = r.otFromDays;
          } else if (r.days > (r.baseShiftDays || 26)) {
            regShifts = r.baseShiftDays || 26;
            otShifts = round2(r.days - regShifts);
          } else {
            regShifts = r.days;
            otShifts = 0;
          }
          otCost = round2(otShifts * dailyRate);
          if (otCost > r.gross && r.gross > 0) otCost = r.gross;
          regCost = round2(Math.max(0, r.gross - otCost));
        }

        cRec.regularShifts += regShifts;
        cRec.otShifts += otShifts;
        cRec.otDaysCount += r.otDaysCount;
        cRec.regularCost += regCost;
        cRec.otCost += otCost;
        cRec.productionCost += prodCost;
        cRec.grossTotal += r.gross;
        cRec.advTotal += r.adv;
        cRec.netTotal += r.net;

        // Location / Section breakdown
        var secName = cleanText(r.section) || 'General';
        var locName = cleanText(r.loc) || secName;
        var locKey = blk.cardLabel + '||' + secName + '||' + locName;
        if (!locMap[locKey]) {
          locMap[locKey] = {
            cardLabel: blk.cardLabel,
            section: secName,
            loc: locName,
            workerSet: {},
            entryCount: 0,
            regularShifts: 0,
            otShifts: 0,
            otDaysCount: 0,
            regularCost: 0,
            otCost: 0,
            productionCost: 0,
            grossTotal: 0,
            advTotal: 0,
            topOtCost: -1,
            topOtName: ''
          };
        }
        var lRec = locMap[locKey];
        lRec.workerSet[wKey] = true;
        lRec.entryCount += 1;
        lRec.regularShifts += regShifts;
        lRec.otShifts += otShifts;
        lRec.otDaysCount += r.otDaysCount;
        lRec.regularCost += regCost;
        lRec.otCost += otCost;
        lRec.productionCost += prodCost;
        lRec.grossTotal += r.gross;
        lRec.advTotal += r.adv;
        if (otCost > lRec.topOtCost && otShifts > 0) {
          lRec.topOtCost = otCost;
          lRec.topOtName = r.name + ' (' + round2(otShifts) + ' OT)';
        }

        // Employee Costing & OT aggregation
        if (!empMap[wKey]) {
          empMap[wKey] = {
            empKey: wKey,
            code: effCode,
            name: r.name,
            cards: {},
            locs: {},
            entries: 0,
            regularShifts: 0,
            otShifts: 0,
            otDaysCount: 0,
            maxSingleDay: 0,
            regularCost: 0,
            otCost: 0,
            productionCost: 0,
            grossTotal: 0,
            advTotal: 0,
            netTotal: 0
          };
        }
        var eRec = empMap[wKey];
        if (!eRec.code && effCode) eRec.code = effCode;
        eRec.cards[blk.cardLabel] = true;
        eRec.locs[locName] = true;
        eRec.entries += 1;
        eRec.regularShifts += regShifts;
        eRec.otShifts += otShifts;
        eRec.otDaysCount += r.otDaysCount;
        if (r.maxSingleDay > eRec.maxSingleDay) eRec.maxSingleDay = r.maxSingleDay;
        eRec.regularCost += regCost;
        eRec.otCost += otCost;
        eRec.productionCost += prodCost;
        eRec.grossTotal += r.gross;
        eRec.advTotal += r.adv;
        eRec.netTotal += r.net;

        if (otCost > cardTopOtCost && otShifts > 0) {
          cardTopOtCost = otCost;
          cRec.topOtWorker = r.name + ' (' + round2(otShifts) + ' OT)';
        }
      });

      cRec.workerCount = Object.keys(cRec.workerSet).length;
      cRec.regularShifts = round2(cRec.regularShifts);
      cRec.otShifts = round2(cRec.otShifts);
      cRec.regularCost = round2(cRec.regularCost);
      cRec.otCost = round2(cRec.otCost);
      cRec.productionCost = round2(cRec.productionCost);
      cRec.grossTotal = round2(cRec.grossTotal);
      cRec.advTotal = round2(cRec.advTotal);
      cRec.netTotal = round2(cRec.netTotal);
      cRec.otPct = cRec.grossTotal > 0 ? round1((cRec.otCost / cRec.grossTotal) * 100) : 0;
      cRec.avgCostPerWorker = cRec.workerCount > 0 ? round2(cRec.grossTotal / cRec.workerCount) : 0;
      delete cRec.workerSet;
      cards.push(cRec);
    });

    var locations = Object.keys(locMap).map(function (k) {
      var x = locMap[k];
      return {
        cardLabel: x.cardLabel,
        section: x.section,
        loc: x.loc,
        workerCount: Object.keys(x.workerSet).length,
        entryCount: x.entryCount,
        regularShifts: round2(x.regularShifts),
        otShifts: round2(x.otShifts),
        otDaysCount: x.otDaysCount,
        regularCost: round2(x.regularCost),
        otCost: round2(x.otCost),
        productionCost: round2(x.productionCost),
        grossTotal: round2(x.grossTotal),
        advTotal: round2(x.advTotal),
        otPct: x.grossTotal > 0 ? round1((x.otCost / x.grossTotal) * 100) : 0,
        topOtWorker: x.topOtName || '—'
      };
    }).sort(function (a, b) { return b.grossTotal - a.grossTotal; });

    var employees = Object.keys(empMap).map(function (k) {
      var e = empMap[k];
      var totalSh = round2(e.regularShifts + e.otShifts);
      return {
        code: e.code || '—',
        name: e.name,
        cardsText: Object.keys(e.cards).join(', '),
        locsText: Object.keys(e.locs).join(', '),
        entries: e.entries,
        totalShifts: totalSh,
        regularShifts: round2(e.regularShifts),
        otShifts: round2(e.otShifts),
        otDaysCount: e.otDaysCount,
        maxSingleDay: e.maxSingleDay,
        regularCost: round2(e.regularCost),
        otCost: round2(e.otCost),
        productionCost: round2(e.productionCost),
        grossTotal: round2(e.grossTotal),
        advTotal: round2(e.advTotal),
        netTotal: round2(e.netTotal),
        otPct: e.grossTotal > 0 ? round1((e.otCost / e.grossTotal) * 100) : 0
      };
    }).sort(function (a, b) { return b.otCost - a.otCost || b.otShifts - a.otShifts || b.grossTotal - a.grossTotal; });

    var totals = {
      fileName: fileName,
      cardCount: cards.length,
      locationCount: locations.length,
      workerCount: employees.length,
      regularShifts: round2(cards.reduce(function (s, c) { return s + c.regularShifts; }, 0)),
      otShifts: round2(cards.reduce(function (s, c) { return s + c.otShifts; }, 0)),
      regularCost: round2(cards.reduce(function (s, c) { return s + c.regularCost; }, 0)),
      otCost: round2(cards.reduce(function (s, c) { return s + c.otCost; }, 0)),
      productionCost: round2(cards.reduce(function (s, c) { return s + c.productionCost; }, 0)),
      grossTotal: round2(cards.reduce(function (s, c) { return s + c.grossTotal; }, 0)),
      advTotal: round2(cards.reduce(function (s, c) { return s + c.advTotal; }, 0)),
      netTotal: round2(cards.reduce(function (s, c) { return s + c.netTotal; }, 0))
    };
    totals.otPct = totals.grossTotal > 0 ? round1((totals.otCost / totals.grossTotal) * 100) : 0;

    return {
      fileName: fileName,
      totals: totals,
      cards: cards,
      locations: locations,
      employees: employees
    };
  }

  function analyzeArrayBuffer(buf, opts) {
    opts = opts || {};
    var XLSXLib = opts.XLSX || (typeof XLSX !== 'undefined' ? XLSX : null);
    if (!XLSXLib) throw new Error('XLSX library missing');
    var wb = XLSXLib.read(new Uint8Array(buf), { type: 'array', cellFormula: false });
    return analyzeWorkbook(wb, opts, XLSXLib);
  }

  function compareReports(reports) {
    if (!Array.isArray(reports) || reports.length < 2) return [];
    var cardNames = {};
    reports.forEach(function (rep) {
      (rep.cards || []).forEach(function (c) { cardNames[c.cardLabel] = true; });
    });
    var first = reports[0];
    var latest = reports[reports.length - 1];
    return Object.keys(cardNames).map(function (label) {
      var a = (first.cards || []).find(function (c) { return c.cardLabel === label; });
      var b = (latest.cards || []).find(function (c) { return c.cardLabel === label; });
      var gA = a ? a.grossTotal : 0;
      var gB = b ? b.grossTotal : 0;
      var otA = a ? a.otCost : 0;
      var otB = b ? b.otCost : 0;
      var diffG = round2(gB - gA);
      var diffOt = round2(otB - otA);
      return {
        cardLabel: label,
        baseFile: first.fileName,
        currFile: latest.fileName,
        workersBase: a ? a.workerCount : 0,
        workersCurr: b ? b.workerCount : 0,
        grossBase: gA,
        grossCurr: gB,
        grossDiff: diffG,
        grossPct: gA > 0 ? round1((diffG / gA) * 100) : 0,
        otBase: otA,
        otCurr: otB,
        otDiff: diffOt
      };
    }).sort(function (x, y) { return Math.abs(y.grossDiff) - Math.abs(x.grossDiff); });
  }

  function buildExportWorkbook(reports, activeIdx, XLSXLib) {
    var rep = reports[activeIdx] || reports[0];
    var wb = XLSXLib.utils.book_new();
    var cRows = [['Card', 'Sheet', 'Month Days', 'Workers', 'Regular Shifts', 'OT Shifts', 'Regular Cost', 'OT Cost', 'OT %', 'Production Cost', 'Gross Total', 'Advance', 'Net Payable', 'Avg/Worker', 'Top OT Worker']];
    (rep.cards || []).forEach(function (c) {
      cRows.push([c.cardLabel, c.sheetName, c.monthDays, c.workerCount, c.regularShifts, c.otShifts, c.regularCost, c.otCost, c.otPct, c.productionCost, c.grossTotal, c.advTotal, c.netTotal, c.avgCostPerWorker, c.topOtWorker || '—']);
    });
    XLSXLib.utils.book_append_sheet(wb, XLSXLib.utils.aoa_to_sheet(cRows), 'Card Costing');

    var lRows = [['Card', 'Section', 'Location / Machine', 'Workers', 'Entries', 'Regular Shifts', 'OT Shifts', 'OT Days', 'Regular Cost', 'OT Cost', 'OT %', 'Production Cost', 'Gross Total', 'Top OT Worker']];
    (rep.locations || []).forEach(function (l) {
      lRows.push([l.cardLabel, l.section, l.loc, l.workerCount, l.entryCount, l.regularShifts, l.otShifts, l.otDaysCount, l.regularCost, l.otCost, l.otPct, l.productionCost, l.grossTotal, l.topOtWorker]);
    });
    XLSXLib.utils.book_append_sheet(wb, XLSXLib.utils.aoa_to_sheet(lRows), 'Location Costing');

    var eRows = [['Code', 'Name', 'Cards', 'Locations', 'Entries', 'Total Shifts', 'Regular Shifts', 'OT Shifts', 'Days >1.0 Shift', 'Max Shift/Day', 'Regular Cost', 'OT Cost', 'OT %', 'Production Cost', 'Gross Total', 'Advance', 'Net Payable']];
    (rep.employees || []).forEach(function (e) {
      eRows.push([e.code, e.name, e.cardsText, e.locsText, e.entries, e.totalShifts, e.regularShifts, e.otShifts, e.otDaysCount, e.maxSingleDay, e.regularCost, e.otCost, e.otPct, e.productionCost, e.grossTotal, e.advTotal, e.netTotal]);
    });
    XLSXLib.utils.book_append_sheet(wb, XLSXLib.utils.aoa_to_sheet(eRows), 'OT Leaderboard');

    var cmp = compareReports(reports);
    if (cmp.length) {
      var mRows = [['Card', 'Base (' + cmp[0].baseFile + ')', 'Current (' + cmp[0].currFile + ')', 'Gross Diff', 'Change %', 'Base OT Cost', 'Current OT Cost', 'OT Diff']];
      cmp.forEach(function (m) {
        mRows.push([m.cardLabel, m.grossBase, m.grossCurr, m.grossDiff, m.grossPct, m.otBase, m.otCurr, m.otDiff]);
      });
      XLSXLib.utils.book_append_sheet(wb, XLSXLib.utils.aoa_to_sheet(mRows), 'Month Compare');
    }
    return wb;
  }

  // ---------------- Browser UI ----------------
  var state = {
    reports: [],
    activeReportIdx: 0,
    tab: 'cards',
    cardFilter: 'ALL',
    search: '',
    baseShiftDays: 26,
    onlyOtWorkers: true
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
    if (typeof document === 'undefined' || q('ccoStyles')) return;
    var s = document.createElement('style');
    s.id = 'ccoStyles';
    s.textContent =
      '#page-cardcosting{font-family:Inter,system-ui,-apple-system,sans-serif}' +
      '#page-cardcosting.active{display:flex!important;flex-direction:column!important;flex:1 1 auto!important;min-height:0!important;height:100%!important;overflow-y:auto!important;overflow-x:hidden!important;background:#f8fafc!important}' +
      '.cco-wrap{padding:18px 22px;max-width:1420px;width:100%;margin:0 auto;box-sizing:border-box}' +
      '.cco-head{display:flex;justify-content:space-between;align-items:flex-start;gap:12px;flex-wrap:wrap;margin-bottom:14px}' +
      '.cco-title{font-size:20px;font-weight:900;color:#0f172a;letter-spacing:-0.02em}' +
      '.cco-sub{font-size:12px;color:#64748b;margin-top:3px;max-width:760px;line-height:1.45}' +
      '.cco-actions{display:flex;gap:8px;align-items:center;flex-wrap:wrap}' +
      '.cco-btn{height:35px;border-radius:8px;border:1px solid #cbd5e1;background:#fff;color:#334155;padding:0 13px;font-size:12px;font-weight:800;cursor:pointer;display:inline-flex;align-items:center;gap:6px}' +
      '.cco-btn:hover{background:#f1f5f9}' +
      '.cco-btn.primary{background:#4f46e5;color:#fff;border-color:#4f46e5}' +
      '.cco-btn.green{background:#0f766e;color:#fff;border-color:#0f766e}' +
      '.cco-btn:disabled{opacity:.45;cursor:not-allowed}' +
      '.cco-kpis{display:grid;grid-template-columns:repeat(4,1fr);gap:10px;margin-bottom:14px}' +
      '.cco-kpi{background:#fff;border:1px solid #e2e8f0;border-radius:11px;padding:12px 14px}' +
      '.cco-kpi small{display:block;font-size:10px;font-weight:800;text-transform:uppercase;color:#64748b}' +
      '.cco-kpi b{display:block;font-size:21px;font-weight:900;color:#0f172a;margin-top:3px}' +
      '.cco-kpi span{display:block;font-size:11px;color:#64748b;margin-top:2px}' +
      '.cco-kpi.ot{border-color:#fde68a;background:#fffbeb}.cco-kpi.ot b{color:#b45309}' +
      '.cco-kpi.cost{border-color:#c7d2fe;background:#eef2ff}.cco-kpi.cost b{color:#3730a3}' +
      '.cco-files{display:flex;gap:6px;flex-wrap:wrap;margin-bottom:12px}' +
      '.cco-fchip{border:1px solid #cbd5e1;background:#fff;color:#334155;border-radius:999px;padding:5px 12px;font-size:11px;font-weight:800;cursor:pointer}' +
      '.cco-fchip.active{background:#0f172a;color:#fff;border-color:#0f172a}' +
      '.cco-toolbar{display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;background:#fff;border:1px solid #e2e8f0;border-radius:10px 10px 0 0;padding:10px 14px}' +
      '.cco-tabs{display:flex;gap:6px;flex-wrap:wrap}' +
      '.cco-tab{border:1px solid #cbd5e1;background:#f8fafc;color:#475569;border-radius:7px;padding:6px 11px;font-size:11.5px;font-weight:800;cursor:pointer}' +
      '.cco-tab.active{background:#4f46e5;color:#fff;border-color:#4f46e5}' +
      '.cco-panel{background:#fff;border:1px solid #e2e8f0;border-top:0;border-radius:0 0 10px 10px;padding:14px;min-height:240px}' +
      '.cco-tbl{width:100%;border-collapse:collapse}' +
      '.cco-tbl th{background:#f8fafc!important;color:#64748b!important;font-size:10px!important;text-transform:uppercase;text-align:left;padding:9px 10px!important;border-bottom:1px solid #e2e8f0!important}' +
      '.cco-tbl td{padding:9px 10px!important;font-size:11.5px!important;color:#1e293b;border-bottom:1px solid #f1f5f9!important;vertical-align:middle}' +
      '.cco-bar-bg{width:110px;height:8px;background:#e2e8f0;border-radius:999px;overflow:hidden;display:inline-flex}' +
      '.cco-bar-reg{background:#4f46e5;height:100%}.cco-bar-ot{background:#f59e0b;height:100%}' +
      '.cco-pill{display:inline-flex;padding:2px 8px;border-radius:999px;font-size:10px;font-weight:900;white-space:nowrap}' +
      '.cco-pill.ok{background:#dcfce7;color:#15803d}.cco-pill.warn{background:#fef3c7;color:#b45309}.cco-pill.bad{background:#fee2e2;color:#dc2626}.cco-pill.info{background:#e0e7ff;color:#3730a3}' +
      '.cco-empty{min-height:230px;display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center;color:#64748b;gap:7px}' +
      '@media(max-width:900px){.cco-kpis{grid-template-columns:repeat(2,1fr)}}';
    document.head.appendChild(s);
  }

  function makePage() {
    if (typeof document === 'undefined') return;
    var pg = q('page-cardcosting');
    if (!pg) {
      var container = document.querySelector('.main') || document.body;
      pg = document.createElement('div');
      pg.className = 'page';
      pg.id = 'page-cardcosting';
      container.appendChild(pg);
    }
    if (pg.getAttribute('data-cco-built') === '1') return;
    pg.setAttribute('data-cco-built', '1');
    pg.innerHTML =
      '<div class="cco-wrap">' +
        '<div class="cco-head">' +
          '<div>' +
            '<div class="cco-title">📊 Card / Section Costing &amp; Overtime Tracker</div>' +
            '<div class="cco-sub">Har Card, Section (Ring / Card / Winding) aur Machine Location ka exact Payroll Cost, Overtime (1.25 / 1.5 / 2.5 extra hazri) aur Month Comparison ek screen par dekho.</div>' +
          '</div>' +
          '<div class="cco-actions">' +
            '<input type="file" id="ccoFileInput" accept=".xlsx,.xls,.csv" multiple style="display:none">' +
            '<button type="button" class="cco-btn primary" id="ccoUploadBtn">📤 Upload Sheet(s)</button>' +
            '<button type="button" class="cco-btn" id="ccoLoadAllFilesBtn">📂 Load All Files</button>' +
            '<button type="button" class="cco-btn green" id="ccoExportBtn" disabled>⬇ Export Excel</button>' +
          '</div>' +
        '</div>' +
        '<div class="cco-kpis">' +
          '<div class="cco-kpi cost"><small>Total Payroll Cost</small><b id="ccoKpiGross">₹0</b><span id="ccoKpiNetSub">Upload sheet or Load All Files</span></div>' +
          '<div class="cco-kpi ot"><small>Extra / Overtime (OT) Cost</small><b id="ccoKpiOtCost">₹0</b><span id="ccoKpiOtSub">0 OT Shifts (0%)</span></div>' +
          '<div class="cco-kpi"><small>Production / Piece-Rate</small><b id="ccoKpiProd">₹0</b><span id="ccoKpiHeadSub">0 Cards · 0 Workers</span></div>' +
          '<div class="cco-kpi"><small>Highest Cost / OT Center</small><b id="ccoKpiTopCard">—</b><span id="ccoKpiTopLoc">—</span></div>' +
        '</div>' +
        '<div class="cco-files" id="ccoFileTabs" style="display:none"></div>' +
        '<div class="cco-toolbar">' +
          '<div class="cco-tabs">' +
            '<button type="button" class="cco-tab active" data-tab="cards">🏭 Card Costing</button>' +
            '<button type="button" class="cco-tab" data-tab="locations">⚙️ Section &amp; Location</button>' +
            '<button type="button" class="cco-tab" data-tab="ot">⏱️ Overtime Leaders</button>' +
            '<button type="button" class="cco-tab" data-tab="compare">📈 Multi-Month Compare</button>' +
          '</div>' +
          '<div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">' +
            '<select id="ccoCardFilter" style="height:32px;border:1px solid #cbd5e1;border-radius:7px;padding:0 8px;font-size:11.5px;background:#fff"><option value="ALL">All Cards</option></select>' +
            '<input type="text" id="ccoSearch" placeholder="Search Card / Loc / Code / Name..." style="height:32px;border:1px solid #cbd5e1;border-radius:7px;padding:0 10px;font-size:12px;width:220px;background:#fff">' +
          '</div>' +
        '</div>' +
        '<div class="cco-panel" id="ccoPanel"></div>' +
      '</div>';

    wireEvents(pg);
    render();
  }

  function wireEvents(pg) {
    if (q('ccoUploadBtn')) {
      q('ccoUploadBtn').onclick = function () {
        if (q('ccoFileInput')) {
          q('ccoFileInput').value = '';
          q('ccoFileInput').click();
        }
      };
    }
    if (q('ccoFileInput')) {
      q('ccoFileInput').onchange = function (ev) {
        var files = ev.target && ev.target.files ? Array.prototype.slice.call(ev.target.files) : [];
        if (files.length) loadUploadedFiles(files);
      };
    }
    if (q('ccoLoadAllFilesBtn')) {
      q('ccoLoadAllFilesBtn').onclick = loadFromAllFiles;
    }
    if (q('ccoExportBtn')) {
      q('ccoExportBtn').onclick = function () {
        if (!state.reports.length || typeof XLSX === 'undefined') return;
        var wb = buildExportWorkbook(state.reports, state.activeReportIdx, XLSX);
        XLSX.writeFile(wb, 'ATPL_Card_Costing_OT_' + Date.now() + '.xlsx');
      };
    }
    if (q('ccoCardFilter')) {
      q('ccoCardFilter').onchange = function () {
        state.cardFilter = this.value || 'ALL';
        renderBody();
      };
    }
    if (q('ccoSearch')) {
      q('ccoSearch').oninput = function () {
        state.search = cleanText(this.value).toLowerCase();
        renderBody();
      };
    }
    Array.prototype.forEach.call(pg.querySelectorAll('.cco-tab'), function (b) {
      b.onclick = function () {
        state.tab = this.getAttribute('data-tab') || 'cards';
        Array.prototype.forEach.call(pg.querySelectorAll('.cco-tab'), function (x) {
          x.classList.toggle('active', x === b);
        });
        renderBody();
      };
    });
  }

  function loadUploadedFiles(files) {
    if (typeof XLSX === 'undefined') return;
    var loaded = [];
    var done = 0;
    files.forEach(function (file) {
      var reader = new FileReader();
      reader.onload = function (e) {
        try {
          var rep = analyzeArrayBuffer(e.target.result, {
            XLSX: XLSX,
            fileName: file.name,
            baseShiftDays: state.baseShiftDays
          });
          if (rep.cards.length) loaded.push(rep);
        } catch (_) {}
        done++;
        if (done === files.length && loaded.length) {
          state.reports = loaded;
          state.activeReportIdx = 0;
          state.cardFilter = 'ALL';
          render();
        }
      };
      reader.readAsArrayBuffer(file);
    });
  }

  function loadFromAllFiles() {
    if (typeof XLSX === 'undefined') return false;
    var filesList = [];
    if (typeof root.getAllLoadedSalaryFiles === 'function') {
      try { filesList = root.getAllLoadedSalaryFiles() || []; } catch (_) {}
    } else if (Array.isArray(root.FILES)) {
      filesList = root.FILES;
    }
    var loaded = [];
    filesList.forEach(function (f) {
      if (!f || !f.wb) return;
      try {
        var rep = analyzeWorkbook(f.wb, { fileName: f.name || 'File.xlsx', baseShiftDays: state.baseShiftDays }, XLSX);
        if (rep.cards.length) loaded.push(rep);
      } catch (_) {}
    });
    if (!loaded.length) {
      if (root && typeof root.showToast === 'function') {
        root.showToast('⚠ All Files me abhi koi Card / Salary sheet load nahi hai — Upload Sheet(s) dabao.');
      }
      return false;
    }
    state.reports = loaded;
    state.activeReportIdx = 0;
    state.cardFilter = 'ALL';
    render();
    return true;
  }

  function render() {
    var has = state.reports.length > 0;
    if (q('ccoExportBtn')) q('ccoExportBtn').disabled = !has;

    var fTabs = q('ccoFileTabs');
    if (fTabs) {
      if (state.reports.length > 1) {
        fTabs.style.display = 'flex';
        fTabs.innerHTML = state.reports.map(function (r, idx) {
          return '<button type="button" class="cco-fchip ' + (idx === state.activeReportIdx ? 'active' : '') + '" data-ridx="' + idx + '">' +
            esc(r.fileName) + ' (' + fmtMoney(r.totals.grossTotal) + ')</button>';
        }).join('');
        Array.prototype.forEach.call(fTabs.querySelectorAll('[data-ridx]'), function (btn) {
          btn.onclick = function () {
            state.activeReportIdx = parseInt(this.getAttribute('data-ridx'), 10) || 0;
            state.cardFilter = 'ALL';
            render();
          };
        });
      } else {
        fTabs.style.display = 'none';
      }
    }

    var rep = state.reports[state.activeReportIdx] || null;
    if (!rep) {
      if (q('ccoKpiGross')) q('ccoKpiGross').textContent = '₹0';
      if (q('ccoKpiNetSub')) q('ccoKpiNetSub').textContent = 'Upload sheet or Load All Files';
      if (q('ccoKpiOtCost')) q('ccoKpiOtCost').textContent = '₹0';
      if (q('ccoKpiOtSub')) q('ccoKpiOtSub').textContent = '0 OT Shifts (0%)';
      if (q('ccoKpiProd')) q('ccoKpiProd').textContent = '₹0';
      if (q('ccoKpiHeadSub')) q('ccoKpiHeadSub').textContent = '0 Cards · 0 Workers';
      if (q('ccoKpiTopCard')) q('ccoKpiTopCard').textContent = '—';
      if (q('ccoKpiTopLoc')) q('ccoKpiTopLoc').textContent = '—';
      renderBody();
      return;
    }

    var t = rep.totals;
    if (q('ccoKpiGross')) q('ccoKpiGross').textContent = fmtMoney(t.grossTotal);
    if (q('ccoKpiNetSub')) q('ccoKpiNetSub').textContent = 'Adv: ' + fmtMoney(t.advTotal) + ' · Net: ' + fmtMoney(t.netTotal);
    if (q('ccoKpiOtCost')) q('ccoKpiOtCost').textContent = fmtMoney(t.otCost);
    if (q('ccoKpiOtSub')) q('ccoKpiOtSub').textContent = t.otShifts + ' Extra OT Shifts (' + fmtPct(t.otPct) + ' of payroll)';
    if (q('ccoKpiProd')) q('ccoKpiProd').textContent = fmtMoney(t.productionCost);
    if (q('ccoKpiHeadSub')) q('ccoKpiHeadSub').textContent = t.cardCount + ' Cards · ' + t.workerCount + ' Workers';

    var topCard = rep.cards.slice().sort(function (a, b) { return b.grossTotal - a.grossTotal; })[0];
    var topOtLoc = rep.locations.slice().sort(function (a, b) { return b.otCost - a.otCost; })[0];
    if (q('ccoKpiTopCard')) q('ccoKpiTopCard').textContent = topCard ? (topCard.cardLabel + ' (' + fmtMoney(topCard.grossTotal) + ')') : '—';
    if (q('ccoKpiTopLoc')) q('ccoKpiTopLoc').textContent = topOtLoc ? ('Top OT Loc: ' + topOtLoc.loc + ' (' + fmtMoney(topOtLoc.otCost) + ')') : '—';

    var sel = q('ccoCardFilter');
    if (sel) {
      var optsHtml = '<option value="ALL">All Cards (' + rep.cards.length + ')</option>';
      rep.cards.forEach(function (c) {
        optsHtml += '<option value="' + esc(c.cardLabel) + '">' + esc(c.cardLabel) + '</option>';
      });
      sel.innerHTML = optsHtml;
      sel.value = state.cardFilter;
    }

    renderBody();
  }

  function renderBody() {
    var box = q('ccoPanel');
    if (!box) return;
    var rep = state.reports[state.activeReportIdx] || null;
    if (!rep) {
      box.innerHTML = '<div class="cco-empty"><div style="font-size:36px">📊</div><b>Card Costing &amp; Overtime Tracker Ready</b><span>Upar <b>Upload Sheet(s)</b> se Attendance/Salary Excel ya CSV daalo, ya <b>Load All Files</b> dabao.</span></div>';
      return;
    }

    var cf = state.cardFilter;
    var sq = state.search;

    if (state.tab === 'cards') {
      var cards = rep.cards.filter(function (c) {
        if (cf !== 'ALL' && c.cardLabel !== cf) return false;
        if (sq && (c.cardLabel + ' ' + c.sheetName + ' ' + (c.topOtWorker || '')).toLowerCase().indexOf(sq) < 0) return false;
        return true;
      });
      var h = '<table class="cco-tbl"><thead><tr>' +
        '<th>Card</th><th>Workers</th><th>Regular Shifts</th><th>OT Shifts</th><th>Cost Mix (Reg vs OT)</th>' +
        '<th>Regular Cost</th><th>OT Cost</th><th>OT %</th><th>Prod Cost</th><th>Gross Total</th><th>Adv</th><th>Net Payable</th><th>Top OT Worker</th>' +
        '</tr></thead><tbody>';
      cards.forEach(function (c) {
        var otShare = c.grossTotal > 0 ? Math.min(100, (c.otCost / c.grossTotal) * 100) : 0;
        var regShare = Math.max(0, 100 - otShare);
        var otPill = c.otPct >= 25 ? 'bad' : (c.otPct >= 12 ? 'warn' : 'ok');
        h += '<tr>' +
          '<td><b>' + esc(c.cardLabel) + '</b><div style="font-size:10px;color:#64748b">' + esc(c.sheetName) + ' · ' + c.monthDays + 'd</div></td>' +
          '<td>' + c.workerCount + '</td>' +
          '<td>' + c.regularShifts + '</td>' +
          '<td><b style="color:#b45309">' + c.otShifts + '</b></td>' +
          '<td><div class="cco-bar-bg"><div class="cco-bar-reg" style="width:' + regShare + '%"></div><div class="cco-bar-ot" style="width:' + otShare + '%"></div></div></td>' +
          '<td>' + fmtMoney(c.regularCost) + '</td>' +
          '<td><b style="color:#b45309">' + fmtMoney(c.otCost) + '</b></td>' +
          '<td><span class="cco-pill ' + otPill + '">' + fmtPct(c.otPct) + '</span></td>' +
          '<td>' + (c.productionCost > 0 ? fmtMoney(c.productionCost) : '—') + '</td>' +
          '<td><b>' + fmtMoney(c.grossTotal) + '</b></td>' +
          '<td>' + (c.advTotal > 0 ? fmtMoney(c.advTotal) : '—') + '</td>' +
          '<td><b>' + fmtMoney(c.netTotal) + '</b></td>' +
          '<td style="font-size:11px">' + esc(c.topOtWorker || '—') + '</td>' +
          '</tr>';
      });
      h += '</tbody></table>';
      box.innerHTML = cards.length ? h : '<div class="cco-empty">Matching Card nahi mila.</div>';
      return;
    }

    if (state.tab === 'locations') {
      var locs = rep.locations.filter(function (l) {
        if (cf !== 'ALL' && l.cardLabel !== cf) return false;
        if (sq && (l.cardLabel + ' ' + l.section + ' ' + l.loc + ' ' + l.topOtWorker).toLowerCase().indexOf(sq) < 0) return false;
        return true;
      });
      var hl = '<table class="cco-tbl"><thead><tr>' +
        '<th>Card</th><th>Section</th><th>Location / Machine</th><th>Workers</th><th>Reg Shifts</th><th>OT Shifts</th><th>OT Days</th><th>Regular Cost</th><th>OT Cost</th><th>OT %</th><th>Prod Cost</th><th>Total Cost</th><th>Top OT Worker</th>' +
        '</tr></thead><tbody>';
      locs.forEach(function (l) {
        var otPill = l.otPct >= 25 ? 'bad' : (l.otPct >= 12 ? 'warn' : 'ok');
        hl += '<tr>' +
          '<td>' + esc(l.cardLabel) + '</td>' +
          '<td><b>' + esc(l.section) + '</b></td>' +
          '<td><span class="cco-pill info">' + esc(l.loc) + '</span></td>' +
          '<td>' + l.workerCount + ' (' + l.entryCount + ')</td>' +
          '<td>' + l.regularShifts + '</td>' +
          '<td><b style="color:#b45309">' + l.otShifts + '</b></td>' +
          '<td>' + l.otDaysCount + 'd</td>' +
          '<td>' + fmtMoney(l.regularCost) + '</td>' +
          '<td><b style="color:#b45309">' + fmtMoney(l.otCost) + '</b></td>' +
          '<td><span class="cco-pill ' + otPill + '">' + fmtPct(l.otPct) + '</span></td>' +
          '<td>' + (l.productionCost > 0 ? fmtMoney(l.productionCost) : '—') + '</td>' +
          '<td><b>' + fmtMoney(l.grossTotal) + '</b></td>' +
          '<td style="font-size:11px">' + esc(l.topOtWorker) + '</td>' +
          '</tr>';
      });
      hl += '</tbody></table>';
      box.innerHTML = locs.length ? hl : '<div class="cco-empty">Matching Section / Location nahi mila.</div>';
      return;
    }

    if (state.tab === 'ot') {
      var emps = rep.employees.filter(function (e) {
        if (cf !== 'ALL' && e.cardsText.indexOf(cf) < 0) return false;
        if (sq && (e.code + ' ' + e.name + ' ' + e.locsText + ' ' + e.cardsText).toLowerCase().indexOf(sq) < 0) return false;
        return true;
      });
      var ho = '<table class="cco-tbl"><thead><tr>' +
        '<th>Code</th><th>Employee Name</th><th>Locations</th><th>Total Shifts</th><th>Regular</th><th>Extra OT Shifts</th><th>Days &gt;1.0</th><th>Max Day Shift</th><th>OT Cost</th><th>OT %</th><th>Gross Total</th><th>Adv</th><th>Net</th>' +
        '</tr></thead><tbody>';
      emps.forEach(function (e) {
        var otPill = e.otPct >= 30 ? 'bad' : (e.otShifts > 0 ? 'warn' : 'ok');
        ho += '<tr>' +
          '<td><b style="font-family:ui-monospace,monospace">' + esc(e.code) + '</b></td>' +
          '<td><b>' + esc(e.name) + '</b><div style="font-size:10px;color:#64748b">' + esc(e.cardsText) + '</div></td>' +
          '<td>' + esc(e.locsText) + '</td>' +
          '<td><b>' + e.totalShifts + '</b></td>' +
          '<td>' + e.regularShifts + '</td>' +
          '<td><b style="color:#b45309">' + e.otShifts + '</b></td>' +
          '<td>' + e.otDaysCount + '</td>' +
          '<td>' + (e.maxSingleDay > 0 ? e.maxSingleDay : '—') + '</td>' +
          '<td><b style="color:#b45309">' + fmtMoney(e.otCost) + '</b></td>' +
          '<td><span class="cco-pill ' + otPill + '">' + fmtPct(e.otPct) + '</span></td>' +
          '<td><b>' + fmtMoney(e.grossTotal) + '</b></td>' +
          '<td>' + (e.advTotal > 0 ? fmtMoney(e.advTotal) : '—') + '</td>' +
          '<td>' + fmtMoney(e.netTotal) + '</td>' +
          '</tr>';
      });
      ho += '</tbody></table>';
      box.innerHTML = emps.length ? ho : '<div class="cco-empty">Matching Worker nahi mila.</div>';
      return;
    }

    if (state.tab === 'compare') {
      var cmp = compareReports(state.reports);
      if (!cmp.length) {
        box.innerHTML = '<div class="cco-empty"><div>📈</div><b>Multi-Month Comparison ke liye 2 ya zyada sheets select karo</b><span>"Upload Sheet(s)" me Ctrl dabakar 2 mahine ki files ek sath select karo (e.g. Oct + Nov), ya "Load All Files" use karo.</span></div>';
        return;
      }
      var hc = '<table class="cco-tbl"><thead><tr>' +
        '<th>Card</th><th>Base (' + esc(cmp[0].baseFile) + ')</th><th>Latest (' + esc(cmp[0].currFile) + ')</th><th>Cost Diff</th><th>Change %</th><th>Base OT Cost</th><th>Latest OT Cost</th><th>OT Diff</th>' +
        '</tr></thead><tbody>';
      cmp.forEach(function (m) {
        var pill = m.grossDiff > 0 ? 'bad' : (m.grossDiff < 0 ? 'ok' : 'info');
        hc += '<tr>' +
          '<td><b>' + esc(m.cardLabel) + '</b></td>' +
          '<td>' + fmtMoney(m.grossBase) + ' <small style="color:#64748b">(' + m.workersBase + 'w)</small></td>' +
          '<td>' + fmtMoney(m.grossCurr) + ' <small style="color:#64748b">(' + m.workersCurr + 'w)</small></td>' +
          '<td><span class="cco-pill ' + pill + '">' + (m.grossDiff >= 0 ? '+' : '') + fmtMoney(m.grossDiff) + '</span></td>' +
          '<td><b>' + (m.grossPct >= 0 ? '+' : '') + m.grossPct + '%</b></td>' +
          '<td>' + fmtMoney(m.otBase) + '</td>' +
          '<td>' + fmtMoney(m.otCurr) + '</td>' +
          '<td><b style="color:' + (m.otDiff > 0 ? '#b45309' : '#15803d') + '">' + (m.otDiff >= 0 ? '+' : '') + fmtMoney(m.otDiff) + '</b></td>' +
          '</tr>';
      });
      hc += '</tbody></table>';
      box.innerHTML = hc;
    }
  }

  function ensureNav() {
    if (typeof document === 'undefined') return;
    var sub = q('cat-sal');
    if (!sub) return;
    if (!q('vn-cardcosting')) {
      var item = document.createElement('div');
      item.className = 'vitem';
      item.id = 'vn-cardcosting';
      item.setAttribute('onclick', "goPage('cardcosting')");
      item.innerHTML = '<span class="vi">📊</span>Card Costing &amp; OT <span class="vbadge vbadge-green">NEW</span>';
      var anchor = q('vn-mamsalaryaudit') || q('vn-audit');
      if (anchor && anchor.parentNode === sub) {
        sub.insertBefore(item, anchor.nextSibling);
      } else {
        sub.appendChild(item);
      }
    }
  }

  function patchGo() {
    if (typeof root === 'undefined' || typeof root.goPage !== 'function' || root.goPage.__ccoWrapped) return;
    var orig = root.goPage;
    function wrapped(name) {
      var r = orig.apply(this, arguments);
      if (name === 'cardcosting') {
        ensureNav();
        makePage();
        var vn = q('vn-cardcosting');
        if (vn) vn.classList.add('active');
        var pg = q('page-cardcosting');
        if (pg) pg.classList.add('active');
        if (!state.reports.length) loadFromAllFiles();
        else render();
      }
      return r;
    }
    wrapped.__ccoWrapped = true;
    wrapped.__original = orig;
    root.goPage = wrapped;
  }

  function boot() {
    if (typeof document === 'undefined') return;
    addCss();
    ensureNav();
    makePage();
    patchGo();
    setTimeout(function () { ensureNav(); patchGo(); }, 850);
  }

  var api = {
    version: VERSION,
    analyzeWorkbook: analyzeWorkbook,
    analyzeArrayBuffer: analyzeArrayBuffer,
    compareReports: compareReports,
    buildExportWorkbook: buildExportWorkbook,
    loadFromAllFiles: loadFromAllFiles,
    render: render
  };

  if (root && typeof window !== 'undefined' && root === window) {
    root.ATPLCardCostingOtV1 = api;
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
