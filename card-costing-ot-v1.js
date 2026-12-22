/* ATPL Card / Section Costing & Overtime Tracker V2
   Dedicated Textile Mill Card Costing & Overtime Analytics module:
   1. Card Salary Extraction: Reads each Card's Grand Total Salary (e.g. Card No. 01 = ₹5,00,000), Calculated Gross, Advance, Net Payable, Regular vs OT Cost.
   2. Flexible Maal / Production Sheet Parser: Supports single or multiple numeric columns (e.g. 200 | 95 | 36 across separate columns OR comma-separated "200,95,36"), Card-per-Sheet, Card-per-Column matrix, and interactive Column-to-Card mapping ("depending upon sheet columns").
   3. Exact Card Costing Formula: Costing (₹/Unit) = Card Salary Total ÷ Total Maal Produced (plus Manual Maal Quick-Edit & Unit Multiplier).
   4. Section/Location Breakdown, Employee OT Leaderboard (1.25/1.5/2.0/2.5+ shifts), Multi-Month Compare & Multi-Sheet Excel Export.
   100% isolated from All Files mutations and existing sync pipelines.
*/
(function (root) {
  'use strict';

  var VERSION = '2026.12.22-card-costing-ot-v2';
  if (root && typeof window !== 'undefined' && root === window && root.__ATPL_CARD_COSTING_OT_V1__ === VERSION) {
    return;
  }
  if (root && typeof window !== 'undefined' && root === window) {
    root.__ATPL_CARD_COSTING_OT_V1__ = VERSION;
  }

  // ---------------- Pure Helpers ----------------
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

  function fmtNum(v) {
    if (v == null || !isFinite(Number(v))) return '—';
    var n = Number(v);
    var hasDec = Math.abs(n - Math.round(n)) > 0.009;
    try {
      return n.toLocaleString('en-IN', { minimumFractionDigits: hasDec ? 2 : 0, maximumFractionDigits: 2 });
    } catch (_) {
      return n.toFixed(hasDec ? 2 : 0);
    }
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
    return /^(grand\s*total|sub\s*total|subtotal|card\s*total|net\s*total|final\s*total|total|g\s*total|avg|average)$/.test(h);
  }

  function isGrandTotalLabel(v) {
    var h = normHeader(v);
    if (!h) return false;
    return /(grand\s*total|g\s*total|card\s*total|net\s*payable|final\s*total)/.test(h);
  }

  function canonicalCardFromText(txt) {
    var s = cleanText(txt);
    if (!s) return { cardNum: null, cardKey: '' };
    var m = s.match(/card\s*(?:no\.?|number|#|-)?\s*0*(\d+)/i);
    if (m) {
      var n = parseInt(m[1], 10);
      return { cardNum: n, cardKey: 'CARD_' + n };
    }
    var m2 = s.match(/^c[-\s]?0*(\d{1,2})(?:[a-z]|$)/i);
    if (m2) {
      var n2 = parseInt(m2[1], 10);
      return { cardNum: n2, cardKey: 'CARD_' + n2 };
    }
    return { cardNum: null, cardKey: '' };
  }

  function pickCardLabel(sheetName, nameHeaderText, idx) {
    var sn = cleanText(sheetName);
    var nh = cleanText(nameHeaderText);
    var mSn = sn.match(/card\s*(?:no\.?|number|#|-)?\s*0*(\d+)(?:\s+(.+))?/i);
    var mNh = nh.match(/card\s*(?:no\.?|number|#|-)?\s*0*(\d+)(?:\s+(.+))?/i);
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
    var fromSn = canonicalCardFromText(sheetName);
    if (fromSn.cardKey) return fromSn.cardKey;
    var fromHdr = canonicalCardFromText(headerText);
    if (fromHdr.cardKey) return fromHdr.cardKey;
    return 'SHEET_' + (idx + 1);
  }

  function readCellRaw(ws, r, c, XLSXLib) {
    var addr = XLSXLib.utils.encode_cell({ r: r, c: c });
    var cell = ws[addr];
    if (!cell) return { text: '', num: null, isRawNumber: false };
    var isRawNum = typeof cell.v === 'number' && isFinite(cell.v);
    var numVal = isRawNum ? cell.v : null;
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
    return { text: txtVal, num: numVal, isRawNumber: isRawNum };
  }

  // Parse multi-value Maal cell: e.g. 200, or "200, 95, 36", or "200+95+36", or "200 / 95 / 36"
  function parseMaalCell(cellRaw) {
    if (!cellRaw) return { sum: 0, parts: [], isNumeric: false };
    if (cellRaw.isRawNumber && cellRaw.num != null && isFinite(cellRaw.num)) {
      return { sum: round2(cellRaw.num), parts: [round2(cellRaw.num)], isNumeric: true };
    }
    var txt = cleanText(cellRaw.text);
    if (!txt || txt === '-' || txt === '--' || /^na$/i.test(txt)) {
      return { sum: 0, parts: [], isNumeric: false };
    }
    // Check if text is a formatted single currency/thousands number (no spaces after commas, valid 3-digit or Indian grouping)
    if (/^[+-]?\d{1,3}(?:,\d{3})+(?:\.\d+)?$/.test(txt) || /^[+-]?\d{1,2}(?:,\d{2})+,\d{3}(?:\.\d+)?$/.test(txt)) {
      var single = parseFloat(txt.replace(/,/g, ''));
      if (isFinite(single)) return { sum: round2(single), parts: [round2(single)], isNumeric: true };
    }
    // Strip optional unit/lot suffixes and split multi-value cells like "200, 95, 36"
    var cleaned = txt.replace(/\((?:lot[^)]*)\)/ig, ',').replace(/\[(?:lot[^\]]*)\]/ig, ',');
    var tokens = cleaned.split(/[,;+\/\n]+/).map(function (t) {
      return cleanText(t).replace(/(?:kgs?|bags?|pcs?)\.?$/i, '').trim();
    }).filter(Boolean);
    if (!tokens.length) return { sum: 0, parts: [], isNumeric: false };
    var parts = [];
    var sum = 0;
    for (var i = 0; i < tokens.length; i++) {
      var s = tokens[i].replace(/,/g, '');
      if (!/^[+-]?\d+(?:\.\d+)?$/.test(s)) {
        return { sum: 0, parts: [], isNumeric: false };
      }
      var n = parseFloat(s);
      if (!isFinite(n)) return { sum: 0, parts: [], isNumeric: false };
      parts.push(round2(n));
      sum += n;
    }
    return { sum: round2(sum), parts: parts, isNumeric: parts.length > 0 };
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

  // ---------------- Core Salary & OT Sheet Parser ----------------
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
          rows: [],
          totalEvents: [],
          blankStreak: 0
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
      if (isCompletelyBlank) {
        curBlock.blankStreak++;
        continue;
      }

      // Section banner (e.g. "Card", "Ring", "Winding")
      if (!rawCode && name && !isTotalLabel(name) && !hasAnyNum && !loc) {
        currentSection = name;
        curBlock.blankStreak = 0;
        continue;
      }

      // Capture subtotal / Grand Total rows so we extract the exact Sheet Grand Total (e.g. ₹5,00,000)
      var labelTxt = name || rawCode || loc;
      var looksLikeTotalRow =
        (!code && (!name || isTotalLabel(labelTxt)) && (tot != null || net != null)) ||
        (isTotalLabel(name) && days == null && sal == null && (tot != null || net != null));
      if (looksLikeTotalRow) {
        curBlock.totalEvents.push({
          rowNo: r + 1,
          label: labelTxt || 'Total',
          isGrandLabel: isGrandTotalLabel(labelTxt),
          blankGapBefore: curBlock.blankStreak,
          sheetTotal: tot != null ? round2(tot) : null,
          sheetNetTotal: net != null ? round2(net) : null
        });
        curBlock.blankStreak = 0;
        continue;
      }
      if (!code && !name) continue;
      curBlock.blankStreak = 0;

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

  function resolveSheetGrandTotal(blk, calculatedGross) {
    var evs = blk.totalEvents || [];
    if (!evs.length) return { sheetGrandTotal: null, sheetSideTotal: null };

    var grandEv = null;
    for (var i = evs.length - 1; i >= 0; i--) {
      if (evs[i].isGrandLabel) { grandEv = evs[i]; break; }
    }
    if (!grandEv) {
      for (var j = evs.length - 1; j >= 0; j--) {
        var e = evs[j];
        var val = e.sheetNetTotal != null ? e.sheetNetTotal : e.sheetTotal;
        if (e.sheetNetTotal != null || e.blankGapBefore >= 1 || (e.sheetTotal != null && e.sheetTotal >= calculatedGross * 0.55)) {
          grandEv = e;
          break;
        }
        if (val != null && j === evs.length - 1 && evs.length >= 2) {
          grandEv = e;
          break;
        }
      }
    }
    if (!grandEv && evs.length === 1 && evs[0].sheetTotal >= calculatedGross * 0.55) {
      grandEv = evs[0];
    }
    if (!grandEv) return { sheetGrandTotal: null, sheetSideTotal: null };
    return {
      sheetGrandTotal: grandEv.sheetTotal,
      sheetSideTotal: grandEv.sheetNetTotal
    };
  }

  function analyzeWorkbook(wb, opts, XLSXLib) {
    opts = opts || {};
    var fileName = cleanText(opts.fileName || 'Salary.xlsx');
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
        sheetGrandTotal: null,
        sheetSideTotal: null,
        effectiveSalary: 0,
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

        var secName = cleanText(r.section) || 'General';
        var locName = cleanText(r.loc) || secName;
        var locKey = blk.cardLabel + '||' + secName + '||' + locName;
        if (!locMap[locKey]) {
          locMap[locKey] = {
            cardLabel: blk.cardLabel,
            cardKey: blk.cardKey,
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

      var gt = resolveSheetGrandTotal(blk, cRec.grossTotal);
      cRec.sheetGrandTotal = gt.sheetGrandTotal;
      cRec.sheetSideTotal = gt.sheetSideTotal;
      cRec.effectiveSalary = cRec.sheetSideTotal != null ? cRec.sheetSideTotal : (cRec.sheetGrandTotal != null ? cRec.sheetGrandTotal : cRec.grossTotal);
      cRec.otPct = cRec.effectiveSalary > 0 ? round1((cRec.otCost / cRec.effectiveSalary) * 100) : 0;
      cRec.avgCostPerWorker = cRec.workerCount > 0 ? round2(cRec.effectiveSalary / cRec.workerCount) : 0;
      delete cRec.workerSet;
      cards.push(cRec);
    });

    var locations = Object.keys(locMap).map(function (k) {
      var x = locMap[k];
      return {
        cardLabel: x.cardLabel,
        cardKey: x.cardKey,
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
      effectiveSalaryTotal: round2(cards.reduce(function (s, c) { return s + c.effectiveSalary; }, 0)),
      advTotal: round2(cards.reduce(function (s, c) { return s + c.advTotal; }, 0)),
      netTotal: round2(cards.reduce(function (s, c) { return s + c.netTotal; }, 0))
    };
    totals.otPct = totals.effectiveSalaryTotal > 0 ? round1((totals.otCost / totals.effectiveSalaryTotal) * 100) : 0;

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

  // ---------------- Flexible Maal / Production Sheet Parser ----------------
  var NON_MAAL_HEADER_RE = /^(sr|s\s*no|sr\s*no|sl\s*no|no|date|dt|day|code|emp\s*code|e\s*code|id|rate|salry|salary|wage|avg|average|cost|costing|amount|amt|total\s*amt|adv|advance|remark|remarks)$/i;
  var SUMMARY_MAAL_HEADER_RE = /^(total|grand\s*total|sub\s*total|total\s*maal|total\s*wt|total\s*weight|total\s*kg|total\s*prod|total\s*production|net\s*wt|net\s*weight)$/i;

  function detectMaalHeaderRow(ws, maxR, maxC, XLSXLib) {
    var bestRow = -1;
    var bestScore = -1;
    var limitR = Math.min(maxR, 12);
    for (var r = 0; r <= limitR; r++) {
      var textCount = 0;
      var numOnlyCount = 0;
      var maalKeywordScore = 0;
      for (var c = 0; c <= maxC; c++) {
        var cell = readCellRaw(ws, r, c, XLSXLib);
        if (!cell.text) continue;
        if (cell.num != null && /^\d+(\.\d+)?$/.test(cell.text)) {
          numOnlyCount++;
        } else {
          textCount++;
          var h = normHeader(cell.text);
          if (/(maal|prod|kg|wt|weight|card|count|shift|bags|hank|lot|date|machine|name|loc)/.test(h)) {
            maalKeywordScore += 3;
          }
        }
      }
      var score = textCount * 2 + maalKeywordScore - numOnlyCount;
      if (textCount >= 2 && score > bestScore) {
        bestScore = score;
        bestRow = r;
      }
    }
    return bestRow;
  }

  function parseMaalSheet(ws, sheetName, fileName, sheetIdx, XLSXLib) {
    var ref = ws && ws['!ref'];
    if (!ref) return null;
    var range = XLSXLib.utils.decode_range(ref);
    var maxR = range.e.r;
    var maxC = Math.min(range.e.c, 60);

    var hdrRow = detectMaalHeaderRow(ws, maxR, maxC, XLSXLib);
    var startDataRow = hdrRow >= 0 ? (hdrRow + 1) : range.s.r;
    var sheetCard = canonicalCardFromText(sheetName);

    var cols = [];
    for (var c = 0; c <= maxC; c++) {
      var hdrText = hdrRow >= 0 ? readCellRaw(ws, hdrRow, c, XLSXLib).text : ('Col ' + colToLetters(c));
      if (!hdrText) hdrText = 'Col ' + colToLetters(c);
      var colLetter = colToLetters(c);
      var colCard = canonicalCardFromText(hdrText);
      var nh = normHeader(hdrText);

      var sum = 0;
      var nonZeroCount = 0;
      var samples = [];
      var splitSeen = false;

      for (var r = startDataRow; r <= maxR; r++) {
        // Check if this row is a Summary/Total row by inspecting first 2 label columns
        var rowIsTotal = false;
        for (var lc = 0; lc <= Math.min(2, maxC); lc++) {
          var lCell = readCellRaw(ws, r, lc, XLSXLib).text;
          if (lCell && isTotalLabel(lCell)) { rowIsTotal = true; break; }
        }
        if (rowIsTotal) continue;

        var cellRaw = readCellRaw(ws, r, c, XLSXLib);
        var parsed = parseMaalCell(cellRaw);
        if (parsed.isNumeric && parsed.sum > 0) {
          sum += parsed.sum;
          nonZeroCount++;
          if (parsed.parts.length > 1) splitSeen = true;
          if (samples.length < 4) samples.push(parsed.parts.length > 1 ? parsed.parts.join('+') : String(parsed.sum));
        }
      }

      if (nonZeroCount === 0 && sum === 0) continue;

      var isNonMaalMeta = NON_MAAL_HEADER_RE.test(nh) && !colCard.cardKey;
      var isSummaryCol = SUMMARY_MAAL_HEADER_RE.test(nh);
      var looksDayCol = /^(?:[1-9]|[12]\d|3[01])$/.test(hdrText);

      // Default select component columns (e.g. 200, 95, 36 or Card-1..13 columns), NOT summary total col if component cols exist
      cols.push({
        colId: 'S' + sheetIdx + '_C' + c,
        sheetIdx: sheetIdx,
        sheetName: sheetName,
        colIdx: c,
        colLetter: colLetter,
        header: hdrText,
        sum: round2(sum),
        nonZeroCount: nonZeroCount,
        samples: samples,
        splitSeen: splitSeen,
        isNonMaalMeta: isNonMaalMeta,
        isSummaryCol: isSummaryCol,
        looksDayCol: looksDayCol,
        cardKey: colCard.cardKey || sheetCard.cardKey || 'AUTO',
        selected: false
      });
    }

    if (!cols.length) return null;

    var candidateCols = cols.filter(function (x) { return !x.isNonMaalMeta; });
    var detailCols = candidateCols.filter(function (x) { return !x.isSummaryCol; });
    var summaryCols = candidateCols.filter(function (x) { return x.isSummaryCol; });

    // If there are multiple component columns (like 200, 95, 36 or day columns 1..31), auto-select them!
    // Otherwise if only a Summary column (e.g. Total Weight / Maal) exists, select that.
    if (detailCols.length > 0) {
      detailCols.forEach(function (x) { x.selected = true; });
    } else if (summaryCols.length > 0) {
      summaryCols[0].selected = true;
    }

    return {
      sheetIdx: sheetIdx,
      sheetName: sheetName,
      fileName: fileName,
      hdrRow: hdrRow,
      sheetCardKey: sheetCard.cardKey || '',
      cols: cols
    };
  }

  function analyzeMaalWorkbook(wb, opts, XLSXLib) {
    opts = opts || {};
    var fileName = cleanText(opts.fileName || 'Maal_Sheet.xlsx');
    var sheets = [];
    var allCols = [];

    (wb.SheetNames || []).forEach(function (sn, idx) {
      var ws = wb.Sheets[sn];
      if (!ws) return;
      var ps = parseMaalSheet(ws, sn, fileName, idx, XLSXLib);
      if (ps) {
        sheets.push(ps);
        ps.cols.forEach(function (col) { allCols.push(col); });
      }
    });

    return {
      fileName: fileName,
      sheets: sheets,
      columns: allCols
    };
  }

  function analyzeMaalArrayBuffer(buf, opts) {
    opts = opts || {};
    var XLSXLib = opts.XLSX || (typeof XLSX !== 'undefined' ? XLSX : null);
    if (!XLSXLib) throw new Error('XLSX library missing');
    var wb = XLSXLib.read(new Uint8Array(buf), { type: 'array', cellFormula: false });
    return analyzeMaalWorkbook(wb, opts, XLSXLib);
  }

  // ---------------- Core Card Salary ÷ Maal Costing Combiner ----------------
  function computeCardCosting(salaryReport, maalReport, options) {
    options = options || {};
    var salaryMode = options.salaryMode === 'net' ? 'net' : 'grand';
    var unitLabel = cleanText(options.unitLabel || 'Kg') || 'Kg';
    var multiplier = Number(options.unitMultiplier);
    if (!isFinite(multiplier) || multiplier <= 0) multiplier = 1;
    var manualMaalByCard = options.manualMaalByCard || {};
    var manualSalaryByCard = options.manualSalaryByCard || {};
    var cards = (salaryReport && Array.isArray(salaryReport.cards)) ? salaryReport.cards : [];
    var maalCols = (maalReport && Array.isArray(maalReport.columns)) ? maalReport.columns : [];

    var selectedCols = maalCols.filter(function (c) { return c.selected; });

    // If Maal columns exist without explicit Card assignment ('AUTO') and there is 1 Card in salary report, map all to that Card!
    // If multiple Cards exist and selected columns are 'AUTO', allow matching by sheetCardKey or user assignment or proportional/shared pool preview.
    var rows = cards.map(function (c) {
      var salaryUsed = salaryMode === 'net' ? c.netTotal : c.effectiveSalary;
      if (manualSalaryByCard[c.cardKey] != null && isFinite(Number(manualSalaryByCard[c.cardKey]))) {
        salaryUsed = Number(manualSalaryByCard[c.cardKey]);
      }

      var matchedCols = selectedCols.filter(function (mc) {
        if (mc.cardKey === c.cardKey) return true;
        if (cards.length === 1 && mc.cardKey === 'AUTO') return true;
        return false;
      });

      var rawMaalFromCols = round2(matchedCols.reduce(function (s, mc) { return s + mc.sum; }, 0));
      var hasManualMaal = manualMaalByCard[c.cardKey] != null && manualMaalByCard[c.cardKey] !== '' && isFinite(Number(manualMaalByCard[c.cardKey]));
      var totalMaal = hasManualMaal ? round2(Number(manualMaalByCard[c.cardKey])) : round2(rawMaalFromCols * multiplier);

      var costingPerUnit = totalMaal > 0 ? round2(salaryUsed / totalMaal) : null;
      var otCostPerUnit = totalMaal > 0 ? round2(c.otCost / totalMaal) : null;
      var colBreakdown = matchedCols.map(function (mc) {
        return mc.header + ' (' + fmtNum(mc.sum) + ')';
      }).join(' + ');

      return {
        cardKey: c.cardKey,
        cardLabel: c.cardLabel,
        sheetName: c.sheetName,
        workerCount: c.workerCount,
        sheetGrandTotal: c.sheetGrandTotal,
        sheetSideTotal: c.sheetSideTotal,
        grossTotal: c.grossTotal,
        advTotal: c.advTotal,
        netTotal: c.netTotal,
        salaryUsed: round2(salaryUsed),
        regularShifts: c.regularShifts,
        otShifts: c.otShifts,
        otCost: c.otCost,
        otPct: c.otPct,
        rawMaalFromCols: rawMaalFromCols,
        totalMaal: totalMaal,
        hasManualMaal: hasManualMaal,
        costingPerUnit: costingPerUnit,
        otCostPerUnit: otCostPerUnit,
        unitLabel: unitLabel,
        colBreakdown: colBreakdown || (hasManualMaal ? 'Manual Maal Entry' : 'No Maal column mapped yet')
      };
    });

    // If Maal sheet was uploaded with 'AUTO' columns across >1 card and not assigned to individual cards, report unassigned pool clearly
    var autoUnassignedCols = cards.length > 1 ? selectedCols.filter(function (mc) { return mc.cardKey === 'AUTO'; }) : [];
    var autoUnassignedSum = round2(autoUnassignedCols.reduce(function (s, mc) { return s + mc.sum * multiplier; }, 0));

    // Also handle edge case: user uploaded Maal Sheet BEFORE Salary Sheet -> still show Maal column sum!
    var totalSalary = round2(rows.reduce(function (s, r) { return s + r.salaryUsed; }, 0));
    var totalMaalAll = round2(rows.reduce(function (s, r) { return s + r.totalMaal; }, 0));
    if (totalMaalAll === 0 && autoUnassignedSum > 0) totalMaalAll = autoUnassignedSum;
    var overallCosting = (totalSalary > 0 && totalMaalAll > 0) ? round2(totalSalary / totalMaalAll) : null;

    return {
      rows: rows,
      unitLabel: unitLabel,
      multiplier: multiplier,
      salaryMode: salaryMode,
      totalSalary: totalSalary,
      totalMaal: totalMaalAll,
      overallCosting: overallCosting,
      autoUnassignedCols: autoUnassignedCols,
      autoUnassignedSum: autoUnassignedSum
    };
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
      var gA = a ? a.effectiveSalary : 0;
      var gB = b ? b.effectiveSalary : 0;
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

  function buildExportWorkbook(salaryReports, activeIdx, costingSummary, maalReport, XLSXLib) {
    var rep = salaryReports[activeIdx] || salaryReports[0];
    var wb = XLSXLib.utils.book_new();

    if (costingSummary && costingSummary.rows.length) {
      var unit = costingSummary.unitLabel || 'Kg';
      var ccRows = [['Card', 'Sheet', 'Workers', 'Sheet Grand Total Salary', 'Calculated Gross', 'Advance', 'Net Payable', 'Salary Used', 'Total Maal (' + unit + ')', 'Costing (₹/' + unit + ')', 'OT Cost', 'OT Cost/' + unit, 'Maal Columns / Source']];
      costingSummary.rows.forEach(function (r) {
        ccRows.push([
          r.cardLabel, r.sheetName, r.workerCount,
          r.sheetGrandTotal != null ? r.sheetGrandTotal : r.grossTotal,
          r.grossTotal, r.advTotal, r.netTotal, r.salaryUsed, r.totalMaal,
          r.costingPerUnit != null ? r.costingPerUnit : '—',
          r.otCost, r.otCostPerUnit != null ? r.otCostPerUnit : '—', r.colBreakdown
        ]);
      });
      XLSXLib.utils.book_append_sheet(wb, XLSXLib.utils.aoa_to_sheet(ccRows), 'Card Costing');
    }

    if (maalReport && maalReport.columns && maalReport.columns.length) {
      var mcRows = [['Sheet', 'Column', 'Header', 'Selected', 'Mapped Card', 'Non-Zero Rows', 'Column Total', 'Sample Values']];
      maalReport.columns.forEach(function (mc) {
        mcRows.push([mc.sheetName, mc.colLetter, mc.header, mc.selected ? 'YES' : 'NO', mc.cardKey, mc.nonZeroCount, mc.sum, mc.samples.join(' | ')]);
      });
      XLSXLib.utils.book_append_sheet(wb, XLSXLib.utils.aoa_to_sheet(mcRows), 'Maal Columns');
    }

    if (rep) {
      var lRows = [['Card', 'Section', 'Location / Machine', 'Workers', 'Entries', 'Regular Shifts', 'OT Shifts', 'OT Days', 'Regular Cost', 'OT Cost', 'OT %', 'Total Salary', 'Top OT Worker']];
      (rep.locations || []).forEach(function (l) {
        lRows.push([l.cardLabel, l.section, l.loc, l.workerCount, l.entryCount, l.regularShifts, l.otShifts, l.otDaysCount, l.regularCost, l.otCost, l.otPct, l.grossTotal, l.topOtWorker]);
      });
      XLSXLib.utils.book_append_sheet(wb, XLSXLib.utils.aoa_to_sheet(lRows), 'Location Costing');

      var eRows = [['Code', 'Name', 'Cards', 'Locations', 'Entries', 'Total Shifts', 'Regular Shifts', 'OT Shifts', 'Days >1.0 Shift', 'Max Shift/Day', 'Regular Cost', 'OT Cost', 'OT %', 'Gross Total', 'Advance', 'Net Payable']];
      (rep.employees || []).forEach(function (e) {
        eRows.push([e.code, e.name, e.cardsText, e.locsText, e.entries, e.totalShifts, e.regularShifts, e.otShifts, e.otDaysCount, e.maxSingleDay, e.regularCost, e.otCost, e.otPct, e.grossTotal, e.advTotal, e.netTotal]);
      });
      XLSXLib.utils.book_append_sheet(wb, XLSXLib.utils.aoa_to_sheet(eRows), 'OT Leaderboard');
    }

    return wb;
  }

  // ---------------- Browser UI ----------------
  var state = {
    reports: [],
    activeReportIdx: 0,
    maalReport: null,
    tab: 'costing',
    cardFilter: 'ALL',
    search: '',
    salaryMode: 'grand',
    unitLabel: 'Kg',
    unitMultiplier: 1,
    manualMaalByCard: {},
    manualSalaryByCard: {},
    baseShiftDays: 26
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
      '.cco-sub{font-size:12px;color:#64748b;margin-top:3px;max-width:820px;line-height:1.45}' +
      '.cco-actions{display:flex;gap:8px;align-items:center;flex-wrap:wrap}' +
      '.cco-btn{height:35px;border-radius:8px;border:1px solid #cbd5e1;background:#fff;color:#334155;padding:0 13px;font-size:12px;font-weight:800;cursor:pointer;display:inline-flex;align-items:center;gap:6px}' +
      '.cco-btn:hover{background:#f1f5f9}' +
      '.cco-btn.primary{background:#4f46e5;color:#fff;border-color:#4f46e5}' +
      '.cco-btn.amber{background:#d97706;color:#fff;border-color:#d97706}' +
      '.cco-btn.green{background:#0f766e;color:#fff;border-color:#0f766e}' +
      '.cco-btn:disabled{opacity:.45;cursor:not-allowed}' +
      '.cco-upload-grid{display:grid;grid-template-columns:1fr 1fr;gap:12px;margin-bottom:14px}' +
      '.cco-upbox{background:#fff;border:1px solid #e2e8f0;border-radius:12px;padding:13px 15px;display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap}' +
      '.cco-upbox.ready{border-color:#86efac;background:#f0fdf4}' +
      '.cco-upbox h4{margin:0;font-size:13px;font-weight:900;color:#0f172a}' +
      '.cco-upbox small{display:block;font-size:11px;color:#64748b;margin-top:2px}' +
      '.cco-kpis{display:grid;grid-template-columns:repeat(4,1fr);gap:10px;margin-bottom:14px}' +
      '.cco-kpi{background:#fff;border:1px solid #e2e8f0;border-radius:11px;padding:12px 14px}' +
      '.cco-kpi small{display:block;font-size:10px;font-weight:800;text-transform:uppercase;color:#64748b}' +
      '.cco-kpi b{display:block;font-size:21px;font-weight:900;color:#0f172a;margin-top:3px}' +
      '.cco-kpi span{display:block;font-size:11px;color:#64748b;margin-top:2px}' +
      '.cco-kpi.cost{border-color:#c7d2fe;background:#eef2ff}.cco-kpi.cost b{color:#3730a3}' +
      '.cco-kpi.maal{border-color:#99f6e4;background:#f0fdfa}.cco-kpi.maal b{color:#0f766e}' +
      '.cco-kpi.rate{border-color:#86efac;background:#f0fdf4}.cco-kpi.rate b{color:#15803d}' +
      '.cco-kpi.ot{border-color:#fde68a;background:#fffbeb}.cco-kpi.ot b{color:#b45309}' +
      '.cco-mapper{background:#fff;border:1px solid #c7d2fe;border-radius:11px;padding:12px 14px;margin-bottom:14px}' +
      '.cco-mapper-head{display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:10px}' +
      '.cco-col-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(230px,1fr));gap:8px}' +
      '.cco-col-chip{border:1px solid #cbd5e1;border-radius:9px;padding:8px 10px;background:#f8fafc;font-size:11px}' +
      '.cco-col-chip.on{border-color:#4f46e5;background:#eef2ff}' +
      '.cco-toolbar{display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;background:#fff;border:1px solid #e2e8f0;border-radius:10px 10px 0 0;padding:10px 14px}' +
      '.cco-tabs{display:flex;gap:6px;flex-wrap:wrap}' +
      '.cco-tab{border:1px solid #cbd5e1;background:#f8fafc;color:#475569;border-radius:7px;padding:6px 11px;font-size:11.5px;font-weight:800;cursor:pointer}' +
      '.cco-tab.active{background:#4f46e5;color:#fff;border-color:#4f46e5}' +
      '.cco-panel{background:#fff;border:1px solid #e2e8f0;border-top:0;border-radius:0 0 10px 10px;padding:14px;min-height:240px}' +
      '.cco-tbl{width:100%;border-collapse:collapse}' +
      '.cco-tbl th{background:#f8fafc!important;color:#64748b!important;font-size:10px!important;text-transform:uppercase;text-align:left;padding:9px 10px!important;border-bottom:1px solid #e2e8f0!important}' +
      '.cco-tbl td{padding:9px 10px!important;font-size:11.5px!important;color:#1e293b;border-bottom:1px solid #f1f5f9!important;vertical-align:middle}' +
      '.cco-inline-in{width:105px;height:30px;border:1px solid #cbd5e1;border-radius:6px;padding:0 8px;font-size:12px;font-weight:800;color:#0f172a;background:#fff}' +
      '.cco-pill{display:inline-flex;padding:3px 9px;border-radius:999px;font-size:10px;font-weight:900;white-space:nowrap}' +
      '.cco-pill.ok{background:#dcfce7;color:#15803d}.cco-pill.warn{background:#fef3c7;color:#b45309}.cco-pill.bad{background:#fee2e2;color:#dc2626}.cco-pill.info{background:#e0e7ff;color:#3730a3}' +
      '.cco-empty{min-height:220px;display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center;color:#64748b;gap:7px}' +
      '@media(max-width:900px){.cco-upload-grid{grid-template-columns:1fr}.cco-kpis{grid-template-columns:repeat(2,1fr)}}';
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
            '<div class="cco-title">📊 Card Costing (Salary ÷ Maal) &amp; OT Tracker</div>' +
            '<div class="cco-sub">Har Card ki <b>Grand Total Salary</b> (e.g. ₹5,00,000) aur <b>Maal Sheet</b> (alag-alag columns jaise <code>200, 95, 36</code> ya comma values) ko jodkar exact <b>Per Kg / Per Unit Costing</b> aur Overtime report nikaalo.</div>' +
          '</div>' +
          '<div class="cco-actions">' +
            '<select id="ccoSalMode" style="height:35px;border:1px solid #cbd5e1;border-radius:8px;padding:0 10px;font-size:11.5px;font-weight:800;background:#fff">' +
              '<option value="grand">Salary Basis: Card Grand Total</option>' +
              '<option value="net">Salary Basis: Net Payable (After Adv)</option>' +
            '</select>' +
            '<button type="button" class="cco-btn green" id="ccoExportBtn" disabled>⬇ Export Excel</button>' +
          '</div>' +
        '</div>' +
        '<div class="cco-upload-grid">' +
          '<div class="cco-upbox" id="ccoSalBox">' +
            '<div><h4>1️⃣ Salary / Attendance Sheet</h4><small id="ccoSalMeta">Card-wise Grand Total Salary nikaalne ke liye upload karo</small></div>' +
            '<div style="display:flex;gap:6px;flex-wrap:wrap">' +
              '<input type="file" id="ccoFileInput" accept=".xlsx,.xls,.csv" multiple style="display:none">' +
              '<button type="button" class="cco-btn primary" id="ccoUploadBtn">📤 Upload Salary Sheet</button>' +
              '<button type="button" class="cco-btn" id="ccoLoadAllFilesBtn">📂 All Files</button>' +
            '</div>' +
          '</div>' +
          '<div class="cco-upbox" id="ccoMaalBox">' +
            '<div><h4>2️⃣ Maal / Production Sheet</h4><small id="ccoMaalMeta">Maal sheet (alag columns 200, 95, 36 ya Total Kg) upload karo — ya niche manual Maal daalo</small></div>' +
            '<div style="display:flex;gap:6px;flex-wrap:wrap">' +
              '<input type="file" id="ccoMaalInput" accept=".xlsx,.xls,.csv" style="display:none">' +
              '<button type="button" class="cco-btn amber" id="ccoMaalBtn">📦 Upload Maal Sheet</button>' +
              '<button type="button" class="cco-btn" id="ccoClearMaalBtn" style="display:none">✕ Clear Maal</button>' +
            '</div>' +
          '</div>' +
        '</div>' +
        '<div class="cco-kpis">' +
          '<div class="cco-kpi cost"><small>Total Salary (All Cards)</small><b id="ccoKpiGross">₹0</b><span id="ccoKpiNetSub">Upload Salary Sheet</span></div>' +
          '<div class="cco-kpi maal"><small>Total Maal Produced</small><b id="ccoKpiMaal">0 Kg</b><span id="ccoKpiMaalSub">Maal sheet upload karo ya manually daalo</span></div>' +
          '<div class="cco-kpi rate"><small>Average Card Costing</small><b id="ccoKpiRate">—</b><span id="ccoKpiRateSub">Formula: Salary ÷ Maal</span></div>' +
          '<div class="cco-kpi ot"><small>Extra OT Cost &amp; %</small><b id="ccoKpiOtCost">₹0</b><span id="ccoKpiOtSub">0 OT Shifts (0%)</span></div>' +
        '</div>' +
        '<div id="ccoMapperWrap" style="display:none"></div>' +
        '<div class="cco-toolbar">' +
          '<div class="cco-tabs">' +
            '<button type="button" class="cco-tab active" data-tab="costing">🧮 Card Costing (Salary ÷ Maal)</button>' +
            '<button type="button" class="cco-tab" data-tab="locations">⚙️ Section &amp; Location</button>' +
            '<button type="button" class="cco-tab" data-tab="ot">⏱️ Overtime Leaders</button>' +
            '<button type="button" class="cco-tab" data-tab="compare">📈 Multi-Month Compare</button>' +
          '</div>' +
          '<div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">' +
            '<select id="ccoCardFilter" style="height:32px;border:1px solid #cbd5e1;border-radius:7px;padding:0 8px;font-size:11.5px;background:#fff"><option value="ALL">All Cards</option></select>' +
            '<input type="text" id="ccoSearch" placeholder="Search Card / Loc / Code / Name..." style="height:32px;border:1px solid #cbd5e1;border-radius:7px;padding:0 10px;font-size:12px;width:210px;background:#fff">' +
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
        if (q('ccoFileInput')) { q('ccoFileInput').value = ''; q('ccoFileInput').click(); }
      };
    }
    if (q('ccoFileInput')) {
      q('ccoFileInput').onchange = function (ev) {
        var files = ev.target && ev.target.files ? Array.prototype.slice.call(ev.target.files) : [];
        if (files.length) loadSalaryFiles(files);
      };
    }
    if (q('ccoLoadAllFilesBtn')) q('ccoLoadAllFilesBtn').onclick = loadFromAllFiles;
    if (q('ccoMaalBtn')) {
      q('ccoMaalBtn').onclick = function () {
        if (q('ccoMaalInput')) { q('ccoMaalInput').value = ''; q('ccoMaalInput').click(); }
      };
    }
    if (q('ccoMaalInput')) {
      q('ccoMaalInput').onchange = function (ev) {
        var file = ev.target && ev.target.files ? ev.target.files[0] : null;
        if (file) loadMaalFile(file);
      };
    }
    if (q('ccoClearMaalBtn')) {
      q('ccoClearMaalBtn').onclick = function () {
        state.maalReport = null;
        render();
      };
    }
    if (q('ccoSalMode')) {
      q('ccoSalMode').onchange = function () {
        state.salaryMode = this.value === 'net' ? 'net' : 'grand';
        render();
      };
    }
    if (q('ccoExportBtn')) {
      q('ccoExportBtn').onclick = function () {
        if ((!state.reports.length && !state.maalReport) || typeof XLSX === 'undefined') return;
        var rep = state.reports[state.activeReportIdx] || null;
        var sum = computeCardCosting(rep, state.maalReport, {
          salaryMode: state.salaryMode,
          unitLabel: state.unitLabel,
          unitMultiplier: state.unitMultiplier,
          manualMaalByCard: state.manualMaalByCard,
          manualSalaryByCard: state.manualSalaryByCard
        });
        var wb = buildExportWorkbook(state.reports, state.activeReportIdx, sum, state.maalReport, XLSX);
        XLSX.writeFile(wb, 'ATPL_Card_Costing_' + Date.now() + '.xlsx');
      };
    }
    if (q('ccoCardFilter')) {
      q('ccoCardFilter').onchange = function () { state.cardFilter = this.value || 'ALL'; renderBody(); };
    }
    if (q('ccoSearch')) {
      q('ccoSearch').oninput = function () { state.search = cleanText(this.value).toLowerCase(); renderBody(); };
    }
    Array.prototype.forEach.call(pg.querySelectorAll('.cco-tab'), function (b) {
      b.onclick = function () {
        state.tab = this.getAttribute('data-tab') || 'costing';
        Array.prototype.forEach.call(pg.querySelectorAll('.cco-tab'), function (x) { x.classList.toggle('active', x === b); });
        renderBody();
      };
    });
  }

  function loadSalaryFiles(files) {
    if (typeof XLSX === 'undefined') return;
    var loaded = [];
    var done = 0;
    files.forEach(function (file) {
      var reader = new FileReader();
      reader.onload = function (e) {
        try {
          var rep = analyzeArrayBuffer(e.target.result, { XLSX: XLSX, fileName: file.name, baseShiftDays: state.baseShiftDays });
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

  function loadMaalFile(file) {
    if (typeof XLSX === 'undefined') return;
    var reader = new FileReader();
    reader.onload = function (e) {
      try {
        var mr = analyzeMaalArrayBuffer(e.target.result, { XLSX: XLSX, fileName: file.name });
        state.maalReport = mr;
        render();
      } catch (_) {}
    };
    reader.readAsArrayBuffer(file);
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
        root.showToast('⚠ All Files me abhi koi Card / Salary sheet load nahi hai — Upload Salary Sheet dabao.');
      }
      return false;
    }
    state.reports = loaded;
    state.activeReportIdx = 0;
    state.cardFilter = 'ALL';
    render();
    return true;
  }

  function renderMaalMapper(salaryCards) {
    var wrap = q('ccoMapperWrap');
    if (!wrap) return;
    var mr = state.maalReport;
    if (!mr || !mr.columns.length) {
      wrap.style.display = 'none';
      wrap.innerHTML = '';
      return;
    }
    wrap.style.display = 'block';
    var cardOpts = '<option value="AUTO">Auto / Combined</option>';
    (salaryCards || []).forEach(function (c) {
      cardOpts += '<option value="' + esc(c.cardKey) + '">' + esc(c.cardLabel) + '</option>';
    });

    var selTotal = round2(mr.columns.filter(function (x) { return x.selected; }).reduce(function (s, x) { return s + x.sum * state.unitMultiplier; }, 0));

    var h = '<div class="cco-mapper">' +
      '<div class="cco-mapper-head">' +
        '<div><b style="font-size:13px;color:#1e1b4b">📦 Maal Sheet Column Selector — "' + esc(mr.fileName) + '"</b>' +
          '<div style="font-size:11px;color:#475569;margin-top:2px">Jis column me aapka Maal likha hai (e.g. alag-alag columns <code>200, 95, 36</code>), use tick karo aur agar alag-alag Card ka column hai toh right dropdown se Card select karo. Total Selected Maal: <b>' + fmtNum(selTotal) + ' ' + esc(state.unitLabel) + '</b></div>' +
        '</div>' +
        '<div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">' +
          '<label style="font-size:11px;font-weight:800;color:#475569">Unit: <input type="text" id="ccoUnitTxt" value="' + esc(state.unitLabel) + '" style="width:54px;height:28px;border:1px solid #cbd5e1;border-radius:6px;padding:0 6px;font-size:11px"></label>' +
          '<label style="font-size:11px;font-weight:800;color:#475569">× Multiplier: <input type="number" step="any" min="0.001" id="ccoMultNum" value="' + esc(state.unitMultiplier) + '" style="width:62px;height:28px;border:1px solid #cbd5e1;border-radius:6px;padding:0 6px;font-size:11px"></label>' +
          (salaryCards.length === 1 ? '<span class="cco-pill ok">Mapped to ' + esc(salaryCards[0].cardLabel) + '</span>' :
            (salaryCards.length > 1 ? '<button type="button" class="cco-btn" id="ccoAssignAllBtn" style="height:28px;font-size:11px">Assign All Ticked → Card Filter</button>' : '')) +
        '</div>' +
      '</div>' +
      '<div class="cco-col-grid">';

    mr.columns.forEach(function (col) {
      h += '<div class="cco-col-chip ' + (col.selected ? 'on' : '') + '">' +
        '<div style="display:flex;justify-content:space-between;align-items:center;gap:6px">' +
          '<label style="display:flex;align-items:center;gap:6px;cursor:pointer;font-weight:800;color:#0f172a">' +
            '<input type="checkbox" class="cco-col-chk" data-colid="' + esc(col.colId) + '" ' + (col.selected ? 'checked' : '') + '>' +
            '<span>' + esc(col.sheetName) + ' · ' + esc(col.colLetter) + ' (' + esc(col.header) + ')</span>' +
          '</label>' +
          '<b style="color:#0f766e">' + fmtNum(col.sum) + '</b>' +
        '</div>' +
        '<div style="display:flex;justify-content:space-between;align-items:center;gap:6px;margin-top:6px">' +
          '<span style="font-size:10px;color:#64748b">Ex: ' + esc(col.samples.slice(0, 3).join(', ')) + '</span>' +
          '<select class="cco-col-card" data-colid="' + esc(col.colId) + '" style="height:24px;border:1px solid #cbd5e1;border-radius:5px;font-size:10.5px;background:#fff;max-width:130px">' +
            cardOpts.replace('value="' + esc(col.cardKey) + '"', 'value="' + esc(col.cardKey) + '" selected') +
          '</select>' +
        '</div>' +
      '</div>';
    });
    h += '</div></div>';
    wrap.innerHTML = h;

    Array.prototype.forEach.call(wrap.querySelectorAll('.cco-col-chk'), function (chk) {
      chk.onchange = function () {
        var cid = this.getAttribute('data-colid');
        var found = mr.columns.find(function (x) { return x.colId === cid; });
        if (found) found.selected = this.checked;
        render();
      };
    });
    Array.prototype.forEach.call(wrap.querySelectorAll('.cco-col-card'), function (sel) {
      sel.onchange = function () {
        var cid = this.getAttribute('data-colid');
        var found = mr.columns.find(function (x) { return x.colId === cid; });
        if (found) found.cardKey = this.value;
        render();
      };
    });
    if (q('ccoUnitTxt')) {
      q('ccoUnitTxt').onchange = function () { state.unitLabel = cleanText(this.value) || 'Kg'; render(); };
    }
    if (q('ccoMultNum')) {
      q('ccoMultNum').onchange = function () {
        var v = parseFloat(this.value);
        state.unitMultiplier = (isFinite(v) && v > 0) ? v : 1;
        render();
      };
    }
    if (q('ccoAssignAllBtn')) {
      q('ccoAssignAllBtn').onclick = function () {
        var targetLabel = state.cardFilter;
        var targetCard = (salaryCards || []).find(function (c) { return c.cardLabel === targetLabel; }) || salaryCards[0];
        if (!targetCard) return;
        mr.columns.forEach(function (mc) {
          if (mc.selected) mc.cardKey = targetCard.cardKey;
        });
        render();
      };
    }
  }

  function render() {
    var rep = state.reports[state.activeReportIdx] || null;
    var hasAny = Boolean(rep || state.maalReport);
    if (q('ccoExportBtn')) q('ccoExportBtn').disabled = !hasAny;

    if (q('ccoSalBox')) q('ccoSalBox').classList.toggle('ready', Boolean(rep && rep.cards.length));
    if (q('ccoSalMeta')) {
      q('ccoSalMeta').textContent = rep
        ? (rep.fileName + ' · ' + rep.cards.length + ' Card(s) loaded')
        : 'Card-wise Grand Total Salary nikaalne ke liye upload karo';
    }
    if (q('ccoMaalBox')) q('ccoMaalBox').classList.toggle('ready', Boolean(state.maalReport));
    if (q('ccoMaalMeta')) {
      q('ccoMaalMeta').textContent = state.maalReport
        ? (state.maalReport.fileName + ' · ' + state.maalReport.columns.filter(function (c) { return c.selected; }).length + ' column(s) selected')
        : 'Maal sheet (alag columns 200, 95, 36 ya Total Kg) upload karo — ya niche manual Maal daalo';
    }
    if (q('ccoClearMaalBtn')) q('ccoClearMaalBtn').style.display = state.maalReport ? 'inline-flex' : 'none';

    var summary = computeCardCosting(rep, state.maalReport, {
      salaryMode: state.salaryMode,
      unitLabel: state.unitLabel,
      unitMultiplier: state.unitMultiplier,
      manualMaalByCard: state.manualMaalByCard,
      manualSalaryByCard: state.manualSalaryByCard
    });

    if (q('ccoKpiGross')) q('ccoKpiGross').textContent = fmtMoney(summary.totalSalary);
    if (q('ccoKpiNetSub')) {
      q('ccoKpiNetSub').textContent = rep
        ? (rep.totals.cardCount + ' Card(s) · ' + rep.totals.workerCount + ' Workers · Adv: ' + fmtMoney(rep.totals.advTotal))
        : 'Upload Salary Sheet';
    }
    if (q('ccoKpiMaal')) q('ccoKpiMaal').textContent = fmtNum(summary.totalMaal) + ' ' + summary.unitLabel;
    if (q('ccoKpiMaalSub')) {
      q('ccoKpiMaalSub').textContent = summary.autoUnassignedSum > 0
        ? ('⚠ Assign ' + summary.autoUnassignedCols.length + ' Maal column(s) to Cards below')
        : (state.maalReport ? ('From ' + state.maalReport.fileName) : 'Maal Sheet upload karo ya table me manually daalo');
    }
    if (q('ccoKpiRate')) {
      q('ccoKpiRate').textContent = summary.overallCosting != null
        ? (fmtMoney(summary.overallCosting) + ' / ' + summary.unitLabel)
        : '—';
    }
    if (q('ccoKpiRateSub')) {
      q('ccoKpiRateSub').textContent = summary.overallCosting != null
        ? (fmtMoney(summary.totalSalary) + ' ÷ ' + fmtNum(summary.totalMaal) + ' ' + summary.unitLabel)
        : 'Salary aur Maal dono aate hi auto calculate hoga';
    }
    if (q('ccoKpiOtCost')) q('ccoKpiOtCost').textContent = rep ? fmtMoney(rep.totals.otCost) : '₹0';
    if (q('ccoKpiOtSub')) q('ccoKpiOtSub').textContent = rep ? (rep.totals.otShifts + ' OT Shifts (' + fmtPct(rep.totals.otPct) + ')') : '0 OT Shifts (0%)';

    renderMaalMapper(rep ? rep.cards : []);

    var sel = q('ccoCardFilter');
    if (sel && rep) {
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
      box.innerHTML = '<div class="cco-empty"><div style="font-size:36px">🧮</div><b>Card Costing (Salary ÷ Maal) Ready</b><span>Step 1: Upar <b>Upload Salary Sheet</b> se Card ki Salary upload karo. Step 2: <b>Upload Maal Sheet</b> upload karo ya table me Maal daalo — turant per Kg/Unit Costing dikhegi.</span></div>';
      return;
    }

    var cf = state.cardFilter;
    var sq = state.search;
    var summary = computeCardCosting(rep, state.maalReport, {
      salaryMode: state.salaryMode,
      unitLabel: state.unitLabel,
      unitMultiplier: state.unitMultiplier,
      manualMaalByCard: state.manualMaalByCard,
      manualSalaryByCard: state.manualSalaryByCard
    });

    if (state.tab === 'costing') {
      var rows = summary.rows.filter(function (r) {
        if (cf !== 'ALL' && r.cardLabel !== cf) return false;
        if (sq && (r.cardLabel + ' ' + r.sheetName + ' ' + r.colBreakdown).toLowerCase().indexOf(sq) < 0) return false;
        return true;
      });

      var h = '<table class="cco-tbl"><thead><tr>' +
        '<th>Card</th><th>Workers</th><th>Card Salary (Grand Total)</th><th>Maal Produced (' + esc(summary.unitLabel) + ')</th>' +
        '<th>Costing (₹ / ' + esc(summary.unitLabel) + ')</th><th>OT Cost / ' + esc(summary.unitLabel) + '</th><th>Maal Source / Columns</th>' +
        '</tr></thead><tbody>';

      rows.forEach(function (r) {
        var costPill = r.costingPerUnit == null ? 'info' : (r.costingPerUnit > 35 ? 'warn' : 'ok');
        h += '<tr>' +
          '<td><b>' + esc(r.cardLabel) + '</b><div style="font-size:10px;color:#64748b">' + esc(r.sheetName) + '</div></td>' +
          '<td>' + r.workerCount + '</td>' +
          '<td>' +
            '<input type="number" step="any" class="cco-inline-in cco-sal-edit" data-card="' + esc(r.cardKey) + '" value="' + esc(r.salaryUsed) + '" title="Card Salary Grand Total (edit karne par live recalculate hoga)">' +
            '<div style="font-size:10px;color:#64748b;margin-top:2px">' +
              (r.sheetGrandTotal != null ? ('Sheet GT: ' + fmtMoney(r.sheetGrandTotal)) : ('Calc Sum: ' + fmtMoney(r.grossTotal))) +
              (r.advTotal > 0 ? (' · Adv: ' + fmtMoney(r.advTotal)) : '') +
            '</div>' +
          '</td>' +
          '<td>' +
            '<input type="number" step="any" class="cco-inline-in cco-maal-edit" data-card="' + esc(r.cardKey) + '" value="' + (r.totalMaal > 0 ? esc(r.totalMaal) : '') + '" placeholder="Maal daalo...">' +
            '<div style="font-size:10px;color:#0f766e;margin-top:2px">' + (r.hasManualMaal ? 'Manual override' : ('Sheet: ' + fmtNum(r.rawMaalFromCols) + ' ' + esc(summary.unitLabel))) + '</div>' +
          '</td>' +
          '<td><span class="cco-pill ' + costPill + '" style="font-size:12px">' +
            (r.costingPerUnit != null ? (fmtMoney(r.costingPerUnit) + ' / ' + esc(summary.unitLabel)) : 'Maal daalo') +
          '</span>' +
          (r.costingPerUnit != null ? ('<div style="font-size:10px;color:#475569;margin-top:2px">' + fmtMoney(r.salaryUsed) + ' ÷ ' + fmtNum(r.totalMaal) + '</div>') : '') +
          '</td>' +
          '<td>' + (r.otCostPerUnit != null ? (fmtMoney(r.otCostPerUnit) + ' / ' + esc(summary.unitLabel)) : fmtMoney(r.otCost)) +
            '<div style="font-size:10px;color:#b45309">OT: ' + fmtMoney(r.otCost) + ' (' + fmtPct(r.otPct) + ')</div></td>' +
          '<td style="font-size:11px;max-width:260px">' + esc(r.colBreakdown) + '</td>' +
          '</tr>';
      });
      h += '</tbody></table>';
      box.innerHTML = rows.length ? h : '<div class="cco-empty">Matching Card nahi mila.</div>';

      Array.prototype.forEach.call(box.querySelectorAll('.cco-maal-edit'), function (inp) {
        inp.onchange = function () {
          var ck = this.getAttribute('data-card');
          var raw = cleanText(this.value);
          if (!raw) delete state.manualMaalByCard[ck];
          else state.manualMaalByCard[ck] = Number(raw);
          render();
        };
      });
      Array.prototype.forEach.call(box.querySelectorAll('.cco-sal-edit'), function (inp) {
        inp.onchange = function () {
          var ck = this.getAttribute('data-card');
          var raw = cleanText(this.value);
          if (!raw) delete state.manualSalaryByCard[ck];
          else state.manualSalaryByCard[ck] = Number(raw);
          render();
        };
      });
      return;
    }

    if (state.tab === 'locations') {
      var locs = rep.locations.filter(function (l) {
        if (cf !== 'ALL' && l.cardLabel !== cf) return false;
        if (sq && (l.cardLabel + ' ' + l.section + ' ' + l.loc + ' ' + l.topOtWorker).toLowerCase().indexOf(sq) < 0) return false;
        return true;
      });
      var hl = '<table class="cco-tbl"><thead><tr>' +
        '<th>Card</th><th>Section</th><th>Location / Machine</th><th>Workers</th><th>Reg Shifts</th><th>OT Shifts</th><th>OT Days</th><th>Regular Cost</th><th>OT Cost</th><th>OT %</th><th>Total Salary</th><th>Top OT Worker</th>' +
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
        '<th>Code</th><th>Employee Name</th><th>Locations</th><th>Total Shifts</th><th>Regular</th><th>Extra OT Shifts</th><th>Days &gt;1.0</th><th>Max Shift</th><th>OT Cost</th><th>OT %</th><th>Gross Total</th><th>Net</th>' +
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
        box.innerHTML = '<div class="cco-empty"><div>📈</div><b>Multi-Month Comparison ke liye 2 ya zyada Salary sheets select karo</b><span>"Upload Salary Sheet" me Ctrl dabakar 2 mahine ki files ek sath select karo.</span></div>';
        return;
      }
      var hc = '<table class="cco-tbl"><thead><tr>' +
        '<th>Card</th><th>Base (' + esc(cmp[0].baseFile) + ')</th><th>Latest (' + esc(cmp[0].currFile) + ')</th><th>Salary Diff</th><th>Change %</th><th>Base OT</th><th>Latest OT</th><th>OT Diff</th>' +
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
    parseMaalCell: parseMaalCell,
    analyzeWorkbook: analyzeWorkbook,
    analyzeArrayBuffer: analyzeArrayBuffer,
    analyzeMaalWorkbook: analyzeMaalWorkbook,
    analyzeMaalArrayBuffer: analyzeMaalArrayBuffer,
    computeCardCosting: computeCardCosting,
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
