/* ATPL MAM vs ERP Reconciler V1
   Compares MAM Attendance/Maal Excel/CSV against ERP Attendance/Maal Excel/CSV by Employee Code.
   Strict rules:
   1. Sheet selector for BOTH MAM and ERP workbooks (supports multi-card workbooks: All Sheets or any single/subset Card sheet).
   2. Hazri check: total MAM vs ERP hazri + exact date-wise missing/extra hazri breakdown (D1..D31).
   3. Maal (kg) check: total MAM vs ERP maal + exact date-wise weight diff.
   4. ERP Lot parsing rules:
      - Lot no is NEVER added into weight (e.g. "278 (Lot: 1329)" -> 278 kg, Lot 1329).
      - Comma splits separate weights & lots 1-to-1: "30,475 (Lot: IN0084,1325)" -> 30 kg (Lot IN0084) + 475 kg (Lot 1325).
      - Trailing/dangling commas like "808, (Lot: INW0067,)" handled cleanly without losing Lot pairing.
      - Exact missed Lot detection via subset uniqueness: only displays a definite Lot No when 100% uniquely identifiable; otherwise explicitly writes "pata nahi" (never guesses!).
   5. Export complete Summary, Date-Wise Farak, Matched Date Breakdown & Ambiguous/Pata-Nahi sheets to Excel.
*/
(function (root) {
  'use strict';

  var VERSION = '2026.12.03-mam-erp-v1';

  // ---------------- Pure Normalization & Formatting Helpers ----------------

  function cleanText(v) {
    return v == null ? '' : String(v).replace(/\s+/g, ' ').trim();
  }

  function normHeader(v) {
    return cleanText(v).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  }

  function normCode(v) {
    var s = cleanText(v).toUpperCase().replace(/\s+/g, '');
    if (!s || s === '-' || s === '--' || s === 'NA' || s === 'N/A' || s === 'NIL' || s === 'NONE' || /^TEMP/i.test(s)) {
      return '';
    }
    if (/^\d+\.0+$/.test(s)) s = s.replace(/\.0+$/, '');
    return s;
  }

  function toNumStrict(v) {
    if (v == null || v === '') return null;
    if (typeof v === 'number') return isFinite(v) ? v : null;
    var s = String(v).replace(/[₹,\s]/g, '').replace(/\/\s*kg/ig, '').trim();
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
    if (!cell) return { empty: true, isNumber: false, num: null, text: '' };
    if (cell.t === 'n' && typeof cell.v === 'number' && isFinite(cell.v)) {
      return {
        empty: false,
        isNumber: true,
        num: cell.v,
        text: cell.w != null ? cleanText(cell.w) : String(cell.v)
      };
    }
    var raw = cell.v != null ? cell.v : cell.w;
    var txt = cleanText(raw);
    if (!txt) return { empty: true, isNumber: false, num: null, text: '' };
    var num = toNumStrict(txt);
    return {
      empty: false,
      isNumber: false,
      num: num,
      text: txt
    };
  }

  // ---------------- Daily Cell Parser (Hazri & Maal + Lot Pairs) ----------------

  /*
    Parses a single daily cell value:
    - Numeric Excel cell (e.g. 1, 1.5, 278): single entry { weight: n, lot: '' }
    - String "278 (Lot: 1329)": single entry { weight: 278, lot: '1329' }
    - String "30,475 (Lot: IN0084,1325)": two entries [{ weight: 30, lot: 'IN0084' }, { weight: 475, lot: '1325' }]
    - String "808, (Lot: INW0067,)": one entry [{ weight: 808, lot: 'INW0067' }]
    - String with mismatched lot/weight count (e.g. "30,475 (Lot: IN0084)" -> 2 weights, 1 lot):
      sets lot: '' and lotUncertain: true so caller NEVER guesses which weight gets which lot!
  */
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

    var raw = cleanText(cellObj.text);
    if (isKnownBlankMarker(raw)) {
      return { empty: true, entries: [], sum: 0, hasLot: false, parseError: false, rawText: raw };
    }

    // Extract any (Lot: ...) or (Lots: ...) or (Lot No: ...) blocks BEFORE parsing numeric weights!
    var lotTokensRaw = [];
    var hasLotBracket = false;
    var weightPart = raw.replace(/\(([^)]*)\)/g, function (_full, inner) {
      var lotM = String(inner || '').match(/lots?(?:\s*no\.?)?\s*:\s*(.*)$/i);
      if (lotM) {
        hasLotBracket = true;
        var list = lotM[1].split(',');
        for (var i = 0; i < list.length; i++) {
          var t = cleanText(list[i]);
          if (t) lotTokensRaw.push(t);
        }
      }
      return ' ';
    });

    // Also handle trailing "Lot: XYZ" outside brackets just in case
    if (!hasLotBracket && /lots?(?:\s*no\.?)?\s*:/i.test(weightPart)) {
      weightPart = weightPart.replace(/lots?(?:\s*no\.?)?\s*:\s*(.*)$/i, function (_m, rest) {
        hasLotBracket = true;
        String(rest || '').split(',').forEach(function (x) {
          var t = cleanText(x);
          if (t) lotTokensRaw.push(t);
        });
        return ' ';
      });
    }

    weightPart = cleanText(weightPart);
    var weightTokens = weightPart.split(',').map(function (s) { return cleanText(s); }).filter(Boolean);
    if (!weightTokens.length) {
      return {
        empty: !hasLotBracket,
        entries: [],
        sum: 0,
        hasLot: hasLotBracket,
        parseError: hasLotBracket, // Lot listed with no weight!
        rawText: raw
      };
    }

    var weights = [];
    for (var w = 0; w < weightTokens.length; w++) {
      var wtStr = weightTokens[w].replace(/kg$/i, '').trim();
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

    // Pair weights with lots strictly without guessing
    var entries = [];
    var total = 0;
    var exactLotCountMatch = hasLotBracket && lotTokensRaw.length === weights.length;
    for (var idx = 0; idx < weights.length; idx++) {
      var wVal = weights[idx];
      total = round4(total + wVal);
      if (wVal === 0 && !exactLotCountMatch) continue;
      var assignedLot = exactLotCountMatch ? lotTokensRaw[idx] : '';
      var uncertain = hasLotBracket && !exactLotCountMatch;
      entries.push({
        weight: wVal,
        lot: assignedLot,
        lotUncertain: uncertain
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

  // ---------------- Header & Sheet Parser ----------------

  function matchHeaderAtRow(ws, r, maxC, XLSXLib) {
    var codeCol = -1;
    var nameCol = -1;
    var locCol = -1;
    var machineNameCol = -1;
    var shiftCol = -1;
    var daysCol = -1;
    var rateCol = -1;
    var totalWeightCol = -1;
    var totalCol = -1;
    var dayCols = {}; // dayNum (1..31) -> colIdx
    var dayCount = 0;

    for (var c = 0; c <= maxC; c++) {
      var cell = readCell(ws, r, c, XLSXLib);
      if (cell.empty) continue;
      var raw = cell.text;
      var h = normHeader(raw);

      // Day columns: D1..D31 or 1..31
      var dayMatch = raw.match(/^D\s*0*([1-9]|[12]\d|3[01])$/i) || raw.match(/^0*([1-9]|[12]\d|3[01])$/);
      if (dayMatch) {
        var dNum = parseInt(dayMatch[1], 10);
        if (!Object.prototype.hasOwnProperty.call(dayCols, dNum)) {
          dayCols[dNum] = c;
          dayCount++;
        }
        continue;
      }

      if (codeCol < 0 && (h === 'code' || h === 'emp code' || h === 'empcode' || h === 'employee code' || h === 'e code' || h === 'id' || h === 'emp id')) {
        codeCol = c;
        continue;
      }
      if (nameCol < 0 && (
        /^card\s*(no|number|#)?\s*\d*/.test(h) ||
        h === 'employee' || h === 'name' || h === 'emp name' || h === 'employee name' || h === 'worker name' || h === 'worker' || h === 'staff name'
      )) {
        nameCol = c;
        continue;
      }
      if (locCol < 0 && (h === 'loctation' || h === 'location' || h === 'loc' || h === 'machine code' || h === 'machine' || h === 'work location')) {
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
      if (daysCol < 0 && (h === 'days' || h === 'day' || h === 'total days' || h === 'working days' || h === 'hazri' || h === 'attendance' || h === 'present')) {
        daysCol = c;
        continue;
      }
      if (rateCol < 0 && (h === 'rate' || h === 'salry' || h === 'salary' || h === 'wage' || h === 'basic') && totalWeightCol < 0) {
        // Notice in ERP: Rate precedes Total Weight and final column is Salary!
        // In MAM: Salry precedes Total! Both cases map rateCol cleanly first.
        rateCol = c;
        continue;
      }
      if (totalWeightCol < 0 && (h === 'total weight' || h === 'weight' || h === 'total kg' || h === 'maal' || h === 'total maal' || h === 'wt')) {
        totalWeightCol = c;
        continue;
      }
      if (totalCol < 0 && (h === 'total' || h === 'salary' || h === 'amount' || h === 'gross' || h === 'total amt' || h === 'total amount')) {
        totalCol = c;
        continue;
      }
    }

    if (dayCount < 5 || (codeCol < 0 && nameCol < 0)) return null;
    if (nameCol < 0 && codeCol >= 0) nameCol = codeCol + 1;

    return {
      row: r,
      code: codeCol,
      name: nameCol,
      loc: locCol,
      machineName: machineNameCol,
      shift: shiftCol,
      days: daysCol,
      rate: rateCol,
      totalWeight: totalWeightCol,
      total: totalCol,
      dayCols: dayCols
    };
  }

  function classifyRowKind(parsedCells, opts) {
    var rateText = opts.rateText || '';
    var rateNum = opts.rateNum;
    var totalWeightCol = opts.totalWeightCol;
    var daysCol = opts.daysCol;

    var anyLot = false;
    var maxDaily = 0;
    var totalDaily = 0;
    var activeCount = 0;
    for (var i = 0; i < parsedCells.length; i++) {
      var pc = parsedCells[i];
      if (pc.hasLot) anyLot = true;
      if (pc.sum > 0) {
        activeCount++;
        totalDaily = round4(totalDaily + pc.sum);
        if (pc.sum > maxDaily) maxDaily = pc.sum;
      }
    }

    // 1. Definitive Maal cues
    if (anyLot) return { kind: 'MAAL', reason: 'Lot number present' };
    if (/\/\s*kg|\bkg\b/i.test(rateText)) return { kind: 'MAAL', reason: 'Rate unit /kg' };
    if (totalWeightCol != null && totalWeightCol > 0) return { kind: 'MAAL', reason: 'Total Weight > 0' };

    // 2. Explicit Rate magnitude cue
    if (rateNum != null && rateNum > 0) {
      if (rateNum < 50) {
        // Piece rate (1.8, 2.25, 2.6, 3, 3.1 etc.) -> wait: verify not daily hazri under ₹50
        return { kind: 'MAAL', reason: 'Piece rate < 50 (' + rateNum + ')' };
      }
      if (rateNum >= 100) {
        // Monthly salary (12000..25000) or daily wage (>=100)
        // Edge guard: if daily numbers somehow exceed 15 on a single day, flag as ambiguous instead of blindly treating 300kg as hazri!
        if (maxDaily > 10) return { kind: 'UNKNOWN', reason: 'Rate >= 100 but daily value > 10 (' + maxDaily + ')' };
        return { kind: 'HAZRI', reason: 'Monthly/Daily Hazri Rate (' + rateNum + ')' };
      }
    }

    // 3. No active data at all (zero row like Babu lal / Sarita)
    if (activeCount === 0 && (daysCol == null || daysCol === 0) && (totalWeightCol == null || totalWeightCol === 0)) {
      return { kind: 'ZERO', reason: 'No hazri or maal entered' };
    }

    // 4. Missing rate column / blank rate with daily values
    if (maxDaily > 8 || (daysCol != null && daysCol > 45)) {
      return { kind: 'MAAL', reason: 'Daily weight > 8 kg (' + maxDaily + ')' };
    }

    // Ambiguous small numbers without rate or weight cues -> DO NOT GUESS!
    return { kind: 'UNKNOWN', reason: 'Rate missing & value (' + maxDaily + ') se Hazri vs Maal pakka nahi' };
  }

  function listWorkbookSheets(wb) {
    if (!wb || !Array.isArray(wb.SheetNames)) return [];
    var out = [];
    for (var i = 0; i < wb.SheetNames.length; i++) {
      var sn = wb.SheetNames[i];
      var ws = wb.Sheets[sn];
      var hasRef = Boolean(ws && ws['!ref']);
      out.push({ name: sn, hasData: hasRef });
    }
    return out;
  }

  function parseSingleWorksheet(ws, sheetName, sideLabel, XLSXLib) {
    if (!ws || !ws['!ref'] || !XLSXLib || !XLSXLib.utils) {
      return {
        sheetName: sheetName,
        side: sideLabel,
        hasHeader: false,
        dayColumnsPresent: {},
        rows: [],
        missingCodeRows: [],
        unknownKindRows: [],
        parseErrorCells: [],
        internalMismatches: []
      };
    }

    var range = XLSXLib.utils.decode_range(ws['!ref']);
    if (!range || range.e.r < 1) {
      return {
        sheetName: sheetName,
        side: sideLabel,
        hasHeader: false,
        dayColumnsPresent: {},
        rows: [],
        missingCodeRows: [],
        unknownKindRows: [],
        parseErrorCells: [],
        internalMismatches: []
      };
    }

    var hdr = null;
    var scanLimit = Math.min(25, range.e.r);
    for (var hr = range.s.r; hr <= scanLimit; hr++) {
      hdr = matchHeaderAtRow(ws, hr, range.e.c, XLSXLib);
      if (hdr) break;
    }
    if (!hdr) {
      return {
        sheetName: sheetName,
        side: sideLabel,
        hasHeader: false,
        dayColumnsPresent: {},
        rows: [],
        missingCodeRows: [],
        unknownKindRows: [],
        parseErrorCells: [],
        internalMismatches: []
      };
    }

    var dayColumnsPresent = {};
    Object.keys(hdr.dayCols).forEach(function (d) { dayColumnsPresent[d] = true; });

    var rows = [];
    var missingCodeRows = [];
    var unknownKindRows = [];
    var parseErrorCells = [];
    var internalMismatches = [];

    for (var r = hdr.row + 1; r <= range.e.r; r++) {
      // Handle repeated headers mid-sheet (like row 54 in MAM sheets)
      var maybeHdr = matchHeaderAtRow(ws, r, range.e.c, XLSXLib);
      if (maybeHdr) {
        hdr = maybeHdr;
        Object.keys(hdr.dayCols).forEach(function (d) { dayColumnsPresent[d] = true; });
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

      // Parse daily cells first to distinguish blank/subtotal rows vs real rows
      var parsedDays = {};
      var parsedCellsList = [];
      var dailySum = 0;
      var anyDailyVal = false;
      var dayKeys = Object.keys(hdr.dayCols).map(Number).sort(function (a, b) { return a - b; });

      for (var di = 0; di < dayKeys.length; di++) {
        var dNum = dayKeys[di];
        var dCell = readCell(ws, r, hdr.dayCols[dNum], XLSXLib);
        var pd = parseDailyCell(dCell);
        parsedDays[dNum] = pd;
        parsedCellsList.push(pd);
        if (!pd.empty || pd.parseError) anyDailyVal = true;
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

      // Skip totally blank rows
      if (!rawCode && !rawName && !locCell.text && !anyDailyVal && daysCell.num == null && twCell.num == null && totCell.num == null) {
        continue;
      }

      // Skip section headers (e.g., "CARD", "OP-TE", "Ring") & subtotal / grand total rows
      if (isTotalOrSectionLabel(rawName) || isTotalOrSectionLabel(rawCode) || isTotalOrSectionLabel(locCell.text)) {
        continue;
      }
      if (!rawCode && !locCell.text && !anyDailyVal && daysCell.num == null && twCell.num == null) {
        // Section header (e.g. "CARD") or Mam subtotal / grand total (only Total populated) -> skip
        continue;
      }

      var cls = classifyRowKind(parsedCellsList, {
        rateText: rateCell.text,
        rateNum: rateCell.num,
        totalWeightCol: twCell.num,
        daysCol: daysCell.num
      });

      var rowRec = {
        side: sideLabel,
        sheetName: sheetName,
        rowNo: r + 1,
        code: code,
        rawCode: rawCode,
        name: rawName,
        loc: locCell.text,
        machineName: macCell.text,
        shift: shiftCell.text,
        rateText: rateCell.text,
        rateNum: rateCell.num,
        daysCol: daysCell.num,
        totalWeightCol: twCell.num,
        totalCol: totCell.num,
        kind: cls.kind,
        kindReason: cls.reason,
        dailySum: dailySum,
        parsedDays: parsedDays
      };

      // Missing code -> record separately cleanly ("pata nahi"), NEVER guess-match by name!
      if (!code) {
        if (cls.kind !== 'ZERO' || rawName) {
          missingCodeRows.push(rowRec);
        }
        continue;
      }

      // Ambiguous Hazri vs Maal -> record in unknownKindRows, never guess!
      if (cls.kind === 'UNKNOWN') {
        unknownKindRows.push(rowRec);
      }

      // Internal sheet check: Days col vs D1..D31 sum or Total Weight col vs D1..D31 sum
      if (cls.kind === 'HAZRI' && daysCell.num != null && Math.abs(daysCell.num - dailySum) > 0.02) {
        internalMismatches.push({
          side: sideLabel,
          sheetName: sheetName,
          rowNo: r + 1,
          code: code,
          name: rawName,
          field: 'Days Column vs D1..D31 Sum',
          sheetVal: daysCell.num,
          dailySum: dailySum,
          diff: round2(daysCell.num - dailySum)
        });
      }
      if (cls.kind === 'MAAL') {
        var declaredWt = twCell.num != null && twCell.num > 0 ? twCell.num : (daysCell.num != null ? daysCell.num : null);
        if (declaredWt != null && Math.abs(declaredWt - dailySum) > 0.05) {
          internalMismatches.push({
            side: sideLabel,
            sheetName: sheetName,
            rowNo: r + 1,
            code: code,
            name: rawName,
            field: twCell.num != null ? 'Total Weight Column vs D1..D31 Sum' : 'Days(Maal) Column vs D1..D31 Sum',
            sheetVal: declaredWt,
            dailySum: dailySum,
            diff: round2(declaredWt - dailySum)
          });
        }
      }

      rows.push(rowRec);
    }

    return {
      sheetName: sheetName,
      side: sideLabel,
      hasHeader: true,
      dayColumnsPresent: dayColumnsPresent,
      rows: rows,
      missingCodeRows: missingCodeRows,
      unknownKindRows: unknownKindRows,
      parseErrorCells: parseErrorCells,
      internalMismatches: internalMismatches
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

    parsedSheets.forEach(function (ps) {
      sheetNames.push(ps.sheetName);
      Object.keys(ps.dayColumnsPresent).forEach(function (d) { dayColumnsPresent[d] = true; });
      missingCodeRows = missingCodeRows.concat(ps.missingCodeRows);
      unknownKindRows = unknownKindRows.concat(ps.unknownKindRows);
      parseErrorCells = parseErrorCells.concat(ps.parseErrorCells);
      internalMismatches = internalMismatches.concat(ps.internalMismatches);

      ps.rows.forEach(function (row) {
        rowCount++;
        var emp = byCode[row.code];
        if (!emp) {
          emp = byCode[row.code] = {
            code: row.code,
            names: {},
            sheets: {},
            hazriTotal: 0,
            maalTotal: 0,
            hazriRows: 0,
            maalRows: 0,
            unknownRows: 0,
            dayHazri: {},      // dayNum -> number
            dayHazriSources: {}, // dayNum -> [{ sheetName, rowNo, loc, val }]
            dayMaal: {},       // dayNum -> number
            dayMaalEntries: {}, // dayNum -> [{ weight, lot, lotUncertain, rawText, sheetName, rowNo, loc }]
            parseErrorDays: {},
            unknownDays: {}
          };
        }
        if (row.name) emp.names[row.name] = true;
        emp.sheets[row.sheetName] = true;

        if (row.kind === 'HAZRI') emp.hazriRows++;
        else if (row.kind === 'MAAL') emp.maalRows++;
        else if (row.kind === 'UNKNOWN') emp.unknownRows++;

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
              loc: row.loc,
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
                loc: row.loc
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
      dayColumnsPresent: dayColumnsPresent,
      byCode: byCode,
      missingCodeRows: missingCodeRows,
      unknownKindRows: unknownKindRows,
      parseErrorCells: parseErrorCells,
      internalMismatches: internalMismatches
    };
  }

  // ---------------- Strict Lot Matching (Zero Guessing) ----------------

  /*
    Given ERP entries on a single date: e.g. [{weight:30, lot:'IN0084'}, {weight:475, lot:'1325'}]
    and missing weight in MAM (diff = erpDayMaal - mamDayMaal > 0):
    Returns { lotText: string, note: string, exact: boolean }:
    - Never guesses! If multiple different lots could yield `diff` OR no subset sums cleanly OR lot info is absent -> returns lotText: "pata nahi".
  */
  function resolveMissingErpLot(erpEntries, mamDayMaal, erpDayMaal) {
    var missingWt = round4(erpDayMaal - mamDayMaal);
    if (!erpEntries || !erpEntries.length || missingWt <= 0.005) {
      return { lotText: 'pata nahi', note: 'ERP lot detail nahi mila', exact: false };
    }

    // Check if any entry had parse/pairing uncertainty on lots
    var anyUncertain = erpEntries.some(function (e) { return e.lotUncertain; });

    // Case 1: MAM has 0 on this date -> ALL ERP entries on this date were missed in MAM!
    if (mamDayMaal <= 0.005) {
      if (anyUncertain) {
        return {
          lotText: 'pata nahi',
          note: 'ERP cell me weight aur lot count alag tha (pakka lot pata nahi)',
          exact: false
        };
      }
      var allHaveLots = erpEntries.every(function (e) { return Boolean(e.lot); });
      if (!allHaveLots) {
        var someLots = erpEntries.map(function (e) {
          return (e.lot || 'pata nahi') + ' (' + fmtNum(e.weight) + ' kg)';
        }).join(', ');
        var onlyMissingLots = erpEntries.every(function (e) { return !e.lot; });
        return {
          lotText: onlyMissingLots ? 'pata nahi' : someLots,
          note: onlyMissingLots ? 'ERP me lot no likha nahi hai' : 'Kuch entry me lot likha nahi hai',
          exact: false
        };
      }
      if (erpEntries.length === 1) {
        return {
          lotText: erpEntries[0].lot,
          note: 'Poora ' + fmtNum(erpEntries[0].weight) + ' kg (Lot: ' + erpEntries[0].lot + ') MAM me nahi hai',
          exact: true
        };
      }
      var exactPairs = erpEntries.map(function (e) {
        return e.lot + ' (' + fmtNum(e.weight) + ' kg)';
      }).join(', ');
      return {
        lotText: exactPairs,
        note: 'ERP ki sabhi ' + erpEntries.length + ' entries MAM me chhooti hain',
        exact: true
      };
    }

    // Case 2: MAM has non-zero partial weight (`mamDayMaal > 0`), search exact subset(s) summing to `missingWt`
    if (anyUncertain || erpEntries.length > 18) {
      return {
        lotText: 'pata nahi',
        note: 'Partial difference (' + fmtNum(missingWt) + ' kg) — pakka missing lot pata nahi',
        exact: false
      };
    }

    var solutions = {}; // signature -> array of entries
    var n = erpEntries.length;

    function dfs(idx, curSum, picked) {
      if (Math.abs(curSum - missingWt) <= 0.02 && picked.length > 0) {
        var sigParts = picked.map(function (e) {
          return (e.lot || 'NO_LOT') + '@' + fmtNum(e.weight);
        }).sort();
        var sig = sigParts.join('|');
        if (!solutions[sig]) solutions[sig] = picked.slice();
        return;
      }
      if (idx >= n || curSum > missingWt + 0.02) return;
      picked.push(erpEntries[idx]);
      dfs(idx + 1, curSum + erpEntries[idx].weight, picked);
      picked.pop();
      dfs(idx + 1, curSum, picked);
    }

    dfs(0, 0, []);
    var sigs = Object.keys(solutions);

    if (sigs.length === 1) {
      var chosen = solutions[sigs[0]];
      var allChosenHaveLot = chosen.every(function (e) { return Boolean(e.lot); });
      if (!allChosenHaveLot) {
        return {
          lotText: 'pata nahi',
          note: 'Match weight ' + fmtNum(missingWt) + ' kg ka ERP me lot no likha nahi hai',
          exact: false
        };
      }
      if (chosen.length === 1) {
        return {
          lotText: chosen[0].lot,
          note: fmtNum(chosen[0].weight) + ' kg wala Lot ' + chosen[0].lot + ' MAM me chhoota',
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
      var candidateDesc = sigs.slice(0, 3).map(function (sg) {
        return solutions[sg].map(function (e) { return (e.lot || 'no-lot') + ':' + fmtNum(e.weight) + 'kg'; }).join('+');
      }).join(' YA ');
      return {
        lotText: 'pata nahi',
        note: 'Ambiguous: ' + fmtNum(missingWt) + ' kg ek se zyada lots se match ho raha hai (' + candidateDesc + ')',
        exact: false
      };
    }

    // No exact subset match (e.g. ERP 278 vs MAM 250 = 28 kg partial weight difference)
    var refLots = erpEntries.map(function (e) { return (e.lot || 'no-lot') + ' (' + fmtNum(e.weight) + ' kg)'; }).join(', ');
    return {
      lotText: 'pata nahi',
      note: 'Partial weight farak ' + fmtNum(missingWt) + ' kg — ERP entries [' + refLots + '] se exact lot split match nahi hua',
      exact: false
    };
  }

  function resolveMissingMamLot(mamEntries, erpDayMaal, mamDayMaal) {
    // MAM sheets normally do not store Lot No. Only report Lot if MAM explicitly had (Lot: ...), NEVER guess from ERP!
    var missingWt = round4(mamDayMaal - erpDayMaal);
    if (!mamEntries || !mamEntries.length || missingWt <= 0.005) {
      return { lotText: 'pata nahi', note: 'MAM sheet me Lot No nahi hota', exact: false };
    }
    var anyMamLot = mamEntries.some(function (e) { return Boolean(e.lot); });
    if (!anyMamLot) {
      return { lotText: 'pata nahi', note: 'MAM sheet me Lot No nahi diya hai (ERP me ' + fmtNum(missingWt) + ' kg chhoota)', exact: false };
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

  // ---------------- Core Reconcile Comparison ----------------

  function compareMamVsErp(mamParsedSheets, erpParsedSheets, opts) {
    opts = opts || {};
    var mam = aggregateSide(mamParsedSheets || []);
    var erp = aggregateSide(erpParsedSheets || []);

    var allCodesMap = {};
    Object.keys(mam.byCode).forEach(function (c) { allCodesMap[c] = true; });
    Object.keys(erp.byCode).forEach(function (c) { allCodesMap[c] = true; });
    var allCodes = Object.keys(allCodesMap).sort();

    var allDaysSet = {};
    Object.keys(mam.dayColumnsPresent).forEach(function (d) { allDaysSet[d] = true; });
    Object.keys(erp.dayColumnsPresent).forEach(function (d) { allDaysSet[d] = true; });
    for (var dx = 1; dx <= 31; dx++) {
      // Only compare days present in at least one sheet
    }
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

      var mamHazri = mEmp ? round4(mEmp.hazriTotal) : 0;
      var erpHazri = eEmp ? round4(eEmp.hazriTotal) : 0;
      var hazriDiff = round4(erpHazri - mamHazri); // negative => ERP me chhooti; positive => MAM me chhooti

      var mamMaal = mEmp ? round4(mEmp.maalTotal) : 0;
      var erpMaal = eEmp ? round4(eEmp.maalTotal) : 0;
      var maalDiff = round4(erpMaal - mamMaal); // positive => MAM me chhoota; negative => ERP me chhoota

      var empHazriIssues = [];
      var empMaalIssues = [];
      var empAmbiguousDates = [];

      for (var di = 0; di < allDays.length; di++) {
        var d = allDays[di];
        var mamHasCol = Boolean(mam.dayColumnsPresent[d]);
        var erpHasCol = Boolean(erp.dayColumnsPresent[d]);

        var mH = mEmp ? (mEmp.dayHazri[d] || 0) : 0;
        var eH = eEmp ? (eEmp.dayHazri[d] || 0) : 0;
        var mM = mEmp ? (mEmp.dayMaal[d] || 0) : 0;
        var eM = eEmp ? (eEmp.dayMaal[d] || 0) : 0;

        var mParseErr = mEmp && mEmp.parseErrorDays[d];
        var eParseErr = eEmp && eEmp.parseErrorDays[d];
        var mUnknown = mEmp && mEmp.unknownDays[d];
        var eUnknown = eEmp && eEmp.unknownDays[d];

        if (mParseErr || eParseErr || mUnknown || eUnknown) {
          empAmbiguousDates.push(d);
        }

        // 1. Date-wise Hazri check
        if (Math.abs(mH - eH) > 0.001) {
          var hDiff = round4(eH - mH);
          var hWhat = '';
          if (!mEmp) {
            hWhat = 'MAM sheet me Employee Code ' + code + ' nahi hai (ERP me ' + fmtNum(eH) + ' hazri)';
          } else if (!eEmp) {
            hWhat = 'ERP sheet me Employee Code ' + code + ' nahi hai (MAM me ' + fmtNum(mH) + ' hazri)';
          } else if (mH > eH && !erpHasCol) {
            hWhat = 'ERP sheet me D' + d + ' column hi nahi hai (MAM me ' + fmtNum(mH) + ' — ERP pata nahi)';
          } else if (eH > mH && !mamHasCol) {
            hWhat = 'MAM sheet me D' + d + ' column hi nahi hai (ERP me ' + fmtNum(eH) + ' — MAM pata nahi)';
          } else if (mH > eH) {
            hWhat = 'ERP me ' + fmtNum(mH - eH) + ' hazri chhoot gayi';
          } else {
            hWhat = 'MAM me ' + fmtNum(eH - mH) + ' hazri chhoot gayi';
          }

          var hRec = {
            code: code,
            name: displayName,
            dateNum: d,
            dateLabel: 'D' + d + ' (Date ' + d + ')',
            type: 'Hazri',
            mamVal: mH,
            erpVal: eH,
            mamDisplay: !mamHasCol ? 'pata nahi (Col missing)' : fmtNum(mH),
            erpDisplay: !erpHasCol ? 'pata nahi (Col missing)' : fmtNum(eH),
            diff: hDiff,
            diffDisplay: fmtSignedNum(hDiff, 'hazri'),
            whatMissed: hWhat,
            lotNo: '—',
            lotNote: '',
            detail: (!mEmp ? 'Only in ERP' : !eEmp ? 'Only in MAM' : 'Code matched')
          };
          empHazriIssues.push(hRec);
          dateDiffs.push(hRec);
        }

        // 2. Date-wise Maal (kg) check
        if (Math.abs(mM - eM) > 0.01) {
          var mDiff = round4(eM - mM);
          var erpEntriesD = (eEmp && eEmp.dayMaalEntries[d]) ? eEmp.dayMaalEntries[d] : [];
          var mamEntriesD = (mEmp && mEmp.dayMaalEntries[d]) ? mEmp.dayMaalEntries[d] : [];

          var mWhat = '';
          var lotInfo = { lotText: 'pata nahi', note: '', exact: false };

          if (eM > mM) {
            lotInfo = resolveMissingErpLot(erpEntriesD, mM, eM);
            if (!mEmp) {
              mWhat = 'MAM sheet me Code ' + code + ' nahi hai — ERP ka ' + fmtNum(eM - mM) + ' kg maal chhoota';
            } else if (!mamHasCol) {
              mWhat = 'MAM sheet me D' + d + ' column nahi hai — ERP me ' + fmtNum(eM) + ' kg';
            } else {
              mWhat = 'MAM me ' + fmtNum(eM - mM) + ' kg maal chhoot gaya';
            }
          } else {
            lotInfo = resolveMissingMamLot(mamEntriesD, eM, mM);
            if (!eEmp) {
              mWhat = 'ERP sheet me Code ' + code + ' nahi hai — MAM ka ' + fmtNum(mM - eM) + ' kg maal ERP me chhoota';
            } else if (!erpHasCol) {
              mWhat = 'ERP sheet me D' + d + ' column nahi hai — MAM me ' + fmtNum(mM) + ' kg';
            } else {
              mWhat = 'ERP me ' + fmtNum(mM - eM) + ' kg maal chhoot gaya';
            }
          }

          var erpRawJoined = erpEntriesD.map(function (x) {
            return fmtNum(x.weight) + ' kg' + (x.lot ? ' (Lot: ' + x.lot + ')' : ' (Lot: pata nahi)');
          }).join(' + ');
          var mamRawJoined = mamEntriesD.map(function (x) {
            return fmtNum(x.weight) + ' kg' + (x.lot ? ' (Lot: ' + x.lot + ')' : '');
          }).join(' + ');

          var mRec = {
            code: code,
            name: displayName,
            dateNum: d,
            dateLabel: 'D' + d + ' (Date ' + d + ')',
            type: 'Maal (kg)',
            mamVal: mM,
            erpVal: eM,
            mamDisplay: !mamHasCol ? 'pata nahi (Col missing)' : (fmtNum(mM) + ' kg' + (mamEntriesD.length > 1 ? ' [' + mamRawJoined + ']' : '')),
            erpDisplay: !erpHasCol ? 'pata nahi (Col missing)' : (fmtNum(eM) + ' kg' + (erpEntriesD.length ? ' [' + erpRawJoined + ']' : '')),
            diff: mDiff,
            diffDisplay: fmtSignedNum(mDiff, 'kg'),
            whatMissed: mWhat,
            lotNo: lotInfo.lotText || 'pata nahi',
            lotNote: lotInfo.note || '',
            exactLot: lotInfo.exact
          };
          empMaalIssues.push(mRec);
          dateDiffs.push(mRec);
        }
      }

      var hasHazriErr = Math.abs(hazriDiff) > 0.001 || empHazriIssues.length > 0;
      var hasMaalErr = Math.abs(maalDiff) > 0.01 || empMaalIssues.length > 0;
      var status = 'MATCHED';
      if (!mEmp) status = 'ONLY_ERP';
      else if (!eEmp) status = 'ONLY_MAM';
      else if (hasHazriErr && hasMaalErr) status = 'BOTH_MISMATCH';
      else if (hasHazriErr) status = 'HAZRI_MISMATCH';
      else if (hasMaalErr) status = 'MAAL_MISMATCH';

      employees.push({
        code: code,
        name: displayName,
        mamName: mamNameList.join(' / ') || '—',
        erpName: erpNameList.join(' / ') || '—',
        nameMismatch: nameMismatch,
        mamSheets: mEmp ? Object.keys(mEmp.sheets) : [],
        erpSheets: eEmp ? Object.keys(eEmp.sheets) : [],
        inMam: Boolean(mEmp),
        inErp: Boolean(eEmp),
        mamHazri: mamHazri,
        erpHazri: erpHazri,
        hazriDiff: hazriDiff,
        mamMaal: mamMaal,
        erpMaal: erpMaal,
        maalDiff: maalDiff,
        hazriDiffDates: empHazriIssues,
        maalDiffDates: empMaalIssues,
        ambiguousDates: empAmbiguousDates,
        missedLotsList: Array.from(new Set(empMaalIssues.map(function (x) { return x.lotNo; }).filter(Boolean))),
        status: status
      });
    }

    var summary = {
      totalEmployees: employees.length,
      matchedClean: employees.filter(function (e) { return e.status === 'MATCHED' && !e.ambiguousDates.length; }).length,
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
        mam.parseErrorCells.length + erp.parseErrorCells.length
    };

    return {
      version: VERSION,
      mamSheetsSelected: mam.sheetNames,
      erpSheetsSelected: erp.sheetNames,
      comparedDays: allDays,
      employees: employees,
      dateDiffs: dateDiffs,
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

  function reconcileWorkbooks(mamWb, erpWb, opts) {
    opts = opts || {};
    var XLSXLib = opts.XLSX || (typeof XLSX !== 'undefined' ? XLSX : null);
    if (!mamWb || !Array.isArray(mamWb.SheetNames)) throw new Error('MAM workbook valid nahi hai.');
    if (!erpWb || !Array.isArray(erpWb.SheetNames)) throw new Error('ERP workbook valid nahi hai.');

    var mamSheetSel = Array.isArray(opts.mamSheets) && opts.mamSheets.length
      ? opts.mamSheets
      : (opts.mamSheet && opts.mamSheet !== '__ALL__' ? [opts.mamSheet] : mamWb.SheetNames.slice());
    var erpSheetSel = Array.isArray(opts.erpSheets) && opts.erpSheets.length
      ? opts.erpSheets
      : (opts.erpSheet && opts.erpSheet !== '__ALL__' ? [opts.erpSheet] : erpWb.SheetNames.slice());

    var mamParsed = mamSheetSel.map(function (sn) {
      return parseSingleWorksheet(mamWb.Sheets[sn], sn, 'MAM', XLSXLib);
    });
    var erpParsed = erpSheetSel.map(function (sn) {
      return parseSingleWorksheet(erpWb.Sheets[sn], sn, 'ERP', XLSXLib);
    });

    return compareMamVsErp(mamParsed, erpParsed, opts);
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

    // Sheet 1: Employee Summary
    var empRows = [[
      'Emp Code', 'Employee Name', 'MAM Sheets', 'ERP Sheets',
      'MAM Hazri', 'ERP Hazri', 'Hazri Farak (ERP - MAM)', 'Hazri Farak Dates',
      'MAM Maal (kg)', 'ERP Maal (kg)', 'Maal Farak (ERP - MAM kg)', 'Maal Farak Dates',
      'Chhoota Lot No', 'Status'
    ]];
    result.employees.forEach(function (e) {
      empRows.push([
        e.code,
        e.name + (e.nameMismatch ? ' [ERP: ' + e.erpName + ']' : ''),
        e.mamSheets.join(', ') || '—',
        e.erpSheets.join(', ') || '—',
        e.mamHazri,
        e.erpHazri,
        e.hazriDiff,
        e.hazriDiffDates.map(function (d) { return 'D' + d.dateNum + ' (' + d.whatMissed + ')'; }).join('; ') || 'All Matched',
        e.mamMaal,
        e.erpMaal,
        e.maalDiff,
        e.maalDiffDates.map(function (d) { return 'D' + d.dateNum + ' (' + d.whatMissed + ')'; }).join('; ') || 'All Matched',
        e.missedLotsList.join(' | ') || '—',
        e.status
      ]);
    });
    var ws1 = XLSXLib.utils.aoa_to_sheet(empRows);
    XLSXLib.utils.book_append_sheet(wb, ws1, 'Employee_Summary');

    // Sheet 2: Date-Wise Farak (Date, MAM, ERP, Farak, Kya Chhoota, Lot No)
    var diffRows = [[
      'Emp Code', 'Employee Name', 'Type', 'Date', 'MAM', 'ERP', 'Farak', 'Kya Chhoota', 'Lot No', 'Remarks / Verification Note'
    ]];
    result.dateDiffs.forEach(function (d) {
      diffRows.push([
        d.code, d.name, d.type, d.dateLabel, d.mamDisplay, d.erpDisplay,
        d.diffDisplay, d.whatMissed, d.lotNo, d.lotNote || ''
      ]);
    });
    var ws2 = XLSXLib.utils.aoa_to_sheet(diffRows);
    XLSXLib.utils.book_append_sheet(wb, ws2, 'Date_Wise_Farak');

    // Sheet 3: Pata Nahi / Unmatched Codes / Sheet Internal Warnings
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
    var ws3 = XLSXLib.utils.aoa_to_sheet(diagRows);
    XLSXLib.utils.book_append_sheet(wb, ws3, 'Pata_Nahi_Alerts');

    return wb;
  }

  // ---------------- Browser UI Layer (ATPL ERP Integration) ----------------

  var uiState = {
    mamFile: null,
    erpFile: null,
    mamWb: null,
    erpWb: null,
    mamSelectedSheet: '__ALL__',
    erpSelectedSheet: '__ALL__',
    result: null,
    tab: 'summary',   // 'summary' | 'datediff' | 'diagnostics'
    filter: 'all',    // 'all' | 'mismatch' | 'hazri' | 'maal' | 'onlyone' | 'matched'
    search: ''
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
      '.mep-wrap{max-width:1460px;margin:0 auto;padding:12px 4px 36px}' +
      '.mep-head{background:#fff;border:1px solid #e2e8f0;border-radius:12px;padding:14px 18px;margin-bottom:12px;display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;box-shadow:0 1px 3px rgba(15,23,42,.04)}' +
      '.mep-title{font-size:17px;font-weight:900;color:#0f172a}' +
      '.mep-sub{font-size:11px;color:#64748b;margin-top:3px;line-height:1.45}' +
      '.mep-upload-grid{display:grid;grid-template-columns:1fr 1fr;gap:12px;margin-bottom:12px}' +
      '.mep-upbox{background:#fff;border:1px solid #e2e8f0;border-radius:11px;padding:13px 15px;display:flex;flex-direction:column;gap:9px}' +
      '.mep-uphead{display:flex;justify-content:space-between;align-items:center;gap:8px}' +
      '.mep-uphead b{font-size:13px;color:#0f172a}' +
      '.mep-upmeta{font-size:10px;color:#64748b}' +
      '.mep-sheetrow{display:flex;align-items:center;gap:8px;flex-wrap:wrap}' +
      '.mep-sheetrow label{font-size:10px;font-weight:800;color:#475569;text-transform:uppercase}' +
      '.mep-sheetrow select{flex:1;min-width:200px;height:34px;border:1px solid #cbd5e1;border-radius:8px;padding:0 10px;font-size:11px;font-weight:700;background:#fff;color:#0f172a}' +
      '.mep-btn{height:34px;border-radius:8px;padding:0 14px;font-size:11px;font-weight:800;border:0;cursor:pointer;display:inline-flex;align-items:center;gap:6px}' +
      '.mep-btn.blue{background:#1d4ed8;color:#fff}.mep-btn.blue:hover{background:#1e40af}' +
      '.mep-btn.indigo{background:#4338ca;color:#fff}.mep-btn.indigo:hover{background:#3730a3}' +
      '.mep-btn.green{background:#0f766e;color:#fff}.mep-btn.green:disabled{opacity:.4;cursor:not-allowed}' +
      '.mep-btn.dark{background:#0f172a;color:#fff}.mep-btn.dark:disabled{opacity:.35;cursor:not-allowed}' +
      '.mep-kpis{display:grid;grid-template-columns:repeat(5,1fr);gap:10px;margin-bottom:12px}' +
      '.mep-kpi{background:#fff;border:1px solid #e2e8f0;border-radius:10px;padding:11px 13px}' +
      '.mep-kpi small{display:block;font-size:10px;font-weight:800;color:#64748b;text-transform:uppercase}' +
      '.mep-kpi b{display:block;font-size:19px;font-weight:900;color:#0f172a;margin-top:3px}' +
      '.mep-kpi span{display:block;font-size:10px;color:#64748b;margin-top:2px}' +
      '.mep-kpi.bad b{color:#dc2626}.mep-kpi.ok b{color:#15803d}.mep-kpi.warn b{color:#b45309}' +
      '.mep-bar{background:#f8fafc;border:1px solid #e2e8f0;border-radius:10px 10px 0 0;padding:10px 14px;display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap}' +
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
      '.mep-pill{display:inline-flex;padding:3px 8px;border-radius:999px;font-size:9px;font-weight:900;white-space:nowrap}' +
      '.mep-pill.ok{background:#dcfce7;color:#15803d}.mep-pill.bad{background:#fee2e2;color:#dc2626}.mep-pill.warn{background:#fef3c7;color:#b45309}.mep-pill.info{background:#e0f2fe;color:#0369a1}' +
      '.mep-lot{display:inline-block;background:#eff6ff;border:1px solid #bfdbfe;color:#1e40af;border-radius:6px;padding:2px 7px;font-weight:800;font-size:10px}' +
      '.mep-lot.unk{background:#fef3c7;border-color:#fde68a;color:#92400e}' +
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
            '<div class="mep-title">⚖️ MAM vs ERP Sheet Matcher (Hazri &amp; Maal / Lot Audit)</div>' +
            '<div class="mep-sub">MAM aur ERP Excel upload karo, sheet/card select karo — har Employee Code match hokar Date-wise Hazri farak aur Maal (kg) farak sahi Lot No ke saath dikhega (jo pata nahi wo strictly "pata nahi" likha aayega).</div>' +
          '</div>' +
          '<div style="display:flex;gap:8px;flex-wrap:wrap">' +
            '<button class="mep-btn dark" id="mepCompareBtn" disabled>⚖️ Compare Sheets</button>' +
            '<button class="mep-btn green" id="mepExportBtn" disabled>⬇ Download Excel</button>' +
          '</div>' +
        '</div>' +

        '<div class="mep-upload-grid">' +
          '<div class="mep-upbox">' +
            '<div class="mep-uphead"><div><b>1️⃣ MAM Sheet (Excel / CSV)</b><div class="mep-upmeta" id="mepMamMeta">Abhi upload nahi hui</div></div>' +
              '<input type="file" id="mepMamInput" accept=".xlsx,.xls,.csv" hidden>' +
              '<button class="mep-btn blue" id="mepMamBtn" data-upload="1">⬆ Upload MAM</button>' +
            '</div>' +
            '<div class="mep-sheetrow"><label>MAM Sheet Select:</label><select id="mepMamSheetSel" disabled><option value="__ALL__">Pehle MAM file upload karo</option></select></div>' +
          '</div>' +
          '<div class="mep-upbox">' +
            '<div class="mep-uphead"><div><b>2️⃣ ERP Sheet (Excel / CSV)</b><div class="mep-upmeta" id="mepErpMeta">Abhi upload nahi hui</div></div>' +
              '<input type="file" id="mepErpInput" accept=".xlsx,.xls,.csv" hidden>' +
              '<button class="mep-btn indigo" id="mepErpBtn" data-upload="1">⬆ Upload ERP</button>' +
            '</div>' +
            '<div class="mep-sheetrow"><label>ERP Sheet Select:</label><select id="mepErpSheetSel" disabled><option value="__ALL__">Pehle ERP file upload karo</option></select></div>' +
          '</div>' +
        '</div>' +

        '<div class="mep-kpis">' +
          '<div class="mep-kpi"><small>Total Employees</small><b id="mepKpiEmp">0</b><span id="mepKpiEmpSub">Code matched summary</span></div>' +
          '<div class="mep-kpi" id="mepKpiHazriBox"><small>Hazri Farak (Employees)</small><b id="mepKpiHazri">0</b><span id="mepKpiHazriSub">MAM vs ERP total</span></div>' +
          '<div class="mep-kpi" id="mepKpiMaalBox"><small>Maal (kg) Farak (Employees)</small><b id="mepKpiMaal">0</b><span id="mepKpiMaalSub">Without adding Lot No</span></div>' +
          '<div class="mep-kpi" id="mepKpiDateBox"><small>Date-Wise Farak Entries</small><b id="mepKpiDates">0</b><span id="mepKpiDatesSub">Missing date &amp; lot details</span></div>' +
          '<div class="mep-kpi" id="mepKpiAlertBox"><small>Pata Nahi / Alerts</small><b id="mepKpiAlerts">0</b><span id="mepKpiAlertsSub">Blank code / ambiguous lot</span></div>' +
        '</div>' +

        '<div class="mep-bar">' +
          '<div class="mep-tabs">' +
            '<button class="mep-tbtn active" data-tab="summary">📋 Employee Summary</button>' +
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
              '<option value="matched">100% Matched</option>' +
            '</select>' +
            '<input id="mepSearch" type="text" placeholder="Search Code / Name / Lot No...">' +
          '</div>' +
        '</div>' +
        '<div class="mep-body" id="mepResults"></div>' +
      '</div>';

    uiState.filter = 'mismatch';

    if (q('mepMamBtn')) q('mepMamBtn').onclick = function () { var inp = q('mepMamInput'); if (inp) { inp.value = ''; inp.click(); } };
    if (q('mepErpBtn')) q('mepErpBtn').onclick = function () { var inp = q('mepErpInput'); if (inp) { inp.value = ''; inp.click(); } };
    if (q('mepMamInput')) q('mepMamInput').onchange = function (e) { if (e.target.files && e.target.files[0]) loadSideFile('mam', e.target.files[0]); };
    if (q('mepErpInput')) q('mepErpInput').onchange = function (e) { if (e.target.files && e.target.files[0]) loadSideFile('erp', e.target.files[0]); };

    if (q('mepMamSheetSel')) q('mepMamSheetSel').onchange = function () {
      uiState.mamSelectedSheet = this.value || '__ALL__';
      // Convenience: if ERP also has a sheet with matching card/sheet name, auto-select it ONLY if currently ALL or previous match, user can override anytime
      if (uiState.erpWb && uiState.mamSelectedSheet !== '__ALL__') {
        var idx = uiState.erpWb.SheetNames.indexOf(uiState.mamSelectedSheet);
        if (idx >= 0 && q('mepErpSheetSel')) {
          uiState.erpSelectedSheet = uiState.mamSelectedSheet;
          q('mepErpSheetSel').value = uiState.mamSelectedSheet;
        }
      }
      runCompareIfReady();
    };
    if (q('mepErpSheetSel')) q('mepErpSheetSel').onchange = function () {
      uiState.erpSelectedSheet = this.value || '__ALL__';
      runCompareIfReady();
    };

    if (q('mepCompareBtn')) q('mepCompareBtn').onclick = runCompareIfReady;
    if (q('mepExportBtn')) q('mepExportBtn').onclick = exportExcel;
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

  async function loadSideFile(side, file) {
    if (!file || typeof XLSX === 'undefined') return;
    try {
      var buf = await file.arrayBuffer();
      var wb = XLSX.read(new Uint8Array(buf), { type: 'array', cellDates: false });
      var names = wb.SheetNames || [];
      if (side === 'mam') {
        uiState.mamFile = file;
        uiState.mamWb = wb;
        uiState.mamSelectedSheet = names.length > 1 ? names[0] : '__ALL__';
        if (q('mepMamMeta')) q('mepMamMeta').textContent = file.name + ' · ' + names.length + ' sheet(s)';
        populateSheetSelect(q('mepMamSheetSel'), names, uiState.mamSelectedSheet);
      } else {
        uiState.erpFile = file;
        uiState.erpWb = wb;
        if (uiState.mamSelectedSheet && uiState.mamSelectedSheet !== '__ALL__' && names.indexOf(uiState.mamSelectedSheet) >= 0) {
          uiState.erpSelectedSheet = uiState.mamSelectedSheet;
        } else {
          uiState.erpSelectedSheet = names.length > 1 ? names[0] : '__ALL__';
        }
        if (q('mepErpMeta')) q('mepErpMeta').textContent = file.name + ' · ' + names.length + ' sheet(s)';
        populateSheetSelect(q('mepErpSheetSel'), names, uiState.erpSelectedSheet);
      }
      if (q('mepCompareBtn')) q('mepCompareBtn').disabled = !(uiState.mamWb && uiState.erpWb);
      runCompareIfReady();
    } catch (err) {
      console.error(err);
      alert(side.toUpperCase() + ' file read nahi ho payi: ' + (err && err.message ? err.message : String(err)));
    }
  }

  function populateSheetSelect(sel, names, chosen) {
    if (!sel) return;
    var html = '<option value="__ALL__">All Sheets Combined (' + names.length + ' sheets)</option>';
    names.forEach(function (n) {
      html += '<option value="' + esc(n) + '">' + esc(n) + '</option>';
    });
    sel.innerHTML = html;
    sel.value = chosen || '__ALL__';
    sel.disabled = false;
  }

  function runCompareIfReady() {
    if (!uiState.mamWb || !uiState.erpWb) { render(); return; }
    try {
      uiState.result = reconcileWorkbooks(uiState.mamWb, uiState.erpWb, {
        XLSX: XLSX,
        mamSheet: uiState.mamSelectedSheet,
        erpSheet: uiState.erpSelectedSheet
      });
      if (q('mepExportBtn')) q('mepExportBtn').disabled = false;
      render();
    } catch (err) {
      console.error(err);
      var box = q('mepResults');
      if (box) box.innerHTML = '<div class="mep-empty"><div>⚠️</div><b>Compare error</b><span>' + esc(err && err.message ? err.message : String(err)) + '</span></div>';
    }
  }

  function exportExcel() {
    if (!uiState.result || typeof XLSX === 'undefined') return;
    var wb = buildExportWorkbook(uiState.result, XLSX);
    if (!wb) return;
    XLSX.writeFile(wb, 'MAM_vs_ERP_Match_Report.xlsx');
  }

  function statusBadge(st) {
    if (st === 'MATCHED') return '<span class="mep-pill ok">MATCHED</span>';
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
    var res = uiState.result;

    if (!res) {
      box.innerHTML = '<div class="mep-empty"><div style="font-size:36px">⚖️</div><b>MAM aur ERP dono sheets upload karo</b><span>Dono files upload hone ke baad har sheet/card choose karke Hazri, Maal (kg) aur exact missing Lot No dekh sakte ho.</span></div>';
      return;
    }

    var sm = res.summary;
    if (q('mepKpiEmp')) q('mepKpiEmp').textContent = String(sm.totalEmployees);
    if (q('mepKpiEmpSub')) q('mepKpiEmpSub').textContent = sm.matchedClean + ' exact match · ' + sm.onlyMamCount + ' sirf MAM · ' + sm.onlyErpCount + ' sirf ERP';
    if (q('mepKpiHazri')) q('mepKpiHazri').textContent = String(sm.hazriMismatchCount);
    if (q('mepKpiHazriSub')) q('mepKpiHazriSub').textContent = 'MAM ' + fmtNum(sm.totalMamHazri) + ' vs ERP ' + fmtNum(sm.totalErpHazri);
    if (q('mepKpiMaal')) q('mepKpiMaal').textContent = String(sm.maalMismatchCount);
    if (q('mepKpiMaalSub')) q('mepKpiMaalSub').textContent = 'MAM ' + fmtNum(sm.totalMamMaal) + ' kg vs ERP ' + fmtNum(sm.totalErpMaal) + ' kg';
    if (q('mepKpiDates')) q('mepKpiDates').textContent = String(sm.dateDiffCount);
    if (q('mepKpiAlerts')) q('mepKpiAlerts').textContent = String(sm.ambiguousRowCount);

    var srch = uiState.search;
    if (uiState.tab === 'summary') {
      var list = res.employees.filter(function (e) {
        if (srch && [e.code, e.name, e.erpName, e.missedLotsList.join(' ')].join(' ').toLowerCase().indexOf(srch) < 0) return false;
        if (uiState.filter === 'mismatch') return e.status !== 'MATCHED';
        if (uiState.filter === 'hazri') return e.hazriDiffDates.length > 0;
        if (uiState.filter === 'maal') return e.maalDiffDates.length > 0;
        if (uiState.filter === 'onlyone') return e.status === 'ONLY_MAM' || e.status === 'ONLY_ERP';
        if (uiState.filter === 'matched') return e.status === 'MATCHED';
        return true;
      });
      if (!list.length) {
        box.innerHTML = '<div class="mep-empty"><div>✅</div><b>Is filter me koi mismatch nahi mila</b></div>';
        return;
      }
      var html = '<table class="mep-tbl"><thead><tr><th>Code</th><th>Employee</th><th>MAM Hazri</th><th>ERP Hazri</th><th>Hazri Farak (Date)</th><th>MAM Maal (kg)</th><th>ERP Maal (kg)</th><th>Maal Farak &amp; Lot No</th><th>Status</th></tr></thead><tbody>';
      list.forEach(function (e) {
        var rc = (e.status === 'BOTH_MISMATCH' || e.status === 'MAAL_MISMATCH') ? 'bad' : (e.status !== 'MATCHED' ? 'warn' : '');
        var hNote = e.hazriDiffDates.length
          ? e.hazriDiffDates.map(function (d) { return '<div><b>D' + d.dateNum + ':</b> ' + esc(d.whatMissed) + '</div>'; }).join('')
          : '<span style="color:#15803d;font-weight:700">Same (' + fmtNum(e.mamHazri) + ')</span>';
        var mNote = e.maalDiffDates.length
          ? e.maalDiffDates.map(function (d) {
              var isUnk = d.lotNo === 'pata nahi';
              return '<div style="margin-bottom:4px"><b>D' + d.dateNum + ':</b> ' + esc(d.whatMissed) + ' <span class="mep-lot ' + (isUnk ? 'unk' : '') + '">Lot: ' + esc(d.lotNo) + '</span>' +
                (d.lotNote ? '<div style="font-size:10px;color:#64748b">' + esc(d.lotNote) + '</div>' : '') + '</div>';
            }).join('')
          : '<span style="color:#15803d;font-weight:700">Same (' + fmtNum(e.mamMaal) + ' kg)</span>';
        html += '<tr class="' + rc + '">' +
          '<td><b>' + esc(e.code) + '</b></td>' +
          '<td><b>' + esc(e.name) + '</b>' + (e.nameMismatch ? '<div style="font-size:10px;color:#b45309">ERP Name: ' + esc(e.erpName) + '</div>' : '') + '</td>' +
          '<td>' + fmtNum(e.mamHazri) + '</td><td>' + fmtNum(e.erpHazri) + '</td><td>' + hNote + '</td>' +
          '<td>' + fmtNum(e.mamMaal) + ' kg</td><td>' + fmtNum(e.erpMaal) + ' kg</td><td>' + mNote + '</td>' +
          '<td>' + statusBadge(e.status) + '</td></tr>';
      });
      html += '</tbody></table>';
      box.innerHTML = html;
      return;
    }

    if (uiState.tab === 'datediff') {
      var diffs = res.dateDiffs.filter(function (d) {
        if (srch && [d.code, d.name, d.dateLabel, d.whatMissed, d.lotNo].join(' ').toLowerCase().indexOf(srch) < 0) return false;
        if (uiState.filter === 'hazri') return d.type === 'Hazri';
        if (uiState.filter === 'maal') return d.type === 'Maal (kg)';
        return true;
      });
      if (!diffs.length) {
        box.innerHTML = '<div class="mep-empty"><div>✅</div><b>Koi Date-Wise farak nahi hai</b></div>';
        return;
      }
      var dHtml = '<table class="mep-tbl"><thead><tr><th>Code</th><th>Employee</th><th>Check</th><th>Date</th><th>MAM</th><th>ERP</th><th>Farak</th><th>Kya Chhoota</th><th>Lot No</th></tr></thead><tbody>';
      diffs.forEach(function (d) {
        var isUnk = d.lotNo === 'pata nahi';
        dHtml += '<tr class="' + (d.type === 'Maal (kg)' ? 'bad' : 'warn') + '">' +
          '<td><b>' + esc(d.code) + '</b></td>' +
          '<td><b>' + esc(d.name) + '</b></td>' +
          '<td><span class="mep-pill ' + (d.type === 'Maal (kg)' ? 'bad' : 'warn') + '">' + esc(d.type) + '</span></td>' +
          '<td><b>' + esc(d.dateLabel) + '</b></td>' +
          '<td>' + esc(d.mamDisplay) + '</td>' +
          '<td>' + esc(d.erpDisplay) + '</td>' +
          '<td style="font-weight:900">' + esc(d.diffDisplay) + '</td>' +
          '<td><b>' + esc(d.whatMissed) + '</b>' + (d.lotNote ? '<div style="font-size:10px;color:#64748b">' + esc(d.lotNote) + '</div>' : '') + '</td>' +
          '<td>' + (d.lotNo === '—' ? '—' : '<span class="mep-lot ' + (isUnk ? 'unk' : '') + '">' + esc(d.lotNo) + '</span>') + '</td>' +
        '</tr>';
      });
      dHtml += '</tbody></table>';
      box.innerHTML = dHtml;
      return;
    }

    // Diagnostics / Pata Nahi tab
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
    listWorkbookSheets: listWorkbookSheets,
    parseSingleWorksheet: parseSingleWorksheet,
    compareMamVsErp: compareMamVsErp,
    reconcileWorkbooks: reconcileWorkbooks,
    reconcileBuffers: reconcileBuffers,
    buildExportWorkbook: buildExportWorkbook,
    resolveMissingErpLot: resolveMissingErpLot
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
