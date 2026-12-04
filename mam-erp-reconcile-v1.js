/* ATPL MAM vs ERP Reconciler V3 (Master Workbook + 100% Proof Human-Brain Edition)
   Compares MAM Excel/CSV against ERP Excel/CSV strictly by Employee Code.
   V3 Master & Zero-Doubt Upgrades:
   1. Master Workbook & Multi-File Support:
      - Supports Master Excel files with C-1..C-13 tabs, stacked C-1..C-13 inside ONE tab, OR multiple selected files at once.
      - Smart Dropdown + Single-Card / Multi-Card Toggle Chips + "Auto-Pair Matching Card" (skips empty Index/Summary tabs).
      - Cross-Card Master Verification: if a worker is missing Hazri/Maal on Card 1, automatically searches unselected Cards (Card 2..13) in the uploaded Master workbook to flag Card Transfers!
   2. Zero-Doubt Accuracy & Math Cross-Proof:
      - Flexible day headers (1..31, D1..D31, Day 1, 01-Nov, 01/11/2026, ISO dates, Excel date serials).
      - Lot-safe daily cell parser: (Lot: 1329), (Lot 1329), [Lot: 1329], multi-line, comma-split ("30,475 (Lot: IN0084,1325)") — Lot numbers can NEVER leak into weights.
      - Live Math Cross-Proof strip verifying D1..D31 sum vs Sheet Days / Total Weight columns (0 Lot-leak).
      - Leading-zero code normalization (026303 <-> 26303), contiguous identical-name blank-code continuation, and implied-rate (Total/DailySum) fallback so valid Hazri rows with blank Rate are never dropped.
      - Raw Sheet + Row + Machine/Loc proof shown per mismatch + D1..D31 drill-down + 4-sheet Excel export.
*/
(function (root) {
  'use strict';

  var VERSION = '2026.12.04-mam-erp-v3-master';

  // ---------------- Pure Normalization & Formatting Helpers ----------------

  function cleanText(v) {
    return v == null ? '' : String(v).replace(/[\s\u00A0]+/g, ' ').trim();
  }

  function normHeader(v) {
    return cleanText(v).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  }

  function normCode(v) {
    var s = cleanText(v).toUpperCase().replace(/\s+/g, '');
    if (
      !s ||
      s === '-' ||
      s === '--' ||
      s === 'NA' ||
      s === 'N/A' ||
      s === 'NIL' ||
      s === 'NONE' ||
      s === 'BLANK' ||
      s === 'NOCODE' ||
      s === 'NO_CODE' ||
      s === 'UNKNOWN' ||
      /^TEMP/i.test(s) ||
      /^NEW$/i.test(s)
    ) {
      return '';
    }
    if (/^\d+\.0+$/.test(s)) s = s.replace(/\.0+$/, '');
    if (/^0+\d+$/.test(s)) s = s.replace(/^0+(?=\d)/, '');
    return s;
  }

  function canonicalCardTag(name) {
    var s = cleanText(name).toLowerCase();
    if (!s) return '';
    var m = s.match(/(?:^|\b)(?:card\s*(?:no\.?|number|#|-|_)?|c)\s*[-_#.]?\s*0*(\d+)\b/i);
    return m ? ('CARD_' + parseInt(m[1], 10)) : '';
  }

  function cardShortLabel(tagOrName) {
    var tag = /^CARD_\d+$/.test(String(tagOrName || '')) ? String(tagOrName) : canonicalCardTag(tagOrName);
    if (!tag) return cleanText(tagOrName);
    return 'C-' + tag.replace('CARD_', '');
  }

  function extractCardTagFromLoc(locText) {
    var s = cleanText(locText).toUpperCase();
    if (!s) return '';
    var m = s.match(/^C0*([1-9]|1\d|2[0-5])(?=[A-Z.\-]|$)/i);
    return m ? ('CARD_' + parseInt(m[1], 10)) : '';
  }

  function cardTagNumber(tag) {
    var m = String(tag || '').match(/^CARD_(\d+)$/);
    return m ? parseInt(m[1], 10) : 9999;
  }

  function toNumStrict(v) {
    if (v == null || v === '') return null;
    if (typeof v === 'number') return isFinite(v) ? v : null;
    var s = String(v).replace(/[₹,\s\u00A0]/g, '').replace(/\/\s*kg/ig, '').trim();
    if (!s || s === '-' || s === '--') return null;
    if (!/^[+-]?\d+(?:\.\d+)?$/.test(s)) return null;
    var n = parseFloat(s);
    return isFinite(n) ? n : null;
  }

  function round4(n) {
    return Math.round((Number(n) || 0) * 10000) / 10000;
  }

  function round2(n) {
    return Math.round((Number(n) || 0) * 100) / 100;
  }

  function fmtNum(v) {
    if (v == null || !isFinite(Number(v))) return '0';
    var n = round2(Number(v));
    if (Math.abs(n) < 0.005) return '0';
    return Number.isInteger(n) ? String(n) : String(n).replace(/(\.\d*?[1-9])0+$/, '$1');
  }

  function fmtSignedNum(v, unit) {
    if (v == null || !isFinite(Number(v))) return 'pata nahi';
    var n = round2(Number(v));
    if (Math.abs(n) < 0.005) return '0' + (unit ? ' ' + unit : '');
    return (n > 0 ? '+' : '') + fmtNum(n) + (unit ? ' ' + unit : '');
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

  function isTotalOrSectionLabel(txt) {
    var s = normHeader(txt);
    if (!s) return false;
    return /^(total|grand total|g total|gtotal|sub total|subtotal|card total|net total|final total|total amt|total amount|amount total)$/.test(s) ||
      /\bgrand\s*total\b|\bsub\s*total\b|\bcard\s*total\b/.test(s);
  }

  function isKnownBlankMarker(txt) {
    var s = cleanText(txt).toUpperCase();
    return s === '' || s === '-' || s === '--' || s === 'A' || s === 'AB' || s === 'ABS' ||
      s === 'ABSENT' || s === 'WO' || s === 'W/O' || s === 'OFF' || s === 'H' ||
      s === 'HOL' || s === 'HOLIDAY' || s === 'NA' || s === 'N/A' || s === 'NIL';
  }

  // ---------------- Worksheet Cell Extraction ----------------

  function readCell(ws, r, c, XLSXLib) {
    var addr = (XLSXLib && XLSXLib.utils && XLSXLib.utils.encode_cell)
      ? XLSXLib.utils.encode_cell({ r: r, c: c })
      : (colToLetters(c) + (r + 1));
    var cell = ws ? ws[addr] : null;
    if (!cell) return { empty: true, isNumber: false, num: null, text: '', fmt: '' };
    if (cell.t === 'n' && typeof cell.v === 'number' && isFinite(cell.v)) {
      return {
        empty: false,
        isNumber: true,
        num: cell.v,
        text: cell.w != null ? cleanText(cell.w) : String(cell.v),
        fmt: cell.z ? String(cell.z) : ''
      };
    }
    var raw = cell.v != null ? cell.v : cell.w;
    var txt = cleanText(raw);
    if (!txt) return { empty: true, isNumber: false, num: null, text: '', fmt: '' };
    var num = toNumStrict(txt);
    return {
      empty: false,
      isNumber: false,
      num: num,
      text: txt,
      fmt: cell.z ? String(cell.z) : ''
    };
  }

  // ---------------- Daily Cell Parser (Hazri & Maal + Lot Pairs) ----------------

  function extractLotsFromSegment(seg, lotTokensOut) {
    var s = cleanText(seg);
    var m = s.match(/lots?(?:\s*no\.?|\s*#)?\s*(?:[:\-=]|\s+)\s*(.*)$/i) ||
      s.match(/^l\s*:\s*(.*)$/i);
    if (!m) return false;
    String(m[1] || '').split(/[,;\n]+/).forEach(function (x) {
      var t = cleanText(x);
      if (t) lotTokensOut.push(t);
    });
    return true;
  }

  function parseDailyCell(cellObj) {
    if (!cellObj || cellObj.empty) {
      return { empty: true, entries: [], sum: 0, hasLot: false, parseError: false, rawText: '' };
    }
    if (cellObj.isNumber && cellObj.num != null) {
      var val = round4(cellObj.num);
      return {
        empty: val === 0,
        entries: val !== 0 ? [{ weight: val, lot: '', lotUncertain: false }] : [],
        sum: val,
        hasLot: false,
        parseError: false,
        rawText: cellObj.text
      };
    }

    var rawStr = cellObj.text == null ? '' : String(cellObj.text);
    var raw = cleanText(rawStr);
    if (isKnownBlankMarker(raw)) {
      return { empty: true, entries: [], sum: 0, hasLot: false, parseError: false, rawText: raw };
    }

    // Strip ALL (Lot...) and [Lot...] blocks BEFORE parsing weights — Lot numbers can NEVER leak into weights!
    var lotTokensRaw = [];
    var hasLotBracket = false;
    var workStr = rawStr.replace(/[\r\n;]+/g, ',');

    workStr = workStr.replace(/\(([^)]*)\)/g, function (full, inner) {
      if (extractLotsFromSegment(inner, lotTokensRaw)) {
        hasLotBracket = true;
        return ',';
      }
      if (/^[a-z\s.\-]+$/i.test(cleanText(inner))) return ' ';
      return full;
    });

    workStr = workStr.replace(/\[([^\]]*)\]/g, function (full, inner) {
      if (extractLotsFromSegment(inner, lotTokensRaw)) {
        hasLotBracket = true;
        return ',';
      }
      if (/^[a-z\s.\-]+$/i.test(cleanText(inner))) return ' ';
      return full;
    });

    if (!hasLotBracket && /lots?(?:\s*no\.?|\s*#)?\s*(?:[:\-=]|\s+)/i.test(workStr)) {
      workStr = workStr.replace(/lots?(?:\s*no\.?|\s*#)?\s*(?:[:\-=]|\s+)(.*)$/i, function (_m, rest) {
        hasLotBracket = true;
        String(rest || '').split(/[,;\n]+/).forEach(function (x) {
          var t = cleanText(x);
          if (t) lotTokensRaw.push(t);
        });
        return ' ';
      });
    }

    workStr = cleanText(workStr);
    var weightTokens = workStr.split(',').map(function (s) { return cleanText(s); }).filter(Boolean);
    if (!weightTokens.length) {
      return {
        empty: !hasLotBracket,
        entries: [],
        sum: 0,
        hasLot: hasLotBracket,
        parseError: hasLotBracket,
        rawText: raw
      };
    }

    var weights = [];
    for (var w = 0; w < weightTokens.length; w++) {
      var wtStr = weightTokens[w].replace(/kgs?\.?$/i, '').trim();
      if (!/^[+-]?\d+(?:\.\d+)?$/.test(wtStr)) {
        return {
          empty: false,
          entries: [],
          sum: 0,
          hasLot: hasLotBracket,
          parseError: true,
          rawText: raw
        };
      }
      weights.push(round4(parseFloat(wtStr)));
    }

    // Strict 1-to-1 Lot pairing — NEVER guess if lot count != weight count
    var entries = [];
    var total = 0;
    var exactLotCountMatch = hasLotBracket && lotTokensRaw.length === weights.length;
    for (var idx = 0; idx < weights.length; idx++) {
      var wVal = weights[idx];
      total = round4(total + wVal);
      if (wVal === 0 && !exactLotCountMatch) continue;
      entries.push({
        weight: wVal,
        lot: exactLotCountMatch ? lotTokensRaw[idx] : '',
        lotUncertain: hasLotBracket && !exactLotCountMatch
      });
    }

    return {
      empty: entries.length === 0 && total === 0,
      entries: entries,
      sum: total,
      hasLot: hasLotBracket,
      parseError: false,
      rawText: raw
    };
  }

  // ---------------- Flexible Day & Header Parser ----------------

  function parseDayHeader(cell, XLSXLib) {
    if (!cell || cell.empty) return null;
    var raw = cleanText(cell.text);
    if (!raw) return null;

    var m = raw.match(/^(?:D|Day|Dt|Date)\s*[-_.]?\s*0*([1-9]|[12]\d|3[01])$/i) ||
      raw.match(/^0*([1-9]|[12]\d|3[01])$/);
    if (m) return parseInt(m[1], 10);

    // DD-Mon, DD Mon YYYY, DD/MM, DD/MM/YYYY, DD-MM-YY
    var dmy = raw.match(/^0*([1-9]|[12]\d|3[01])\s*[-\/ ]\s*(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec|0?[1-9]|1[0-2])(?:\s*[-\/ ]\s*\d{2,4})?$/i);
    if (dmy) return parseInt(dmy[1], 10);

    // ISO YYYY-MM-DD
    var iso = raw.match(/^(?:19|20)\d{2}[-\/](?:0?[1-9]|1[0-2])[-\/]0*([1-9]|[12]\d|3[01])$/);
    if (iso) return parseInt(iso[1], 10);

    // Excel serial date stored as number without readable text (rare fallback)
    if (cell.isNumber && cell.num >= 35000 && cell.num <= 75000 && XLSXLib && XLSXLib.SSF && XLSXLib.SSF.parse_date_code) {
      var dc = XLSXLib.SSF.parse_date_code(cell.num);
      if (dc && dc.d >= 1 && dc.d <= 31) return dc.d;
    }
    return null;
  }

  function matchHeaderAtRow(ws, r, maxC, XLSXLib) {
    var codeCol = -1;
    var nameCol = -1;
    var locCol = -1;
    var machineNameCol = -1;
    var shiftCol = -1;
    var daysCol = -1;
    var rateExplicitCol = -1;
    var salaryCol = -1;
    var totalWeightCol = -1;
    var totalExplicitCol = -1;
    var dayCols = {};
    var dayCount = 0;
    var dPrefixCount = 0;
    var plainDayCount = 0;
    var nameHeader = '';

    for (var c = 0; c <= maxC; c++) {
      var cell = readCell(ws, r, c, XLSXLib);
      if (cell.empty) continue;
      var raw = cell.text;
      var h = normHeader(raw);

      var dNum = parseDayHeader(cell, XLSXLib);
      if (dNum != null) {
        if (!Object.prototype.hasOwnProperty.call(dayCols, dNum)) {
          dayCols[dNum] = c;
          dayCount++;
          if (/^D\s*[-_.]?\s*0*(?:[1-9]|[12]\d|3[01])$/i.test(raw)) dPrefixCount++;
          else if (/^0*(?:[1-9]|[12]\d|3[01])$/.test(raw)) plainDayCount++;
        }
        continue;
      }

      if (codeCol < 0 && (
        h === 'code' || h === 'emp code' || h === 'empcode' || h === 'employee code' ||
        h === 'e code' || h === 'id' || h === 'emp id' || h === 'emp no' || h === 'employee no'
      )) {
        codeCol = c;
        continue;
      }
      if (nameCol < 0 && (
        /^card\s*(no|number|#)?\s*\d*/.test(h) ||
        h === 'employee' || h === 'name' || h === 'emp name' || h === 'employee name' ||
        h === 'worker name' || h === 'worker' || h === 'staff name'
      )) {
        nameCol = c;
        nameHeader = raw;
        continue;
      }
      if (locCol < 0 && (
        h === 'loctation' || h === 'location' || h === 'loc' ||
        h === 'machine code' || h === 'machine' || h === 'work location' || h === 'card location'
      )) {
        locCol = c;
        continue;
      }
      if (machineNameCol < 0 && (h === 'machine name' || h === 'dept' || h === 'department')) {
        machineNameCol = c;
        continue;
      }
      if (shiftCol < 0 && h === 'shift') {
        shiftCol = c;
        continue;
      }
      if (daysCol < 0 && (
        h === 'days' || h === 'day' || h === 'day s' || h === 'total days' || h === 'total day' ||
        h === 'tot days' || h === 't days' || h === 'working days' || h === 'work days' ||
        h === 'hazri' || h === 'total hazri' || h === 'attendance' || h === 'present' || h === 'present days'
      )) {
        daysCol = c;
        continue;
      }
      if (rateExplicitCol < 0 && (
        h === 'rate' || h === 'salry' || h === 'wage' || h === 'basic' ||
        h === 'daily rate' || h === 'piece rate' || h === 'rate per kg'
      )) {
        rateExplicitCol = c;
        continue;
      }
      if (salaryCol < 0 && h === 'salary') {
        salaryCol = c;
        continue;
      }
      if (totalWeightCol < 0 && (
        h === 'total weight' || h === 'weight' || h === 'weight kg' || h === 'total kg' ||
        h === 'maal' || h === 'total maal' || h === 'wt' || h === 'total wt' ||
        h === 'tot wt' || h === 't wt' || h === 'tot weight' || h === 't weight' ||
        h === 'wight' || h === 'total wight' || h === 'total wt kg'
      )) {
        totalWeightCol = c;
        continue;
      }
      if (totalExplicitCol < 0 && (
        h === 'total' || h === 'amount' || h === 'gross' ||
        h === 'total amt' || h === 'total amount' || h === 'net payable'
      )) {
        totalExplicitCol = c;
        continue;
      }
    }

    if (dayCount < 5 || (codeCol < 0 && nameCol < 0)) return null;
    if (nameCol < 0 && codeCol >= 0) {
      nameCol = codeCol + 1;
      nameHeader = readCell(ws, r, nameCol, XLSXLib).text;
    }

    // Disambiguate Rate vs Total Salary column cleanly regardless of column order!
    var rateCol = rateExplicitCol;
    var totalCol = totalExplicitCol;
    if (rateCol >= 0) {
      if (totalCol < 0 && salaryCol >= 0) totalCol = salaryCol;
    } else if (salaryCol >= 0) {
      if (totalCol >= 0) rateCol = salaryCol;
      else totalCol = salaryCol; // ERP often calls final amount column "Salary"
    }

    return {
      row: r,
      code: codeCol,
      name: nameCol,
      nameHeader: nameHeader,
      loc: locCol,
      machineName: machineNameCol,
      shift: shiftCol,
      days: daysCol,
      rate: rateCol,
      totalWeight: totalWeightCol,
      total: totalCol,
      dayCols: dayCols,
      dPrefixCount: dPrefixCount,
      plainDayCount: plainDayCount
    };
  }

  function isAttendanceGridVal(v) {
    if (v <= 0 || v > 4) return false;
    var scaled4 = Math.round(v * 4);
    if (Math.abs(v - scaled4 / 4) <= 0.002) return true;
    var scaled3 = Math.round(v * 3);
    if (Math.abs(v - scaled3 / 3) <= 0.015) return true;
    return false;
  }

  function classifyRowKind(parsedCells, opts) {
    var rateText = opts.rateText || '';
    var rateNum = opts.rateNum;
    var totalWeightCol = opts.totalWeightCol;
    var daysCol = opts.daysCol;
    var totalCol = opts.totalCol;
    var sheetHasMaal = Boolean(opts.sheetHasMaal);

    var anyLot = false;
    var maxDaily = 0;
    var activeCount = 0;
    var dailySum = 0;
    var allAttendanceValues = true;
    for (var i = 0; i < parsedCells.length; i++) {
      var pc = parsedCells[i];
      if (pc.hasLot) anyLot = true;
      if (pc.sum > 0) {
        activeCount++;
        dailySum = round4(dailySum + pc.sum);
        if (pc.sum > maxDaily) maxDaily = pc.sum;
        if (!isAttendanceGridVal(pc.sum)) allAttendanceValues = false;
      }
    }

    if (anyLot) return { kind: 'MAAL', reason: 'Lot number present' };
    if (/\/\s*kg|\bkg\b/i.test(rateText)) return { kind: 'MAAL', reason: 'Rate unit /kg' };
    if (totalWeightCol != null && totalWeightCol > 0) return { kind: 'MAAL', reason: 'Total Weight > 0' };

    if (rateNum != null && rateNum > 0) {
      if (rateNum < 50) return { kind: 'MAAL', reason: 'Piece rate < 50 (' + rateNum + ')' };
      if (rateNum >= 100) {
        if (maxDaily > 8) return { kind: 'UNKNOWN', reason: 'Rate >= 100 lekin ek din me value > 8 (' + maxDaily + ')' };
        return { kind: 'HAZRI', reason: 'Monthly/Daily Hazri Rate (' + rateNum + ')' };
      }
    }

    if (activeCount === 0 && (daysCol == null || daysCol === 0) && (totalWeightCol == null || totalWeightCol === 0)) {
      if (totalCol != null && totalCol >= 1000 && (rateNum == null || rateNum === 0)) {
        return { kind: 'FIXED_SALARY', reason: 'Fixed Salary ₹' + fmtNum(totalCol) + ' (daily hazri nahi lagti)' };
      }
      return { kind: 'ZERO', reason: 'Koi hazri ya maal nahi' };
    }

    // Implied rate check when Rate cell is blank but Total Amount & Daily sum exist
    var denom = dailySum > 0 ? dailySum : (daysCol != null && daysCol > 0 ? daysCol : 0);
    var impliedRate = (totalCol != null && totalCol > 0 && denom > 0) ? (totalCol / denom) : 0;

    if (impliedRate >= 120 && maxDaily <= 6) {
      return { kind: 'HAZRI', reason: 'Implied daily earning ₹' + fmtNum(impliedRate) + '/hazri' };
    }

    if (maxDaily > 8 || (daysCol != null && daysCol > 45) || (impliedRate > 0 && impliedRate < 40 && maxDaily >= 5)) {
      return { kind: 'MAAL', reason: 'Daily weight/piece pattern (' + maxDaily + ' kg)' };
    }

    // Pure attendance sheet with no weight/rate/salary columns at all
    if (!sheetHasMaal && activeCount > 0 && maxDaily <= 4 && allAttendanceValues && (totalWeightCol == null || totalWeightCol === 0)) {
      return { kind: 'HAZRI', reason: 'Attendance sheet pattern (no piece/weight column)' };
    }

    return { kind: 'UNKNOWN', reason: 'Rate blank hai aur value (' + maxDaily + ') se Hazri vs Maal pakka nahi' };
  }

  function listWorkbookSheets(wb) {
    if (!wb || !Array.isArray(wb.SheetNames)) return [];
    return wb.SheetNames.map(function (sn) {
      var ws = wb.Sheets[sn];
      return { name: sn, hasData: Boolean(ws && ws['!ref']) };
    });
  }

  function detectBannerCardTag(ws, r, maxC, XLSXLib) {
    var limit = Math.min(maxC, 12);
    for (var c = 0; c <= limit; c++) {
      var cell = readCell(ws, r, c, XLSXLib);
      if (cell.empty) continue;
      var t = cleanText(cell.text);
      if (/^card\s*(?:no\.?|number|#|-)?\s*0*\d+/i.test(t) || /^c\s*[-]?\s*0*\d+$/i.test(t)) {
        var tag = canonicalCardTag(t);
        if (tag) return { tag: tag, label: t };
      }
    }
    return null;
  }

  // Parses ONE worksheet and also preserves per-row sectionCardTag so stacked Card No. 1..13 sheets can split cleanly!
  function parseSingleWorksheet(ws, sheetName, sideLabel, XLSXLib) {
    var emptyOut = {
      sheetName: sheetName,
      side: sideLabel,
      hasHeader: false,
      dayColumnsPresent: {},
      rows: [],
      missingCodeRows: [],
      unknownKindRows: [],
      parseErrorCells: [],
      internalMismatches: [],
      verifiedRowCount: 0,
      checkableRowCount: 0,
      lotTaggedCellCount: 0,
      sideHint: ''
    };
    if (!ws || !ws['!ref'] || !XLSXLib || !XLSXLib.utils) return emptyOut;

    var range = XLSXLib.utils.decode_range(ws['!ref']);
    if (!range || range.e.r < 1) return emptyOut;

    var sheetCardTag = canonicalCardTag(sheetName);
    var snLow = cleanText(sheetName).toLowerCase();
    var sideHint = /\bmam\b/.test(snLow) ? 'MAM' : (/\berp\b/.test(snLow) ? 'ERP' : '');
    var bannerTag = '';
    var bannerLabel = '';
    var hdr = null;
    var scanLimit = Math.min(40, range.e.r);
    for (var hr = range.s.r; hr <= scanLimit; hr++) {
      var maybeBanner = detectBannerCardTag(ws, hr, range.e.c, XLSXLib);
      if (maybeBanner) {
        bannerTag = maybeBanner.tag;
        bannerLabel = maybeBanner.label;
      }
      hdr = matchHeaderAtRow(ws, hr, range.e.c, XLSXLib);
      if (hdr) break;
    }
    if (!hdr) return emptyOut;

    // Pre-check if worksheet has any Total Weight values (helps classify attendance-only sheets cleanly)
    var sheetHasMaalHint = hdr.totalWeight >= 0;
    var currentSectionTag = canonicalCardTag(hdr.nameHeader) || bannerTag || sheetCardTag || '';
    var currentSectionLabel = canonicalCardTag(hdr.nameHeader) ? hdr.nameHeader : (bannerLabel || sheetName);

    var dayColumnsPresent = {};
    Object.keys(hdr.dayCols).forEach(function (d) { dayColumnsPresent[d] = true; });

    var rawCandidateRows = [];
    var parseErrorCells = [];
    var lastNamedRow = null;
    var sawAnyMaalSignal = false;

    for (var r = hdr.row + 1; r <= range.e.r; r++) {
      var maybeHdr = matchHeaderAtRow(ws, r, range.e.c, XLSXLib);
      if (maybeHdr) {
        hdr = maybeHdr;
        Object.keys(hdr.dayCols).forEach(function (d) { dayColumnsPresent[d] = true; });
        var hdrTag = canonicalCardTag(hdr.nameHeader);
        if (hdrTag) {
          currentSectionTag = hdrTag;
          currentSectionLabel = hdr.nameHeader;
        }
        lastNamedRow = null;
        continue;
      }

      var codeCell = hdr.code >= 0 ? readCell(ws, r, hdr.code, XLSXLib) : { empty: true, text: '' };
      var nameCell = hdr.name >= 0 ? readCell(ws, r, hdr.name, XLSXLib) : { empty: true, text: '' };
      var locCell = hdr.loc >= 0 ? readCell(ws, r, hdr.loc, XLSXLib) : { empty: true, text: '' };
      var macCell = hdr.machineName >= 0 ? readCell(ws, r, hdr.machineName, XLSXLib) : { empty: true, text: '' };
      var shiftCell = hdr.shift >= 0 ? readCell(ws, r, hdr.shift, XLSXLib) : { empty: true, text: '' };
      var daysCell = hdr.days >= 0 ? readCell(ws, r, hdr.days, XLSXLib) : { empty: true, num: null, text: '' };
      var rateCell = hdr.rate >= 0 ? readCell(ws, r, hdr.rate, XLSXLib) : { empty: true, num: null, text: '' };
      var twCell = hdr.totalWeight >= 0 ? readCell(ws, r, hdr.totalWeight, XLSXLib) : { empty: true, num: null, text: '' };
      var totCell = hdr.total >= 0 ? readCell(ws, r, hdr.total, XLSXLib) : { empty: true, num: null, text: '' };

      var rawCode = codeCell.text;
      var rawName = nameCell.text;
      var code = normCode(rawCode);

      var parsedDays = {};
      var parsedCellsList = [];
      var dailySum = 0;
      var anyDailyVal = false;
      var rowHasLot = false;
      var dayKeys = Object.keys(hdr.dayCols).map(Number).sort(function (a, b) { return a - b; });

      for (var di = 0; di < dayKeys.length; di++) {
        var dNum = dayKeys[di];
        var dCell = readCell(ws, r, hdr.dayCols[dNum], XLSXLib);
        var pd = parseDailyCell(dCell);
        parsedDays[dNum] = pd;
        parsedCellsList.push(pd);
        if (!pd.empty || pd.parseError) anyDailyVal = true;
        if (pd.hasLot) rowHasLot = true;
        if (pd.parseError) {
          parseErrorCells.push({
            side: sideLabel,
            sheetName: sheetName,
            rowNo: r + 1,
            code: code || rawCode || 'pata nahi',
            name: rawName || 'pata nahi',
            day: dNum,
            rawText: pd.rawText
          });
        }
        dailySum = round4(dailySum + pd.sum);
      }

      if (!rawCode && !rawName && !locCell.text && !anyDailyVal && daysCell.num == null && twCell.num == null && totCell.num == null) {
        lastNamedRow = null;
        continue;
      }

      // Check for standalone Card Section Banner inside stacked Master sheet (e.g. "Card No. 2" alone on a row)
      if (!code && !anyDailyVal && daysCell.num == null && twCell.num == null) {
        var rowBanner = detectBannerCardTag(ws, r, range.e.c, XLSXLib);
        if (rowBanner) {
          currentSectionTag = rowBanner.tag;
          currentSectionLabel = rowBanner.label;
          lastNamedRow = null;
          continue;
        }
      }

      if (isTotalOrSectionLabel(rawName) || isTotalOrSectionLabel(rawCode) || isTotalOrSectionLabel(locCell.text)) {
        lastNamedRow = null;
        continue;
      }
      if (!rawCode && !locCell.text && !anyDailyVal && daysCell.num == null && twCell.num == null) {
        lastNamedRow = null;
        continue;
      }

      if (rowHasLot || (twCell.num != null && twCell.num > 0) || (rateCell.num != null && rateCell.num > 0 && rateCell.num < 50)) {
        sawAnyMaalSignal = true;
      }

      // Contiguous identical-name blank-code continuation (prevents losing a sub-row when sheet omits repeated Emp Code)
      var inheritedCode = false;
      if (!code && rawCode === '' && rawName && lastNamedRow && normHeader(rawName) === lastNamedRow.nameNorm) {
        code = lastNamedRow.code;
        inheritedCode = true;
      } else if (code && rawName) {
        lastNamedRow = { code: code, nameNorm: normHeader(rawName) };
      } else {
        lastNamedRow = null;
      }

      rawCandidateRows.push({
        r: r,
        code: code,
        rawCode: rawCode,
        inheritedCode: inheritedCode,
        rawName: rawName,
        locCell: locCell,
        macCell: macCell,
        shiftCell: shiftCell,
        daysCell: daysCell,
        rateCell: rateCell,
        twCell: twCell,
        totCell: totCell,
        parsedDays: parsedDays,
        parsedCellsList: parsedCellsList,
        dailySum: dailySum,
        sectionCardTag: currentSectionTag,
        sectionLabel: currentSectionLabel
      });
    }

    // If sheet/header had no explicit Card tag (e.g. flat ERP CSV/Master with Machine Code C1..C13), assign Card tag from Machine Code / Location!
    var hasHeaderExplicitCard = Boolean(sheetCardTag || bannerTag || canonicalCardTag(hdr.nameHeader));
    var sawDistinctHeaderCards = {};
    rawCandidateRows.forEach(function (cand) {
      if (cand.sectionCardTag) sawDistinctHeaderCards[cand.sectionCardTag] = true;
    });
    if (!hasHeaderExplicitCard && Object.keys(sawDistinctHeaderCards).length === 0) {
      var empPrimaryCard = {};
      rawCandidateRows.forEach(function (cand) {
        if (!cand.code) return;
        var lt = extractCardTagFromLoc(cand.locCell.text);
        if (lt && !empPrimaryCard[cand.code]) empPrimaryCard[cand.code] = lt;
      });
      rawCandidateRows.forEach(function (cand) {
        var lt = extractCardTagFromLoc(cand.locCell.text) || (cand.code ? empPrimaryCard[cand.code] : '') || '';
        if (lt) {
          cand.sectionCardTag = lt;
          cand.sectionLabel = cardShortLabel(lt);
        }
      });
    }

    var sheetHasMaal = sheetHasMaalHint && sawAnyMaalSignal;
    var rows = [];
    var missingCodeRows = [];
    var unknownKindRows = [];
    var internalMismatches = [];
    var verifiedRowCount = 0;
    var checkableRowCount = 0;
    var lotTaggedCellCount = 0;

    rawCandidateRows.forEach(function (cand) {
      var cls = classifyRowKind(cand.parsedCellsList, {
        rateText: cand.rateCell.text,
        rateNum: cand.rateCell.num,
        totalWeightCol: cand.twCell.num,
        daysCol: cand.daysCell.num,
        totalCol: cand.totCell.num,
        sheetHasMaal: sheetHasMaal
      });

      cand.parsedCellsList.forEach(function (pc) {
        if (pc.hasLot) lotTaggedCellCount++;
      });

      var rowRec = {
        side: sideLabel,
        sheetName: sheetName,
        cardHint: cand.sectionLabel || sheetName,
        sectionCardTag: cand.sectionCardTag || sheetCardTag || '',
        rowNo: cand.r + 1,
        code: cand.code,
        rawCode: cand.rawCode,
        inheritedCode: cand.inheritedCode,
        name: cand.rawName,
        loc: cand.locCell.text,
        machineName: cand.macCell.text,
        shift: cand.shiftCell.text,
        rateText: cand.rateCell.text,
        rateNum: cand.rateCell.num,
        daysCol: cand.daysCell.num,
        totalWeightCol: cand.twCell.num,
        totalCol: cand.totCell.num,
        kind: cls.kind,
        kindReason: cls.reason,
        dailySum: cand.dailySum,
        parsedDays: cand.parsedDays
      };

      if (!cand.code) {
        if ((cls.kind !== 'ZERO' && cls.kind !== 'FIXED_SALARY') || cand.rawName) {
          missingCodeRows.push(rowRec);
        }
        return;
      }

      if (cls.kind === 'UNKNOWN') {
        unknownKindRows.push(rowRec);
      }

      if (cls.kind === 'HAZRI' && cand.daysCell.num != null) {
        checkableRowCount++;
        if (Math.abs(cand.daysCell.num - cand.dailySum) > 0.02) {
          internalMismatches.push({
            side: sideLabel,
            sheetName: sheetName,
            rowNo: cand.r + 1,
            code: cand.code,
            name: cand.rawName,
            field: 'Days Column vs D1..D31 Sum',
            sheetVal: cand.daysCell.num,
            dailySum: cand.dailySum,
            diff: round2(cand.daysCell.num - cand.dailySum)
          });
        } else {
          verifiedRowCount++;
        }
      }
      if (cls.kind === 'MAAL') {
        var declaredWt = cand.twCell.num != null && cand.twCell.num > 0
          ? cand.twCell.num
          : (cand.daysCell.num != null ? cand.daysCell.num : null);
        if (declaredWt != null) {
          checkableRowCount++;
          if (Math.abs(declaredWt - cand.dailySum) > 0.05) {
            internalMismatches.push({
              side: sideLabel,
              sheetName: sheetName,
              rowNo: cand.r + 1,
              code: cand.code,
              name: cand.rawName,
              field: cand.twCell.num != null ? 'Total Weight Column vs D1..D31 Sum' : 'Days(Maal) Column vs D1..D31 Sum',
              sheetVal: declaredWt,
              dailySum: cand.dailySum,
              diff: round2(declaredWt - cand.dailySum)
            });
          } else {
            verifiedRowCount++;
          }
        }
      }

      rows.push(rowRec);
    });

    return {
      sheetName: sheetName,
      side: sideLabel,
      hasHeader: true,
      dayColumnsPresent: dayColumnsPresent,
      rows: rows,
      missingCodeRows: missingCodeRows,
      unknownKindRows: unknownKindRows,
      parseErrorCells: parseErrorCells,
      internalMismatches: internalMismatches,
      verifiedRowCount: verifiedRowCount,
      checkableRowCount: checkableRowCount,
      lotTaggedCellCount: lotTaggedCellCount,
      sideHint: sideHint || (
        (hdr.machineName >= 0 || hdr.shift >= 0 || hdr.totalWeight >= 0 || lotTaggedCellCount > 0 ||
         (hdr.dPrefixCount >= 5 && hdr.plainDayCount === 0) ||
         (hdr.code >= 0 && /^employee\s*code$/i.test(readCell(ws, hdr.row, hdr.code, XLSXLib).text)))
          ? 'ERP'
          : ((hdr.loc >= 0 && /loctation/i.test(readCell(ws, hdr.row, hdr.loc, XLSXLib).text)) ||
             /^card\s*no/i.test(hdr.nameHeader || '') ||
             (hdr.rate >= 0 && /salry/i.test(readCell(ws, hdr.row, hdr.rate, XLSXLib).text)) ||
             (hdr.plainDayCount >= 5 && hdr.dPrefixCount === 0 && lotTaggedCellCount === 0)
            ? 'MAM' : '')
      )
    };
  }

  // Splits a stacked or flat multi-card Master sheet cleanly into numeric C-1..C-13 Card units
  function splitParsedWorksheetIntoUnits(parsedSheet, fileName, wbIdx) {
    var sheetName = parsedSheet.sheetName;
    var prefix = fileName ? (fileName + '::' + sheetName) : ('wb' + wbIdx + '::' + sheetName);
    var distinctTagsMap = {};
    parsedSheet.rows.forEach(function (r) {
      if (r.sectionCardTag) distinctTagsMap[r.sectionCardTag] = r.cardHint || cardShortLabel(r.sectionCardTag);
    });
    var distinctTags = Object.keys(distinctTagsMap).sort(function (a, b) {
      return cardTagNumber(a) - cardTagNumber(b);
    });

    if (distinctTags.length <= 1) {
      var soleTag = distinctTags[0] || canonicalCardTag(sheetName);
      var sheetTag = canonicalCardTag(sheetName);
      var label = (!sheetTag && soleTag) ? (cardShortLabel(soleTag) + ' · ' + sheetName) : sheetName;
      return [{
        id: prefix,
        fileName: fileName || '',
        sheetName: sheetName,
        unitLabel: label,
        shortLabel: cardShortLabel(soleTag || sheetName),
        cardTag: soleTag,
        sideHint: parsedSheet.sideHint || '',
        hasHeader: parsedSheet.hasHeader,
        rowCount: parsedSheet.rows.length,
        parsedSheet: parsedSheet
      }];
    }

    // Multiple distinct cards stacked or interleaved inside a single worksheet -> build exact per-Card units!
    return distinctTags.map(function (tag) {
      var subRows = parsedSheet.rows.filter(function (r) { return (r.sectionCardTag || distinctTags[0]) === tag; });
      var rowNoSet = {};
      var subLotCount = 0;
      var subCheckable = 0;
      subRows.forEach(function (r) {
        rowNoSet[r.rowNo] = true;
        if (r.kind === 'HAZRI' && r.daysCol != null) subCheckable++;
        else if (r.kind === 'MAAL' && ((r.totalWeightCol != null && r.totalWeightCol > 0) || r.daysCol != null)) subCheckable++;
        Object.keys(r.parsedDays || {}).forEach(function (dk) {
          if (r.parsedDays[dk] && r.parsedDays[dk].hasLot) subLotCount++;
        });
      });
      var inSubRows = function (item) { return Boolean(rowNoSet[item.rowNo]); };
      var internalSub = (parsedSheet.internalMismatches || []).filter(inSubRows);
      var subLabel = cardShortLabel(tag) + ' · ' + sheetName;
      var subPs = {
        sheetName: subLabel,
        side: parsedSheet.side,
        hasHeader: true,
        dayColumnsPresent: parsedSheet.dayColumnsPresent,
        rows: subRows,
        missingCodeRows: (parsedSheet.missingCodeRows || []).filter(function (m) { return m.sectionCardTag === tag; }),
        unknownKindRows: (parsedSheet.unknownKindRows || []).filter(inSubRows),
        parseErrorCells: (parsedSheet.parseErrorCells || []).filter(inSubRows),
        internalMismatches: internalSub,
        verifiedRowCount: Math.max(0, subCheckable - internalSub.length),
        checkableRowCount: subCheckable,
        lotTaggedCellCount: subLotCount,
        sideHint: parsedSheet.sideHint || ''
      };
      return {
        id: prefix + '::' + tag,
        fileName: fileName || '',
        sheetName: sheetName,
        unitLabel: subLabel,
        shortLabel: cardShortLabel(tag),
        cardTag: tag,
        sideHint: parsedSheet.sideHint || '',
        hasHeader: true,
        rowCount: subRows.length,
        parsedSheet: subPs
      };
    });
  }

  function extractWorkbookUnits(wb, sideLabel, fileName, XLSXLib, wbIdx) {
    if (!wb || !Array.isArray(wb.SheetNames)) return [];
    var units = [];
    wb.SheetNames.forEach(function (sn) {
      var ws = wb.Sheets[sn];
      var parsed = parseSingleWorksheet(ws, sn, sideLabel, XLSXLib);
      var split = splitParsedWorksheetIntoUnits(parsed, fileName, wbIdx || 0);
      split.forEach(function (u) { units.push(u); });
    });
    return units;
  }

  function sortUnitsNumerically(units) {
    return units.slice().sort(function (a, b) {
      var aValid = a.hasHeader && a.rowCount > 0 ? 0 : 1;
      var bValid = b.hasHeader && b.rowCount > 0 ? 0 : 1;
      if (aValid !== bValid) return aValid - bValid;
      return cardTagNumber(a.cardTag) - cardTagNumber(b.cardTag);
    });
  }

  function buildUnitsFromWorkbooks(wbItems, sideLabel, XLSXLib) {
    var allUnits = [];
    var multiFile = wbItems.length > 1;
    wbItems.forEach(function (item, idx) {
      var list = extractWorkbookUnits(item.wb, sideLabel, multiFile ? item.fileName : '', XLSXLib, idx);
      list.forEach(function (u) {
        if (multiFile && item.fileName) {
          var shortFn = item.fileName.replace(/\.(xlsx|xls|csv)$/i, '');
          u.unitLabel = shortFn + ' · ' + u.unitLabel;
        }
        allUnits.push(u);
      });
    });
    return sortUnitsNumerically(allUnits);
  }

  function splitCombinedWorkbook(wb, fileName, XLSXLib) {
    var allUnits = buildUnitsFromWorkbooks([{ fileName: fileName || 'Combined.xlsx', wb: wb }], 'AUTO', XLSXLib);
    var mamUnits = [];
    var erpUnits = [];
    allUnits.forEach(function (u) {
      if (!u.hasHeader || u.rowCount === 0) return;
      if (u.sideHint === 'MAM') mamUnits.push(u);
      else if (u.sideHint === 'ERP') erpUnits.push(u);
      else {
        mamUnits.push(u);
        erpUnits.push(u);
      }
    });
    // If either side was empty (mixed/ambiguous tab naming), keep all valid units available so user can choose freely
    var validAll = allUnits.filter(function (u) { return u.hasHeader && u.rowCount > 0; });
    if (!mamUnits.length) mamUnits = validAll.slice();
    if (!erpUnits.length) erpUnits = validAll.slice();
    return {
      mamUnits: sortUnitsNumerically(mamUnits),
      erpUnits: sortUnitsNumerically(erpUnits),
      allUnits: allUnits
    };
  }

  function aggregateSide(parsedSheets) {
    var byCode = {};
    var dayColumnsPresent = {};
    var missingCodeRows = [];
    var unknownKindRows = [];
    var parseErrorCells = [];
    var internalMismatches = [];
    var sheetNames = [];
    var rowCount = 0;
    var verifiedRowCount = 0;
    var checkableRowCount = 0;
    var lotTaggedCellCount = 0;

    parsedSheets.forEach(function (ps) {
      if (!ps) return;
      sheetNames.push(ps.sheetName);
      Object.keys(ps.dayColumnsPresent || {}).forEach(function (d) { dayColumnsPresent[d] = true; });
      missingCodeRows = missingCodeRows.concat(ps.missingCodeRows || []);
      unknownKindRows = unknownKindRows.concat(ps.unknownKindRows || []);
      parseErrorCells = parseErrorCells.concat(ps.parseErrorCells || []);
      internalMismatches = internalMismatches.concat(ps.internalMismatches || []);
      verifiedRowCount += ps.verifiedRowCount || 0;
      checkableRowCount += ps.checkableRowCount || 0;
      lotTaggedCellCount += ps.lotTaggedCellCount || 0;

      (ps.rows || []).forEach(function (row) {
        rowCount++;
        var emp = byCode[row.code];
        if (!emp) {
          emp = byCode[row.code] = {
            code: row.code,
            names: {},
            sheets: {},
            cardTags: {},
            locs: {},
            machines: {},
            hazriTotal: 0,
            maalTotal: 0,
            hazriRows: 0,
            maalRows: 0,
            fixedSalaryTotal: 0,
            fixedSalaryRows: 0,
            unknownRows: 0,
            dayHazri: {},
            dayHazriSources: {},
            dayMaal: {},
            dayMaalEntries: {},
            parseErrorDays: {},
            unknownDays: {}
          };
        }
        if (row.name) emp.names[row.name] = true;
        if (row.loc) emp.locs[row.loc] = true;
        var rowMachineTag = formatMachineLabel(row.loc, row.machineName);
        if (rowMachineTag) emp.machines[rowMachineTag] = true;
        if (row.sectionCardTag) emp.cardTags[row.sectionCardTag] = true;
        emp.sheets[row.sheetName] = true;

        if (row.kind === 'HAZRI') emp.hazriRows++;
        else if (row.kind === 'MAAL') emp.maalRows++;
        else if (row.kind === 'FIXED_SALARY') {
          emp.fixedSalaryRows++;
          emp.fixedSalaryTotal = round2(emp.fixedSalaryTotal + (row.totalCol || 0));
        } else if (row.kind === 'UNKNOWN') emp.unknownRows++;

        Object.keys(row.parsedDays).forEach(function (dKey) {
          var d = parseInt(dKey, 10);
          var pd = row.parsedDays[dKey];
          if (pd.parseError) {
            emp.parseErrorDays[d] = (emp.parseErrorDays[d] || []).concat(pd.rawText);
          }
          if (pd.empty) return;

          if (row.kind === 'HAZRI') {
            emp.dayHazri[d] = round4((emp.dayHazri[d] || 0) + pd.sum);
            emp.hazriTotal = round4(emp.hazriTotal + pd.sum);
            if (!emp.dayHazriSources[d]) emp.dayHazriSources[d] = [];
            emp.dayHazriSources[d].push({
              sheetName: row.sheetName,
              rowNo: row.rowNo,
              loc: row.loc || row.machineName || '—',
              machineName: row.machineName || '',
              machine: rowMachineTag || '—',
              shift: row.shift || '',
              val: pd.sum
            });
          } else if (row.kind === 'MAAL') {
            emp.dayMaal[d] = round4((emp.dayMaal[d] || 0) + pd.sum);
            emp.maalTotal = round4(emp.maalTotal + pd.sum);
            if (!emp.dayMaalEntries[d]) emp.dayMaalEntries[d] = [];
            pd.entries.forEach(function (en) {
              emp.dayMaalEntries[d].push({
                weight: en.weight,
                lot: en.lot,
                lotUncertain: en.lotUncertain,
                rawText: pd.rawText,
                sheetName: row.sheetName,
                rowNo: row.rowNo,
                loc: row.loc || row.machineName || '—',
                machineName: row.machineName || '',
                machine: rowMachineTag || '—',
                rateText: row.rateText || (row.rateNum != null ? String(row.rateNum) : '')
              });
            });
          } else if (row.kind === 'UNKNOWN') {
            emp.unknownDays[d] = round4((emp.unknownDays[d] || 0) + pd.sum);
          }
        });
      });
    });

    return {
      sheetNames: sheetNames,
      rowCount: rowCount,
      verifiedRowCount: verifiedRowCount,
      checkableRowCount: checkableRowCount,
      lotTaggedCellCount: lotTaggedCellCount,
      dayColumnsPresent: dayColumnsPresent,
      byCode: byCode,
      missingCodeRows: missingCodeRows,
      unknownKindRows: unknownKindRows,
      parseErrorCells: parseErrorCells,
      internalMismatches: internalMismatches
    };
  }

  // ---------------- Strict Lot Matching (100% Certainty Only) ----------------

  function canPartitionWeights(entries, targetWeights) {
    if (!targetWeights || !targetWeights.length) return true;
    if (entries.length > 14 || targetWeights.length > 8) return true;
    var sumE = round4(entries.reduce(function (s, e) { return s + e.weight; }, 0));
    var sumT = round4(targetWeights.reduce(function (s, w) { return s + w; }, 0));
    if (Math.abs(sumE - sumT) > 0.05) return false;
    if (targetWeights.length === 1) return true;

    var remBuckets = targetWeights.slice().sort(function (a, b) { return b - a; });
    var sortedE = entries.slice().sort(function (a, b) { return b.weight - a.weight; });

    function fit(idx) {
      if (idx === sortedE.length) {
        return remBuckets.every(function (v) { return Math.abs(v) <= 0.03; });
      }
      var w = sortedE[idx].weight;
      for (var b = 0; b < remBuckets.length; b++) {
        if (remBuckets[b] + 0.03 >= w) {
          remBuckets[b] = round4(remBuckets[b] - w);
          if (fit(idx + 1)) return true;
          remBuckets[b] = round4(remBuckets[b] + w);
        }
      }
      return false;
    }
    return fit(0);
  }

  function resolveMissingErpLot(erpEntries, mamDayMaal, erpDayMaal, mamEntries) {
    var missingWt = round4(erpDayMaal - mamDayMaal);
    if (!erpEntries || !erpEntries.length || missingWt <= 0.005) {
      return { lotText: 'pata nahi', note: 'ERP lot detail nahi mila', exact: false };
    }

    var anyUncertain = erpEntries.some(function (e) { return e.lotUncertain; });

    if (mamDayMaal <= 0.005) {
      if (anyUncertain) {
        return {
          lotText: 'pata nahi',
          note: 'ERP cell me weight aur lot count match nahi hua (pakka lot pata nahi)',
          exact: false
        };
      }
      var allHaveLots = erpEntries.every(function (e) { return Boolean(e.lot); });
      if (!allHaveLots) {
        var onlyNoLot = erpEntries.every(function (e) { return !e.lot; });
        return {
          lotText: onlyNoLot ? 'pata nahi' : erpEntries.map(function (e) {
            return (e.lot || 'pata nahi') + ' (' + fmtNum(e.weight) + ' kg)';
          }).join(', '),
          note: onlyNoLot ? 'ERP me Lot No likha nahi hai' : 'Kuch entries me Lot No blank hai',
          exact: false
        };
      }
      if (erpEntries.length === 1) {
        var e0 = erpEntries[0];
        return {
          lotText: e0.lot,
          note: 'Poora ' + fmtNum(e0.weight) + ' kg [' + e0.loc + '] (Lot: ' + e0.lot + ') MAM me nahi hai',
          exact: true
        };
      }
      return {
        lotText: erpEntries.map(function (e) { return e.lot + ' (' + fmtNum(e.weight) + ' kg)'; }).join(', '),
        note: 'ERP ki sabhi ' + erpEntries.length + ' entries MAM me chhooti hain',
        exact: true
      };
    }

    if (anyUncertain || erpEntries.length > 18) {
      return {
        lotText: 'pata nahi',
        note: 'Partial farak (' + fmtNum(missingWt) + ' kg) — pakka lot pata nahi',
        exact: false
      };
    }

    var solutions = {};
    var n = erpEntries.length;
    var mamWeights = (mamEntries || []).map(function (m) { return m.weight; });

    function dfs(idx, curSum, pickedIdx) {
      if (Math.abs(curSum - missingWt) <= 0.02 && pickedIdx.length > 0) {
        var picked = pickedIdx.map(function (i) { return erpEntries[i]; });
        var remaining = erpEntries.filter(function (_e, i) { return pickedIdx.indexOf(i) < 0; });
        if (mamWeights.length >= 2 && !canPartitionWeights(remaining, mamWeights)) {
          return;
        }
        var sig = picked.map(function (e) {
          return (e.lot || 'NO_LOT') + '@' + fmtNum(e.weight);
        }).sort().join('|');
        if (!solutions[sig]) solutions[sig] = picked;
        return;
      }
      if (idx >= n || curSum > missingWt + 0.02) return;
      pickedIdx.push(idx);
      dfs(idx + 1, curSum + erpEntries[idx].weight, pickedIdx);
      pickedIdx.pop();
      dfs(idx + 1, curSum, pickedIdx);
    }

    dfs(0, 0, []);
    var sigs = Object.keys(solutions);

    if (sigs.length === 1) {
      var chosen = solutions[sigs[0]];
      if (!chosen.every(function (e) { return Boolean(e.lot); })) {
        return {
          lotText: 'pata nahi',
          note: 'Missing ' + fmtNum(missingWt) + ' kg match hua lekin ERP cell me Lot No blank hai',
          exact: false
        };
      }
      if (chosen.length === 1) {
        return {
          lotText: chosen[0].lot,
          note: fmtNum(chosen[0].weight) + ' kg [' + chosen[0].loc + '] wala Lot ' + chosen[0].lot + ' MAM me chhoota',
          exact: true
        };
      }
      return {
        lotText: chosen.map(function (e) { return e.lot + ' (' + fmtNum(e.weight) + ' kg)'; }).join(', '),
        note: 'Exact subset match (' + fmtNum(missingWt) + ' kg)',
        exact: true
      };
    }

    if (sigs.length > 1) {
      var cand = sigs.slice(0, 3).map(function (sg) {
        return solutions[sg].map(function (e) { return (e.lot || 'no-lot') + ':' + fmtNum(e.weight) + 'kg'; }).join('+');
      }).join(' YA ');
      return {
        lotText: 'pata nahi',
        note: 'Ambiguous: ' + fmtNum(missingWt) + ' kg ek se zyada lots me fit ho raha hai (' + cand + ')',
        exact: false
      };
    }

    var refLots = erpEntries.map(function (e) { return (e.lot || 'no-lot') + ' (' + fmtNum(e.weight) + ' kg)'; }).join(', ');
    return {
      lotText: 'pata nahi',
      note: 'Partial weight farak ' + fmtNum(missingWt) + ' kg — ERP entries [' + refLots + '] se exact split match nahi hua',
      exact: false
    };
  }

  function resolveMissingMamLot(mamEntries, erpDayMaal, mamDayMaal) {
    var missingWt = round4(mamDayMaal - erpDayMaal);
    if (!mamEntries || !mamEntries.length || missingWt <= 0.005) {
      return { lotText: 'pata nahi', note: 'MAM sheet me Lot No nahi hota', exact: false };
    }
    var anyMamLot = mamEntries.some(function (e) { return Boolean(e.lot); });
    if (!anyMamLot) {
      return {
        lotText: 'pata nahi',
        note: erpDayMaal <= 0.005
          ? ('Us date par ERP bilkul blank hai — MAM me ' + fmtNum(missingWt) + ' kg pakka chhoota (MAM me Lot No nahi hota)')
          : ('MAM sheet me Lot No nahi diya hai (ERP partial ' + fmtNum(erpDayMaal) + ' kg vs MAM ' + fmtNum(mamDayMaal) + ' kg)'),
        exact: false
      };
    }
    if (erpDayMaal <= 0.005 && mamEntries.every(function (e) { return Boolean(e.lot); })) {
      return {
        lotText: mamEntries.map(function (e) { return e.lot + (mamEntries.length > 1 ? ' (' + fmtNum(e.weight) + ' kg)' : ''); }).join(', '),
        note: 'MAM entry lot ERP me nahi hai',
        exact: true
      };
    }
    return { lotText: 'pata nahi', note: 'MAM vs ERP partial farak — pakka missing lot pata nahi', exact: false };
  }

  // ---------------- Human-Brain Date-Shift Pair Detector ----------------

  function detectDateShifts(diffList, unit) {
    var mamExtra = [];
    var erpExtra = [];
    diffList.forEach(function (d) {
      if (d.diff < -0.001) mamExtra.push(d);
      else if (d.diff > 0.001) erpExtra.push(d);
    });

    var usedErp = {};
    var pairs = [];
    var tol = unit === 'hazri' ? 0.005 : 0.05;

    for (var i = 0; i < mamExtra.length; i++) {
      var m = mamExtra[i];
      var mExcess = round4(m.mamVal - m.erpVal);
      var bestJ = -1;
      var bestDist = Infinity;
      for (var j = 0; j < erpExtra.length; j++) {
        if (usedErp[j]) continue;
        var e = erpExtra[j];
        var eExcess = round4(e.erpVal - e.mamVal);
        if (Math.abs(mExcess - eExcess) <= tol) {
          var dist = Math.abs(m.dateNum - e.dateNum);
          if (dist < bestDist) {
            bestDist = dist;
            bestJ = j;
          }
        }
      }
      if (bestJ >= 0) {
        usedErp[bestJ] = true;
        var matchedErp = erpExtra[bestJ];
        var note = 'Date Shift / Swap: MAM D' + m.dateNum + ' (' + fmtNum(mExcess) + (unit === 'kg' ? ' kg' : '') + ') ↔ ERP D' + matchedErp.dateNum +
          (matchedErp.lotNo && matchedErp.lotNo !== '—' ? ' (Lot: ' + matchedErp.lotNo + ')' : '');
        m.shiftNote = note;
        matchedErp.shiftNote = note;
        pairs.push({
          mamDate: m.dateNum,
          erpDate: matchedErp.dateNum,
          amount: mExcess,
          lotNo: matchedErp.lotNo || 'pata nahi',
          text: note
        });
      }
    }
    return pairs;
  }

  function formatMachineLabel(loc, machineName) {
    var l = cleanText(loc);
    var m = cleanText(machineName);
    if (l && m && normHeader(l) !== normHeader(m)) return l + ' (' + m + ')';
    return l || m || '';
  }

  function collectDayMachineInfo(sourcesOrEntries, fallbackMachinesList, otherDaySources, otherFallbackMachines) {
    var seen = {};
    var list = [];
    (sourcesOrEntries || []).forEach(function (item) {
      var locVal = item && item.loc && item.loc !== '—' ? item.loc : '';
      var macVal = item && item.machineName ? item.machineName : '';
      var tag = formatMachineLabel(locVal, macVal);
      if (tag && !seen[tag]) {
        seen[tag] = true;
        list.push(tag);
      }
    });
    if (list.length) {
      return { activeText: list.join(', '), hasDayMachine: true };
    }
    var fb = (fallbackMachinesList || []).filter(Boolean);
    if (fb.length) {
      return { activeText: 'blank (Usual: ' + fb.join(', ') + ')', hasDayMachine: false };
    }
    var otherDayList = [];
    var oSeen = {};
    (otherDaySources || []).forEach(function (item) {
      var locVal = item && item.loc && item.loc !== '—' ? item.loc : '';
      var macVal = item && item.machineName ? item.machineName : '';
      var tag = formatMachineLabel(locVal, macVal);
      if (tag && !oSeen[tag]) {
        oSeen[tag] = true;
        otherDayList.push(tag + (item.sheetName ? ' [' + item.sheetName + ']' : ''));
      }
    });
    if (otherDayList.length) {
      return { activeText: 'Other Card: ' + otherDayList.join(', '), hasDayMachine: false };
    }
    var ofb = (otherFallbackMachines || []).filter(Boolean);
    if (ofb.length) {
      return { activeText: 'blank (Other Card: ' + ofb.join(', ') + ')', hasDayMachine: false };
    }
    return { activeText: '—', hasDayMachine: false };
  }

  function formatHazriSourceProof(sources) {
    if (!sources || !sources.length) return 'blank';
    return sources.map(function (s) {
      return s.sheetName + ' R' + s.rowNo + ' [' + s.loc + (s.shift ? ' ' + s.shift : '') + ']: ' + fmtNum(s.val);
    }).join(' + ');
  }

  function formatMaalSourceProof(entries) {
    if (!entries || !entries.length) return 'blank';
    return entries.map(function (e) {
      return e.sheetName + ' R' + e.rowNo + ' [' + e.loc + ']: ' + fmtNum(e.weight) + 'kg' + (e.lot ? ' (Lot:' + e.lot + ')' : '');
    }).join(' + ');
  }

  // ---------------- Core Reconcile Engine ----------------

  function compareMamVsErp(mamParsedSheets, erpParsedSheets, extraOpts) {
    extraOpts = extraOpts || {};
    var mam = aggregateSide(mamParsedSheets || []);
    var erp = aggregateSide(erpParsedSheets || []);

    // Optional unselected sheets from Master Workbook for Cross-Card Transfer detection
    var mamOtherAgg = extraOpts.mamUnselectedSheets && extraOpts.mamUnselectedSheets.length
      ? aggregateSide(extraOpts.mamUnselectedSheets)
      : null;
    var erpOtherAgg = extraOpts.erpUnselectedSheets && extraOpts.erpUnselectedSheets.length
      ? aggregateSide(extraOpts.erpUnselectedSheets)
      : null;

    var allCodesMap = {};
    Object.keys(mam.byCode).forEach(function (c) { allCodesMap[c] = true; });
    Object.keys(erp.byCode).forEach(function (c) { allCodesMap[c] = true; });
    var allCodes = Object.keys(allCodesMap).sort();

    var allDaysSet = {};
    Object.keys(mam.dayColumnsPresent).forEach(function (d) { allDaysSet[d] = true; });
    Object.keys(erp.dayColumnsPresent).forEach(function (d) { allDaysSet[d] = true; });
    var allDays = Object.keys(allDaysSet).map(Number).sort(function (a, b) { return a - b; });

    var employees = [];
    var dateDiffs = [];

    for (var ci = 0; ci < allCodes.length; ci++) {
      var code = allCodes[ci];
      var mEmp = mam.byCode[code] || null;
      var eEmp = erp.byCode[code] || null;

      var mamNameList = mEmp ? Object.keys(mEmp.names) : [];
      var erpNameList = eEmp ? Object.keys(eEmp.names) : [];
      var displayName = mamNameList[0] || erpNameList[0] || 'pata nahi';
      var nameMismatch = Boolean(mEmp && eEmp && mamNameList.length && erpNameList.length &&
        normHeader(mamNameList[0]) !== normHeader(erpNameList[0]));

      var isFixedSalaryOnly = Boolean(
        mEmp && !eEmp && mEmp.fixedSalaryRows > 0 && mEmp.hazriRows === 0 && mEmp.maalRows === 0
      );

      var mamHazri = mEmp ? round2(mEmp.hazriTotal) : 0;
      var erpHazri = eEmp ? round2(eEmp.hazriTotal) : 0;
      var hazriDiff = round2(erpHazri - mamHazri);

      var mamMaal = mEmp ? round2(mEmp.maalTotal) : 0;
      var erpMaal = eEmp ? round2(eEmp.maalTotal) : 0;
      var maalDiff = round2(erpMaal - mamMaal);

      var hazriDiffDates = [];
      var maalDiffDates = [];
      var ambiguousDates = [];
      var timeline = [];
      var missedLotsMap = {};

      var mOther = mamOtherAgg ? mamOtherAgg.byCode[code] : null;
      var eOther = erpOtherAgg ? erpOtherAgg.byCode[code] : null;
      var mamMachinesList = mEmp ? Object.keys(mEmp.machines || {}) : [];
      var erpMachinesList = eEmp ? Object.keys(eEmp.machines || {}) : [];
      var mamOtherMachinesList = mOther ? Object.keys(mOther.machines || {}) : [];
      var erpOtherMachinesList = eOther ? Object.keys(eOther.machines || {}) : [];
      var crossCardMamHazri = 0;
      var crossCardErpHazri = 0;
      var crossCardHazriNotes = [];
      var crossCardMamMaal = 0;
      var crossCardErpMaal = 0;
      var crossCardMaalNotes = [];

      for (var di = 0; di < allDays.length; di++) {
        var day = allDays[di];
        var mH = mEmp && mEmp.dayHazri[day] ? mEmp.dayHazri[day] : 0;
        var eH = eEmp && eEmp.dayHazri[day] ? eEmp.dayHazri[day] : 0;
        var mM = mEmp && mEmp.dayMaal[day] ? mEmp.dayMaal[day] : 0;
        var eM = eEmp && eEmp.dayMaal[day] ? eEmp.dayMaal[day] : 0;

        var mHSrc = mEmp && mEmp.dayHazriSources[day] ? mEmp.dayHazriSources[day] : [];
        var eHSrc = eEmp && eEmp.dayHazriSources[day] ? eEmp.dayHazriSources[day] : [];
        var mMEnt = mEmp && mEmp.dayMaalEntries[day] ? mEmp.dayMaalEntries[day] : [];
        var eMEnt = eEmp && eEmp.dayMaalEntries[day] ? eEmp.dayMaalEntries[day] : [];

        var hasErrM = Boolean(mEmp && mEmp.parseErrorDays[day]);
        var hasErrE = Boolean(eEmp && eEmp.parseErrorDays[day]);
        var hasUnkM = Boolean(mEmp && mEmp.unknownDays[day]);
        var hasUnkE = Boolean(eEmp && eEmp.unknownDays[day]);

        var mOtherDayAll = (mOther && mOther.dayHazriSources[day] ? mOther.dayHazriSources[day] : []).concat(mOther && mOther.dayMaalEntries[day] ? mOther.dayMaalEntries[day] : []);
        var eOtherDayAll = (eOther && eOther.dayHazriSources[day] ? eOther.dayHazriSources[day] : []).concat(eOther && eOther.dayMaalEntries[day] ? eOther.dayMaalEntries[day] : []);
        var dayMamMac = collectDayMachineInfo(mHSrc.concat(mMEnt), mamMachinesList, mOtherDayAll, mamOtherMachinesList);
        var dayErpMac = collectDayMachineInfo(eHSrc.concat(eMEnt), erpMachinesList, eOtherDayAll, erpOtherMachinesList);

        if (hasErrM || hasErrE || hasUnkM || hasUnkE) {
          ambiguousDates.push({
            dateNum: day,
            reason: (hasErrM || hasErrE) ? 'Cell parse error — pakka data nahi' : 'Hazri/Maal unclear (blank rate) — pata nahi'
          });
        }

        // 1. Date-wise Hazri check (with All-Sheets Cross-Card Hazri Verification for common employees!)
        var hDelta = round4(eH - mH);
        var dayCrossNote = '';
        if (Math.abs(hDelta) > 0.005) {
          var mOtherH = (mOther && mOther.dayHazri[day]) ? mOther.dayHazri[day] : 0;
          var eOtherH = (eOther && eOther.dayHazri[day]) ? eOther.dayHazri[day] : 0;
          var coveredCross = 0;
          var effMH = mH;
          var effEH = eH;
          var crossProofText = '';

          if (!isFixedSalaryOnly) {
            if (mH > eH && eOtherH > 0) {
              coveredCross = round4(Math.max(0, Math.min(mH - eH, eOtherH - mOtherH)));
              if (coveredCross > 0.005) {
                effEH = round4(eH + coveredCross);
                crossCardErpHazri = round4(crossCardErpHazri + coveredCross);
                crossProofText = formatHazriSourceProof(eOther.dayHazriSources[day]);
                dayCrossNote = '+ ' + fmtNum(coveredCross) + ' hazri dusre ERP card [' + crossProofText + '] me mil gayi';
                crossCardHazriNotes.push('D' + day + ': ' + fmtNum(coveredCross) + ' hazri ERP [' + crossProofText + '] par mili');
              }
            } else if (eH > mH && mOtherH > 0) {
              coveredCross = round4(Math.max(0, Math.min(eH - mH, mOtherH - eOtherH)));
              if (coveredCross > 0.005) {
                effMH = round4(mH + coveredCross);
                crossCardMamHazri = round4(crossCardMamHazri + coveredCross);
                crossProofText = formatHazriSourceProof(mOther.dayHazriSources[day]);
                dayCrossNote = '+ ' + fmtNum(coveredCross) + ' hazri dusre MAM card [' + crossProofText + '] me mil gayi';
                crossCardHazriNotes.push('D' + day + ': ' + fmtNum(coveredCross) + ' hazri MAM [' + crossProofText + '] par mili');
              }
            }
          }

          var remHDelta = round4(effEH - effMH);
          if (Math.abs(remHDelta) > 0.005) {
            var hWhat = '';
            var hOtherNote = '';
            if (effMH > effEH) {
              var hMiss = round2(effMH - effEH);
              hWhat = 'ERP me ' + fmtNum(hMiss) + ' hazri chhoot gayi';
              if (coveredCross > 0.005) {
                hOtherNote = 'All-Sheets Check: ' + fmtNum(coveredCross) + ' hazri dusre ERP card (' + crossProofText + ') me mil gayi, baki ' + fmtNum(hMiss) + ' hazri genuinely chhooti hai';
              } else if (eOtherH > 0) {
                hOtherNote = 'Unselected ERP ' + Object.keys(eOther.sheets).join(', ') + ' (' + formatHazriSourceProof(eOther.dayHazriSources[day]) + ') me D' + day + ' par ' + fmtNum(eOtherH) + ' hazri mili (Card Shift!)';
              }
            } else {
              var hExtra = round2(effEH - effMH);
              hWhat = 'MAM me ' + fmtNum(hExtra) + ' hazri chhoot gayi (ERP me hai)';
              if (coveredCross > 0.005) {
                hOtherNote = 'All-Sheets Check: ' + fmtNum(coveredCross) + ' hazri dusre MAM card (' + crossProofText + ') me mil gayi, baki ' + fmtNum(hExtra) + ' hazri genuinely chhooti hai';
              } else if (mOtherH > 0) {
                hOtherNote = 'Unselected MAM ' + Object.keys(mOther.sheets).join(', ') + ' (' + formatHazriSourceProof(mOther.dayHazriSources[day]) + ') me D' + day + ' par ' + fmtNum(mOtherH) + ' hazri mili (Card Shift!)';
              }
            }
            var hCertainty = (hasErrM || hasErrE || hasUnkM || hasUnkE) ? 'PATA NAHI' : '100% SURE';
            var hMamProof = formatHazriSourceProof(mHSrc);
            var hErpProof = formatHazriSourceProof(eHSrc);
            var hMamMac = collectDayMachineInfo(mHSrc, mamMachinesList, mOther ? mOther.dayHazriSources[day] : null, mamOtherMachinesList);
            var hErpMac = collectDayMachineInfo(eHSrc, erpMachinesList, eOther ? eOther.dayHazriSources[day] : null, erpOtherMachinesList);
            var hMacChanged = Boolean(hMamMac.hasDayMachine && hErpMac.hasDayMachine && normHeader(hMamMac.activeText) !== normHeader(hErpMac.activeText));
            var hRow = {
              code: code,
              name: displayName,
              type: 'Hazri',
              dateNum: day,
              dateLabel: 'Date ' + day,
              mamVal: effMH,
              erpVal: effEH,
              diff: round2(remHDelta),
              mamDisplay: fmtNum(mH) + (crossCardMamHazri > 0 && effMH > mH ? ' (+' + fmtNum(effMH - mH) + ' other)' : ''),
              erpDisplay: fmtNum(eH) + (crossCardErpHazri > 0 && effEH > eH ? ' (+' + fmtNum(effEH - eH) + ' other)' : ''),
              diffDisplay: fmtSignedNum(remHDelta, ''),
              mamMachine: hMamMac.activeText,
              erpMachine: hErpMac.activeText,
              machineChanged: hMacChanged,
              whatMissed: hWhat,
              lotNo: '—',
              lotNote: (hOtherNote ? hOtherNote + ' | ' : '') + 'MAM [' + hMamProof + '] vs ERP [' + hErpProof + ']',
              mamProof: hMamProof,
              erpProof: hErpProof,
              otherCardNote: hOtherNote,
              shiftNote: '',
              certainty: hCertainty
            };
            hazriDiffDates.push(hRow);
            dateDiffs.push(hRow);
          }
        }

        // 2. Date-wise Maal (kg) check (with All-Sheets Cross-Card Maal Verification!)
        var mDelta = round4(eM - mM);
        var dayCrossMaalNote = '';
        if (Math.abs(mDelta) > 0.05) {
          var mOtherM = (mOther && mOther.dayMaal[day]) ? mOther.dayMaal[day] : 0;
          var eOtherM = (eOther && eOther.dayMaal[day]) ? eOther.dayMaal[day] : 0;
          var mOtherDayEnt = (mOther && mOther.dayMaalEntries[day]) ? mOther.dayMaalEntries[day] : [];
          var eOtherDayEnt = (eOther && eOther.dayMaalEntries[day]) ? eOther.dayMaalEntries[day] : [];
          var coveredCrossMaal = 0;
          var effMM = mM;
          var effEM = eM;
          var crossMaalProofText = '';

          if (!isFixedSalaryOnly) {
            if (eM > mM && mOtherM > 0) {
              var balMamCov = round4(Math.max(0, Math.min(eM - mM, mOtherM - eOtherM)));
              var selErpTagSet = {};
              eMEnt.forEach(function (en) {
                var ct = extractCardTagFromLoc(en.loc);
                if (ct) selErpTagSet[ct] = true;
              });
              if (!Object.keys(selErpTagSet).length && eEmp) {
                Object.keys(eEmp.cardTags || {}).forEach(function (ct) { selErpTagSet[ct] = true; });
              }
              var tagMatchMam = 0;
              var tagMatchErpOther = 0;
              mOtherDayEnt.forEach(function (en) {
                var ct = extractCardTagFromLoc(en.loc);
                if (ct && selErpTagSet[ct]) tagMatchMam = round4(tagMatchMam + en.weight);
              });
              eOtherDayEnt.forEach(function (en) {
                var ct = extractCardTagFromLoc(en.loc);
                if (ct && selErpTagSet[ct]) tagMatchErpOther = round4(tagMatchErpOther + en.weight);
              });
              var tagCovMam = round4(Math.max(0, Math.min(eM - mM, tagMatchMam - tagMatchErpOther)));
              coveredCrossMaal = round4(Math.min(eM - mM, Math.max(balMamCov, tagCovMam)));
              if (coveredCrossMaal > 0.05) {
                effMM = round4(mM + coveredCrossMaal);
                crossCardMamMaal = round4(crossCardMamMaal + coveredCrossMaal);
                var usedEnts = mOtherDayEnt.filter(function (en) {
                  var ct = extractCardTagFromLoc(en.loc);
                  return tagCovMam > 0.05 ? (ct && selErpTagSet[ct]) : true;
                });
                crossMaalProofText = formatMaalSourceProof(usedEnts.length ? usedEnts : mOtherDayEnt);
                dayCrossMaalNote = '+ ' + fmtNum(coveredCrossMaal) + ' kg dusre MAM card [' + crossMaalProofText + '] me mil gaya';
                crossCardMaalNotes.push('D' + day + ': ' + fmtNum(coveredCrossMaal) + ' kg MAM [' + crossMaalProofText + '] par mila');
              }
            } else if (mM > eM && eOtherM > 0) {
              var balErpCov = round4(Math.max(0, Math.min(mM - eM, eOtherM - mOtherM)));
              var selMamTagSet = {};
              mMEnt.forEach(function (en) {
                var ct = extractCardTagFromLoc(en.loc);
                if (ct) selMamTagSet[ct] = true;
              });
              if (!Object.keys(selMamTagSet).length && mEmp) {
                Object.keys(mEmp.cardTags || {}).forEach(function (ct) { selMamTagSet[ct] = true; });
              }
              var tagMatchErp = 0;
              var tagMatchMamOther = 0;
              eOtherDayEnt.forEach(function (en) {
                var ct = extractCardTagFromLoc(en.loc);
                if (ct && selMamTagSet[ct]) tagMatchErp = round4(tagMatchErp + en.weight);
              });
              mOtherDayEnt.forEach(function (en) {
                var ct = extractCardTagFromLoc(en.loc);
                if (ct && selMamTagSet[ct]) tagMatchMamOther = round4(tagMatchMamOther + en.weight);
              });
              var tagCovErp = round4(Math.max(0, Math.min(mM - eM, tagMatchErp - tagMatchMamOther)));
              coveredCrossMaal = round4(Math.min(mM - eM, Math.max(balErpCov, tagCovErp)));
              if (coveredCrossMaal > 0.05) {
                effEM = round4(eM + coveredCrossMaal);
                crossCardErpMaal = round4(crossCardErpMaal + coveredCrossMaal);
                var usedErpEnts = eOtherDayEnt.filter(function (en) {
                  var ct = extractCardTagFromLoc(en.loc);
                  return tagCovErp > 0.05 ? (ct && selMamTagSet[ct]) : true;
                });
                crossMaalProofText = formatMaalSourceProof(usedErpEnts.length ? usedErpEnts : eOtherDayEnt);
                dayCrossMaalNote = '+ ' + fmtNum(coveredCrossMaal) + ' kg dusre ERP card [' + crossMaalProofText + '] me mil gaya';
                crossCardMaalNotes.push('D' + day + ': ' + fmtNum(coveredCrossMaal) + ' kg ERP [' + crossMaalProofText + '] par mila');
              }
            }
          }

          var remMDelta = round4(effEM - effMM);
          if (Math.abs(remMDelta) > 0.05) {
            var mWhat = '';
            var mOtherNote = '';
            var lotInfo;
            if (effEM > effMM) {
              mWhat = 'MAM me ' + fmtNum(effEM - effMM) + ' kg maal chhoot gaya (ERP me hai)';
              lotInfo = resolveMissingErpLot(eMEnt, effMM, effEM, mMEnt);
              if (coveredCrossMaal > 0.05) {
                mOtherNote = 'All-Sheets Check: ' + fmtNum(coveredCrossMaal) + ' kg dusre MAM card (' + crossMaalProofText + ') me mil gaya, baki ' + fmtNum(effEM - effMM) + ' kg genuinely chhoota hai';
              } else if (mOtherM > 0) {
                mOtherNote = 'Unselected MAM ' + Object.keys(mOther.sheets).join(', ') + ' me D' + day + ' par ' + fmtNum(mOtherM) + ' kg mila (Card Shift!)';
              }
            } else {
              mWhat = 'ERP me ' + fmtNum(effMM - effEM) + ' kg maal chhoot gaya (MAM me hai)';
              lotInfo = resolveMissingMamLot(mMEnt, effEM, effMM);
              if (coveredCrossMaal > 0.05) {
                mOtherNote = 'All-Sheets Check: ' + fmtNum(coveredCrossMaal) + ' kg dusre ERP card (' + crossMaalProofText + ') me mil gaya, baki ' + fmtNum(effMM - effEM) + ' kg genuinely chhoota hai';
              } else if (eOtherM > 0) {
                mOtherNote = 'Unselected ERP ' + Object.keys(eOther.sheets).join(', ') + ' (' + formatMaalSourceProof(eOtherDayEnt) + ') me D' + day + ' par ' + fmtNum(eOtherM) + ' kg mila (Card Shift!)';
              }
            }
            if (lotInfo.lotText) missedLotsMap[lotInfo.lotText] = true;
            var erpMaalBlankOnDay = (effMM > effEM) && eM <= 0.005 && (!eMEnt || eMEnt.length === 0) && coveredCrossMaal <= 0.05;
            var mCertainty = (hasErrM || hasErrE || hasUnkM || hasUnkE)
              ? 'PATA NAHI'
              : (erpMaalBlankOnDay ? '100% SURE' : (lotInfo.lotText === 'pata nahi' ? 'PATA NAHI' : '100% SURE'));
            var mMamProof = formatMaalSourceProof(mMEnt);
            var mErpProof = formatMaalSourceProof(eMEnt);
            var mMamMac = collectDayMachineInfo(mMEnt, mamMachinesList, mOther ? mOther.dayMaalEntries[day] : null, mamOtherMachinesList);
            var mErpMac = collectDayMachineInfo(eMEnt, erpMachinesList, eOther ? eOther.dayMaalEntries[day] : null, erpOtherMachinesList);
            var mMacChanged = Boolean(mMamMac.hasDayMachine && mErpMac.hasDayMachine && normHeader(mMamMac.activeText) !== normHeader(mErpMac.activeText));
            var mRow = {
              code: code,
              name: displayName,
              type: 'Maal (kg)',
              dateNum: day,
              dateLabel: 'Date ' + day,
              mamVal: effMM,
              erpVal: effEM,
              diff: round2(remMDelta),
              mamDisplay: fmtNum(mM) + (effMM > mM ? ' (+' + fmtNum(effMM - mM) + ' other)' : '') + ' kg',
              erpDisplay: fmtNum(eM) + (effEM > eM ? ' (+' + fmtNum(effEM - eM) + ' other)' : '') + ' kg',
              diffDisplay: fmtSignedNum(remMDelta, 'kg'),
              mamMachine: mMamMac.activeText,
              erpMachine: mErpMac.activeText,
              machineChanged: mMacChanged,
              whatMissed: mWhat,
              lotNo: lotInfo.lotText,
              lotNote: (mOtherNote ? mOtherNote + ' | ' : '') + lotInfo.note + ' | MAM [' + mMamProof + '] vs ERP [' + mErpProof + ']',
              mamProof: mMamProof,
              erpProof: mErpProof,
              otherCardNote: mOtherNote,
              shiftNote: '',
              certainty: mCertainty
            };
            maalDiffDates.push(mRow);
            dateDiffs.push(mRow);
          }
        }

        if (mH > 0 || eH > 0 || mM > 0 || eM > 0 || hasErrM || hasErrE || dayCrossNote || dayCrossMaalNote) {
          timeline.push({
            day: day,
            mH: mH,
            eH: eH,
            mM: mM,
            eM: eM,
            crossNote: [dayCrossNote, dayCrossMaalNote].filter(Boolean).join(' | '),
            mamMachine: dayMamMac.activeText,
            erpMachine: dayErpMac.activeText,
            mamHazriDetail: formatHazriSourceProof(mHSrc) + (dayCrossNote ? ' | ' + dayCrossNote : ''),
            erpHazriDetail: formatHazriSourceProof(eHSrc) + (dayCrossNote ? ' | ' + dayCrossNote : ''),
            mamMaalDetail: formatMaalSourceProof(mMEnt) + (dayCrossMaalNote ? ' | ' + dayCrossMaalNote : ''),
            erpMaalDetail: formatMaalSourceProof(eMEnt) + (dayCrossMaalNote ? ' | ' + dayCrossMaalNote : '')
          });
        }
      }

      var hazriShifts = detectDateShifts(hazriDiffDates, 'hazri');
      var maalShifts = detectDateShifts(maalDiffDates, 'kg');

      var otherCardHints = [];
      if (mOther && (mOther.hazriTotal > 0 || mOther.maalTotal > 0)) {
        otherCardHints.push('MAM other card (' + Object.keys(mOther.sheets).join(', ') + '): ' + fmtNum(mOther.hazriTotal) + ' hazri, ' + fmtNum(mOther.maalTotal) + ' kg');
      }
      if (eOther && (eOther.hazriTotal > 0 || eOther.maalTotal > 0)) {
        otherCardHints.push('ERP other card (' + Object.keys(eOther.sheets).join(', ') + '): ' + fmtNum(eOther.hazriTotal) + ' hazri, ' + fmtNum(eOther.maalTotal) + ' kg');
      }

      var hasHazriMismatch = hazriDiffDates.length > 0;
      var hasMaalMismatch = maalDiffDates.length > 0;
      var rawMamHazri = mamHazri;
      var rawErpHazri = erpHazri;
      if (crossCardMamHazri > 0.005 || crossCardErpHazri > 0.005) {
        mamHazri = round2(rawMamHazri + crossCardMamHazri);
        erpHazri = round2(rawErpHazri + crossCardErpHazri);
        hazriDiff = round2(erpHazri - mamHazri);
      }

      var rawMamMaal = mamMaal;
      var rawErpMaal = erpMaal;
      if (crossCardMamMaal > 0.05 || crossCardErpMaal > 0.05) {
        mamMaal = round2(rawMamMaal + crossCardMamMaal);
        erpMaal = round2(rawErpMaal + crossCardErpMaal);
        maalDiff = round2(erpMaal - mamMaal);
      }

      var anyCrossSettledErp = crossCardErpHazri > 0.005 || crossCardErpMaal > 0.05;
      var anyCrossSettledMam = crossCardMamHazri > 0.005 || crossCardMamMaal > 0.05;
      var status = 'MATCHED';
      if (isFixedSalaryOnly) status = 'FIXED_SALARY';
      else if (mEmp && !eEmp) {
        if (anyCrossSettledErp) {
          if (!hasHazriMismatch && !hasMaalMismatch && Math.abs(hazriDiff) <= 0.005 && Math.abs(maalDiff) <= 0.05) status = 'MATCHED';
          else if (hasHazriMismatch && hasMaalMismatch) status = 'BOTH_MISMATCH';
          else if (hasHazriMismatch) status = 'HAZRI_MISMATCH';
          else if (hasMaalMismatch) status = 'MAAL_MISMATCH';
          else status = 'ONLY_MAM';
        } else status = 'ONLY_MAM';
      } else if (!mEmp && eEmp) {
        if (anyCrossSettledMam) {
          if (!hasHazriMismatch && !hasMaalMismatch && Math.abs(hazriDiff) <= 0.005 && Math.abs(maalDiff) <= 0.05) status = 'MATCHED';
          else if (hasHazriMismatch && hasMaalMismatch) status = 'BOTH_MISMATCH';
          else if (hasHazriMismatch) status = 'HAZRI_MISMATCH';
          else if (hasMaalMismatch) status = 'MAAL_MISMATCH';
          else status = 'ONLY_ERP';
        } else status = 'ONLY_ERP';
      }
      else if (hasHazriMismatch && hasMaalMismatch) status = 'BOTH_MISMATCH';
      else if (hasHazriMismatch) status = 'HAZRI_MISMATCH';
      else if (hasMaalMismatch) status = 'MAAL_MISMATCH';

      var certainty = '100% SURE';
      if (
        (mEmp && mEmp.unknownRows > 0) ||
        (eEmp && eEmp.unknownRows > 0) ||
        ambiguousDates.length > 0 ||
        maalDiffDates.some(function (d) { return d.certainty !== '100% SURE'; })
      ) {
        certainty = 'PATA NAHI';
      }

      var allCrossNotes = crossCardHazriNotes.concat(crossCardMaalNotes);
      var smartVerdict = '';
      if (status === 'MATCHED') {
        smartVerdict = 'OK (MAM = ERP) — Hazri (' + fmtNum(mamHazri) + ') aur Maal (' + fmtNum(mamMaal) + ' kg) dono 100% barabar hai.' +
          (allCrossNotes.length ? ' 🔄 All-Sheets Verified: ' + allCrossNotes.join('; ') : '');
      } else if (status === 'FIXED_SALARY') {
        smartVerdict = 'Fixed Monthly Salary (₹' + fmtNum(mEmp.fixedSalaryTotal) + ') — daily hazri sheet me nahi lagti.';
      } else if (status === 'ONLY_MAM') {
        smartVerdict = 'ERP selected sheet me Code ' + code + ' mila hi nahi (MAM: ' + fmtNum(mamHazri) + ' hazri, ' + fmtNum(mamMaal) + ' kg).';
        if (otherCardHints.length) smartVerdict += ' 🔄 ' + otherCardHints.join(' ; ');
      } else if (status === 'ONLY_ERP') {
        smartVerdict = 'MAM selected sheet me Code ' + code + ' mila hi nahi (ERP: ' + fmtNum(erpHazri) + ' hazri, ' + fmtNum(erpMaal) + ' kg).';
        if (otherCardHints.length) smartVerdict += ' 🔄 ' + otherCardHints.join(' ; ');
      } else {
        var vParts = [];
        if (hazriDiffDates.length) {
          if (Math.abs(hazriDiff) < 0.005 && hazriShifts.length) {
            vParts.push('Hazri total barabar (' + fmtNum(mamHazri) + '), sirf date shift: ' + hazriShifts.map(function (s) { return 'D' + s.mamDate + '↔D' + s.erpDate; }).join(', '));
          } else {
            vParts.push('Hazri: MAM ' + fmtNum(mamHazri) + ' vs ERP ' + fmtNum(erpHazri) + ' (' + hazriDiffDates.map(function (d) { return 'D' + d.dateNum; }).join(', ') + ')');
          }
        }
        if (maalDiffDates.length) {
          if (Math.abs(maalDiff) < 0.05 && maalShifts.length) {
            vParts.push('Maal total barabar (' + fmtNum(mamMaal) + ' kg), sirf date shift: ' + maalShifts.map(function (s) { return 'D' + s.mamDate + '↔D' + s.erpDate + ' Lot ' + s.lotNo; }).join(', '));
          } else {
            vParts.push('Maal: MAM ' + fmtNum(mamMaal) + ' kg vs ERP ' + fmtNum(erpMaal) + ' kg');
          }
        }
        if (allCrossNotes.length) vParts.push('🔄 All-Sheets Verified: ' + allCrossNotes.join('; '));
        if (otherCardHints.length) vParts.push('🔄 ' + otherCardHints.join(' ; '));
        smartVerdict = vParts.join(' | ');
      }

      employees.push({
        code: code,
        name: displayName,
        erpName: erpNameList[0] || '',
        nameMismatch: nameMismatch,
        mamSheets: mEmp ? Object.keys(mEmp.sheets) : (anyCrossSettledMam && mOther ? Object.keys(mOther.sheets).map(function (sn) { return sn + ' (Other Card)'; }) : []),
        erpSheets: eEmp ? Object.keys(eEmp.sheets) : (anyCrossSettledErp && eOther ? Object.keys(eOther.sheets).map(function (sn) { return sn + ' (Other Card)'; }) : []),
        mamCardTags: mEmp ? Object.keys(mEmp.cardTags) : [],
        erpCardTags: eEmp ? Object.keys(eEmp.cardTags) : [],
        mamLocs: mEmp ? Object.keys(mEmp.locs) : [],
        erpLocs: eEmp ? Object.keys(eEmp.locs) : [],
        mamMachines: mamMachinesList.length ? mamMachinesList : (mamOtherMachinesList.length ? mamOtherMachinesList.map(function (m) { return m + ' (Other Card)'; }) : []),
        erpMachines: erpMachinesList.length ? erpMachinesList : (erpOtherMachinesList.length ? erpOtherMachinesList.map(function (m) { return m + ' (Other Card)'; }) : []),
        mamHazri: mamHazri,
        erpHazri: erpHazri,
        rawMamHazri: rawMamHazri,
        rawErpHazri: rawErpHazri,
        crossCardMamHazri: round2(crossCardMamHazri),
        crossCardErpHazri: round2(crossCardErpHazri),
        crossCardHazriNotes: crossCardHazriNotes,
        hazriDiff: hazriDiff,
        mamMaal: mamMaal,
        erpMaal: erpMaal,
        rawMamMaal: rawMamMaal,
        rawErpMaal: rawErpMaal,
        crossCardMamMaal: round2(crossCardMamMaal),
        crossCardErpMaal: round2(crossCardErpMaal),
        crossCardMaalNotes: crossCardMaalNotes,
        maalDiff: maalDiff,
        isFixedSalaryOnly: isFixedSalaryOnly,
        fixedSalaryTotal: mEmp ? mEmp.fixedSalaryTotal : 0,
        hazriDiffDates: hazriDiffDates,
        maalDiffDates: maalDiffDates,
        hazriShifts: hazriShifts,
        maalShifts: maalShifts,
        ambiguousDates: ambiguousDates,
        otherCardHints: otherCardHints,
        missedLotsList: Object.keys(missedLotsMap),
        timeline: timeline,
        smartVerdict: smartVerdict,
        certainty: certainty,
        status: status,
        statusLabel: status === 'MATCHED' ? 'OK' : status
      });
    }

    var sheetWarnings = [];
    var commonCount = employees.filter(function (e) {
      return (e.mamSheets.length > 0 && e.erpSheets.length > 0);
    }).length;
    var activeCompareCount = employees.filter(function (e) { return !e.isFixedSalaryOnly; }).length;
    if (activeCompareCount > 0 && commonCount === 0 && mam.rowCount > 0 && erp.rowCount > 0) {
      var extraCross = employees.some(function (e) { return e.otherCardHints.length > 0; })
        ? ' (Unselected Master Cards me matching codes mile hain — sahi Card select karo!)'
        : '';
      sheetWarnings.push(
        '⚠️ Warning: Selected MAM (' + mam.sheetNames.join(', ') + ') aur ERP (' + erp.sheetNames.join(', ') +
        ') me EK BHI Employee Code common nahi mila! Shayad dono side galat Card/Sheet select ho gayi hai.' + extraCross
      );
    } else if (commonCount > 0 && dateDiffs.length === 0 && mam.sheetNames.join(',') === erp.sheetNames.join(',') && mam.rowCount === erp.rowCount) {
      sheetWarnings.push('ℹ️ Sabhi ' + commonCount + ' employees ka poora data (100%) ek jaisa hai — check karo ki kahin dono side ek hi sheet toh upload nahi hui.');
    }

    var proof = {
      mamCheckableRows: mam.checkableRowCount,
      mamVerifiedRows: mam.verifiedRowCount,
      mamInternalErrors: mam.internalMismatches.length,
      mamLotCellsCount: mam.lotTaggedCellCount,
      erpCheckableRows: erp.checkableRowCount,
      erpVerifiedRows: erp.verifiedRowCount,
      erpInternalErrors: erp.internalMismatches.length,
      erpLotCellsCount: erp.lotTaggedCellCount,
      zeroLotLeakProof: mam.internalMismatches.length === 0 && erp.internalMismatches.length === 0 &&
        mam.parseErrorCells.length === 0 && erp.parseErrorCells.length === 0
    };

    var summary = {
      totalEmployees: employees.length,
      commonEmployees: commonCount,
      matchedClean: employees.filter(function (e) { return (e.status === 'MATCHED' || e.status === 'FIXED_SALARY') && !e.ambiguousDates.length; }).length,
      okExactCount: employees.filter(function (e) { return e.status === 'MATCHED' && !e.ambiguousDates.length; }).length,
      hazriMismatchCount: employees.filter(function (e) { return e.hazriDiffDates.length > 0; }).length,
      maalMismatchCount: employees.filter(function (e) { return e.maalDiffDates.length > 0; }).length,
      onlyMamCount: employees.filter(function (e) { return e.status === 'ONLY_MAM'; }).length,
      onlyErpCount: employees.filter(function (e) { return e.status === 'ONLY_ERP'; }).length,
      dateDiffCount: dateDiffs.length,
      totalMamHazri: round2(employees.reduce(function (s, e) { return s + e.mamHazri; }, 0)),
      totalErpHazri: round2(employees.reduce(function (s, e) { return s + e.erpHazri; }, 0)),
      totalMamMaal: round2(employees.reduce(function (s, e) { return s + e.mamMaal; }, 0)),
      totalErpMaal: round2(employees.reduce(function (s, e) { return s + e.erpMaal; }, 0)),
      ambiguousRowCount: mam.missingCodeRows.length + erp.missingCodeRows.length +
        mam.unknownKindRows.length + erp.unknownKindRows.length +
        mam.parseErrorCells.length + erp.parseErrorCells.length +
        mam.internalMismatches.length + erp.internalMismatches.length
    };

    return {
      version: VERSION,
      mamSheetsSelected: mam.sheetNames,
      erpSheetsSelected: erp.sheetNames,
      comparedDays: allDays,
      employees: employees,
      dateDiffs: dateDiffs,
      sheetWarnings: sheetWarnings,
      proof: proof,
      diagnostics: {
        mamMissingCodeRows: mam.missingCodeRows,
        erpMissingCodeRows: erp.missingCodeRows,
        mamUnknownKindRows: mam.unknownKindRows,
        erpUnknownKindRows: erp.unknownKindRows,
        mamParseErrorCells: mam.parseErrorCells,
        erpParseErrorCells: erp.parseErrorCells,
        mamInternalMismatches: mam.internalMismatches,
        erpInternalMismatches: erp.internalMismatches
      },
      summary: summary
    };
  }

  function resolveSelectedUnitsFromWorkbookUnits(units, opts, sideKey) {
    var arrKey = sideKey === 'mam' ? 'mamSheets' : 'erpSheets';
    var oneKey = sideKey === 'mam' ? 'mamSheet' : 'erpSheet';
    var unitArrKey = sideKey === 'mam' ? 'mamUnitIds' : 'erpUnitIds';
    var selList = Array.isArray(opts[unitArrKey]) && opts[unitArrKey].length
      ? opts[unitArrKey]
      : (Array.isArray(opts[arrKey]) && opts[arrKey].length ? opts[arrKey]
        : (opts[oneKey] && opts[oneKey] !== '__ALL__' ? [opts[oneKey]] : null));

    if (!selList || selList.indexOf('__ALL__') >= 0) {
      var dataUnits = units.filter(function (u) { return u.hasHeader && u.rowCount > 0; });
      return {
        selected: dataUnits.length ? dataUnits : units.slice(),
        unselected: []
      };
    }

    var selSet = {};
    selList.forEach(function (v) { selSet[String(v)] = true; });
    var selected = [];
    var unselected = [];
    units.forEach(function (u) {
      if (selSet[u.id] || selSet[u.sheetName] || selSet[u.unitLabel]) selected.push(u);
      else if (u.hasHeader && u.rowCount > 0) unselected.push(u);
    });
    return { selected: selected, unselected: unselected };
  }

  function reconcileUnitLists(mamUnits, erpUnits, opts) {
    opts = opts || {};
    var mamRes = resolveSelectedUnitsFromWorkbookUnits(mamUnits, opts, 'mam');
    var erpRes = resolveSelectedUnitsFromWorkbookUnits(erpUnits, opts, 'erp');

    var selMamIds = {};
    var selErpIds = {};
    mamRes.selected.forEach(function (u) { selMamIds[u.id] = true; });
    erpRes.selected.forEach(function (u) { selErpIds[u.id] = true; });
    function dedupeUnsel(list, oppSelMap) {
      var seen = {};
      var out = [];
      (list || []).forEach(function (u) {
        if (!u || !u.hasHeader || u.rowCount <= 0) return;
        if (oppSelMap[u.id] || seen[u.id]) return;
        seen[u.id] = true;
        out.push(u.parsedSheet);
      });
      return out;
    }
    var extraUnselectedMam = (opts.mamAllUnits || []).filter(function (u) {
      return !selMamIds[u.id] && u.hasHeader && u.rowCount > 0;
    });
    var extraUnselectedErp = (opts.erpAllUnits || []).filter(function (u) {
      return !selErpIds[u.id] && u.hasHeader && u.rowCount > 0;
    });

    var mamUnsel = dedupeUnsel(extraUnselectedMam.length ? extraUnselectedMam : mamRes.unselected, selErpIds);
    var erpUnsel = dedupeUnsel(extraUnselectedErp.length ? extraUnselectedErp : erpRes.unselected, selMamIds);

    return compareMamVsErp(
      mamRes.selected.map(function (u) { return u.parsedSheet; }),
      erpRes.selected.map(function (u) { return u.parsedSheet; }),
      { mamUnselectedSheets: mamUnsel, erpUnselectedSheets: erpUnsel }
    );
  }

  function reconcileWorkbooks(mamWb, erpWb, opts) {
    opts = opts || {};
    var XLSXLib = opts.XLSX || (typeof XLSX !== 'undefined' ? XLSX : null);
    if (!mamWb || !Array.isArray(mamWb.SheetNames)) throw new Error('MAM workbook valid nahi hai.');
    if (!erpWb || !Array.isArray(erpWb.SheetNames)) throw new Error('ERP workbook valid nahi hai.');

    var mamUnits = extractWorkbookUnits(mamWb, 'MAM', '', XLSXLib, 0);
    var erpUnits = extractWorkbookUnits(erpWb, 'ERP', '', XLSXLib, 0);
    return reconcileUnitLists(mamUnits, erpUnits, opts);
  }

  function reconcileBuffers(mamBuf, erpBuf, opts) {
    opts = opts || {};
    var XLSXLib = opts.XLSX || (typeof XLSX !== 'undefined' ? XLSX : null);
    if (!XLSXLib || typeof XLSXLib.read !== 'function') throw new Error('XLSX library load nahi hui.');
    var toReadType = function (b) {
      return (typeof Uint8Array !== 'undefined' && b instanceof Uint8Array) ? 'array'
        : (typeof ArrayBuffer !== 'undefined' && b instanceof ArrayBuffer) ? 'array' : 'buffer';
    };
    var mamWb = XLSXLib.read(mamBuf, { type: toReadType(mamBuf), cellDates: false });
    var erpWb = XLSXLib.read(erpBuf, { type: toReadType(erpBuf), cellDates: false });
    return reconcileWorkbooks(mamWb, erpWb, opts);
  }

  // ---------------- Excel Export Builder ----------------

  function buildExportWorkbook(result, XLSXLib) {
    XLSXLib = XLSXLib || (typeof XLSX !== 'undefined' ? XLSX : null);
    if (!XLSXLib || !XLSXLib.utils || !result) return null;
    var wb = XLSXLib.utils.book_new();

    var empRows = [[
      'Emp Code', 'Employee Name', 'MAM Sheets', 'ERP Sheets',
      'MAM Machine', 'ERP Machine',
      'MAM Hazri', 'ERP Hazri', 'Hazri Farak (ERP - MAM)', 'Hazri Farak Dates',
      'MAM Maal (kg)', 'ERP Maal (kg)', 'Maal Farak (ERP - MAM kg)', 'Maal Farak Dates',
      'Chhoota Lot No', 'Human Diagnosis / Smart Summary', 'Certainty', 'Status'
    ]];
    result.employees.forEach(function (e) {
      empRows.push([
        e.code,
        e.name + (e.nameMismatch ? ' [ERP: ' + e.erpName + ']' : ''),
        e.mamSheets.join(', ') || '—',
        e.erpSheets.join(', ') || '—',
        (e.mamMachines && e.mamMachines.join(', ')) || '—',
        (e.erpMachines && e.erpMachines.join(', ')) || '—',
        e.mamHazri,
        e.erpHazri,
        e.hazriDiff,
        e.hazriDiffDates.map(function (d) { return 'D' + d.dateNum + ' (' + d.whatMissed + ')'; }).join('; ') || 'All Matched (OK)',
        e.mamMaal,
        e.erpMaal,
        e.maalDiff,
        e.maalDiffDates.map(function (d) { return 'D' + d.dateNum + ' (' + d.whatMissed + ')'; }).join('; ') || 'All Matched (OK)',
        e.missedLotsList.join(' | ') || '—',
        e.smartVerdict,
        e.certainty,
        e.status === 'MATCHED' ? 'OK (MAM = ERP)' : e.status
      ]);
    });
    XLSXLib.utils.book_append_sheet(wb, XLSXLib.utils.aoa_to_sheet(empRows), 'Employee_Summary');

    var diffRows = [[
      'Emp Code', 'Employee Name', 'Type', 'Date', 'MAM Machine (Us Din)', 'ERP Machine (Us Din)', 'MAM', 'ERP', 'Farak', 'Kya Chhoota', 'Lot No', 'Date Shift Note', 'Other Card Note', 'Certainty', 'Raw Sheet Proof'
    ]];
    result.dateDiffs.forEach(function (d) {
      diffRows.push([
        d.code, d.name, d.type, d.dateLabel, d.mamMachine || '—', d.erpMachine || '—', d.mamDisplay, d.erpDisplay,
        d.diffDisplay, d.whatMissed, d.lotNo, d.shiftNote || '—', d.otherCardNote || '—', d.certainty, d.lotNote || ''
      ]);
    });
    XLSXLib.utils.book_append_sheet(wb, XLSXLib.utils.aoa_to_sheet(diffRows), 'Date_Wise_Farak');

    var dayByDayRows = [['Emp Code', 'Employee Name', 'Date', 'MAM Machine', 'ERP Machine', 'MAM Hazri', 'ERP Hazri', 'Hazri Diff', 'MAM Maal (kg)', 'ERP Maal (kg)', 'Maal Diff (kg)', 'MAM Raw Proof', 'ERP Raw Proof']];
    result.employees.forEach(function (e) {
      e.timeline.forEach(function (t) {
        dayByDayRows.push([
          e.code, e.name, 'D' + t.day, t.mamMachine || '—', t.erpMachine || '—', t.mH, t.eH, round2(t.eH - t.mH),
          t.mM, t.eM, round2(t.eM - t.mM),
          t.mamMaalDetail || t.mamHazriDetail || '—',
          t.erpMaalDetail || t.erpHazriDetail || '—'
        ]);
      });
    });
    XLSXLib.utils.book_append_sheet(wb, XLSXLib.utils.aoa_to_sheet(dayByDayRows), 'Day_By_Day_All');

    var diagRows = [['Category', 'Side', 'Sheet', 'Row', 'Code', 'Employee', 'Date/Field', 'Raw Value / Details']];
    var dg = result.diagnostics;
    dg.mamMissingCodeRows.concat(dg.erpMissingCodeRows).forEach(function (r) {
      diagRows.push(['Code Missing (pata nahi)', r.side, r.sheetName, r.rowNo, r.rawCode || 'BLANK', r.name || '—', 'Code', 'Code blank/TEMP hai — guess match nahi kiya']);
    });
    dg.mamUnknownKindRows.concat(dg.erpUnknownKindRows).forEach(function (r) {
      diagRows.push(['Hazri/Maal Type pata nahi', r.side, r.sheetName, r.rowNo, r.code, r.name, 'Rate=' + (r.rateText || 'blank'), r.kindReason]);
    });
    dg.mamParseErrorCells.concat(dg.erpParseErrorCells).forEach(function (p) {
      diagRows.push(['Cell Read Error (pata nahi)', p.side, p.sheetName, p.rowNo, p.code, p.name, 'D' + p.day, p.rawText]);
    });
    dg.mamInternalMismatches.concat(dg.erpInternalMismatches).forEach(function (m) {
      diagRows.push(['Sheet Own Column Mismatch', m.side, m.sheetName, m.rowNo, m.code, m.name, m.field, 'Sheet=' + m.sheetVal + ' vs Daily Sum=' + m.dailySum + ' (Diff ' + m.diff + ')']);
    });
    XLSXLib.utils.book_append_sheet(wb, XLSXLib.utils.aoa_to_sheet(diagRows), 'Pata_Nahi_Alerts');

    wb.SheetNames.forEach(function (sn) {
      var ws = wb.Sheets[sn];
      var aoa = XLSXLib.utils.sheet_to_json(ws, { header: 1 });
      if (aoa && aoa.length) {
        var cols = [];
        var maxCols = aoa.reduce(function (m, r) { return Math.max(m, r.length); }, 0);
        for (var c = 0; c < maxCols; c++) {
          var w = 10;
          for (var r = 0; r < Math.min(aoa.length, 250); r++) {
            var val = aoa[r][c] == null ? '' : String(aoa[r][c]);
            w = Math.max(w, Math.min(44, val.length + 3));
          }
          cols.push({ wch: w });
        }
        ws['!cols'] = cols;
        ws['!autofilter'] = { ref: XLSXLib.utils.encode_range({ r: 0, c: 0 }, { r: aoa.length - 1, c: Math.max(0, maxCols - 1) }) };
      }
    });

    return wb;
  }

  // ---------------- Smart Sheet / Card Pairing Helpers ----------------

  function findBestMatchingSheet(targetSheet, candidateNames) {
    if (!targetSheet || !candidateNames || !candidateNames.length) return null;
    if (candidateNames.indexOf(targetSheet) >= 0) return targetSheet;
    var tag = canonicalCardTag(targetSheet);
    if (!tag) return null;
    var matches = candidateNames.filter(function (n) { return canonicalCardTag(n) === tag; });
    return matches.length === 1 ? matches[0] : null;
  }

  function findBestMatchingUnits(selectedUnits, candidateUnits) {
    if (!selectedUnits || !selectedUnits.length || !candidateUnits || !candidateUnits.length) return [];
    var dataCandidates = candidateUnits.filter(function (u) { return u.hasHeader && u.rowCount > 0; });
    var matchedIds = {};
    selectedUnits.forEach(function (su) {
      if (su.cardTag) {
        dataCandidates.forEach(function (cu) {
          if (cu.cardTag === su.cardTag) matchedIds[cu.id] = true;
        });
      } else {
        dataCandidates.forEach(function (cu) {
          if (normHeader(cu.sheetName) === normHeader(su.sheetName)) matchedIds[cu.id] = true;
        });
      }
    });
    return Object.keys(matchedIds);
  }

  // ---------------- Browser UI Layer ----------------

  var uiState = {
    mamFiles: [],
    erpFiles: [],
    mamWorkbooks: [],
    erpWorkbooks: [],
    mamUnits: [],
    erpUnits: [],
    mamSelectedIds: ['__ALL__'],
    erpSelectedIds: ['__ALL__'],
    mamMultiMode: false,
    erpMultiMode: false,
    autoPairCard: true,
    mamSelectedSheet: '__ALL__',
    erpSelectedSheet: '__ALL__',
    result: null,
    tab: 'summary',
    filter: 'mismatch',
    search: '',
    expandedCode: ''
  };

  function q(id) { return typeof document !== 'undefined' ? document.getElementById(id) : null; }

  function esc(v) {
    return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) {
      return c === '&' ? '&amp;' : c === '<' ? '&lt;' : c === '>' ? '&gt;' : c === '"' ? '&quot;' : '&#39;';
    });
  }

  function addCss() {
    if (typeof document === 'undefined' || q('mepStyle')) return;
    var s = document.createElement('style');
    s.id = 'mepStyle';
    s.textContent =
      '#page-mamerpcompare{font-family:Inter,system-ui,-apple-system,sans-serif}' +
      '#page-mamerpcompare.active{display:flex!important;flex-direction:column!important;flex:1 1 auto!important;min-height:0!important;height:100%!important;overflow-y:auto!important;overflow-x:hidden!important}' +
      '.mep-wrap{width:100%;max-width:1460px;margin:0 auto;padding:12px 14px 64px;box-sizing:border-box}' +
      '.mep-head{background:#fff;border:1px solid #e2e8f0;border-radius:12px;padding:14px 18px;margin-bottom:12px;display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;box-shadow:0 1px 3px rgba(15,23,42,.04)}' +
      '.mep-title{font-size:17px;font-weight:900;color:#0f172a}' +
      '.mep-sub{font-size:11px;color:#64748b;margin-top:3px;line-height:1.45}' +
      '.mep-upload-grid{display:grid;grid-template-columns:1fr 1fr;gap:12px;margin-bottom:12px}' +
      '.mep-upbox{background:#fff;border:1px solid #e2e8f0;border-radius:11px;padding:13px 15px;display:flex;flex-direction:column;gap:9px}' +
      '.mep-uphead{display:flex;justify-content:space-between;align-items:center;gap:8px}' +
      '.mep-uphead b{font-size:13px;color:#0f172a}' +
      '.mep-upmeta{font-size:10px;color:#64748b;margin-top:2px}' +
      '.mep-sheetrow{display:flex;align-items:center;gap:8px;flex-wrap:wrap}' +
      '.mep-sheetrow label{font-size:10px;font-weight:800;color:#475569;text-transform:uppercase}' +
      '.mep-sheetrow select{flex:1;min-width:200px;height:34px;border:1px solid #cbd5e1;border-radius:8px;padding:0 10px;font-size:11px;font-weight:700;background:#fff;color:#0f172a}' +
      '.mep-chipbar{display:flex;flex-wrap:wrap;gap:5px;align-items:center;padding-top:4px;border-top:1px dashed #e2e8f0}' +
      '.mep-chip{border:1px solid #cbd5e1;background:#f8fafc;color:#334155;border-radius:6px;padding:4px 9px;font-size:10px;font-weight:800;cursor:pointer}' +
      '.mep-chip.active{background:#1d4ed8;color:#fff;border-color:#1d4ed8}' +
      '.mep-chip.mode{background:#fff;color:#0f172a;border-style:dashed;margin-left:auto}' +
      '.mep-chip.mode.on{background:#fef3c7;color:#92400e;border-color:#f59e0b;border-style:solid}' +
      '.mep-btn{height:34px;border-radius:8px;padding:0 14px;font-size:11px;font-weight:800;border:0;cursor:pointer;display:inline-flex;align-items:center;gap:6px}' +
      '.mep-btn.blue{background:#1d4ed8;color:#fff}.mep-btn.blue:hover{background:#1e40af}' +
      '.mep-btn.indigo{background:#4338ca;color:#fff}.mep-btn.indigo:hover{background:#3730a3}' +
      '.mep-btn.green{background:#0f766e;color:#fff}.mep-btn.green:disabled{opacity:.4;cursor:not-allowed}' +
      '.mep-btn.dark{background:#0f172a;color:#fff}.mep-btn.dark:disabled{opacity:.35;cursor:not-allowed}' +
      '.mep-proof{background:#f0fdf4;border:1px solid #86efac;color:#166534;border-radius:10px;padding:9px 14px;margin-bottom:10px;font-size:11px;font-weight:800;display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap}' +
      '.mep-proof.warn{background:#fffbeb;border-color:#fcd34d;color:#92400e}' +
      '.mep-warnbox{background:#fffbeb;border:1px solid #fcd34d;color:#92400e;border-radius:10px;padding:10px 14px;margin-bottom:10px;font-size:12px;font-weight:800}' +
      '.mep-kpis{display:grid;grid-template-columns:repeat(5,1fr);gap:10px;margin-bottom:12px}' +
      '.mep-kpi{background:#fff;border:1px solid #e2e8f0;border-radius:10px;padding:11px 13px}' +
      '.mep-kpi small{display:block;font-size:10px;font-weight:800;color:#64748b;text-transform:uppercase}' +
      '.mep-kpi b{display:block;font-size:19px;font-weight:900;color:#0f172a;margin-top:3px}' +
      '.mep-kpi span{display:block;font-size:10px;color:#64748b;margin-top:2px}' +
      '.mep-bar{position:sticky;top:0;z-index:15;background:#f8fafc;border:1px solid #e2e8f0;border-radius:10px 10px 0 0;padding:10px 14px;display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;box-shadow:0 2px 6px rgba(15,23,42,.05)}' +
      '.mep-tabs{display:flex;gap:6px;flex-wrap:wrap}' +
      '.mep-tbtn{border:1px solid #cbd5e1;background:#fff;color:#334155;border-radius:7px;padding:6px 12px;font-size:11px;font-weight:800;cursor:pointer}' +
      '.mep-tbtn.active{background:#0f172a;color:#fff;border-color:#0f172a}' +
      '.mep-filters{display:flex;gap:6px;align-items:center;flex-wrap:wrap}' +
      '.mep-filters select,.mep-filters input{height:31px;border:1px solid #cbd5e1;border-radius:7px;padding:0 10px;font-size:11px;background:#fff;color:#0f172a}' +
      '.mep-body{background:#fff;border:1px solid #e2e8f0;border-top:0;border-radius:0 0 10px 10px;padding:12px;min-height:240px;overflow-x:auto}' +
      '.mep-tbl{width:100%;border-collapse:collapse}' +
      '.mep-tbl th{background:#f8fafc!important;color:#475569!important;font-size:10px!important;text-transform:uppercase;text-align:left;padding:8px 10px!important;border-bottom:1px solid #e2e8f0!important;white-space:nowrap}' +
      '.mep-tbl td{padding:8px 10px!important;font-size:11px!important;color:#0f172a;border-bottom:1px solid #f1f5f9!important;vertical-align:top}' +
      '.mep-tbl tr.bad td{background:#fff5f5!important}.mep-tbl tr.warn td{background:#fffbeb!important}' +
      '.mep-pill{display:inline-flex;padding:3px 8px;border-radius:6px;font-size:9px;font-weight:900;white-space:nowrap}' +
      '.mep-pill.ok{background:#dcfce7;color:#15803d}.mep-pill.bad{background:#fee2e2;color:#dc2626}.mep-pill.warn{background:#fef3c7;color:#b45309}.mep-pill.info{background:#e0f2fe;color:#0369a1}' +
      '.mep-lot{display:inline-block;background:#eff6ff;border:1px solid #bfdbfe;color:#1e40af;border-radius:6px;padding:2px 7px;font-weight:800;font-size:10px}' +
      '.mep-lot.unk{background:#fef3c7;border-color:#fde68a;color:#92400e}' +
      '.mep-detbtn{margin-top:4px;border:1px solid #cbd5e1;background:#fff;color:#1d4ed8;border-radius:5px;padding:2px 7px;font-size:10px;font-weight:800;cursor:pointer}' +
      '.mep-drill{background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;padding:10px;margin-top:6px}' +
      '.mep-empty{min-height:210px;display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center;color:#64748b;gap:6px}' +
      '@media(max-width:960px){.mep-upload-grid,.mep-kpis{grid-template-columns:1fr}}';
    document.head.appendChild(s);
  }

  function ensureNav() {
    if (typeof document === 'undefined') return;
    var sub = q('cat-sal');
    if (!sub) return;
    if (!q('vn-mamerpcompare')) {
      var item = document.createElement('div');
      item.className = 'vitem';
      item.id = 'vn-mamerpcompare';
      item.setAttribute('onclick', "goPage('mamerpcompare')");
      item.innerHTML = '<span class="vi">⚖️</span>MAM vs ERP Match <span class="vbadge vbadge-green">NEW</span>';
      var cta = q('vn-cardtotalaudit') || q('vn-machineaudit');
      if (cta && cta.parentNode === sub) sub.insertBefore(item, cta.nextSibling);
      else sub.appendChild(item);
    }
  }

  function makePage() {
    if (typeof document === 'undefined') return;
    var pg = q('page-mamerpcompare');
    if (!pg) {
      var container = document.querySelector('.main') || document.body;
      pg = document.createElement('div');
      pg.className = 'page';
      pg.id = 'page-mamerpcompare';
      container.appendChild(pg);
    }
    if (pg.getAttribute('data-mep-built') === '1') return;
    pg.setAttribute('data-mep-built', '1');

    pg.innerHTML =
      '<div class="mep-wrap">' +
        '<div class="mep-head">' +
          '<div>' +
            '<div class="mep-title">⚖️ MAM vs ERP Sheet Matcher (Master C-1 to C-13 + 100% Proof Audit)</div>' +
            '<div class="mep-sub">Single card ya poori Master Excel (C-1 se C-13 sabhi sheets ya multiple files ek saath) upload karo — dropdown ya card chips se koi bhi Card compare karo. Har farak ke saath raw Row/Lot proof dikhega!</div>' +
          '</div>' +
          '<div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">' +
            '<input type="file" id="mepComboInput" accept=".xlsx,.xls,.csv" hidden>' +
            '<button class="mep-btn" style="background:#0369a1;color:#fff" id="mepComboBtn" title="Ek hi Excel me MAM aur ERP dono ki sheets ho to yahan se upload karo">📦 1 Combined Master (MAM+ERP)</button>' +
            '<label style="display:inline-flex;align-items:center;gap:5px;font-size:11px;font-weight:800;color:#334155;cursor:pointer"><input type="checkbox" id="mepAutoPairChk" checked> Auto-Pair Card (MAM ↔ ERP)</label>' +
            '<button class="mep-btn dark" id="mepCompareBtn" disabled>⚖️ Compare Sheets</button>' +
            '<button class="mep-btn green" id="mepExportBtn" disabled>⬇ Download Excel</button>' +
          '</div>' +
        '</div>' +

        '<div class="mep-upload-grid">' +
          '<div class="mep-upbox">' +
            '<div class="mep-uphead"><div><b>1️⃣ MAM Sheet / Master C-1..C-13 (Excel / CSV)</b><div class="mep-upmeta" id="mepMamMeta">Single file ya multi-sheet Master (C-1..C-13) upload karo</div></div>' +
              '<input type="file" id="mepMamInput" accept=".xlsx,.xls,.csv" multiple hidden>' +
              '<button class="mep-btn blue" id="mepMamBtn" data-upload="1">⬆ Upload MAM</button>' +
            '</div>' +
            '<div class="mep-sheetrow"><label>MAM Card / Sheet:</label><select id="mepMamSheetSel" disabled><option value="__ALL__">Pehle MAM file upload karo</option></select></div>' +
            '<div id="mepMamChips" class="mep-chipbar" style="display:none"></div>' +
          '</div>' +
          '<div class="mep-upbox">' +
            '<div class="mep-uphead"><div><b>2️⃣ ERP Sheet / Master C-1..C-13 (Excel / CSV)</b><div class="mep-upmeta" id="mepErpMeta">Single file ya multi-sheet Master (C-1..C-13) upload karo</div></div>' +
              '<input type="file" id="mepErpInput" accept=".xlsx,.xls,.csv" multiple hidden>' +
              '<button class="mep-btn indigo" id="mepErpBtn" data-upload="1">⬆ Upload ERP</button>' +
            '</div>' +
            '<div class="mep-sheetrow"><label>ERP Card / Sheet:</label><select id="mepErpSheetSel" disabled><option value="__ALL__">Pehle ERP file upload karo</option></select></div>' +
            '<div id="mepErpChips" class="mep-chipbar" style="display:none"></div>' +
          '</div>' +
        '</div>' +

        '<div id="mepProofBar"></div>' +
        '<div id="mepWarnings"></div>' +

        '<div class="mep-kpis">' +
          '<div class="mep-kpi"><small>Total Employees</small><b id="mepKpiEmp">0</b><span id="mepKpiEmpSub">Code matched summary</span></div>' +
          '<div class="mep-kpi"><small>Hazri Farak (Employees)</small><b id="mepKpiHazri">0</b><span id="mepKpiHazriSub">MAM vs ERP total</span></div>' +
          '<div class="mep-kpi"><small>Maal (kg) Farak (Employees)</small><b id="mepKpiMaal">0</b><span id="mepKpiMaalSub">Without adding Lot No</span></div>' +
          '<div class="mep-kpi"><small>Date-Wise Farak Entries</small><b id="mepKpiDates">0</b><span id="mepKpiDatesSub">Missing date &amp; lot details</span></div>' +
          '<div class="mep-kpi"><small>Pata Nahi / Alerts</small><b id="mepKpiAlerts">0</b><span id="mepKpiAlertsSub">Blank code / ambiguous lot</span></div>' +
        '</div>' +

        '<div class="mep-bar">' +
          '<div class="mep-tabs">' +
            '<button class="mep-tbtn active" data-tab="summary">📋 Employee Summary</button>' +
            '<button class="mep-tbtn" data-tab="ok" id="mepOkTabBtn">✅ OK (MAM = ERP)</button>' +
            '<button class="mep-tbtn" data-tab="datediff">📅 Date-Wise Farak &amp; Lot No</button>' +
            '<button class="mep-tbtn" data-tab="diagnostics">⚠️ Pata Nahi / Sheet Alerts</button>' +
          '</div>' +
          '<div class="mep-filters">' +
            '<select id="mepFilterSel">' +
              '<option value="all">Sabhi Dikhao</option>' +
              '<option value="mismatch" selected>Sirf Farak Wale</option>' +
              '<option value="hazri">Sirf Hazri Farak</option>' +
              '<option value="maal">Sirf Maal (kg) Farak</option>' +
              '<option value="onlyone">Sirf Ek Sheet Me (Missing Code)</option>' +
              '<option value="surefarak">✅ Sirf 100% SURE Farak</option>' +
              '<option value="patanahi">⚠️ Sirf PATA NAHI Farak</option>' +
              '<option value="matched">✅ Sirf OK (MAM = ERP)</option>' +
            '</select>' +
            '<input id="mepSearch" type="text" placeholder="Search Code / Name / Machine / Lot...">' +
            '<button class="mep-btn green" id="mepBarExportBtn" style="height:31px;padding:0 11px" disabled>⬇ Download Report</button>' +
          '</div>' +
        '</div>' +
        '<div class="mep-body" id="mepResults"></div>' +
      '</div>';

    if (q('mepMamBtn')) q('mepMamBtn').onclick = function () { var inp = q('mepMamInput'); if (inp) { inp.value = ''; inp.click(); } };
    if (q('mepErpBtn')) q('mepErpBtn').onclick = function () { var inp = q('mepErpInput'); if (inp) { inp.value = ''; inp.click(); } };
    if (q('mepComboBtn')) q('mepComboBtn').onclick = function () { var inp = q('mepComboInput'); if (inp) { inp.value = ''; inp.click(); } };
    if (q('mepComboInput')) q('mepComboInput').onchange = function (e) { if (e.target.files && e.target.files[0]) loadCombinedFile(e.target.files[0]); };
    if (q('mepMamInput')) q('mepMamInput').onchange = function (e) { if (e.target.files && e.target.files.length) loadSideFiles('mam', e.target.files); };
    if (q('mepErpInput')) q('mepErpInput').onchange = function (e) { if (e.target.files && e.target.files.length) loadSideFiles('erp', e.target.files); };

    if (q('mepAutoPairChk')) q('mepAutoPairChk').onchange = function () { uiState.autoPairCard = Boolean(this.checked); };

    if (q('mepMamSheetSel')) q('mepMamSheetSel').onchange = function () {
      var val = this.value || '__ALL__';
      uiState.mamSelectedIds = [val];
      uiState.mamSelectedSheet = val;
      if (uiState.autoPairCard && uiState.erpUnits.length) {
        if (val === '__ALL__') {
          uiState.erpSelectedIds = ['__ALL__'];
          uiState.erpSelectedSheet = '__ALL__';
        } else {
          var selU = uiState.mamUnits.filter(function (u) { return u.id === val; });
          var matched = findBestMatchingUnits(selU, uiState.erpUnits);
          if (matched.length) {
            uiState.erpSelectedIds = matched;
            uiState.erpSelectedSheet = matched[0];
          }
        }
        syncSideSelectorUI('erp');
      }
      syncSideSelectorUI('mam');
      runCompareIfReady();
    };

    if (q('mepErpSheetSel')) q('mepErpSheetSel').onchange = function () {
      var val = this.value || '__ALL__';
      uiState.erpSelectedIds = [val];
      uiState.erpSelectedSheet = val;
      if (uiState.autoPairCard && uiState.mamUnits.length) {
        if (val === '__ALL__') {
          uiState.mamSelectedIds = ['__ALL__'];
          uiState.mamSelectedSheet = '__ALL__';
        } else {
          var selE = uiState.erpUnits.filter(function (u) { return u.id === val; });
          var matchedM = findBestMatchingUnits(selE, uiState.mamUnits);
          if (matchedM.length) {
            uiState.mamSelectedIds = matchedM;
            uiState.mamSelectedSheet = matchedM[0];
          }
        }
        syncSideSelectorUI('mam');
      }
      syncSideSelectorUI('erp');
      runCompareIfReady();
    };

    if (q('mepCompareBtn')) q('mepCompareBtn').onclick = runCompareIfReady;
    if (q('mepExportBtn')) q('mepExportBtn').onclick = exportExcel;
    if (q('mepBarExportBtn')) q('mepBarExportBtn').onclick = exportExcel;
    if (q('mepFilterSel')) q('mepFilterSel').onchange = function () { uiState.filter = this.value || 'all'; render(); };
    if (q('mepSearch')) q('mepSearch').oninput = function () { uiState.search = cleanText(this.value).toLowerCase(); render(); };
    Array.prototype.forEach.call(pg.querySelectorAll('.mep-tbtn'), function (b) {
      b.onclick = function () {
        uiState.tab = this.getAttribute('data-tab') || 'summary';
        Array.prototype.forEach.call(pg.querySelectorAll('.mep-tbtn'), function (x) { x.classList.toggle('active', x === b); });
        render();
      };
    });

    render();
  }

  async function loadCombinedFile(file) {
    if (!file || typeof XLSX === 'undefined') return;
    try {
      var buf = await file.arrayBuffer();
      var wb = XLSX.read(new Uint8Array(buf), { type: 'array', cellDates: false });
      var split = splitCombinedWorkbook(wb, file.name, XLSX);
      uiState.mamFiles = [file];
      uiState.erpFiles = [file];
      uiState.mamWorkbooks = [{ fileName: file.name, wb: wb }];
      uiState.erpWorkbooks = [{ fileName: file.name, wb: wb }];
      uiState.mamUnits = split.mamUnits;
      uiState.erpUnits = split.erpUnits;
      uiState.mamSelectedIds = ['__ALL__'];
      uiState.erpSelectedIds = ['__ALL__'];
      uiState.mamSelectedSheet = '__ALL__';
      uiState.erpSelectedSheet = '__ALL__';
      if (q('mepMamMeta')) q('mepMamMeta').textContent = file.name + ' (Combined) · ' + split.mamUnits.length + ' MAM card(s)';
      if (q('mepErpMeta')) q('mepErpMeta').textContent = file.name + ' (Combined) · ' + split.erpUnits.length + ' ERP card(s)';
      syncSideSelectorUI('mam');
      syncSideSelectorUI('erp');
      if (q('mepCompareBtn')) q('mepCompareBtn').disabled = !(uiState.mamUnits.length && uiState.erpUnits.length);
      runCompareIfReady();
    } catch (err) {
      console.error(err);
      alert('Combined file read nahi ho payi: ' + (err && err.message ? err.message : String(err)));
    }
  }

  async function loadSideFiles(side, fileList) {
    if (!fileList || !fileList.length || typeof XLSX === 'undefined') return;
    try {
      var files = Array.prototype.slice.call(fileList);
      var wbItems = [];
      for (var i = 0; i < files.length; i++) {
        var f = files[i];
        var buf = await f.arrayBuffer();
        var wb = XLSX.read(new Uint8Array(buf), { type: 'array', cellDates: false });
        wbItems.push({ fileName: f.name, wb: wb });
      }
      var units = buildUnitsFromWorkbooks(wbItems, side.toUpperCase(), XLSX);
      var validUnits = units.filter(function (u) { return u.hasHeader && u.rowCount > 0; });
      var metaText = (files.length === 1 ? files[0].name : files.length + ' files') +
        ' · ' + validUnits.length + ' valid card/sheet(s)' +
        ' · ' + validUnits.reduce(function (s, u) { return s + u.rowCount; }, 0) + ' rows';

      if (side === 'mam') {
        uiState.mamFiles = files;
        uiState.mamWorkbooks = wbItems;
        uiState.mamUnits = units;
        uiState.mamSelectedIds = ['__ALL__'];
        uiState.mamSelectedSheet = '__ALL__';
        if (q('mepMamMeta')) q('mepMamMeta').textContent = metaText;
      } else {
        uiState.erpFiles = files;
        uiState.erpWorkbooks = wbItems;
        uiState.erpUnits = units;
        uiState.erpSelectedIds = ['__ALL__'];
        uiState.erpSelectedSheet = '__ALL__';
        if (q('mepErpMeta')) q('mepErpMeta').textContent = metaText;
      }

      syncSideSelectorUI('mam');
      syncSideSelectorUI('erp');
      if (q('mepCompareBtn')) q('mepCompareBtn').disabled = !(uiState.mamUnits.length && uiState.erpUnits.length);
      runCompareIfReady();
    } catch (err) {
      console.error(err);
      alert(side.toUpperCase() + ' file read nahi ho payi: ' + (err && err.message ? err.message : String(err)));
    }
  }

  function syncSideSelectorUI(side) {
    var units = side === 'mam' ? uiState.mamUnits : uiState.erpUnits;
    var selIds = side === 'mam' ? uiState.mamSelectedIds : uiState.erpSelectedIds;
    var multiMode = side === 'mam' ? uiState.mamMultiMode : uiState.erpMultiMode;
    var sel = q(side === 'mam' ? 'mepMamSheetSel' : 'mepErpSheetSel');
    var chipBox = q(side === 'mam' ? 'mepMamChips' : 'mepErpChips');

    if (sel) {
      if (!units.length) {
        sel.innerHTML = '<option value="__ALL__">Pehle ' + side.toUpperCase() + ' file upload karo</option>';
        sel.disabled = true;
      } else {
        var validUnits = units.filter(function (u) { return u.hasHeader && u.rowCount > 0; });
        var totalRows = validUnits.reduce(function (s, u) { return s + u.rowCount; }, 0);
        var html = '<option value="__ALL__">All Cards / Sheets Combined (' + validUnits.length + ' cards · ' + totalRows + ' rows)</option>';
        if (selIds.length > 1 && selIds.indexOf('__ALL__') < 0) {
          html += '<option value="__MULTI__">' + selIds.length + ' Cards Selected (' + selIds.map(function (id) {
            var uo = units.find(function (u) { return u.id === id; });
            return uo ? uo.shortLabel : id;
          }).join(' + ') + ')</option>';
        }
        units.forEach(function (u) {
          var suffix = u.hasHeader ? (' (' + u.rowCount + ' rows)') : ' (empty / summary tab)';
          html += '<option value="' + esc(u.id) + '">' + esc(u.unitLabel + suffix) + '</option>';
        });
        sel.innerHTML = html;
        if (selIds.indexOf('__ALL__') >= 0) sel.value = '__ALL__';
        else if (selIds.length === 1) sel.value = selIds[0];
        else sel.value = '__MULTI__';
        sel.disabled = false;
      }
    }

    if (chipBox) {
      var dataUnits = units.filter(function (u) { return u.hasHeader && u.rowCount > 0; });
      if (dataUnits.length < 2) {
        chipBox.style.display = 'none';
        chipBox.innerHTML = '';
        return;
      }
      chipBox.style.display = 'flex';
      var isAll = selIds.indexOf('__ALL__') >= 0;
      var cHtml = '<button type="button" class="mep-chip ' + (isAll ? 'active' : '') + '" data-uid="__ALL__">All (' + dataUnits.length + ')</button>';
      var lblCount = {};
      dataUnits.forEach(function (u) { lblCount[u.shortLabel] = (lblCount[u.shortLabel] || 0) + 1; });
      dataUnits.forEach(function (u) {
        var active = !isAll && selIds.indexOf(u.id) >= 0;
        var chipText = lblCount[u.shortLabel] > 1 && u.sheetName ? (u.shortLabel + ' · ' + cleanText(u.sheetName).slice(0, 14)) : u.shortLabel;
        cHtml += '<button type="button" class="mep-chip ' + (active ? 'active' : '') + '" data-uid="' + esc(u.id) + '" title="' + esc(u.unitLabel + ' - ' + u.rowCount + ' rows') + '">' + esc(chipText) + '</button>';
      });
      cHtml += '<button type="button" class="mep-chip mode ' + (multiMode ? 'on' : '') + '" data-uid="__MULTIMODE__">' + (multiMode ? '✓ Multi-Pick ON' : '+ Multi-Pick') + '</button>';
      chipBox.innerHTML = cHtml;

      Array.prototype.forEach.call(chipBox.querySelectorAll('.mep-chip'), function (btn) {
        btn.onclick = function () {
          var uid = this.getAttribute('data-uid');
          if (uid === '__MULTIMODE__') {
            if (side === 'mam') uiState.mamMultiMode = !uiState.mamMultiMode;
            else uiState.erpMultiMode = !uiState.erpMultiMode;
            syncSideSelectorUI(side);
            return;
          }
          var curIds = (side === 'mam' ? uiState.mamSelectedIds : uiState.erpSelectedIds).slice();
          var nextIds;
          if (uid === '__ALL__') {
            nextIds = ['__ALL__'];
          } else if (side === 'mam' ? uiState.mamMultiMode : uiState.erpMultiMode) {
            curIds = curIds.filter(function (x) { return x !== '__ALL__'; });
            var pos = curIds.indexOf(uid);
            if (pos >= 0) curIds.splice(pos, 1);
            else curIds.push(uid);
            nextIds = curIds.length ? curIds : ['__ALL__'];
          } else {
            nextIds = [uid];
          }

          if (side === 'mam') {
            uiState.mamSelectedIds = nextIds;
            if (uiState.autoPairCard && uiState.erpUnits.length) {
              if (nextIds.indexOf('__ALL__') >= 0) {
                uiState.erpSelectedIds = ['__ALL__'];
              } else {
                var mUnits = uiState.mamUnits.filter(function (u) { return nextIds.indexOf(u.id) >= 0; });
                var pairedE = findBestMatchingUnits(mUnits, uiState.erpUnits);
                if (pairedE.length) uiState.erpSelectedIds = pairedE;
              }
              syncSideSelectorUI('erp');
            }
          } else {
            uiState.erpSelectedIds = nextIds;
            if (uiState.autoPairCard && uiState.mamUnits.length) {
              if (nextIds.indexOf('__ALL__') >= 0) {
                uiState.mamSelectedIds = ['__ALL__'];
              } else {
                var eUnits = uiState.erpUnits.filter(function (u) { return nextIds.indexOf(u.id) >= 0; });
                var pairedM = findBestMatchingUnits(eUnits, uiState.mamUnits);
                if (pairedM.length) uiState.mamSelectedIds = pairedM;
              }
              syncSideSelectorUI('mam');
            }
          }
          syncSideSelectorUI(side);
          runCompareIfReady();
        };
      });
    }
  }

  function runCompareIfReady() {
    if (!uiState.mamUnits.length || !uiState.erpUnits.length) { render(); return; }
    try {
      uiState.expandedCode = '';
      uiState.result = reconcileUnitLists(uiState.mamUnits, uiState.erpUnits, {
        mamUnitIds: uiState.mamSelectedIds,
        erpUnitIds: uiState.erpSelectedIds,
        mamAllUnits: uiState.mamUnits,
        erpAllUnits: uiState.erpUnits
      });
      if (q('mepExportBtn')) q('mepExportBtn').disabled = false;
      if (q('mepBarExportBtn')) q('mepBarExportBtn').disabled = false;
      render();
    } catch (err) {
      console.error(err);
      uiState.result = null;
      if (q('mepProofBar')) q('mepProofBar').innerHTML = '';
      if (q('mepWarnings')) q('mepWarnings').innerHTML = '';
      if (q('mepExportBtn')) q('mepExportBtn').disabled = true;
      if (q('mepBarExportBtn')) q('mepBarExportBtn').disabled = true;
      if (q('mepKpiEmp')) q('mepKpiEmp').textContent = '0';
      if (q('mepKpiHazri')) q('mepKpiHazri').textContent = '0';
      if (q('mepKpiMaal')) q('mepKpiMaal').textContent = '0';
      if (q('mepKpiDates')) q('mepKpiDates').textContent = '0';
      if (q('mepKpiAlerts')) q('mepKpiAlerts').textContent = '0';
      var box = q('mepResults');
      if (box) box.innerHTML = '<div class="mep-empty"><div>⚠️</div><b>Compare error</b><span>' + esc(err && err.message ? err.message : String(err)) + '</span></div>';
    }
  }

  function exportExcel() {
    if (!uiState.result || typeof XLSX === 'undefined') return;
    var wb = buildExportWorkbook(uiState.result, XLSX);
    if (!wb) return;
    var fname = 'MAM_vs_ERP_Match_Report.xlsx';
    try {
      if (typeof Blob !== 'undefined' && typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function' && typeof document !== 'undefined') {
        var bytes = XLSX.write(wb, { bookType: 'xlsx', type: 'array' });
        var blob = new Blob([bytes], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
        var url = URL.createObjectURL(blob);
        var a = document.createElement('a');
        a.href = url;
        a.download = fname;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        setTimeout(function () { URL.revokeObjectURL(url); }, 1500);
        return;
      }
    } catch (_e) {}
    XLSX.writeFile(wb, fname);
  }

  function statusBadge(st) {
    if (st === 'MATCHED') return '<span class="mep-pill ok">✅ OK (MAM = ERP)</span>';
    if (st === 'FIXED_SALARY') return '<span class="mep-pill info">FIXED SALARY</span>';
    if (st === 'HAZRI_MISMATCH') return '<span class="mep-pill warn">HAZRI FARAK</span>';
    if (st === 'MAAL_MISMATCH') return '<span class="mep-pill bad">MAAL FARAK</span>';
    if (st === 'BOTH_MISMATCH') return '<span class="mep-pill bad">HAZRI + MAAL FARAK</span>';
    if (st === 'ONLY_MAM') return '<span class="mep-pill info">SIRF MAM ME</span>';
    if (st === 'ONLY_ERP') return '<span class="mep-pill info">SIRF ERP ME</span>';
    return '<span class="mep-pill">' + esc(st) + '</span>';
  }

  function render() {
    var box = q('mepResults');
    if (!box) return;
    var warnBox = q('mepWarnings');
    var proofBox = q('mepProofBar');
    var res = uiState.result;

    if (!res) {
      if (proofBox) proofBox.innerHTML = '';
      if (warnBox) warnBox.innerHTML = '';
      if (q('mepOkTabBtn')) q('mepOkTabBtn').textContent = '✅ OK (MAM = ERP)';
      if (q('mepExportBtn')) q('mepExportBtn').disabled = true;
      if (q('mepBarExportBtn')) q('mepBarExportBtn').disabled = true;
      box.innerHTML = '<div class="mep-empty"><div style="font-size:36px">⚖️</div><b>MAM aur ERP dono sheets upload karo</b><span>Single sheet ya poori Master Excel (C-1 se C-13) upload karo — dropdown ya card buttons se kisi bhi Card ko compare karo.</span></div>';
      return;
    }

    var sm = res.summary || {};

    if (proofBox && res.proof) {
      var pr = res.proof;
      var okProof = pr.zeroLotLeakProof;
      var mamProofTxt = pr.mamCheckableRows > 0
        ? ('MAM ' + pr.mamVerifiedRows + '/' + pr.mamCheckableRows + ' rows exact D1..D31 sum')
        : ('MAM ' + fmtNum(sm.totalMamHazri) + ' hazri, ' + fmtNum(sm.totalMamMaal) + ' kg');
      var erpProofTxt = pr.erpCheckableRows > 0
        ? ('ERP ' + pr.erpVerifiedRows + '/' + pr.erpCheckableRows + ' rows exact (' + pr.erpLotCellsCount + ' Lot-tagged cells parsed with ZERO Lot-leak into Maal!)')
        : ('ERP ' + pr.erpLotCellsCount + ' Lot-tagged cells parsed cleanly');
      proofBox.innerHTML =
        '<div class="mep-proof ' + (okProof ? '' : 'warn') + '">' +
          '<span>' + (okProof ? '✅ 100% Math Cross-Proof Verified:' : '⚠️ Cross-Proof Check:') + ' ' + mamProofTxt + ' | ' + erpProofTxt + '</span>' +
          '<span>📊 ' + esc(res.mamSheetsSelected.join(', ')) + ' ↔ ' + esc(res.erpSheetsSelected.join(', ')) + '</span>' +
        '</div>';
    }

    if (warnBox) {
      warnBox.innerHTML = res.sheetWarnings.map(function (w) {
        return '<div class="mep-warnbox">' + esc(w) + '</div>';
      }).join('');
    }
    var okExactCount = typeof sm.okExactCount === 'number'
      ? sm.okExactCount
      : res.employees.filter(function (e) { return e.status === 'MATCHED' && !e.ambiguousDates.length; }).length;
    if (q('mepOkTabBtn')) q('mepOkTabBtn').textContent = '✅ OK (MAM = ERP) (' + okExactCount + ')';
    if (q('mepKpiEmp')) q('mepKpiEmp').textContent = String(sm.totalEmployees);
    if (q('mepKpiEmpSub')) q('mepKpiEmpSub').textContent = sm.commonEmployees + ' common codes · ' + okExactCount + ' OK (MAM = ERP)';
    if (q('mepKpiHazri')) q('mepKpiHazri').textContent = String(sm.hazriMismatchCount);
    if (q('mepKpiHazriSub')) q('mepKpiHazriSub').textContent = 'MAM ' + fmtNum(sm.totalMamHazri) + ' vs ERP ' + fmtNum(sm.totalErpHazri);
    if (q('mepKpiMaal')) q('mepKpiMaal').textContent = String(sm.maalMismatchCount);
    if (q('mepKpiMaalSub')) q('mepKpiMaalSub').textContent = 'MAM ' + fmtNum(sm.totalMamMaal) + ' kg vs ERP ' + fmtNum(sm.totalErpMaal) + ' kg';
    if (q('mepKpiDates')) q('mepKpiDates').textContent = String(sm.dateDiffCount);
    if (q('mepKpiAlerts')) q('mepKpiAlerts').textContent = String(sm.ambiguousRowCount);

    var srch = uiState.search;
    function renderDrillRows(e) {
      var tRows = e.timeline.map(function (t) {
        return '<tr><td><b>D' + t.day + '</b></td>' +
          '<td><div style="font-size:10px"><b>MAM:</b> ' + esc(t.mamMachine || '—') + '</div><div style="font-size:10px"><b>ERP:</b> ' + esc(t.erpMachine || '—') + '</div></td>' +
          '<td>' + fmtNum(t.mH) + (t.mamHazriDetail && t.mamHazriDetail !== 'blank' ? ' <small style="color:#64748b">(' + esc(t.mamHazriDetail) + ')</small>' : '') + '</td>' +
          '<td>' + fmtNum(t.eH) + (t.erpHazriDetail && t.erpHazriDetail !== 'blank' ? ' <small style="color:#64748b">(' + esc(t.erpHazriDetail) + ')</small>' : '') + '</td>' +
          '<td>' + fmtNum(t.mM) + ' kg' + (t.mamMaalDetail && t.mamMaalDetail !== 'blank' ? ' <small style="color:#64748b">[' + esc(t.mamMaalDetail) + ']</small>' : '') + '</td>' +
          '<td>' + fmtNum(t.eM) + ' kg' + (t.erpMaalDetail && t.erpMaalDetail !== 'blank' ? ' <small style="color:#64748b">[' + esc(t.erpMaalDetail) + ']</small>' : '') + '</td></tr>';
      }).join('');
      return '<tr><td colspan="6"><div class="mep-drill"><b>📅 ' + esc(e.code + ' ' + e.name) + ' — Active Dates Timeline (D1–D31)</b>' +
        '<table class="mep-tbl" style="margin-top:6px"><thead><tr><th>Date</th><th>Machine (MAM / ERP)</th><th>MAM Hazri</th><th>ERP Hazri</th><th>MAM Maal (kg)</th><th>ERP Maal (kg) + Lot No</th></tr></thead><tbody>' +
        (tRows || '<tr><td colspan="6">Koi daily entry nahi</td></tr>') + '</tbody></table></div></td></tr>';
    }

    if (uiState.tab === 'summary') {
      var list = res.employees.filter(function (e) {
        if (srch && [e.code, e.name, e.erpName, e.missedLotsList.join(' '), e.smartVerdict, e.mamSheets.join(' '), e.erpSheets.join(' '), (e.mamMachines || []).join(' '), (e.erpMachines || []).join(' ')].join(' ').toLowerCase().indexOf(srch) < 0) return false;
        if (uiState.filter === 'mismatch') return e.status !== 'MATCHED' && e.status !== 'FIXED_SALARY';
        if (uiState.filter === 'hazri') return e.hazriDiffDates.length > 0;
        if (uiState.filter === 'maal') return e.maalDiffDates.length > 0;
        if (uiState.filter === 'onlyone') return e.status === 'ONLY_MAM' || e.status === 'ONLY_ERP';
        if (uiState.filter === 'surefarak') return e.status !== 'MATCHED' && e.status !== 'FIXED_SALARY' && e.certainty === '100% SURE';
        if (uiState.filter === 'patanahi') return e.certainty === 'PATA NAHI';
        if (uiState.filter === 'matched') return e.status === 'MATCHED' && !e.ambiguousDates.length;
        return true;
      });
      if (!list.length) {
        box.innerHTML = '<div class="mep-empty"><div>✅</div><b>Is filter me koi mismatch nahi mila</b></div>';
        return;
      }
      var html = '<table class="mep-tbl"><thead><tr><th>Code</th><th>Employee / Sheets / Machine</th><th>MAM vs ERP Hazri</th><th>MAM vs ERP Maal (kg)</th><th>Human-Brain Verdict &amp; Proof Breakdown</th><th>Status</th></tr></thead><tbody>';
      list.forEach(function (e) {
        var rc = (e.status === 'BOTH_MISMATCH' || e.status === 'MAAL_MISMATCH') ? 'bad' : (e.status !== 'MATCHED' && e.status !== 'FIXED_SALARY' ? 'warn' : '');
        var hBlock = e.hazriDiffDates.map(function (d) {
          return '<div><b>D' + d.dateNum + ':</b> ' + esc(d.whatMissed) +
            ' <span class="mep-lot">🔧 MAM: ' + esc(d.mamMachine || '—') + ' | ERP: ' + esc(d.erpMachine || '—') + '</span>' +
            (d.machineChanged ? ' <span class="mep-pill warn">🔄 Alag Machine</span>' : '') +
            (d.shiftNote ? ' <span class="mep-lot">' + esc(d.shiftNote) + '</span>' : '') +
            (d.otherCardNote ? '<div style="font-size:10px;color:#b45309;font-weight:700">🔄 ' + esc(d.otherCardNote) + '</div>' : '') +
            '<div style="font-size:10px;color:#64748b">Proof: MAM [' + esc(d.mamProof) + '] vs ERP [' + esc(d.erpProof) + ']</div></div>';
        }).join('');
        var mBlock = e.maalDiffDates.map(function (d) {
          var isUnk = d.lotNo === 'pata nahi';
          return '<div><b>D' + d.dateNum + ':</b> ' + esc(d.whatMissed) + ' <span class="mep-lot ' + (isUnk ? 'unk' : '') + '">Lot: ' + esc(d.lotNo) + '</span>' +
            ' <span class="mep-lot">🔧 MAM: ' + esc(d.mamMachine || '—') + ' | ERP: ' + esc(d.erpMachine || '—') + '</span>' +
            (d.machineChanged ? ' <span class="mep-pill warn">🔄 Alag Machine</span>' : '') +
            (d.shiftNote ? ' <span class="mep-lot">' + esc(d.shiftNote) + '</span>' : '') +
            (d.otherCardNote ? '<div style="font-size:10px;color:#b45309;font-weight:700">🔄 ' + esc(d.otherCardNote) + '</div>' : '') +
            (d.lotNote ? '<div style="font-size:10px;color:#64748b">' + esc(d.lotNote) + '</div>' : '') + '</div>';
        }).join('');

        var mamMacSummary = (e.mamMachines && e.mamMachines.length) ? e.mamMachines.join(', ') : '—';
        var erpMacSummary = (e.erpMachines && e.erpMachines.length) ? e.erpMachines.join(', ') : '—';
        html += '<tr class="' + rc + '">' +
          '<td><b>' + esc(e.code) + '</b><div style="margin-top:4px"><span class="mep-pill ' + (e.certainty === '100% SURE' ? 'ok' : 'warn') + '">' + esc(e.certainty) + '</span></div></td>' +
          '<td><b>' + esc(e.name) + '</b>' + (e.nameMismatch ? '<div style="font-size:10px;color:#b45309">ERP: ' + esc(e.erpName) + '</div>' : '') +
            '<div style="font-size:10px;color:#64748b">MAM: ' + esc(e.mamSheets.join(', ') || '—') + ' | ERP: ' + esc(e.erpSheets.join(', ') || '—') + '</div>' +
            '<div style="font-size:10px;color:#1e40af;font-weight:700;margin-top:2px">🔧 Machine: MAM [' + esc(mamMacSummary) + '] | ERP [' + esc(erpMacSummary) + ']</div>' +
            '<div><button class="mep-detbtn" data-emp="' + esc(e.code) + '">' + (uiState.expandedCode === e.code ? '▲ Hide D1–D31' : '🔍 D1–D31 Detail') + '</button></div></td>' +
          '<td><b>' + fmtNum(e.mamHazri) + '</b> vs <b>' + fmtNum(e.erpHazri) + '</b><div style="font-size:10px;color:#64748b">Farak: ' + esc(fmtSignedNum(e.hazriDiff, 'hazri')) + '</div>' +
          ((e.crossCardErpHazri > 0 || e.crossCardMamHazri > 0) ? '<div style="font-size:10px;color:#1d4ed8;font-weight:700">🔄 +' + fmtNum(Math.max(e.crossCardErpHazri, e.crossCardMamHazri)) + ' other card</div>' : '') + '</td>' +
          '<td><b>' + fmtNum(e.mamMaal) + ' kg</b> vs <b>' + fmtNum(e.erpMaal) + ' kg</b><div style="font-size:10px;color:#64748b">Farak: ' + esc(fmtSignedNum(e.maalDiff, 'kg')) + '</div>' +
          ((e.crossCardErpMaal > 0.05 || e.crossCardMamMaal > 0.05) ? '<div style="font-size:10px;color:#1d4ed8;font-weight:700">🔄 +' + fmtNum(Math.max(e.crossCardErpMaal, e.crossCardMamMaal)) + ' kg other card</div>' : '') + '</td>' +
          '<td><div style="font-weight:800;margin-bottom:4px">' + esc(e.smartVerdict) + '</div>' + hBlock + mBlock + '</td>' +
          '<td>' + statusBadge(e.status) + '</td></tr>';

        if (uiState.expandedCode === e.code) {
          html += renderDrillRows(e);
        }
      });
      html += '</tbody></table>';
      box.innerHTML = html;
      Array.prototype.forEach.call(box.querySelectorAll('.mep-detbtn'), function (btn) {
        btn.onclick = function () {
          var c = this.getAttribute('data-emp') || '';
          uiState.expandedCode = (uiState.expandedCode === c) ? '' : c;
          render();
        };
      });
      return;
    }

    if (uiState.tab === 'ok') {
      var okList = res.employees.filter(function (e) {
        if (e.status !== 'MATCHED' || e.ambiguousDates.length) return false;
        if (srch && [e.code, e.name, e.erpName, e.mamSheets.join(' '), e.erpSheets.join(' '), (e.mamMachines || []).join(' '), (e.erpMachines || []).join(' ')].join(' ').toLowerCase().indexOf(srch) < 0) return false;
        return true;
      });
      if (!okList.length) {
        box.innerHTML = '<div class="mep-empty"><div>ℹ️</div><b>Koi 100% OK (MAM = ERP) employee is filter me nahi mila</b></div>';
        return;
      }
      var okHtml = '<div class="mep-proof" style="margin-bottom:10px"><span>✅ <b>' + okList.length + ' Employees 100% OK (MAM = ERP)</b> — Inka Maal (kg) aur Attendance/Hazri dono sheets me bilkul SAME hai!</span></div>' +
        '<table class="mep-tbl"><thead><tr><th>Code</th><th>Employee / Sheets</th><th>Machine (MAM vs ERP)</th><th>Attendance / Hazri (MAM = ERP)</th><th>Maal kg (MAM = ERP)</th><th>Status</th></tr></thead><tbody>';
      okList.forEach(function (e) {
        var mamMacOk = (e.mamMachines && e.mamMachines.length) ? e.mamMachines.join(', ') : '—';
        var erpMacOk = (e.erpMachines && e.erpMachines.length) ? e.erpMachines.join(', ') : '—';
        okHtml += '<tr>' +
          '<td><b>' + esc(e.code) + '</b><div style="margin-top:4px"><span class="mep-pill ok">100% SURE</span></div></td>' +
          '<td><b>' + esc(e.name) + '</b>' +
            '<div style="font-size:10px;color:#64748b">MAM: ' + esc(e.mamSheets.join(', ') || '—') + ' | ERP: ' + esc(e.erpSheets.join(', ') || '—') + '</div>' +
            '<div><button class="mep-detbtn" data-emp="' + esc(e.code) + '">' + (uiState.expandedCode === e.code ? '▲ Hide D1–D31' : '🔍 D1–D31 Detail') + '</button></div></td>' +
          '<td><div style="font-size:11px"><b>MAM:</b> <span class="mep-lot">' + esc(mamMacOk) + '</span></div><div style="font-size:11px;margin-top:3px"><b>ERP:</b> <span class="mep-lot">' + esc(erpMacOk) + '</span></div></td>' +
          '<td><b style="color:#15803d">MAM ' + fmtNum(e.mamHazri) + ' = ERP ' + fmtNum(e.erpHazri) + '</b><div style="font-size:10px;color:#15803d;font-weight:700">Attendance SAME ✅</div>' +
          ((e.crossCardHazriNotes && e.crossCardHazriNotes.length) ? '<div style="font-size:10px;color:#1d4ed8;font-weight:700">🔄 ' + esc(e.crossCardHazriNotes.join('; ')) + '</div>' : '') + '</td>' +
          '<td><b style="color:#15803d">MAM ' + fmtNum(e.mamMaal) + ' kg = ERP ' + fmtNum(e.erpMaal) + ' kg</b><div style="font-size:10px;color:#15803d;font-weight:700">Maal SAME ✅</div>' +
          ((e.crossCardMaalNotes && e.crossCardMaalNotes.length) ? '<div style="font-size:10px;color:#1d4ed8;font-weight:700">🔄 ' + esc(e.crossCardMaalNotes.join('; ')) + '</div>' : '') + '</td>' +
          '<td><span class="mep-pill ok">✅ OK (MAM = ERP)</span></td>' +
        '</tr>';
        if (uiState.expandedCode === e.code) {
          okHtml += renderDrillRows(e);
        }
      });
      okHtml += '</tbody></table>';
      box.innerHTML = okHtml;
      Array.prototype.forEach.call(box.querySelectorAll('.mep-detbtn'), function (btn) {
        btn.onclick = function () {
          var c = this.getAttribute('data-emp') || '';
          uiState.expandedCode = (uiState.expandedCode === c) ? '' : c;
          render();
        };
      });
      return;
    }

    if (uiState.tab === 'datediff') {
      var diffs = res.dateDiffs.filter(function (d) {
        if (srch && [d.code, d.name, d.dateLabel, d.mamMachine, d.erpMachine, d.whatMissed, d.lotNo, d.shiftNote, d.otherCardNote].join(' ').toLowerCase().indexOf(srch) < 0) return false;
        if (uiState.filter === 'hazri') return d.type === 'Hazri';
        if (uiState.filter === 'maal') return d.type === 'Maal (kg)';
        if (uiState.filter === 'surefarak') return d.certainty === '100% SURE';
        if (uiState.filter === 'patanahi') return d.certainty === 'PATA NAHI';
        return true;
      });
      if (!diffs.length) {
        box.innerHTML = '<div class="mep-empty"><div>✅</div><b>Koi Date-Wise farak nahi hai</b></div>';
        return;
      }
      var dHtml = '<table class="mep-tbl"><thead><tr><th>Code</th><th>Employee</th><th>Check</th><th>Date</th><th>Machine (MAM / ERP)</th><th>MAM</th><th>ERP</th><th>Farak</th><th>Kya Chhoota / Shift / Raw Proof</th><th>Lot No</th><th>Surety</th></tr></thead><tbody>';
      diffs.forEach(function (d) {
        var isUnk = d.lotNo === 'pata nahi';
        dHtml += '<tr class="' + (d.type === 'Maal (kg)' ? 'bad' : 'warn') + '">' +
          '<td><b>' + esc(d.code) + '</b></td>' +
          '<td><b>' + esc(d.name) + '</b></td>' +
          '<td><span class="mep-pill ' + (d.type === 'Maal (kg)' ? 'bad' : 'warn') + '">' + esc(d.type) + '</span></td>' +
          '<td><b>' + esc(d.dateLabel) + '</b></td>' +
          '<td><div style="font-size:10px"><b>MAM:</b> <span class="mep-lot">' + esc(d.mamMachine || '—') + '</span></div><div style="font-size:10px;margin-top:3px"><b>ERP:</b> <span class="mep-lot">' + esc(d.erpMachine || '—') + '</span></div>' +
            (d.machineChanged ? '<div style="margin-top:3px"><span class="mep-pill warn">🔄 Alag Machine</span></div>' : '') +
          '</td>' +
          '<td>' + esc(d.mamDisplay) + '</td>' +
          '<td>' + esc(d.erpDisplay) + '</td>' +
          '<td style="font-weight:900">' + esc(d.diffDisplay) + '</td>' +
          '<td><b>' + esc(d.whatMissed) + '</b>' +
            (d.shiftNote ? '<div style="font-size:10px;color:#1d4ed8;font-weight:700">' + esc(d.shiftNote) + '</div>' : '') +
            (d.otherCardNote ? '<div style="font-size:10px;color:#b45309;font-weight:700">🔄 ' + esc(d.otherCardNote) + '</div>' : '') +
            (d.lotNote ? '<div style="font-size:10px;color:#64748b">' + esc(d.lotNote) + '</div>' : '') +
          '</td>' +
          '<td>' + (d.lotNo === '—' ? '—' : '<span class="mep-lot ' + (isUnk ? 'unk' : '') + '">' + esc(d.lotNo) + '</span>') + '</td>' +
          '<td><span class="mep-pill ' + (d.certainty === '100% SURE' ? 'ok' : 'warn') + '">' + esc(d.certainty) + '</span></td>' +
        '</tr>';
      });
      dHtml += '</tbody></table>';
      box.innerHTML = dHtml;
      return;
    }

    var dg = res.diagnostics;
    var rowsHtml = '';
    dg.mamMissingCodeRows.concat(dg.erpMissingCodeRows).forEach(function (r) {
      rowsHtml += '<tr class="warn"><td>Code Missing (pata nahi)</td><td>' + esc(r.side) + '</td><td>' + esc(r.sheetName) + ' R' + r.rowNo + '</td><td>' + esc(r.rawCode || 'BLANK') + '</td><td>' + esc(r.name || '—') + '</td><td>Code nahi hai — guess match nahi kiya gaya</td></tr>';
    });
    dg.mamUnknownKindRows.concat(dg.erpUnknownKindRows).forEach(function (r) {
      rowsHtml += '<tr class="warn"><td>Hazri/Maal pata nahi</td><td>' + esc(r.side) + '</td><td>' + esc(r.sheetName) + ' R' + r.rowNo + '</td><td>' + esc(r.code) + '</td><td>' + esc(r.name) + '</td><td>' + esc(r.kindReason) + '</td></tr>';
    });
    dg.mamParseErrorCells.concat(dg.erpParseErrorCells).forEach(function (p) {
      rowsHtml += '<tr class="bad"><td>Cell Read Error (pata nahi)</td><td>' + esc(p.side) + '</td><td>' + esc(p.sheetName) + ' R' + p.rowNo + ' D' + p.day + '</td><td>' + esc(p.code) + '</td><td>' + esc(p.name) + '</td><td>Raw: ' + esc(p.rawText) + '</td></tr>';
    });
    dg.mamInternalMismatches.concat(dg.erpInternalMismatches).forEach(function (m) {
      rowsHtml += '<tr class="warn"><td>Sheet Internal Sum Farak</td><td>' + esc(m.side) + '</td><td>' + esc(m.sheetName) + ' R' + m.rowNo + '</td><td>' + esc(m.code) + '</td><td>' + esc(m.name) + '</td><td>' + esc(m.field) + ': Col=' + m.sheetVal + ' vs D1..D31=' + m.dailySum + '</td></tr>';
    });

    if (!rowsHtml) {
      box.innerHTML = '<div class="mep-empty"><div>✅</div><b>Koi "pata nahi" ya sheet internal warning nahi hai</b></div>';
    } else {
      box.innerHTML = '<table class="mep-tbl"><thead><tr><th>Alert</th><th>Sheet</th><th>Location</th><th>Code</th><th>Name</th><th>Detail</th></tr></thead><tbody>' + rowsHtml + '</tbody></table>';
    }
  }

  function patchGo() {
    if (typeof root === 'undefined' || typeof root.goPage !== 'function' || root.goPage.__mepWrapped) return;
    var old = root.goPage;
    function wrapped(name) {
      var r = old.apply(this, arguments);
      if (name === 'mamerpcompare') {
        var sub = q('cat-sal');
        if (sub) sub.classList.remove('collapsed');
        var arr = q('arr-sal');
        if (arr) arr.style.transform = 'rotate(0deg)';
        makePage();
        render();
      }
      return r;
    }
    wrapped.__mepWrapped = true;
    root.goPage = wrapped;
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
    parseDailyCell: parseDailyCell,
    parseDayHeader: parseDayHeader,
    listWorkbookSheets: listWorkbookSheets,
    canonicalCardTag: canonicalCardTag,
    findBestMatchingSheet: findBestMatchingSheet,
    findBestMatchingUnits: findBestMatchingUnits,
    parseSingleWorksheet: parseSingleWorksheet,
    extractWorkbookUnits: extractWorkbookUnits,
    buildUnitsFromWorkbooks: buildUnitsFromWorkbooks,
    splitCombinedWorkbook: splitCombinedWorkbook,
    extractCardTagFromLoc: extractCardTagFromLoc,
    compareMamVsErp: compareMamVsErp,
    reconcileUnitLists: reconcileUnitLists,
    reconcileWorkbooks: reconcileWorkbooks,
    reconcileBuffers: reconcileBuffers,
    buildExportWorkbook: buildExportWorkbook,
    resolveMissingErpLot: resolveMissingErpLot,
    detectDateShifts: detectDateShifts
  };

  if (root && typeof window !== 'undefined' && root === window) {
    root.ATPLMamErpReconcileV1 = api;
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
