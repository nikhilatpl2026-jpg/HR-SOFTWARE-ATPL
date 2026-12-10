/**
 * ATPL EPFO ECR & ESIC Monthly Contribution Challan Practice Simulator (V1.0)
 * OFFLINE TRAINING ONLY — Does NOT call any government API or transmit any data.
 * Stores all simulator data strictly in browser localStorage under ATPL_SIM_V1_* keys.
 */
(function (root) {
  'use strict';

  var MODULE_VERSION = '2026.12.10-epfo-esic-simulator-v1';
  if (root.__ATPL_EPFO_ESIC_SIMULATOR__ === MODULE_VERSION) return;
  root.__ATPL_EPFO_ESIC_SIMULATOR__ = MODULE_VERSION;

  var STORAGE_KEYS = {
    MASTER: 'ATPL_SIM_V1_MASTER',
    ESIC: 'ATPL_SIM_V1_ESIC',
    EPF: 'ATPL_SIM_V1_EPF',
    FILED: 'ATPL_SIM_V1_FILED',
    UI: 'ATPL_SIM_V1_UI'
  };

  var NOTICE_TEXT = 'PRACTICE SIMULATOR, not a government portal';

  var ESIC_HEADERS = [
    'IP Number',
    'Name',
    'Date of Birth',
    'Aadhaar',
    'Date of Joining',
    'Date of Exit',
    'Days',
    'Total Wages',
    'Employee 0.75%',
    'Employer 3.25%'
  ];

  var EPF_HEADERS = [
    'UAN',
    'Member Name',
    'Gross Wages',
    'EPF Wages',
    'EPS Wages',
    'EDLI Wages',
    'EPF Contribution',
    'EPS Contribution',
    'EDLI Contribution',
    'Admin Charges',
    'NCP Days',
    'Refund of Advances'
  ];

  var MONTHS = [
    { value: 1, label: 'January' },
    { value: 2, label: 'February' },
    { value: 3, label: 'March' },
    { value: 4, label: 'April' },
    { value: 5, label: 'May' },
    { value: 6, label: 'June' },
    { value: 7, label: 'July' },
    { value: 8, label: 'August' },
    { value: 9, label: 'September' },
    { value: 10, label: 'October' },
    { value: 11, label: 'November' },
    { value: 12, label: 'December' }
  ];

  var ESIC_CONTRIB_TYPES = [
    { value: 'MC', label: 'Monthly Contribution (MC)' },
    { value: 'SC', label: 'Supplementary Contribution (SC)' }
  ];

  var EPS_CEILING = 15000;

  function getStorage() {
    try {
      return root.localStorage || null;
    } catch (_) {
      return null;
    }
  }

  function safeParse(raw, fallback) {
    try {
      var p = JSON.parse(raw);
      return p !== null && p !== undefined ? p : fallback;
    } catch (_) {
      return fallback;
    }
  }

  function loadStorage(key, fallback) {
    var ls = getStorage();
    if (!ls) return fallback;
    var raw = ls.getItem(key);
    return raw ? safeParse(raw, fallback) : fallback;
  }

  function saveStorage(key, val) {
    var ls = getStorage();
    if (!ls) return;
    try {
      ls.setItem(key, JSON.stringify(val));
    } catch (_) {}
  }

  function escapeHtml(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function pad2(n) {
    return n < 10 ? '0' + n : String(n);
  }

  function daysInMonth(year, month) {
    return new Date(Number(year), Number(month), 0).getDate();
  }

  function monthLabel(m) {
    var found = MONTHS.find(function (x) { return x.value === Number(m); });
    return found ? found.label : String(m);
  }

  function normalizeText(v) {
    return String(v == null ? '' : v).trim().replace(/\s+/g, ' ').toUpperCase();
  }

  function normalizeDate(val) {
    if (val === null || val === undefined) return null;
    if (typeof val === 'number' && isFinite(val) && val > 10000 && val < 90000) {
      var utcDays = Math.floor(val - 25569);
      var dObj = new Date(utcDays * 86400 * 1000);
      if (!isNaN(dObj.getTime())) {
        return dObj.getUTCFullYear() + '-' + pad2(dObj.getUTCMonth() + 1) + '-' + pad2(dObj.getUTCDate());
      }
    }
    var s = String(val).trim();
    if (!s) return null;
    var mIso = s.match(/^(\d{4})[-\/](\d{1,2})[-\/](\d{1,2})$/);
    if (mIso) {
      var y1 = Number(mIso[1]), mo1 = Number(mIso[2]), d1 = Number(mIso[3]);
      var dt1 = new Date(Date.UTC(y1, mo1 - 1, d1));
      if (dt1.getUTCFullYear() === y1 && dt1.getUTCMonth() === mo1 - 1 && dt1.getUTCDate() === d1) {
        return y1 + '-' + pad2(mo1) + '-' + pad2(d1);
      }
      return null;
    }
    var mDmy = s.match(/^(\d{1,2})[-\/](\d{1,2})[-\/](\d{4})$/);
    if (mDmy) {
      var d2 = Number(mDmy[1]), mo2 = Number(mDmy[2]), y2 = Number(mDmy[3]);
      var dt2 = new Date(Date.UTC(y2, mo2 - 1, d2));
      if (dt2.getUTCFullYear() === y2 && dt2.getUTCMonth() === mo2 - 1 && dt2.getUTCDate() === d2) {
        return y2 + '-' + pad2(mo2) + '-' + pad2(d2);
      }
      return null;
    }
    return null;
  }

  function isStrictly12Digits(raw) {
    return /^\d{12}$/.test(String(raw == null ? '' : raw));
  }

  function parseStrictNumber(raw) {
    var s = String(raw == null ? '' : raw).trim();
    if (!s) return { empty: true, valid: false, value: NaN };
    if (!/^-?\d+(\.\d+)?$/.test(s)) return { empty: false, valid: false, value: NaN };
    var n = Number(s);
    if (!isFinite(n)) return { empty: false, valid: false, value: NaN };
    return { empty: false, valid: true, value: n };
  }

  function matchesRate(wage, contrib, rate) {
    if (wage === 0) return contrib === 0;
    var exact = wage * rate;
    return (
      contrib === Math.round(exact) ||
      contrib === Math.ceil(exact) ||
      contrib === Math.floor(exact)
    );
  }

  function formatINR(num) {
    var n = Number(num || 0);
    return '₹' + n.toLocaleString('en-IN', { maximumFractionDigits: 2 });
  }

  function getSampleMaster() {
    return [
      { ipNumber: '310900100001', uan: '100900100001', name: 'AARAV SHARMA', dob: '1992-04-12', aadhaar: '410900100001', doj: '2022-01-10', gross: 18000, epfWage: 12000 },
      { ipNumber: '310900100002', uan: '100900100002', name: 'PRIYA VERMA', dob: '1994-08-23', aadhaar: '410900100002', doj: '2022-06-01', gross: 15000, epfWage: 11000 },
      { ipNumber: '310900100003', uan: '100900100003', name: 'ROHIT YADAV', dob: '1990-11-05', aadhaar: '410900100003', doj: '2021-03-15', gross: 20500, epfWage: 16000 },
      { ipNumber: '310900100004', uan: '100900100004', name: 'SUNITA DEVI', dob: '1989-02-19', aadhaar: '410900100004', doj: '2020-09-01', gross: 14000, epfWage: 10500 },
      { ipNumber: '310900100005', uan: '100900100005', name: 'MANOJ KUMAR', dob: '1991-07-30', aadhaar: '410900100005', doj: '2023-02-12', gross: 19200, epfWage: 14500 },
      { ipNumber: '310900100006', uan: '100900100006', name: 'KAVITA PATEL', dob: '1995-12-03', aadhaar: '410900100006', doj: '2023-08-20', gross: 13500, epfWage: 10000 },
      { ipNumber: '310900100007', uan: '100900100007', name: 'VIKASH SINGH', dob: '1993-05-14', aadhaar: '410900100007', doj: '2024-01-05', gross: 16800, epfWage: 12500 },
      { ipNumber: '310900100008', uan: '100900100008', name: 'NEHA GUPTA', dob: '1996-09-21', aadhaar: '410900100008', doj: '2024-04-01', gross: 17500, epfWage: 13000 },
      { ipNumber: '310900100009', uan: '100900100009', name: 'DEEPAK MISHRA', dob: '1988-01-17', aadhaar: '410900100009', doj: '2019-11-11', gross: 15600, epfWage: 11500 },
      { ipNumber: '310900100010', uan: '100900100010', name: 'ANITA RANI', dob: '1997-03-08', aadhaar: '410900100010', doj: '2025-01-15', gross: 12800, epfWage: 9500 }
    ];
  }

  function getSampleEsicRows(month, year, withErrors) {
    var dim = daysInMonth(year || 2026, month || 10);
    var master = getSampleMaster();
    var rows = master.map(function (m, idx) {
      var days = idx === 9 ? Math.max(1, dim - 4) : dim;
      var wages = m.gross;
      return {
        ipNumber: m.ipNumber,
        name: m.name,
        dob: m.dob,
        aadhaar: m.aadhaar,
        doj: m.doj,
        doe: '',
        days: String(days),
        totalWages: String(wages),
        eeContrib: String(Math.round(wages * 0.0075)),
        erContrib: String(Math.round(wages * 0.0325))
      };
    });
    if (withErrors) {
      rows[1].ipNumber = '31090010AB02'; // letters in IP
      rows[2].ipNumber = rows[0].ipNumber; // duplicate IP
      rows[3].name = 'SUNITA WRONG'; // master mismatch
      rows[4].days = String(dim + 3); // days > month days
      rows[5].totalWages = '-1200'; // negative wage
      rows[6].eeContrib = '999'; // contribution mismatch
      rows[7].aadhaar = '12345'; // invalid aadhaar
      rows[8].doe = '2018-01-05'; // exit before joining & outside month
      rows[9].days = String(dim);
      rows[9].totalWages = '0';
      rows[9].eeContrib = '0';
      rows[9].erContrib = '0'; // days worked with zero wages
    }
    return rows;
  }

  function getSampleEpfRows(month, year, withErrors) {
    var master = getSampleMaster();
    var rows = master.map(function (m, idx) {
      var epfWage = m.epfWage;
      var epsWage = Math.min(epfWage, EPS_CEILING);
      var edliWage = Math.min(epfWage, EPS_CEILING);
      var ncp = idx === 9 ? 2 : 0;
      return {
        uan: m.uan,
        memberName: m.name,
        grossWages: String(m.gross),
        epfWages: String(epfWage),
        epsWages: String(epsWage),
        edliWages: String(edliWage),
        epfContrib: String(Math.round(epfWage * 0.12)),
        epsContrib: String(Math.round(epsWage * 0.0833)),
        edliContrib: String(Math.round(edliWage * 0.005)),
        adminCharges: String(Math.round(epfWage * 0.005)),
        ncpDays: String(ncp),
        refundOfAdvances: '0'
      };
    });
    if (withErrors) {
      var dim = daysInMonth(year || 2026, month || 10);
      rows[1].uan = '10090010 002'; // space in UAN
      rows[2].uan = rows[0].uan; // duplicate UAN
      rows[3].memberName = 'WRONG MASTER NAME'; // name mismatch
      rows[4].ncpDays = String(dim + 2); // days > days in month
      rows[5].epfWages = '-5000'; // negative wage
      rows[6].epfContrib = '4500'; // contribution mismatch
      rows[7].epsWages = '18500'; // above 15,000 ceiling
      rows[8].grossWages = '0';
      rows[8].epfWages = '0';
      rows[8].epsWages = '0';
      rows[8].edliWages = '0';
      rows[8].epfContrib = '0';
      rows[8].epsContrib = '0';
      rows[8].edliContrib = '0';
      rows[8].adminCharges = '0';
      rows[8].ncpDays = '0'; // days worked (dim > 0) with zero wages
      rows[9].ncpDays = ''; // blank mandatory field
    }
    return rows;
  }

  function parseCsvLine(line) {
    var out = [];
    var cur = '';
    var inQuotes = false;
    for (var i = 0; i < line.length; i++) {
      var ch = line[i];
      if (ch === '"') {
        if (inQuotes && line[i + 1] === '"') {
          cur += '"';
          i++;
        } else {
          inQuotes = !inQuotes;
        }
      } else if (ch === ',' && !inQuotes) {
        out.push(cur);
        cur = '';
      } else {
        cur += ch;
      }
    }
    out.push(cur);
    return out;
  }

  function parseEsicFileContent(fileName, content, XLSXLib) {
    var extMatch = String(fileName || '').toLowerCase().match(/\.([a-z0-9]+)$/);
    var ext = extMatch ? extMatch[1] : '';
    var fatalErrors = [];
    var rows = [];
    var rawRowErrors = {};

    if (!ext || (ext !== 'csv' && ext !== 'xlsx' && ext !== 'xls')) {
      fatalErrors.push('Wrong file type ".' + (ext || 'unknown') + '": ESIC upload accepts only .csv, .xlsx, or .xls files.');
      return { ok: false, fatalErrors: fatalErrors, rows: [], rawRowErrors: rawRowErrors };
    }

    var matrix = [];
    if (ext === 'csv') {
      var text = typeof content === 'string' ? content : '';
      var lines = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n').filter(function (l) {
        return l.trim() !== '';
      });
      if (!lines.length) {
        fatalErrors.push('Uploaded CSV file is empty.');
        return { ok: false, fatalErrors: fatalErrors, rows: [], rawRowErrors: rawRowErrors };
      }
      var firstLine = lines[0];
      if (firstLine.indexOf('#~#') >= 0 || (firstLine.indexOf(',') < 0 && (firstLine.indexOf(';') >= 0 || firstLine.indexOf('\t') >= 0 || firstLine.indexOf('|') >= 0))) {
        fatalErrors.push('Wrong delimiter: ESIC CSV must use comma (,) as delimiter.');
        return { ok: false, fatalErrors: fatalErrors, rows: [], rawRowErrors: rawRowErrors };
      }
      matrix = lines.map(parseCsvLine);
    } else {
      var xlsx = XLSXLib || root.XLSX;
      if (!xlsx) {
        fatalErrors.push('Excel parser unavailable in this environment. Please upload a .csv file.');
        return { ok: false, fatalErrors: fatalErrors, rows: [], rawRowErrors: rawRowErrors };
      }
      try {
        var wb = xlsx.read(content, { type: typeof content === 'string' ? 'binary' : 'array' });
        var sheetName = wb.SheetNames[0];
        if (!sheetName) {
          fatalErrors.push('Excel workbook contains no sheets.');
          return { ok: false, fatalErrors: fatalErrors, rows: [], rawRowErrors: rawRowErrors };
        }
        matrix = xlsx.utils.sheet_to_json(wb.Sheets[sheetName], { header: 1, defval: '', raw: true });
        matrix = matrix.filter(function (r) {
          return Array.isArray(r) && r.some(function (c) { return String(c == null ? '' : c).trim() !== ''; });
        });
      } catch (err) {
        fatalErrors.push('Failed to read Excel file: ' + (err && err.message ? err.message : 'corrupt or invalid file'));
        return { ok: false, fatalErrors: fatalErrors, rows: [], rawRowErrors: rawRowErrors };
      }
    }

    if (!matrix.length) {
      fatalErrors.push('Uploaded file has no rows.');
      return { ok: false, fatalErrors: fatalErrors, rows: [], rawRowErrors: rawRowErrors };
    }

    var header = matrix[0].map(function (c) { return String(c == null ? '' : c).trim(); });
    var looksLikeData = isStrictly12Digits(header[0]);
    if (looksLikeData) {
      fatalErrors.push('Header row missing: File must begin with exact header columns (' + ESIC_HEADERS.join(', ') + ').');
      return { ok: false, fatalErrors: fatalErrors, rows: [], rawRowErrors: rawRowErrors };
    }
    if (header.length !== ESIC_HEADERS.length) {
      fatalErrors.push('Header missing or wrong column count: Expected ' + ESIC_HEADERS.length + ' columns (' + ESIC_HEADERS.join(', ') + '), found ' + header.length + '.');
      return { ok: false, fatalErrors: fatalErrors, rows: [], rawRowErrors: rawRowErrors };
    }
    var headerOrderMismatch = [];
    for (var hi = 0; hi < ESIC_HEADERS.length; hi++) {
      if (normalizeText(header[hi]) !== normalizeText(ESIC_HEADERS[hi])) {
        headerOrderMismatch.push('Col ' + (hi + 1) + ' expected "' + ESIC_HEADERS[hi] + '" but found "' + (header[hi] || '(blank)') + '"');
      }
    }
    if (headerOrderMismatch.length) {
      fatalErrors.push('Header missing or in wrong order: ' + headerOrderMismatch.join('; ') + '.');
      return { ok: false, fatalErrors: fatalErrors, rows: [], rawRowErrors: rawRowErrors };
    }

    for (var ri = 1; ri < matrix.length; ri++) {
      var rawCols = matrix[ri];
      var rowNum = ri;
      if (rawCols.length !== ESIC_HEADERS.length) {
        rawRowErrors[rowNum] = rawRowErrors[rowNum] || [];
        rawRowErrors[rowNum].push('Row has ' + rawCols.length + ' columns (expected ' + ESIC_HEADERS.length + ' columns — ' + (rawCols.length < ESIC_HEADERS.length ? 'missing' : 'extra') + ' columns).');
      }
      var dobNorm = normalizeDate(rawCols[2]);
      var dojNorm = normalizeDate(rawCols[4]);
      var doeNorm = normalizeDate(rawCols[5]);
      rows.push({
        ipNumber: rawCols[0] == null ? '' : String(rawCols[0]),
        name: rawCols[1] == null ? '' : String(rawCols[1]).trim(),
        dob: dobNorm !== null ? dobNorm : String(rawCols[2] == null ? '' : rawCols[2]).trim(),
        aadhaar: rawCols[3] == null ? '' : String(rawCols[3]),
        doj: dojNorm !== null ? dojNorm : String(rawCols[4] == null ? '' : rawCols[4]).trim(),
        doe: doeNorm !== null ? doeNorm : String(rawCols[5] == null ? '' : rawCols[5]).trim(),
        days: rawCols[6] == null ? '' : String(rawCols[6]).trim(),
        totalWages: rawCols[7] == null ? '' : String(rawCols[7]).trim(),
        eeContrib: rawCols[8] == null ? '' : String(rawCols[8]).trim(),
        erContrib: rawCols[9] == null ? '' : String(rawCols[9]).trim()
      });
    }

    return { ok: fatalErrors.length === 0, fatalErrors: fatalErrors, rows: rows, rawRowErrors: rawRowErrors };
  }

  function parseEpfEcrText(fileName, text) {
    var extMatch = String(fileName || '').toLowerCase().match(/\.([a-z0-9]+)$/);
    var ext = extMatch ? extMatch[1] : '';
    var fatalErrors = [];
    var rows = [];
    var rawRowErrors = {};

    if (!ext || ext !== 'txt') {
      fatalErrors.push('Wrong file type ".' + (ext || 'unknown') + '": EPFO ECR upload requires a .txt file.');
      return { ok: false, fatalErrors: fatalErrors, rows: [], rawRowErrors: rawRowErrors };
    }

    var lines = String(text || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n').filter(function (l) {
      return l.trim() !== '';
    });
    if (!lines.length) {
      fatalErrors.push('Uploaded ECR .txt file is empty.');
      return { ok: false, fatalErrors: fatalErrors, rows: [], rawRowErrors: rawRowErrors };
    }

    var firstLine = lines[0];
    if (firstLine.indexOf('#~#') < 0) {
      fatalErrors.push('Wrong delimiter: EPFO ECR file must use "#~#" delimiter between fields.');
      return { ok: false, fatalErrors: fatalErrors, rows: [], rawRowErrors: rawRowErrors };
    }

    var headerCols = firstLine.split('#~#').map(function (c) { return c.trim(); });
    if (isStrictly12Digits(headerCols[0])) {
      fatalErrors.push('Header row missing: ECR file must begin with the 12-column header row (' + EPF_HEADERS.join('#~#') + ').');
      return { ok: false, fatalErrors: fatalErrors, rows: [], rawRowErrors: rawRowErrors };
    }
    if (headerCols.length !== EPF_HEADERS.length) {
      fatalErrors.push('Header missing or wrong column count: Expected ' + EPF_HEADERS.length + ' fields, found ' + headerCols.length + '.');
      return { ok: false, fatalErrors: fatalErrors, rows: [], rawRowErrors: rawRowErrors };
    }
    var headerMismatches = [];
    for (var hi = 0; hi < EPF_HEADERS.length; hi++) {
      if (normalizeText(headerCols[hi]) !== normalizeText(EPF_HEADERS[hi])) {
        headerMismatches.push('Col ' + (hi + 1) + ' expected "' + EPF_HEADERS[hi] + '" but found "' + (headerCols[hi] || '(blank)') + '"');
      }
    }
    if (headerMismatches.length) {
      fatalErrors.push('Header missing or in wrong order: ' + headerMismatches.join('; ') + '.');
      return { ok: false, fatalErrors: fatalErrors, rows: [], rawRowErrors: rawRowErrors };
    }

    for (var ri = 1; ri < lines.length; ri++) {
      var line = lines[ri];
      var rowNum = ri;
      if (line.indexOf('#~#') < 0) {
        rawRowErrors[rowNum] = rawRowErrors[rowNum] || [];
        rawRowErrors[rowNum].push('Wrong delimiter in row: expected "#~#" delimiter.');
      }
      var cols = line.split('#~#');
      if (cols.length !== EPF_HEADERS.length) {
        rawRowErrors[rowNum] = rawRowErrors[rowNum] || [];
        rawRowErrors[rowNum].push('Row has ' + cols.length + ' columns (expected ' + EPF_HEADERS.length + ' columns — ' + (cols.length < EPF_HEADERS.length ? 'missing' : 'extra') + ' columns).');
      }
      rows.push({
        uan: cols[0] == null ? '' : String(cols[0]),
        memberName: cols[1] == null ? '' : String(cols[1]).trim(),
        grossWages: cols[2] == null ? '' : String(cols[2]).trim(),
        epfWages: cols[3] == null ? '' : String(cols[3]).trim(),
        epsWages: cols[4] == null ? '' : String(cols[4]).trim(),
        edliWages: cols[5] == null ? '' : String(cols[5]).trim(),
        epfContrib: cols[6] == null ? '' : String(cols[6]).trim(),
        epsContrib: cols[7] == null ? '' : String(cols[7]).trim(),
        edliContrib: cols[8] == null ? '' : String(cols[8]).trim(),
        adminCharges: cols[9] == null ? '' : String(cols[9]).trim(),
        ncpDays: cols[10] == null ? '' : String(cols[10]).trim(),
        refundOfAdvances: cols[11] == null ? '' : String(cols[11]).trim()
      });
    }

    return { ok: fatalErrors.length === 0, fatalErrors: fatalErrors, rows: rows, rawRowErrors: rawRowErrors };
  }

  function validateEsic(opts) {
    var month = Number(opts.month);
    var year = Number(opts.year);
    var contributionType = opts.contributionType || 'MC';
    var rows = Array.isArray(opts.rows) ? opts.rows : [];
    var master = Array.isArray(opts.master) ? opts.master : [];
    var filedList = Array.isArray(opts.filedList) ? opts.filedList : [];
    var fileErrors = Array.isArray(opts.fileErrors) ? opts.fileErrors.slice() : [];
    var rawRowErrors = opts.rawRowErrors || {};

    var dim = daysInMonth(year, month);
    var mLabel = monthLabel(month) + ' ' + year;
    var globalErrors = fileErrors.slice();

    var existingFiled = filedList.find(function (f) {
      return f.module === 'ESIC' && Number(f.month) === month && Number(f.year) === year && (f.contributionType || 'MC') === contributionType;
    });
    if (existingFiled) {
      globalErrors.push('Month already filed: ESIC ' + contributionType + ' for ' + mLabel + ' was already filed under Challan ' + existingFiled.challanNumber + '.');
    }

    if (!rows.length && !globalErrors.length) {
      globalErrors.push('No insured person rows present to validate.');
    }

    var masterByIp = {};
    master.forEach(function (m) {
      if (m && m.ipNumber) masterByIp[String(m.ipNumber).trim()] = m;
    });

    var seenIpRow = {};
    var results = [];
    var passedCount = 0;
    var failedCount = 0;

    rows.forEach(function (row, idx) {
      var rowNum = idx + 1;
      var reasons = (rawRowErrors[rowNum] || []).slice();

      var mandatoryChecks = [
        ['IP Number', row.ipNumber],
        ['Name', row.name],
        ['Date of Birth', row.dob],
        ['Aadhaar', row.aadhaar],
        ['Date of Joining', row.doj],
        ['Days', row.days],
        ['Total Wages', row.totalWages],
        ['Employee 0.75%', row.eeContrib],
        ['Employer 3.25%', row.erContrib]
      ];
      mandatoryChecks.forEach(function (pair) {
        if (String(pair[1] == null ? '' : pair[1]).trim() === '') {
          reasons.push('Blank mandatory field: "' + pair[0] + '" is required.');
        }
      });

      var rawIp = String(row.ipNumber == null ? '' : row.ipNumber);
      if (rawIp.trim() !== '') {
        if (/\s/.test(rawIp) || /[a-zA-Z]/.test(rawIp) || !/^\d{12}$/.test(rawIp)) {
          reasons.push('IP Number "' + rawIp + '" must be exactly 12 digits with no letters or spaces.');
        } else {
          if (seenIpRow[rawIp]) {
            reasons.push('Duplicate IP Number "' + rawIp + '" in file (already appears in Row ' + seenIpRow[rawIp] + ').');
          } else {
            seenIpRow[rawIp] = rowNum;
          }
        }
      }

      var rawAadhaar = String(row.aadhaar == null ? '' : row.aadhaar);
      if (rawAadhaar.trim() !== '' && (!/^\d{12}$/.test(rawAadhaar))) {
        reasons.push('Aadhaar "' + rawAadhaar + '" is missing or not 12 digits.');
      }

      var dobNorm = normalizeDate(row.dob);
      if (String(row.dob || '').trim() !== '' && !dobNorm) {
        reasons.push('Date of Birth "' + row.dob + '" is not a valid date (use YYYY-MM-DD or DD/MM/YYYY).');
      }

      var dojNorm = normalizeDate(row.doj);
      if (String(row.doj || '').trim() !== '' && !dojNorm) {
        reasons.push('Date of Joining "' + row.doj + '" is not a valid date (use YYYY-MM-DD or DD/MM/YYYY).');
      }

      var doeRaw = String(row.doe == null ? '' : row.doe).trim();
      if (doeRaw !== '') {
        var doeNorm = normalizeDate(doeRaw);
        if (!doeNorm) {
          reasons.push('Date of Exit "' + doeRaw + '" is not a valid date.');
        } else {
          if (dojNorm && doeNorm < dojNorm) {
            reasons.push('Date of Exit (' + doeNorm + ') cannot be before Date of Joining (' + dojNorm + ').');
          }
          var parts = doeNorm.split('-');
          if (Number(parts[0]) !== year || Number(parts[1]) !== month) {
            reasons.push('Date of Exit (' + doeNorm + ') is outside the selected wage month (' + mLabel + ').');
          }
        }
      }

      var daysInfo = parseStrictNumber(row.days);
      if (!daysInfo.empty) {
        if (!daysInfo.valid || daysInfo.value < 0 || !Number.isInteger(daysInfo.value)) {
          reasons.push('Days "' + row.days + '" must be a valid whole number (0 or greater).');
        } else if (daysInfo.value > dim) {
          reasons.push('Days (' + daysInfo.value + ') is greater than the ' + dim + ' days in ' + mLabel + '.');
        }
      }

      var wageInfo = parseStrictNumber(row.totalWages);
      if (!wageInfo.empty) {
        if (!wageInfo.valid || wageInfo.value < 0) {
          reasons.push('Total Wages "' + row.totalWages + '" is negative or not a valid number.');
        }
      }

      var eeInfo = parseStrictNumber(row.eeContrib);
      if (!eeInfo.empty && (!eeInfo.valid || eeInfo.value < 0)) {
        reasons.push('Employee 0.75% "' + row.eeContrib + '" is negative or not a valid number.');
      }

      var erInfo = parseStrictNumber(row.erContrib);
      if (!erInfo.empty && (!erInfo.valid || erInfo.value < 0)) {
        reasons.push('Employer 3.25% "' + row.erContrib + '" is negative or not a valid number.');
      }

      if (wageInfo.valid && wageInfo.value >= 0) {
        if (eeInfo.valid && eeInfo.value >= 0 && !matchesRate(wageInfo.value, eeInfo.value, 0.0075)) {
          reasons.push('Employee 0.75% (' + eeInfo.value + ') does not match Total Wages (' + wageInfo.value + ' × 0.75% = ' + Math.round(wageInfo.value * 0.0075) + ').');
        }
        if (erInfo.valid && erInfo.value >= 0 && !matchesRate(wageInfo.value, erInfo.value, 0.0325)) {
          reasons.push('Employer 3.25% (' + erInfo.value + ') does not match Total Wages (' + wageInfo.value + ' × 3.25% = ' + Math.round(wageInfo.value * 0.0325) + ').');
        }
      }

      if (daysInfo.valid && wageInfo.valid && daysInfo.value >= 0 && wageInfo.value >= 0) {
        if (daysInfo.value > 0 && wageInfo.value === 0) {
          reasons.push('Employee has ' + daysInfo.value + ' days worked with zero wages.');
        } else if (daysInfo.value === 0 && wageInfo.value > 0) {
          reasons.push('Employee has ₹' + wageInfo.value + ' wages with 0 days worked.');
        }
      }

      if (/^\d{12}$/.test(rawIp)) {
        var mRec = masterByIp[rawIp];
        if (!mRec) {
          reasons.push('IP Number "' + rawIp + '" does not match any employee in the stored master.');
        } else {
          if (String(row.name || '').trim() && normalizeText(row.name) !== normalizeText(mRec.name)) {
            reasons.push('Name "' + row.name + '" does not match stored master ("' + mRec.name + '").');
          }
          if (dobNorm && normalizeDate(mRec.dob) && dobNorm !== normalizeDate(mRec.dob)) {
            reasons.push('Date of Birth (' + dobNorm + ') does not match stored master (' + normalizeDate(mRec.dob) + ').');
          }
          if (/^\d{12}$/.test(rawAadhaar) && mRec.aadhaar && rawAadhaar !== String(mRec.aadhaar).trim()) {
            reasons.push('Aadhaar (' + rawAadhaar + ') does not match stored master (' + mRec.aadhaar + ').');
          }
        }
      }

      var passed = reasons.length === 0;
      if (passed) passedCount++;
      else failedCount++;

      results.push({
        rowNum: rowNum,
        id: rawIp || '(blank)',
        name: row.name || '(blank)',
        passed: passed,
        reasons: reasons
      });
    });

    return {
      validatedAt: new Date().toISOString(),
      ok: globalErrors.length === 0 && failedCount === 0 && rows.length > 0,
      globalErrors: globalErrors,
      totalRows: rows.length,
      passedCount: passedCount,
      failedCount: failedCount,
      results: results
    };
  }

  function validateEpf(opts) {
    var month = Number(opts.month);
    var year = Number(opts.year);
    var rows = Array.isArray(opts.rows) ? opts.rows : [];
    var master = Array.isArray(opts.master) ? opts.master : [];
    var filedList = Array.isArray(opts.filedList) ? opts.filedList : [];
    var fileErrors = Array.isArray(opts.fileErrors) ? opts.fileErrors.slice() : [];
    var rawRowErrors = opts.rawRowErrors || {};

    var dim = daysInMonth(year, month);
    var mLabel = monthLabel(month) + ' ' + year;
    var globalErrors = fileErrors.slice();

    var existingFiled = filedList.find(function (f) {
      return f.module === 'EPF' && Number(f.month) === month && Number(f.year) === year;
    });
    if (existingFiled) {
      globalErrors.push('Month already filed: EPF ECR for ' + mLabel + ' was already filed under Challan ' + existingFiled.challanNumber + '.');
    }

    if (!rows.length && !globalErrors.length) {
      globalErrors.push('No ECR member rows present to validate.');
    }

    var masterByUan = {};
    master.forEach(function (m) {
      if (m && m.uan) masterByUan[String(m.uan).trim()] = m;
    });

    var seenUanRow = {};
    var results = [];
    var passedCount = 0;
    var failedCount = 0;

    rows.forEach(function (row, idx) {
      var rowNum = idx + 1;
      var reasons = (rawRowErrors[rowNum] || []).slice();

      var mandatoryChecks = [
        ['UAN', row.uan],
        ['Member Name', row.memberName],
        ['Gross Wages', row.grossWages],
        ['EPF Wages', row.epfWages],
        ['EPS Wages', row.epsWages],
        ['EDLI Wages', row.edliWages],
        ['EPF Contribution', row.epfContrib],
        ['EPS Contribution', row.epsContrib],
        ['EDLI Contribution', row.edliContrib],
        ['Admin Charges', row.adminCharges],
        ['NCP Days', row.ncpDays],
        ['Refund of Advances', row.refundOfAdvances]
      ];
      mandatoryChecks.forEach(function (pair) {
        if (String(pair[1] == null ? '' : pair[1]).trim() === '') {
          reasons.push('Blank mandatory field: "' + pair[0] + '" is required.');
        }
      });

      var rawUan = String(row.uan == null ? '' : row.uan);
      if (rawUan.trim() !== '') {
        if (/\s/.test(rawUan) || /[a-zA-Z]/.test(rawUan) || !/^\d{12}$/.test(rawUan)) {
          reasons.push('UAN "' + rawUan + '" must be exactly 12 digits with no letters or spaces.');
        } else {
          if (seenUanRow[rawUan]) {
            reasons.push('Duplicate UAN "' + rawUan + '" in file (already appears in Row ' + seenUanRow[rawUan] + ').');
          } else {
            seenUanRow[rawUan] = rowNum;
          }
        }
      }

      var grossInfo = parseStrictNumber(row.grossWages);
      var epfInfo = parseStrictNumber(row.epfWages);
      var epsInfo = parseStrictNumber(row.epsWages);
      var edliInfo = parseStrictNumber(row.edliWages);
      var epfCInfo = parseStrictNumber(row.epfContrib);
      var epsCInfo = parseStrictNumber(row.epsContrib);
      var edliCInfo = parseStrictNumber(row.edliContrib);
      var adminInfo = parseStrictNumber(row.adminCharges);
      var ncpInfo = parseStrictNumber(row.ncpDays);
      var refundInfo = parseStrictNumber(row.refundOfAdvances);

      [
        ['Gross Wages', grossInfo, row.grossWages],
        ['EPF Wages', epfInfo, row.epfWages],
        ['EPS Wages', epsInfo, row.epsWages],
        ['EDLI Wages', edliInfo, row.edliWages]
      ].forEach(function (item) {
        if (!item[1].empty && (!item[1].valid || item[1].value < 0)) {
          reasons.push(item[0] + ' "' + item[2] + '" is negative or not a valid number.');
        }
      });

      [
        ['EPF Contribution', epfCInfo, row.epfContrib],
        ['EPS Contribution', epsCInfo, row.epsContrib],
        ['EDLI Contribution', edliCInfo, row.edliContrib],
        ['Admin Charges', adminInfo, row.adminCharges],
        ['Refund of Advances', refundInfo, row.refundOfAdvances]
      ].forEach(function (item) {
        if (!item[1].empty && (!item[1].valid || item[1].value < 0)) {
          reasons.push(item[0] + ' "' + item[2] + '" is negative or not a valid number.');
        }
      });

      if (epsInfo.valid && epsInfo.value > EPS_CEILING) {
        reasons.push('EPS wages (₹' + epsInfo.value + ') exceed the statutory ceiling of ₹' + EPS_CEILING + '.');
      }

      if (!ncpInfo.empty) {
        if (!ncpInfo.valid || ncpInfo.value < 0 || !Number.isInteger(ncpInfo.value)) {
          reasons.push('NCP Days "' + row.ncpDays + '" must be a valid whole number (0 or greater).');
        } else if (ncpInfo.value > dim) {
          reasons.push('NCP Days (' + ncpInfo.value + ') is greater than the ' + dim + ' days in ' + mLabel + '.');
        }
      }

      if (epfInfo.valid && epfInfo.value >= 0) {
        if (epfCInfo.valid && epfCInfo.value >= 0 && !matchesRate(epfInfo.value, epfCInfo.value, 0.12)) {
          reasons.push('EPF Contribution (' + epfCInfo.value + ') does not match EPF Wages (' + epfInfo.value + ' × 12% = ' + Math.round(epfInfo.value * 0.12) + ').');
        }
        if (adminInfo.valid && adminInfo.value >= 0 && !matchesRate(epfInfo.value, adminInfo.value, 0.005)) {
          reasons.push('Admin Charges (' + adminInfo.value + ') do not match EPF Wages (' + epfInfo.value + ' × 0.5% = ' + Math.round(epfInfo.value * 0.005) + ').');
        }
      }
      if (epsInfo.valid && epsInfo.value >= 0 && epsCInfo.valid && epsCInfo.value >= 0) {
        if (!matchesRate(epsInfo.value, epsCInfo.value, 0.0833)) {
          reasons.push('EPS Contribution (' + epsCInfo.value + ') does not match EPS Wages (' + epsInfo.value + ' × 8.33% = ' + Math.round(epsInfo.value * 0.0833) + ').');
        }
      }
      if (edliInfo.valid && edliInfo.value >= 0 && edliCInfo.valid && edliCInfo.value >= 0) {
        if (!matchesRate(edliInfo.value, edliCInfo.value, 0.005)) {
          reasons.push('EDLI Contribution (' + edliCInfo.value + ') does not match EDLI Wages (' + edliInfo.value + ' × 0.5% = ' + Math.round(edliInfo.value * 0.005) + ').');
        }
      }

      if (ncpInfo.valid && ncpInfo.value >= 0 && ncpInfo.value <= dim && grossInfo.valid && epfInfo.valid) {
        var workedDays = dim - ncpInfo.value;
        if (workedDays > 0 && grossInfo.value === 0 && epfInfo.value === 0) {
          reasons.push('Member has ' + workedDays + ' contributing days worked with zero wages.');
        } else if (workedDays === 0 && (grossInfo.value > 0 || epfInfo.value > 0)) {
          reasons.push('Member has wages (₹' + grossInfo.value + ') with 0 days worked (NCP Days equals ' + dim + ').');
        }
      }

      if (/^\d{12}$/.test(rawUan)) {
        var mRec = masterByUan[rawUan];
        if (!mRec) {
          reasons.push('UAN "' + rawUan + '" does not match any employee in the stored master.');
        } else {
          if (String(row.memberName || '').trim() && normalizeText(row.memberName) !== normalizeText(mRec.name)) {
            reasons.push('Member Name "' + row.memberName + '" does not match stored master ("' + mRec.name + '").');
          }
          if (!/^\d{12}$/.test(String(mRec.aadhaar || '').trim())) {
            reasons.push('Aadhaar missing or not 12 digits in stored master for UAN "' + rawUan + '".');
          }
        }
      }

      var passed = reasons.length === 0;
      if (passed) passedCount++;
      else failedCount++;

      results.push({
        rowNum: rowNum,
        id: rawUan || '(blank)',
        name: row.memberName || '(blank)',
        passed: passed,
        reasons: reasons
      });
    });

    return {
      validatedAt: new Date().toISOString(),
      ok: globalErrors.length === 0 && failedCount === 0 && rows.length > 0,
      globalErrors: globalErrors,
      totalRows: rows.length,
      passedCount: passedCount,
      failedCount: failedCount,
      results: results
    };
  }

  function makeChallanNumber(moduleName, year, month) {
    var rand = Math.floor(100000 + Math.random() * 900000);
    return 'SIM-' + moduleName + '-' + year + pad2(month) + '-' + rand;
  }

  function buildEsicChallanSummary(opts) {
    var rows = opts.rows || [];
    var totals = {
      ipCount: rows.length,
      totalDays: 0,
      totalWages: 0,
      eeContrib: 0,
      erContrib: 0,
      grandTotal: 0
    };
    rows.forEach(function (r) {
      totals.totalDays += Number(r.days || 0);
      totals.totalWages += Number(r.totalWages || 0);
      totals.eeContrib += Number(r.eeContrib || 0);
      totals.erContrib += Number(r.erContrib || 0);
    });
    totals.grandTotal = totals.eeContrib + totals.erContrib;
    return {
      id: 'CH-' + Date.now() + '-' + Math.floor(Math.random() * 1000),
      module: 'ESIC',
      challanNumber: makeChallanNumber('ESIC', opts.year, opts.month),
      month: Number(opts.month),
      year: Number(opts.year),
      contributionType: opts.contributionType || 'MC',
      createdAt: new Date().toISOString(),
      status: 'PENDING_PAYMENT',
      totals: totals
    };
  }

  function buildEpfChallanSummary(opts) {
    var rows = opts.rows || [];
    var totals = {
      memberCount: rows.length,
      grossWages: 0,
      epfWages: 0,
      epsWages: 0,
      edliWages: 0,
      eeEpfContrib: 0,
      erEpsContrib: 0,
      erEpfDiff: 0,
      edliContrib: 0,
      adminCharges: 0,
      refundOfAdvances: 0,
      grandTotal: 0
    };
    rows.forEach(function (r) {
      var epfC = Number(r.epfContrib || 0);
      var epsC = Number(r.epsContrib || 0);
      totals.grossWages += Number(r.grossWages || 0);
      totals.epfWages += Number(r.epfWages || 0);
      totals.epsWages += Number(r.epsWages || 0);
      totals.edliWages += Number(r.edliWages || 0);
      totals.eeEpfContrib += epfC;
      totals.erEpsContrib += epsC;
      totals.erEpfDiff += Math.max(0, epfC - epsC);
      totals.edliContrib += Number(r.edliContrib || 0);
      totals.adminCharges += Number(r.adminCharges || 0);
      totals.refundOfAdvances += Number(r.refundOfAdvances || 0);
    });
    totals.grandTotal = totals.eeEpfContrib + totals.erEpsContrib + totals.erEpfDiff + totals.edliContrib + totals.adminCharges + totals.refundOfAdvances;
    return {
      id: 'CH-' + Date.now() + '-' + Math.floor(Math.random() * 1000),
      module: 'EPF',
      challanNumber: makeChallanNumber('EPFO', opts.year, opts.month),
      month: Number(opts.month),
      year: Number(opts.year),
      createdAt: new Date().toISOString(),
      status: 'PENDING_PAYMENT',
      totals: totals
    };
  }

  // ───────────────────────────────────────────────────────────────────────────
  // UI STATE & PORTAL RENDERER (Strictly Offline, localStorage Only)
  // ───────────────────────────────────────────────────────────────────────────
  var state = {
    screen: 'home', // 'home' | 'esic' | 'epf' | 'master' | 'receipts'
    esicTab: 'entry', // 'entry' | 'validation' | 'challan' | 'payment' | 'receipt'
    epfTab: 'entry',  // 'entry' | 'validation' | 'challan' | 'payment' | 'receipt'
    master: [],
    filed: [],
    esic: {
      month: 11,
      year: 2026,
      contributionType: 'MC',
      rows: [],
      fileErrors: [],
      rawRowErrors: {},
      fileName: '',
      validation: null,
      activeChallan: null
    },
    epf: {
      month: 11,
      year: 2026,
      rows: [],
      fileErrors: [],
      rawRowErrors: {},
      fileName: '',
      validation: null,
      activeChallan: null
    },
    paymentBank: 'State Bank of India (Simulated)',
    paymentMode: 'Net Banking (Simulated)',
    activeReceiptId: null,
    toast: ''
  };

  function hydrateState() {
    var savedMaster = loadStorage(STORAGE_KEYS.MASTER, null);
    if (Array.isArray(savedMaster)) {
      state.master = savedMaster;
    } else {
      state.master = getSampleMaster();
      saveStorage(STORAGE_KEYS.MASTER, state.master);
    }
    var savedFiled = loadStorage(STORAGE_KEYS.FILED, []);
    if (Array.isArray(savedFiled)) state.filed = savedFiled;

    var savedEsic = loadStorage(STORAGE_KEYS.ESIC, null);
    if (savedEsic && typeof savedEsic === 'object') {
      state.esic = Object.assign(state.esic, savedEsic);
    }
    var savedEpf = loadStorage(STORAGE_KEYS.EPF, null);
    if (savedEpf && typeof savedEpf === 'object') {
      state.epf = Object.assign(state.epf, savedEpf);
    }
    var savedUi = loadStorage(STORAGE_KEYS.UI, null);
    if (savedUi && typeof savedUi === 'object') {
      if (savedUi.screen) state.screen = savedUi.screen;
      if (savedUi.esicTab) state.esicTab = savedUi.esicTab;
      if (savedUi.epfTab) state.epfTab = savedUi.epfTab;
      if (savedUi.activeReceiptId) state.activeReceiptId = savedUi.activeReceiptId;
    }
  }

  function persistAll() {
    saveStorage(STORAGE_KEYS.MASTER, state.master);
    saveStorage(STORAGE_KEYS.FILED, state.filed);
    saveStorage(STORAGE_KEYS.ESIC, state.esic);
    saveStorage(STORAGE_KEYS.EPF, state.epf);
    saveStorage(STORAGE_KEYS.UI, {
      screen: state.screen,
      esicTab: state.esicTab,
      epfTab: state.epfTab,
      activeReceiptId: state.activeReceiptId
    });
  }

  function ensureStyles() {
    if (!root.document || root.document.getElementById('atplSimStyles')) return;
    var st = root.document.createElement('style');
    st.id = 'atplSimStyles';
    st.textContent = [
      '#challanSimulatorContainer { font-family: "Public Sans", "Segoe UI", system-ui, sans-serif; color: #0f172a; background: #f1f5f9; min-height: 100%; }',
      '.sim-banner { background: #991b1b; color: #ffffff; padding: 8px 16px; font-size: 12px; font-weight: 700; letter-spacing: 0.04em; display: flex; align-items: center; justify-content: space-between; border-bottom: 2px solid #7f1d1d; }',
      '.sim-shell { display: flex; min-height: calc(100vh - 90px); }',
      '.sim-left-menu { width: 232px; flex-shrink: 0; background: #0f2942; color: #e2e8f0; display: flex; flex-direction: column; border-right: 1px solid #1e3a5f; }',
      '.sim-menu-hdr { padding: 14px 16px; font-size: 13px; font-weight: 700; border-bottom: 1px solid rgba(255,255,255,0.1); color: #f8fafc; }',
      '.sim-menu-btn { width: 100%; text-align: left; padding: 10px 16px; background: transparent; border: none; border-bottom: 1px solid rgba(255,255,255,0.06); color: #cbd5e1; font-size: 13px; cursor: pointer; font-weight: 500; }',
      '.sim-menu-btn:hover { background: rgba(255,255,255,0.08); color: #ffffff; }',
      '.sim-menu-btn.active { background: #1d4ed8; color: #ffffff; font-weight: 700; }',
      '.sim-main { flex: 1; display: flex; flex-direction: column; min-width: 0; background: #f8fafc; }',
      '.sim-topbar { background: #ffffff; border-bottom: 1px solid #cbd5e1; padding: 12px 20px; display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 12px; }',
      '.sim-body { flex: 1; padding: 18px 20px; overflow-y: auto; }',
      '.sim-bottombar { background: #ffffff; border-top: 1px solid #cbd5e1; padding: 12px 20px; display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 10px; }',
      '.sim-panel { background: #ffffff; border: 1px solid #cbd5e1; border-radius: 6px; padding: 16px; margin-bottom: 16px; }',
      '.sim-table-wrap { overflow-x: auto; border: 1px solid #cbd5e1; border-radius: 4px; background: #ffffff; }',
      '.sim-table { width: 100%; border-collapse: collapse; font-size: 12px; font-variant-numeric: tabular-nums; }',
      '.sim-table th { background: #1e3a5f; color: #ffffff; padding: 8px 10px; text-align: left; font-weight: 600; white-space: nowrap; }',
      '.sim-table td { padding: 6px 8px; border-bottom: 1px solid #e2e8f0; vertical-align: middle; }',
      '.sim-table tr.sim-row-fail td { background: #fef2f2 !important; color: #7f1d1d; }',
      '.sim-table tr.sim-row-pass td { background: #ffffff; }',
      '.sim-input { width: 100%; min-width: 82px; padding: 5px 7px; border: 1px solid #cbd5e1; border-radius: 4px; font-size: 12px; background: #ffffff; color: #0f172a; box-sizing: border-box; }',
      '.sim-select { padding: 6px 10px; border: 1px solid #94a3b8; border-radius: 4px; font-size: 13px; background: #ffffff; color: #0f172a; }',
      '.sim-btn { padding: 8px 14px; border-radius: 4px; font-size: 12px; font-weight: 600; cursor: pointer; border: 1px solid #94a3b8; background: #ffffff; color: #0f172a; white-space: nowrap; }',
      '.sim-btn:hover { background: #f1f5f9; }',
      '.sim-btn-primary { background: #1d4ed8; color: #ffffff; border-color: #1e40af; }',
      '.sim-btn-primary:hover { background: #1e40af; }',
      '.sim-btn-success { background: #15803d; color: #ffffff; border-color: #166534; }',
      '.sim-btn-success:hover { background: #166534; }',
      '.sim-btn-danger { background: #b91c1c; color: #ffffff; border-color: #991b1b; }',
      '.sim-btn-danger:hover { background: #991b1b; }',
      '.sim-btn:disabled { opacity: 0.45; cursor: not-allowed; }',
      '.sim-summary-bar { display: flex; flex-wrap: wrap; align-items: center; gap: 20px; padding: 12px 16px; border: 1px solid #cbd5e1; background: #ffffff; border-radius: 4px; margin-bottom: 14px; font-size: 13px; font-variant-numeric: tabular-nums; }',
      '.sim-status-pass { color: #15803d; font-weight: 700; }',
      '.sim-status-fail { color: #b91c1c; font-weight: 700; }',
      '.sim-error-box { background: #fef2f2; border: 1px solid #fca5a5; color: #991b1b; padding: 12px 14px; border-radius: 4px; margin-bottom: 14px; font-size: 12px; }',
      '@media print { .sim-left-menu, .sim-topbar, .sim-bottombar, .no-print { display: none !important; } .sim-main { background: #fff !important; } }'
    ].join('\n');
    root.document.head.appendChild(st);
  }

  function renderNoticeBanner(screenLabel) {
    return (
      '<div class="sim-banner">' +
        '<span>' + NOTICE_TEXT + ' — ' + escapeHtml(screenLabel) + '</span>' +
        '<span>Offline Training Mode · Browser localStorage Only · Zero External Transmission</span>' +
      '</div>'
    );
  }

  function renderLeftMenu() {
    var s = state.screen;
    return (
      '<div class="sim-left-menu">' +
        '<div class="sim-menu-hdr">Challan Training Portal</div>' +
        '<button type="button" class="sim-menu-btn ' + (s === 'home' ? 'active' : '') + '" data-sim-nav="home">Portal Home</button>' +
        '<button type="button" class="sim-menu-btn ' + (s === 'esic' ? 'active' : '') + '" data-sim-nav="esic">ESIC Monthly Contribution</button>' +
        '<button type="button" class="sim-menu-btn ' + (s === 'epf' ? 'active' : '') + '" data-sim-nav="epf">EPFO ECR Return</button>' +
        '<button type="button" class="sim-menu-btn ' + (s === 'master' ? 'active' : '') + '" data-sim-nav="master">Stored Employee Master (' + state.master.length + ')</button>' +
        '<button type="button" class="sim-menu-btn ' + (s === 'receipts' ? 'active' : '') + '" data-sim-nav="receipts">Filed Challans &amp; Receipts (' + state.filed.length + ')</button>' +
      '</div>'
    );
  }

  function renderHomeScreen() {
    return (
      '<div class="sim-main">' +
        '<div class="sim-topbar">' +
          '<div>' +
            '<div style="font-size:17px;font-weight:700;color:#0f172a">EPFO ECR &amp; ESIC Monthly Contribution Simulator</div>' +
            '<div style="font-size:12px;color:#475569">Select a statutory practice module below to prepare, validate, and file a simulated monthly challan.</div>' +
          '</div>' +
          '<button type="button" class="sim-btn sim-btn-danger" data-sim-action="reset-all">Reset All Simulator Data</button>' +
        '</div>' +
        '<div class="sim-body">' +
          '<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(320px,1fr));gap:18px;max-width:1040px">' +
            '<div class="sim-panel">' +
              '<div style="font-size:12px;color:#475569;margin-bottom:4px">Module 01 · Employees\' Provident Fund Organisation</div>' +
              '<div style="font-size:18px;font-weight:700;color:#0f2942;margin-bottom:8px">EPF (ECR) Monthly Filing</div>' +
              '<p style="font-size:13px;color:#334155;line-height:1.5;margin:0 0 14px 0">Select wage month &amp; year, upload a #~# delimited 12-column ECR .txt file or load sample members, validate all 14 statutory rules, and generate an EPFO Challan Summary &amp; Receipt.</p>' +
              '<div style="font-size:12px;color:#475569;margin-bottom:14px">Rows loaded: <strong>' + state.epf.rows.length + '</strong> · Filed months: <strong>' + state.filed.filter(function (f) { return f.module === 'EPF'; }).length + '</strong></div>' +
              '<button type="button" class="sim-btn sim-btn-primary" data-sim-nav="epf">Open EPF (ECR) Module</button>' +
            '</div>' +
            '<div class="sim-panel">' +
              '<div style="font-size:12px;color:#475569;margin-bottom:4px">Module 02 · Employees\' State Insurance Corporation</div>' +
              '<div style="font-size:18px;font-weight:700;color:#0f2942;margin-bottom:8px">ESIC (Monthly Contribution)</div>' +
              '<p style="font-size:13px;color:#334155;line-height:1.5;margin:0 0 14px 0">Choose wage month, year, and contribution details type, enter insured persons manually or upload Excel/CSV from template, validate entries, generate challan, and complete simulated payment.</p>' +
              '<div style="font-size:12px;color:#475569;margin-bottom:14px">Rows loaded: <strong>' + state.esic.rows.length + '</strong> · Filed months: <strong>' + state.filed.filter(function (f) { return f.module === 'ESIC'; }).length + '</strong></div>' +
              '<button type="button" class="sim-btn sim-btn-primary" data-sim-nav="esic">Open ESIC Module</button>' +
            '</div>' +
          '</div>' +
          '<div class="sim-panel" style="max-width:1040px;margin-top:4px">' +
            '<div style="font-size:14px;font-weight:700;margin-bottom:8px">Offline Practice Guidelines</div>' +
            '<div style="font-size:12px;color:#334155;line-height:1.6">' +
              '1. Stored Employee Master in browser localStorage currently holds <strong>' + state.master.length + '</strong> employee records used to verify UAN/IP, Name, DOB, and Aadhaar.<br>' +
              '2. Every validation run checks all 14 statutory rules (12-digit IDs, duplicates, master match, mandatory fields, month days, wages, contribution rates, ₹15,000 EPS ceiling, Aadhaar, exit dates, file format, column counts, already-filed months, and zero-wage/days mismatch).<br>' +
              '3. All challan numbers, payment screens, and receipts are simulated offline for training only.' +
            '</div>' +
          '</div>' +
        '</div>' +
      '</div>'
    );
  }

  function renderValidationSummary(v) {
    if (!v) return '';
    var html = '';
    html += '<div class="sim-summary-bar">';
    html += '<span><strong>Validation Summary:</strong></span>';
    html += '<span>Total Rows: <strong>' + v.totalRows + '</strong></span>';
    html += '<span class="sim-status-pass">PASS: ' + v.passedCount + '</span>';
    html += '<span class="sim-status-fail">FAIL: ' + v.failedCount + '</span>';
    html += '<span style="color:#475569">' + (v.ok ? 'All checks passed — Ready to Generate Challan.' : 'Resolve errors before generating challan.') + '</span>';
    html += '</div>';

    if (v.globalErrors && v.globalErrors.length) {
      html += '<div class="sim-error-box"><strong>Portal / File Errors:</strong><ul style="margin:6px 0 0 18px;padding:0">';
      v.globalErrors.forEach(function (err) {
        html += '<li>' + escapeHtml(err) + '</li>';
      });
      html += '</ul></div>';
    }
    return html;
  }

  function renderPassFailList(v) {
    if (!v || !v.results || !v.results.length) return '';
    var html = '<div class="sim-panel" style="margin-top:14px">';
    html += '<div style="font-size:14px;font-weight:700;margin-bottom:10px">Row-by-Row Pass / Fail Validation Report</div>';
    html += '<div class="sim-table-wrap"><table class="sim-table"><thead><tr><th>Row #</th><th>12-Digit ID</th><th>Employee Name</th><th>Status</th><th>Validation Reasons</th></tr></thead><tbody>';
    v.results.forEach(function (r) {
      html += '<tr class="' + (r.passed ? 'sim-row-pass' : 'sim-row-fail') + '">';
      html += '<td>Row ' + r.rowNum + '</td>';
      html += '<td style="font-family:monospace">' + escapeHtml(r.id) + '</td>';
      html += '<td>' + escapeHtml(r.name) + '</td>';
      html += '<td>' + (r.passed ? '<span class="sim-status-pass">PASS</span>' : '<span class="sim-status-fail">FAIL</span>') + '</td>';
      html += '<td>' + (r.passed ? '<span style="color:#15803d">All checks passed</span>' : '<ul style="margin:0 0 0 16px;padding:0">' + r.reasons.map(function (x) { return '<li>' + escapeHtml(x) + '</li>'; }).join('') + '</ul>') + '</td>';
      html += '</tr>';
    });
    html += '</tbody></table></div></div>';
    return html;
  }

  function renderPaymentScreen(moduleName, challan) {
    if (!challan) return '';
    return (
      '<div class="sim-panel" style="max-width:680px">' +
        '<div style="font-size:12px;font-weight:700;color:#991b1b;margin-bottom:6px">' + NOTICE_TEXT + ' — FAKE PAYMENT GATEWAY</div>' +
        '<div style="font-size:18px;font-weight:700;margin-bottom:12px">' + escapeHtml(moduleName) + ' Simulated Challan Payment</div>' +
        '<div style="background:#f8fafc;border:1px solid #cbd5e1;padding:12px;border-radius:4px;margin-bottom:14px;font-size:13px">' +
          '<div>Challan Number: <strong style="font-family:monospace">' + escapeHtml(challan.challanNumber) + '</strong></div>' +
          '<div>Wage Period: <strong>' + escapeHtml(monthLabel(challan.month) + ' ' + challan.year) + '</strong></div>' +
          '<div>Total Payable Amount: <strong style="font-size:16px;color:#0f2942">' + formatINR(challan.totals.grandTotal) + '</strong></div>' +
        '</div>' +
        '<div style="display:grid;grid-template-columns:1fr 1fr;gap:12px;margin-bottom:16px">' +
          '<div>' +
            '<label style="display:block;font-size:12px;font-weight:600;margin-bottom:4px">Simulated Bank</label>' +
            '<select class="sim-select" style="width:100%" id="simPayBank">' +
              '<option>State Bank of India (Simulated)</option>' +
              '<option>HDFC Bank (Simulated)</option>' +
              '<option>ICICI Bank (Simulated)</option>' +
              '<option>Punjab National Bank (Simulated)</option>' +
            '</select>' +
          '</div>' +
          '<div>' +
            '<label style="display:block;font-size:12px;font-weight:600;margin-bottom:4px">Payment Mode</label>' +
            '<select class="sim-select" style="width:100%" id="simPayMode">' +
              '<option>Net Banking (Simulated)</option>' +
              '<option>NEFT / RTGS (Simulated)</option>' +
              '<option>Corporate UPI (Simulated)</option>' +
            '</select>' +
          '</div>' +
        '</div>' +
        '<div style="display:flex;gap:10px">' +
          '<button type="button" class="sim-btn sim-btn-success" data-sim-action="confirm-pay-' + moduleName.toLowerCase() + '">Confirm Simulated Payment</button>' +
          '<button type="button" class="sim-btn" data-sim-action="cancel-pay-' + moduleName.toLowerCase() + '">Back to Challan Summary</button>' +
        '</div>' +
      '</div>'
    );
  }

  function renderReceiptView(receipt) {
    if (!receipt) return '<div class="sim-panel">No receipt selected.</div>';
    var isEsic = receipt.module === 'ESIC';
    return (
      '<div class="sim-panel" style="max-width:820px;background:#ffffff">' +
        '<div style="border-bottom:2px solid #0f2942;padding-bottom:10px;margin-bottom:14px;display:flex;justify-content:space-between;align-items:flex-start">' +
          '<div>' +
            '<div style="font-size:11px;font-weight:700;color:#991b1b">' + NOTICE_TEXT + '</div>' +
            '<div style="font-size:18px;font-weight:700;color:#0f2942">' + (isEsic ? 'ESIC Monthly Contribution Payment Receipt' : 'EPFO ECR Challan Payment Receipt') + '</div>' +
            '<div style="font-size:12px;color:#475569">Employer Code (Simulated): ' + (isEsic ? '31000999990001001' : 'DLCPM0099999000') + '</div>' +
          '</div>' +
          '<div style="text-align:right;font-size:12px;font-variant-numeric:tabular-nums">' +
            '<div>Status: <strong style="color:#15803d">PAID (SIMULATED)</strong></div>' +
            '<div>Paid On: ' + escapeHtml(new Date(receipt.paidAt || receipt.createdAt).toLocaleString()) + '</div>' +
          '</div>' +
        '</div>' +
        '<div style="display:grid;grid-template-columns:repeat(3,1fr);gap:10px;margin-bottom:14px;font-size:12px;background:#f8fafc;padding:10px;border:1px solid #cbd5e1">' +
          '<div>Challan Number<br><strong style="font-family:monospace">' + escapeHtml(receipt.challanNumber) + '</strong></div>' +
          '<div>Transaction Ref (Simulated)<br><strong style="font-family:monospace">' + escapeHtml(receipt.transactionRef) + '</strong></div>' +
          '<div>Wage Month &amp; Year<br><strong>' + escapeHtml(monthLabel(receipt.month) + ' ' + receipt.year) + (receipt.contributionType ? ' (' + escapeHtml(receipt.contributionType) + ')' : '') + '</strong></div>' +
        '</div>' +
        '<table class="sim-table" style="margin-bottom:16px">' +
          '<thead><tr><th>Particulars</th><th style="text-align:right">Amount / Count</th></tr></thead>' +
          '<tbody>' +
            (isEsic ? (
              '<tr><td>Total Insured Persons</td><td style="text-align:right">' + receipt.totals.ipCount + '</td></tr>' +
              '<tr><td>Total Monthly Wages</td><td style="text-align:right">' + formatINR(receipt.totals.totalWages) + '</td></tr>' +
              '<tr><td>Employee Contribution (0.75%)</td><td style="text-align:right">' + formatINR(receipt.totals.eeContrib) + '</td></tr>' +
              '<tr><td>Employer Contribution (3.25%)</td><td style="text-align:right">' + formatINR(receipt.totals.erContrib) + '</td></tr>' +
              '<tr><td><strong>Grand Total Paid</strong></td><td style="text-align:right"><strong>' + formatINR(receipt.totals.grandTotal) + '</strong></td></tr>'
            ) : (
              '<tr><td>Total Members</td><td style="text-align:right">' + receipt.totals.memberCount + '</td></tr>' +
              '<tr><td>Total Gross Wages</td><td style="text-align:right">' + formatINR(receipt.totals.grossWages) + '</td></tr>' +
              '<tr><td>Total EPF / EPS / EDLI Wages</td><td style="text-align:right">' + formatINR(receipt.totals.epfWages) + ' / ' + formatINR(receipt.totals.epsWages) + ' / ' + formatINR(receipt.totals.edliWages) + '</td></tr>' +
              '<tr><td>EPF Contribution (12%)</td><td style="text-align:right">' + formatINR(receipt.totals.eeEpfContrib) + '</td></tr>' +
              '<tr><td>EPS Contribution (8.33%)</td><td style="text-align:right">' + formatINR(receipt.totals.erEpsContrib) + '</td></tr>' +
              '<tr><td>Employer EPF-EPS Diff (A/c 1)</td><td style="text-align:right">' + formatINR(receipt.totals.erEpfDiff) + '</td></tr>' +
              '<tr><td>EDLI Contribution (0.5%)</td><td style="text-align:right">' + formatINR(receipt.totals.edliContrib) + '</td></tr>' +
              '<tr><td>Admin Charges (0.5%)</td><td style="text-align:right">' + formatINR(receipt.totals.adminCharges) + '</td></tr>' +
              '<tr><td>Refund of Advances</td><td style="text-align:right">' + formatINR(receipt.totals.refundOfAdvances) + '</td></tr>' +
              '<tr><td><strong>Grand Total Paid</strong></td><td style="text-align:right"><strong>' + formatINR(receipt.totals.grandTotal) + '</strong></td></tr>'
            )) +
          '</tbody>' +
        '</table>' +
        '<div style="font-size:11px;color:#475569;margin-bottom:14px">Bank: ' + escapeHtml(receipt.paymentBank || '') + ' · Mode: ' + escapeHtml(receipt.paymentMode || '') + '</div>' +
        '<div class="no-print" style="display:flex;gap:10px">' +
          '<button type="button" class="sim-btn sim-btn-primary" data-sim-action="print-receipt">Print Receipt</button>' +
        '</div>' +
      '</div>'
    );
  }

  function renderEsicModule() {
    var e = state.esic;
    var tab = state.esicTab;
    var failMap = {};
    if (e.validation && e.validation.results) {
      e.validation.results.forEach(function (r) { if (!r.passed) failMap[r.rowNum] = r; });
    }

    var monthOpts = MONTHS.map(function (m) {
      return '<option value="' + m.value + '" ' + (Number(e.month) === m.value ? 'selected' : '') + '>' + m.label + '</option>';
    }).join('');
    var yearOpts = [2023, 2024, 2025, 2026, 2027, 2028].map(function (y) {
      return '<option value="' + y + '" ' + (Number(e.year) === y ? 'selected' : '') + '>' + y + '</option>';
    }).join('');
    var typeOpts = ESIC_CONTRIB_TYPES.map(function (t) {
      return '<option value="' + t.value + '" ' + (e.contributionType === t.value ? 'selected' : '') + '>' + t.label + '</option>';
    }).join('');

    var bodyHtml = '';
    if (tab === 'payment' && e.activeChallan) {
      bodyHtml = renderPaymentScreen('ESIC', e.activeChallan);
    } else if (tab === 'receipt' && e.activeChallan) {
      bodyHtml = renderReceiptView(e.activeChallan);
    } else if (tab === 'challan' && e.activeChallan) {
      var c = e.activeChallan;
      bodyHtml =
        '<div class="sim-panel" style="max-width:760px">' +
          '<div style="font-size:16px;font-weight:700;margin-bottom:10px">ESIC Monthly Contribution Challan Summary</div>' +
          '<div style="display:grid;grid-template-columns:repeat(3,1fr);gap:10px;margin-bottom:14px;font-size:13px;background:#f8fafc;padding:12px;border:1px solid #cbd5e1">' +
            '<div>Challan Number<br><strong style="font-family:monospace">' + escapeHtml(c.challanNumber) + '</strong></div>' +
            '<div>Period &amp; Type<br><strong>' + escapeHtml(monthLabel(c.month) + ' ' + c.year + ' (' + c.contributionType + ')') + '</strong></div>' +
            '<div>Total Insured Persons<br><strong>' + c.totals.ipCount + '</strong></div>' +
          '</div>' +
          '<table class="sim-table" style="margin-bottom:16px">' +
            '<thead><tr><th>Component</th><th style="text-align:right">Amount</th></tr></thead>' +
            '<tbody>' +
              '<tr><td>Total Paid Days</td><td style="text-align:right">' + c.totals.totalDays + '</td></tr>' +
              '<tr><td>Total Monthly Wages</td><td style="text-align:right">' + formatINR(c.totals.totalWages) + '</td></tr>' +
              '<tr><td>Employee Contribution (0.75%)</td><td style="text-align:right">' + formatINR(c.totals.eeContrib) + '</td></tr>' +
              '<tr><td>Employer Contribution (3.25%)</td><td style="text-align:right">' + formatINR(c.totals.erContrib) + '</td></tr>' +
              '<tr><td><strong>Total Challan Payable</strong></td><td style="text-align:right"><strong>' + formatINR(c.totals.grandTotal) + '</strong></td></tr>' +
            '</tbody>' +
          '</table>' +
          '<button type="button" class="sim-btn sim-btn-success" data-sim-action="go-pay-esic">Proceed to Simulated Payment</button>' +
        '</div>';
    } else {
      bodyHtml += renderValidationSummary(e.validation);

      bodyHtml +=
        '<div class="sim-panel">' +
          '<div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:10px;margin-bottom:10px">' +
            '<div>' +
              '<div style="font-size:13px;font-weight:700">ESIC Excel / CSV Template &amp; File Upload</div>' +
              '<div style="font-size:11px;color:#475569;margin-top:2px">Required Columns (exact order): <span style="font-family:monospace">' + ESIC_HEADERS.join(', ') + '</span></div>' +
            '</div>' +
            '<div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center">' +
              '<button type="button" class="sim-btn" data-sim-action="esic-dl-csv-tpl">Download CSV Template</button>' +
              '<button type="button" class="sim-btn" data-sim-action="esic-dl-xlsx-tpl">Download Excel Template</button>' +
              '<label class="sim-btn sim-btn-primary" style="display:inline-block">Upload Excel / CSV<input type="file" id="simEsicFileInput" accept=".csv,.xlsx,.xls,.txt,.json" style="display:none"></label>' +
            '</div>' +
          '</div>' +
          (e.fileName ? '<div style="font-size:12px;color:#334155">Last uploaded file: <strong>' + escapeHtml(e.fileName) + '</strong></div>' : '') +
        '</div>';

      bodyHtml +=
        '<div class="sim-panel">' +
          '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px">' +
            '<div style="font-size:14px;font-weight:700">Insured Persons Contribution Table (' + e.rows.length + ' rows)</div>' +
            '<button type="button" class="sim-btn" data-sim-action="esic-add-row">+ Add Insured Person Row</button>' +
          '</div>' +
          '<div class="sim-table-wrap"><table class="sim-table"><thead><tr>' +
            '<th>#</th><th>IP Number (12 digits)</th><th>Name</th><th>DOB</th><th>Aadhaar (12 digits)</th><th>DOJ</th><th>Exit Date</th><th>Days</th><th>Total Wages</th><th>Emp 0.75%</th><th>Empr 3.25%</th><th>Action</th>' +
          '</tr></thead><tbody>';

      if (!e.rows.length) {
        bodyHtml += '<tr><td colspan="12" style="text-align:center;padding:24px;color:#64748b">No rows loaded yet. Add an insured person, upload a CSV/Excel file, or click "Load Sample Data" below.</td></tr>';
      } else {
        e.rows.forEach(function (r, idx) {
          var rowNum = idx + 1;
          var isFail = Boolean(failMap[rowNum]);
          bodyHtml += '<tr class="' + (isFail ? 'sim-row-fail' : '') + '">';
          bodyHtml += '<td>' + rowNum + (isFail ? ' <strong style="color:#b91c1c">FAIL</strong>' : '') + '</td>';
          bodyHtml += '<td><input class="sim-input" data-esic-idx="' + idx + '" data-esic-field="ipNumber" value="' + escapeHtml(r.ipNumber) + '"></td>';
          bodyHtml += '<td><input class="sim-input" data-esic-idx="' + idx + '" data-esic-field="name" value="' + escapeHtml(r.name) + '"></td>';
          bodyHtml += '<td><input class="sim-input" data-esic-idx="' + idx + '" data-esic-field="dob" placeholder="YYYY-MM-DD" value="' + escapeHtml(r.dob) + '"></td>';
          bodyHtml += '<td><input class="sim-input" data-esic-idx="' + idx + '" data-esic-field="aadhaar" value="' + escapeHtml(r.aadhaar) + '"></td>';
          bodyHtml += '<td><input class="sim-input" data-esic-idx="' + idx + '" data-esic-field="doj" placeholder="YYYY-MM-DD" value="' + escapeHtml(r.doj) + '"></td>';
          bodyHtml += '<td><input class="sim-input" data-esic-idx="' + idx + '" data-esic-field="doe" placeholder="Optional" value="' + escapeHtml(r.doe) + '"></td>';
          bodyHtml += '<td><input class="sim-input" style="min-width:56px" data-esic-idx="' + idx + '" data-esic-field="days" value="' + escapeHtml(r.days) + '"></td>';
          bodyHtml += '<td><input class="sim-input" style="min-width:74px" data-esic-idx="' + idx + '" data-esic-field="totalWages" value="' + escapeHtml(r.totalWages) + '"></td>';
          bodyHtml += '<td><input class="sim-input" style="min-width:66px" data-esic-idx="' + idx + '" data-esic-field="eeContrib" value="' + escapeHtml(r.eeContrib) + '"></td>';
          bodyHtml += '<td><input class="sim-input" style="min-width:66px" data-esic-idx="' + idx + '" data-esic-field="erContrib" value="' + escapeHtml(r.erContrib) + '"></td>';
          bodyHtml += '<td><button type="button" class="sim-btn" style="padding:4px 8px" data-sim-del-esic="' + idx + '">Remove</button></td>';
          bodyHtml += '</tr>';
        });
      }
      bodyHtml += '</tbody></table></div></div>';
      bodyHtml += renderPassFailList(e.validation);
    }

    var canGenerate = Boolean(e.validation && e.validation.ok);
    return (
      '<div class="sim-main">' +
        '<div class="sim-topbar">' +
          '<div style="font-size:15px;font-weight:700;color:#0f2942">ESIC Monthly Contribution Filing</div>' +
          '<div style="display:flex;flex-wrap:wrap;gap:10px;align-items:center">' +
            '<label style="font-size:12px;font-weight:600">Wage Month <select class="sim-select" id="simEsicMonth">' + monthOpts + '</select></label>' +
            '<label style="font-size:12px;font-weight:600">Year <select class="sim-select" id="simEsicYear">' + yearOpts + '</select></label>' +
            '<label style="font-size:12px;font-weight:600">Contribution Type <select class="sim-select" id="simEsicType">' + typeOpts + '</select></label>' +
          '</div>' +
        '</div>' +
        '<div class="sim-body">' + bodyHtml + '</div>' +
        '<div class="sim-bottombar">' +
          '<div style="display:flex;flex-wrap:wrap;gap:8px">' +
            '<button type="button" class="sim-btn" data-sim-action="esic-load-sample">Load Sample Data (10 Employees)</button>' +
            '<button type="button" class="sim-btn" data-sim-action="esic-load-errors">Load Error Practice Set</button>' +
            '<button type="button" class="sim-btn sim-btn-danger" data-sim-action="esic-reset">Reset</button>' +
          '</div>' +
          '<div style="display:flex;flex-wrap:wrap;gap:8px">' +
            (tab !== 'entry' ? '<button type="button" class="sim-btn" data-sim-action="esic-back-table">Back to Table</button>' : '') +
            '<button type="button" class="sim-btn sim-btn-primary" data-sim-action="esic-validate">Validate</button>' +
            '<button type="button" class="sim-btn sim-btn-success" data-sim-action="esic-gen-challan" ' + (canGenerate ? '' : 'disabled') + '>Generate Challan</button>' +
          '</div>' +
        '</div>' +
      '</div>'
    );
  }

  function renderEpfModule() {
    var p = state.epf;
    var tab = state.epfTab;
    var failMap = {};
    if (p.validation && p.validation.results) {
      p.validation.results.forEach(function (r) { if (!r.passed) failMap[r.rowNum] = r; });
    }

    var monthOpts = MONTHS.map(function (m) {
      return '<option value="' + m.value + '" ' + (Number(p.month) === m.value ? 'selected' : '') + '>' + m.label + '</option>';
    }).join('');
    var yearOpts = [2023, 2024, 2025, 2026, 2027, 2028].map(function (y) {
      return '<option value="' + y + '" ' + (Number(p.year) === y ? 'selected' : '') + '>' + y + '</option>';
    }).join('');

    var bodyHtml = '';
    if (tab === 'payment' && p.activeChallan) {
      bodyHtml = renderPaymentScreen('EPF', p.activeChallan);
    } else if (tab === 'receipt' && p.activeChallan) {
      bodyHtml = renderReceiptView(p.activeChallan);
    } else if (tab === 'challan' && p.activeChallan) {
      var c = p.activeChallan;
      bodyHtml =
        '<div class="sim-panel" style="max-width:780px">' +
          '<div style="font-size:16px;font-weight:700;margin-bottom:10px">EPFO ECR Challan Summary</div>' +
          '<div style="display:grid;grid-template-columns:repeat(3,1fr);gap:10px;margin-bottom:14px;font-size:13px;background:#f8fafc;padding:12px;border:1px solid #cbd5e1">' +
            '<div>TRRN / Challan Number<br><strong style="font-family:monospace">' + escapeHtml(c.challanNumber) + '</strong></div>' +
            '<div>Wage Month &amp; Year<br><strong>' + escapeHtml(monthLabel(c.month) + ' ' + c.year) + '</strong></div>' +
            '<div>Total Members<br><strong>' + c.totals.memberCount + '</strong></div>' +
          '</div>' +
          '<table class="sim-table" style="margin-bottom:16px">' +
            '<thead><tr><th>Account / Particulars</th><th style="text-align:right">Total Amount</th></tr></thead>' +
            '<tbody>' +
              '<tr><td>Total Gross Wages</td><td style="text-align:right">' + formatINR(c.totals.grossWages) + '</td></tr>' +
              '<tr><td>Total EPF / EPS / EDLI Wages</td><td style="text-align:right">' + formatINR(c.totals.epfWages) + ' / ' + formatINR(c.totals.epsWages) + ' / ' + formatINR(c.totals.edliWages) + '</td></tr>' +
              '<tr><td>EPF Contribution (12% Employee)</td><td style="text-align:right">' + formatINR(c.totals.eeEpfContrib) + '</td></tr>' +
              '<tr><td>EPS Contribution (8.33% Employer)</td><td style="text-align:right">' + formatINR(c.totals.erEpsContrib) + '</td></tr>' +
              '<tr><td>Employer EPF-EPS Difference (3.67%)</td><td style="text-align:right">' + formatINR(c.totals.erEpfDiff) + '</td></tr>' +
              '<tr><td>EDLI Contribution (0.5%)</td><td style="text-align:right">' + formatINR(c.totals.edliContrib) + '</td></tr>' +
              '<tr><td>EPF Admin Charges (0.5%)</td><td style="text-align:right">' + formatINR(c.totals.adminCharges) + '</td></tr>' +
              '<tr><td>Refund of Advances</td><td style="text-align:right">' + formatINR(c.totals.refundOfAdvances) + '</td></tr>' +
              '<tr><td><strong>Total Challan Payable</strong></td><td style="text-align:right"><strong>' + formatINR(c.totals.grandTotal) + '</strong></td></tr>' +
            '</tbody>' +
          '</table>' +
          '<button type="button" class="sim-btn sim-btn-success" data-sim-action="go-pay-epf">Proceed to Simulated Payment</button>' +
        '</div>';
    } else {
      bodyHtml += renderValidationSummary(p.validation);

      bodyHtml +=
        '<div class="sim-panel">' +
          '<div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:10px;margin-bottom:8px">' +
            '<div>' +
              '<div style="font-size:13px;font-weight:700">EPFO ECR Text File Upload (#~# Delimited, 12 Fields)</div>' +
              '<div style="font-size:11px;color:#475569;margin-top:2px">Format: <span style="font-family:monospace">' + EPF_HEADERS.join('#~#') + '</span></div>' +
            '</div>' +
            '<div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center">' +
              '<button type="button" class="sim-btn" data-sim-action="epf-dl-tpl">Download ECR Template (.txt)</button>' +
              '<button type="button" class="sim-btn" data-sim-action="epf-dl-sample-txt">Download Sample ECR (.txt)</button>' +
              '<label class="sim-btn sim-btn-primary" style="display:inline-block">Upload ECR (.txt)<input type="file" id="simEpfFileInput" accept=".txt,.csv,.xlsx,.json" style="display:none"></label>' +
            '</div>' +
          '</div>' +
          (p.fileName ? '<div style="font-size:12px;color:#334155">Last uploaded file: <strong>' + escapeHtml(p.fileName) + '</strong></div>' : '') +
        '</div>';

      bodyHtml +=
        '<div class="sim-panel">' +
          '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px">' +
            '<div style="font-size:14px;font-weight:700">ECR Member Contribution Table (' + p.rows.length + ' rows)</div>' +
            '<button type="button" class="sim-btn" data-sim-action="epf-add-row">+ Add ECR Member Row</button>' +
          '</div>' +
          '<div class="sim-table-wrap"><table class="sim-table"><thead><tr>' +
            '<th>#</th><th>UAN (12 digits)</th><th>Member Name</th><th>Gross Wages</th><th>EPF Wages</th><th>EPS Wages</th><th>EDLI Wages</th><th>EPF 12%</th><th>EPS 8.33%</th><th>EDLI 0.5%</th><th>Admin 0.5%</th><th>NCP Days</th><th>Refund Adv.</th><th>Action</th>' +
          '</tr></thead><tbody>';

      if (!p.rows.length) {
        bodyHtml += '<tr><td colspan="14" style="text-align:center;padding:24px;color:#64748b">No ECR rows loaded yet. Upload a #~# delimited .txt file, add a row, or click "Load Sample Data" below.</td></tr>';
      } else {
        p.rows.forEach(function (r, idx) {
          var rowNum = idx + 1;
          var isFail = Boolean(failMap[rowNum]);
          bodyHtml += '<tr class="' + (isFail ? 'sim-row-fail' : '') + '">';
          bodyHtml += '<td>' + rowNum + (isFail ? ' <strong style="color:#b91c1c">FAIL</strong>' : '') + '</td>';
          bodyHtml += '<td><input class="sim-input" data-epf-idx="' + idx + '" data-epf-field="uan" value="' + escapeHtml(r.uan) + '"></td>';
          bodyHtml += '<td><input class="sim-input" data-epf-idx="' + idx + '" data-epf-field="memberName" value="' + escapeHtml(r.memberName) + '"></td>';
          bodyHtml += '<td><input class="sim-input" style="min-width:68px" data-epf-idx="' + idx + '" data-epf-field="grossWages" value="' + escapeHtml(r.grossWages) + '"></td>';
          bodyHtml += '<td><input class="sim-input" style="min-width:68px" data-epf-idx="' + idx + '" data-epf-field="epfWages" value="' + escapeHtml(r.epfWages) + '"></td>';
          bodyHtml += '<td><input class="sim-input" style="min-width:68px" data-epf-idx="' + idx + '" data-epf-field="epsWages" value="' + escapeHtml(r.epsWages) + '"></td>';
          bodyHtml += '<td><input class="sim-input" style="min-width:68px" data-epf-idx="' + idx + '" data-epf-field="edliWages" value="' + escapeHtml(r.edliWages) + '"></td>';
          bodyHtml += '<td><input class="sim-input" style="min-width:60px" data-epf-idx="' + idx + '" data-epf-field="epfContrib" value="' + escapeHtml(r.epfContrib) + '"></td>';
          bodyHtml += '<td><input class="sim-input" style="min-width:60px" data-epf-idx="' + idx + '" data-epf-field="epsContrib" value="' + escapeHtml(r.epsContrib) + '"></td>';
          bodyHtml += '<td><input class="sim-input" style="min-width:56px" data-epf-idx="' + idx + '" data-epf-field="edliContrib" value="' + escapeHtml(r.edliContrib) + '"></td>';
          bodyHtml += '<td><input class="sim-input" style="min-width:56px" data-epf-idx="' + idx + '" data-epf-field="adminCharges" value="' + escapeHtml(r.adminCharges) + '"></td>';
          bodyHtml += '<td><input class="sim-input" style="min-width:50px" data-epf-idx="' + idx + '" data-epf-field="ncpDays" value="' + escapeHtml(r.ncpDays) + '"></td>';
          bodyHtml += '<td><input class="sim-input" style="min-width:56px" data-epf-idx="' + idx + '" data-epf-field="refundOfAdvances" value="' + escapeHtml(r.refundOfAdvances) + '"></td>';
          bodyHtml += '<td><button type="button" class="sim-btn" style="padding:4px 8px" data-sim-del-epf="' + idx + '">Remove</button></td>';
          bodyHtml += '</tr>';
        });
      }
      bodyHtml += '</tbody></table></div></div>';
      bodyHtml += renderPassFailList(p.validation);
    }

    var canGenerate = Boolean(p.validation && p.validation.ok);
    return (
      '<div class="sim-main">' +
        '<div class="sim-topbar">' +
          '<div style="font-size:15px;font-weight:700;color:#0f2942">EPFO Electronic Challan-cum-Return (ECR)</div>' +
          '<div style="display:flex;flex-wrap:wrap;gap:10px;align-items:center">' +
            '<label style="font-size:12px;font-weight:600">Wage Month <select class="sim-select" id="simEpfMonth">' + monthOpts + '</select></label>' +
            '<label style="font-size:12px;font-weight:600">Year <select class="sim-select" id="simEpfYear">' + yearOpts + '</select></label>' +
          '</div>' +
        '</div>' +
        '<div class="sim-body">' + bodyHtml + '</div>' +
        '<div class="sim-bottombar">' +
          '<div style="display:flex;flex-wrap:wrap;gap:8px">' +
            '<button type="button" class="sim-btn" data-sim-action="epf-load-sample">Load Sample Data (10 Employees)</button>' +
            '<button type="button" class="sim-btn" data-sim-action="epf-load-errors">Load Error Practice Set</button>' +
            '<button type="button" class="sim-btn sim-btn-danger" data-sim-action="epf-reset">Reset</button>' +
          '</div>' +
          '<div style="display:flex;flex-wrap:wrap;gap:8px">' +
            (tab !== 'entry' ? '<button type="button" class="sim-btn" data-sim-action="epf-back-table">Back to Table</button>' : '') +
            '<button type="button" class="sim-btn sim-btn-primary" data-sim-action="epf-validate">Validate</button>' +
            '<button type="button" class="sim-btn sim-btn-success" data-sim-action="epf-gen-challan" ' + (canGenerate ? '' : 'disabled') + '>Generate Challan</button>' +
          '</div>' +
        '</div>' +
      '</div>'
    );
  }

  function renderMasterScreen() {
    var html =
      '<div class="sim-main">' +
        '<div class="sim-topbar">' +
          '<div style="font-size:15px;font-weight:700">Stored Employee Master (Offline Reference)</div>' +
          '<div style="display:flex;gap:8px">' +
            '<button type="button" class="sim-btn" data-sim-action="master-add-row">+ Add Master Employee</button>' +
            '<button type="button" class="sim-btn" data-sim-action="master-reset-sample">Restore 10 Sample Employees</button>' +
          '</div>' +
        '</div>' +
        '<div class="sim-body">' +
          '<div class="sim-panel">' +
            '<div style="font-size:12px;color:#475569;margin-bottom:10px">Validation checks Name, Date of Birth, and Aadhaar against these stored master records in browser localStorage.</div>' +
            '<div class="sim-table-wrap"><table class="sim-table"><thead><tr>' +
              '<th>#</th><th>IP Number (12 digits)</th><th>UAN (12 digits)</th><th>Employee Name</th><th>Date of Birth</th><th>Aadhaar (12 digits)</th><th>Date of Joining</th><th>Action</th>' +
            '</tr></thead><tbody>';
    state.master.forEach(function (m, idx) {
      html += '<tr>' +
        '<td>' + (idx + 1) + '</td>' +
        '<td><input class="sim-input" data-master-idx="' + idx + '" data-master-field="ipNumber" value="' + escapeHtml(m.ipNumber) + '"></td>' +
        '<td><input class="sim-input" data-master-idx="' + idx + '" data-master-field="uan" value="' + escapeHtml(m.uan) + '"></td>' +
        '<td><input class="sim-input" data-master-idx="' + idx + '" data-master-field="name" value="' + escapeHtml(m.name) + '"></td>' +
        '<td><input class="sim-input" data-master-idx="' + idx + '" data-master-field="dob" value="' + escapeHtml(m.dob) + '"></td>' +
        '<td><input class="sim-input" data-master-idx="' + idx + '" data-master-field="aadhaar" value="' + escapeHtml(m.aadhaar) + '"></td>' +
        '<td><input class="sim-input" data-master-idx="' + idx + '" data-master-field="doj" value="' + escapeHtml(m.doj) + '"></td>' +
        '<td><button type="button" class="sim-btn" style="padding:4px 8px" data-sim-del-master="' + idx + '">Remove</button></td>' +
      '</tr>';
    });
    html += '</tbody></table></div></div></div></div>';
    return html;
  }

  function renderReceiptsScreen() {
    var active = state.filed.find(function (f) { return f.id === state.activeReceiptId; }) || state.filed[0] || null;
    var html =
      '<div class="sim-main">' +
        '<div class="sim-topbar">' +
          '<div style="font-size:15px;font-weight:700">Filed Challans &amp; Receipts History</div>' +
          '<button type="button" class="sim-btn sim-btn-danger" data-sim-action="clear-filed">Clear Filed History</button>' +
        '</div>' +
        '<div class="sim-body">';
    if (!state.filed.length) {
      html += '<div class="sim-panel">No challans have been filed yet. Complete a validated ESIC or EPF run and confirm simulated payment to see receipts here.</div>';
    } else {
      html += '<div class="sim-panel"><div class="sim-table-wrap"><table class="sim-table"><thead><tr><th>Module</th><th>Challan No</th><th>Wage Period</th><th>Total Amount</th><th>Action</th></tr></thead><tbody>';
      state.filed.forEach(function (f) {
        html += '<tr>' +
          '<td><strong>' + escapeHtml(f.module) + '</strong>' + (f.contributionType ? ' (' + escapeHtml(f.contributionType) + ')' : '') + '</td>' +
          '<td style="font-family:monospace">' + escapeHtml(f.challanNumber) + '</td>' +
          '<td>' + escapeHtml(monthLabel(f.month) + ' ' + f.year) + '</td>' +
          '<td>' + formatINR(f.totals.grandTotal) + '</td>' +
          '<td><button type="button" class="sim-btn" data-sim-view-receipt="' + escapeHtml(f.id) + '">View Receipt</button></td>' +
        '</tr>';
      });
      html += '</tbody></table></div></div>';
      if (active) html += renderReceiptView(active);
    }
    html += '</div></div>';
    return html;
  }

  function downloadFile(filename, content, mimeType) {
    try {
      var blob = new root.Blob([content], { type: mimeType || 'text/plain;charset=utf-8' });
      var url = root.URL.createObjectURL(blob);
      var a = root.document.createElement('a');
      a.href = url;
      a.download = filename;
      root.document.body.appendChild(a);
      a.click();
      root.document.body.removeChild(a);
      setTimeout(function () { root.URL.revokeObjectURL(url); }, 1000);
    } catch (_) {}
  }

  function renderUI() {
    if (!root.document) return;
    var container = root.document.getElementById('challanSimulatorContainer');
    if (!container) return;
    ensureStyles();

    var screenTitles = {
      home: 'Home',
      esic: 'ESIC Monthly Contribution',
      epf: 'EPFO ECR Filing',
      master: 'Stored Employee Master',
      receipts: 'Filed Challans & Receipts'
    };

    var contentHtml = '';
    if (state.screen === 'esic') contentHtml = renderEsicModule();
    else if (state.screen === 'epf') contentHtml = renderEpfModule();
    else if (state.screen === 'master') contentHtml = renderMasterScreen();
    else if (state.screen === 'receipts') contentHtml = renderReceiptsScreen();
    else contentHtml = renderHomeScreen();

    container.innerHTML =
      renderNoticeBanner(screenTitles[state.screen] || 'Home') +
      '<div class="sim-shell">' + renderLeftMenu() + contentHtml + '</div>';

    bindEvents(container);
  }

  function bindEvents(container) {
    container.querySelectorAll('[data-sim-nav]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        state.screen = btn.getAttribute('data-sim-nav');
        if (state.screen === 'esic') state.esicTab = 'entry';
        if (state.screen === 'epf') state.epfTab = 'entry';
        persistAll();
        renderUI();
      });
    });

    var esicM = container.querySelector('#simEsicMonth');
    if (esicM) esicM.addEventListener('change', function () {
      state.esic.month = Number(this.value);
      state.esic.validation = null;
      persistAll();
    });
    var esicY = container.querySelector('#simEsicYear');
    if (esicY) esicY.addEventListener('change', function () {
      state.esic.year = Number(this.value);
      state.esic.validation = null;
      persistAll();
    });
    var esicT = container.querySelector('#simEsicType');
    if (esicT) esicT.addEventListener('change', function () {
      state.esic.contributionType = this.value;
      state.esic.validation = null;
      persistAll();
    });

    var epfM = container.querySelector('#simEpfMonth');
    if (epfM) epfM.addEventListener('change', function () {
      state.epf.month = Number(this.value);
      state.epf.validation = null;
      persistAll();
    });
    var epfY = container.querySelector('#simEpfYear');
    if (epfY) epfY.addEventListener('change', function () {
      state.epf.year = Number(this.value);
      state.epf.validation = null;
      persistAll();
    });

    container.querySelectorAll('[data-esic-idx]').forEach(function (inp) {
      inp.addEventListener('input', function () {
        var idx = Number(this.getAttribute('data-esic-idx'));
        var field = this.getAttribute('data-esic-field');
        if (state.esic.rows[idx]) {
          state.esic.rows[idx][field] = this.value;
          if (field === 'totalWages') {
            var w = Number(this.value);
            if (isFinite(w) && w >= 0) {
              state.esic.rows[idx].eeContrib = String(Math.round(w * 0.0075));
              state.esic.rows[idx].erContrib = String(Math.round(w * 0.0325));
              var eeInp = container.querySelector('[data-esic-idx="' + idx + '"][data-esic-field="eeContrib"]');
              var erInp = container.querySelector('[data-esic-idx="' + idx + '"][data-esic-field="erContrib"]');
              if (eeInp) eeInp.value = state.esic.rows[idx].eeContrib;
              if (erInp) erInp.value = state.esic.rows[idx].erContrib;
            }
          }
          state.esic.validation = null;
          var g1 = container.querySelector("[data-sim-action=\"esic-gen-challan\"]");
          if (g1) g1.disabled = true;
          persistAll();
        }
      });
    });

    container.querySelectorAll('[data-epf-idx]').forEach(function (inp) {
      inp.addEventListener('input', function () {
        var idx = Number(this.getAttribute('data-epf-idx'));
        var field = this.getAttribute('data-epf-field');
        if (state.epf.rows[idx]) {
          state.epf.rows[idx][field] = this.value;
          state.epf.validation = null;
          var g2 = container.querySelector("[data-sim-action=\"epf-gen-challan\"]");
          if (g2) g2.disabled = true;
          persistAll();
        }
      });
    });

    container.querySelectorAll('[data-master-idx]').forEach(function (inp) {
      inp.addEventListener('input', function () {
        var idx = Number(this.getAttribute('data-master-idx'));
        var field = this.getAttribute('data-master-field');
        if (state.master[idx]) {
          state.master[idx][field] = this.value;
          persistAll();
        }
      });
    });

    container.querySelectorAll('[data-sim-del-esic]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var idx = Number(this.getAttribute('data-sim-del-esic'));
        state.esic.rows.splice(idx, 1);
        state.esic.validation = null;
        persistAll();
        renderUI();
      });
    });

    container.querySelectorAll('[data-sim-del-epf]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var idx = Number(this.getAttribute('data-sim-del-epf'));
        state.epf.rows.splice(idx, 1);
        state.epf.validation = null;
        persistAll();
        renderUI();
      });
    });

    container.querySelectorAll('[data-sim-del-master]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var idx = Number(this.getAttribute('data-sim-del-master'));
        state.master.splice(idx, 1);
        persistAll();
        renderUI();
      });
    });

    container.querySelectorAll('[data-sim-view-receipt]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        state.activeReceiptId = this.getAttribute('data-sim-view-receipt');
        persistAll();
        renderUI();
      });
    });

    var esicFile = container.querySelector('#simEsicFileInput');
    if (esicFile) {
      esicFile.addEventListener('change', function () {
        var file = this.files && this.files[0];
        if (!file) return;
        var isCsv = /\.csv$/i.test(file.name) || !/\.(xlsx|xls)$/i.test(file.name);
        var reader = new root.FileReader();
        reader.onload = function (ev) {
          var parsed = parseEsicFileContent(file.name, ev.target.result, root.XLSX);
          state.esic.fileName = file.name;
          state.esic.fileErrors = parsed.fatalErrors;
          state.esic.rawRowErrors = parsed.rawRowErrors;
          state.esic.rows = parsed.rows;
          state.esic.validation = validateEsic({
            month: state.esic.month,
            year: state.esic.year,
            contributionType: state.esic.contributionType,
            rows: state.esic.rows,
            master: state.master,
            filedList: state.filed,
            fileErrors: state.esic.fileErrors,
            rawRowErrors: state.esic.rawRowErrors
          });
          persistAll();
          renderUI();
        };
        if (isCsv) reader.readAsText(file);
        else reader.readAsArrayBuffer(file);
      });
    }

    var epfFile = container.querySelector('#simEpfFileInput');
    if (epfFile) {
      epfFile.addEventListener('change', function () {
        var file = this.files && this.files[0];
        if (!file) return;
        var reader = new root.FileReader();
        reader.onload = function (ev) {
          var parsed = parseEpfEcrText(file.name, ev.target.result);
          state.epf.fileName = file.name;
          state.epf.fileErrors = parsed.fatalErrors;
          state.epf.rawRowErrors = parsed.rawRowErrors;
          state.epf.rows = parsed.rows;
          state.epf.validation = validateEpf({
            month: state.epf.month,
            year: state.epf.year,
            rows: state.epf.rows,
            master: state.master,
            filedList: state.filed,
            fileErrors: state.epf.fileErrors,
            rawRowErrors: state.epf.rawRowErrors
          });
          persistAll();
          renderUI();
        };
        reader.readAsText(file);
      });
    }

    container.querySelectorAll('[data-sim-action]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var act = btn.getAttribute('data-sim-action');
        handleAction(act, container);
      });
    });
  }

  function handleAction(act, container) {
    if (act === 'reset-all') {
      state.master = getSampleMaster();
      state.filed = [];
      state.esic = { month: 11, year: 2026, contributionType: 'MC', rows: [], fileErrors: [], rawRowErrors: {}, fileName: '', validation: null, activeChallan: null };
      state.epf = { month: 11, year: 2026, rows: [], fileErrors: [], rawRowErrors: {}, fileName: '', validation: null, activeChallan: null };
      state.esicTab = 'entry';
      state.epfTab = 'entry';
      state.activeReceiptId = null;
      persistAll();
      renderUI();
      return;
    }

    if (act === 'esic-load-sample' || act === 'esic-load-errors') {
      state.master = state.master.length ? state.master : getSampleMaster();
      state.esic.rows = getSampleEsicRows(state.esic.month, state.esic.year, act === 'esic-load-errors');
      state.esic.fileErrors = [];
      state.esic.rawRowErrors = {};
      state.esic.fileName = '';
      state.esic.validation = null;
      state.esicTab = 'entry';
      persistAll();
      renderUI();
      return;
    }

    if (act === 'esic-add-row') {
      state.esic.rows.push({ ipNumber: '', name: '', dob: '', aadhaar: '', doj: '', doe: '', days: '30', totalWages: '0', eeContrib: '0', erContrib: '0' });
      state.esic.validation = null;
      persistAll();
      renderUI();
      return;
    }

    if (act === 'esic-reset') {
      state.esic.rows = [];
      state.esic.fileErrors = [];
      state.esic.rawRowErrors = {};
      state.esic.fileName = '';
      state.esic.validation = null;
      state.esic.activeChallan = null;
      state.esicTab = 'entry';
      persistAll();
      renderUI();
      return;
    }

    if (act === 'esic-validate') {
      state.esic.validation = validateEsic({
        month: state.esic.month,
        year: state.esic.year,
        contributionType: state.esic.contributionType,
        rows: state.esic.rows,
        master: state.master,
        filedList: state.filed,
        fileErrors: state.esic.fileErrors,
        rawRowErrors: state.esic.rawRowErrors
      });
      state.esicTab = 'entry';
      persistAll();
      renderUI();
      return;
    }

    if (act === 'esic-gen-challan') {
      if (!state.esic.validation || !state.esic.validation.ok) return;
      state.esic.activeChallan = buildEsicChallanSummary(state.esic);
      state.esicTab = 'challan';
      persistAll();
      renderUI();
      return;
    }

    if (act === 'go-pay-esic') {
      state.esicTab = 'payment';
      persistAll();
      renderUI();
      return;
    }

    if (act === 'cancel-pay-esic') {
      state.esicTab = 'challan';
      persistAll();
      renderUI();
      return;
    }

    if (act === 'confirm-pay-esic' && state.esic.activeChallan) {
      var bankEl = container.querySelector('#simPayBank');
      var modeEl = container.querySelector('#simPayMode');
      state.esic.activeChallan.status = 'PAID';
      state.esic.activeChallan.paidAt = new Date().toISOString();
      state.esic.activeChallan.transactionRef = 'TXN-ESIC-' + Math.floor(10000000 + Math.random() * 90000000);
      state.esic.activeChallan.paymentBank = bankEl ? bankEl.value : state.paymentBank;
      state.esic.activeChallan.paymentMode = modeEl ? modeEl.value : state.paymentMode;
      state.filed.unshift(state.esic.activeChallan);
      state.activeReceiptId = state.esic.activeChallan.id;
      state.esicTab = 'receipt';
      persistAll();
      renderUI();
      return;
    }

    if (act === 'esic-back-table') {
      state.esicTab = 'entry';
      persistAll();
      renderUI();
      return;
    }

    if (act === 'esic-dl-csv-tpl') {
      var csv = ESIC_HEADERS.join(',') + '\n' +
        getSampleEsicRows(state.esic.month, state.esic.year, false).slice(0, 2).map(function (r) {
          return [r.ipNumber, r.name, r.dob, r.aadhaar, r.doj, r.doe, r.days, r.totalWages, r.eeContrib, r.erContrib].join(',');
        }).join('\n');
      downloadFile('ESIC_Monthly_Contribution_Template.csv', csv, 'text/csv;charset=utf-8');
      return;
    }

    if (act === 'esic-dl-xlsx-tpl') {
      if (root.XLSX) {
        var aoa = [ESIC_HEADERS].concat(getSampleEsicRows(state.esic.month, state.esic.year, false).slice(0, 2).map(function (r) {
          return [r.ipNumber, r.name, r.dob, r.aadhaar, r.doj, r.doe, Number(r.days), Number(r.totalWages), Number(r.eeContrib), Number(r.erContrib)];
        }));
        var ws = root.XLSX.utils.aoa_to_sheet(aoa);
        var wb = root.XLSX.utils.book_new();
        root.XLSX.utils.book_append_sheet(wb, ws, 'ESIC Contribution');
        root.XLSX.writeFile(wb, 'ESIC_Monthly_Contribution_Template.xlsx');
      }
      return;
    }

    if (act === 'epf-load-sample' || act === 'epf-load-errors') {
      state.master = state.master.length ? state.master : getSampleMaster();
      state.epf.rows = getSampleEpfRows(state.epf.month, state.epf.year, act === 'epf-load-errors');
      state.epf.fileErrors = [];
      state.epf.rawRowErrors = {};
      state.epf.fileName = '';
      state.epf.validation = null;
      state.epfTab = 'entry';
      persistAll();
      renderUI();
      return;
    }

    if (act === 'epf-add-row') {
      state.epf.rows.push({ uan: '', memberName: '', grossWages: '0', epfWages: '0', epsWages: '0', edliWages: '0', epfContrib: '0', epsContrib: '0', edliContrib: '0', adminCharges: '0', ncpDays: '0', refundOfAdvances: '0' });
      state.epf.validation = null;
      persistAll();
      renderUI();
      return;
    }

    if (act === 'epf-reset') {
      state.epf.rows = [];
      state.epf.fileErrors = [];
      state.epf.rawRowErrors = {};
      state.epf.fileName = '';
      state.epf.validation = null;
      state.epf.activeChallan = null;
      state.epfTab = 'entry';
      persistAll();
      renderUI();
      return;
    }

    if (act === 'epf-validate') {
      state.epf.validation = validateEpf({
        month: state.epf.month,
        year: state.epf.year,
        rows: state.epf.rows,
        master: state.master,
        filedList: state.filed,
        fileErrors: state.epf.fileErrors,
        rawRowErrors: state.epf.rawRowErrors
      });
      state.epfTab = 'entry';
      persistAll();
      renderUI();
      return;
    }

    if (act === 'epf-gen-challan') {
      if (!state.epf.validation || !state.epf.validation.ok) return;
      state.epf.activeChallan = buildEpfChallanSummary(state.epf);
      state.epfTab = 'challan';
      persistAll();
      renderUI();
      return;
    }

    if (act === 'go-pay-epf') {
      state.epfTab = 'payment';
      persistAll();
      renderUI();
      return;
    }

    if (act === 'cancel-pay-epf') {
      state.epfTab = 'challan';
      persistAll();
      renderUI();
      return;
    }

    if (act === 'confirm-pay-epf' && state.epf.activeChallan) {
      var bankEl2 = container.querySelector('#simPayBank');
      var modeEl2 = container.querySelector('#simPayMode');
      state.epf.activeChallan.status = 'PAID';
      state.epf.activeChallan.paidAt = new Date().toISOString();
      state.epf.activeChallan.transactionRef = 'TXN-EPFO-' + Math.floor(10000000 + Math.random() * 90000000);
      state.epf.activeChallan.paymentBank = bankEl2 ? bankEl2.value : state.paymentBank;
      state.epf.activeChallan.paymentMode = modeEl2 ? modeEl2.value : state.paymentMode;
      state.filed.unshift(state.epf.activeChallan);
      state.activeReceiptId = state.epf.activeChallan.id;
      state.epfTab = 'receipt';
      persistAll();
      renderUI();
      return;
    }

    if (act === 'epf-back-table') {
      state.epfTab = 'entry';
      persistAll();
      renderUI();
      return;
    }

    if (act === 'epf-dl-tpl') {
      downloadFile('EPFO_ECR_Template.txt', EPF_HEADERS.join('#~#') + '\n', 'text/plain;charset=utf-8');
      return;
    }

    if (act === 'epf-dl-sample-txt') {
      var lines = [EPF_HEADERS.join('#~#')].concat(getSampleEpfRows(state.epf.month, state.epf.year, false).map(function (r) {
        return [r.uan, r.memberName, r.grossWages, r.epfWages, r.epsWages, r.edliWages, r.epfContrib, r.epsContrib, r.edliContrib, r.adminCharges, r.ncpDays, r.refundOfAdvances].join('#~#');
      }));
      downloadFile('EPFO_ECR_Sample_' + pad2(state.epf.month) + '_' + state.epf.year + '.txt', lines.join('\n'), 'text/plain;charset=utf-8');
      return;
    }

    if (act === 'master-add-row') {
      state.master.push({ ipNumber: '', uan: '', name: '', dob: '', aadhaar: '', doj: '' });
      persistAll();
      renderUI();
      return;
    }

    if (act === 'master-reset-sample') {
      state.master = getSampleMaster();
      persistAll();
      renderUI();
      return;
    }

    if (act === 'clear-filed') {
      state.filed = [];
      state.activeReceiptId = null;
      persistAll();
      renderUI();
      return;
    }

    if (act === 'print-receipt' && typeof root.print === 'function') {
      root.print();
    }
  }

  hydrateState();

  root.ATPLEpfoEsicSimulator = {
    VERSION: MODULE_VERSION,
    NOTICE_TEXT: NOTICE_TEXT,
    ESIC_HEADERS: ESIC_HEADERS,
    EPF_HEADERS: EPF_HEADERS,
    renderUI: renderUI,
    getSampleMaster: getSampleMaster,
    getSampleEsicRows: getSampleEsicRows,
    getSampleEpfRows: getSampleEpfRows,
    parseEsicFileContent: parseEsicFileContent,
    parseEpfEcrText: parseEpfEcrText,
    validateEsic: validateEsic,
    validateEpf: validateEpf,
    buildEsicChallanSummary: buildEsicChallanSummary,
    buildEpfChallanSummary: buildEpfChallanSummary,
    getState: function () { return state; }
  };
})(typeof window !== 'undefined' ? window : globalThis);
