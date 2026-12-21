/* ATPL Employee Code Validator & Remember Register V1
   Standalone feature for checking whether an Employee Code is valid/active/left/available
   against live Employee Master + saving Code & Name entries for quick recall.
   Persists locally in localStorage and syncs safely via _atpl_system system records when cloud token is available.
*/
(function (root) {
  'use strict';

  var VERSION = '2026.12.21-code-check-v1';
  if (root && typeof window !== 'undefined' && root === window && root.__ATPL_CODE_CHECK_REGISTER_V1__ === VERSION) {
    return;
  }
  if (root && typeof window !== 'undefined' && root === window) {
    root.__ATPL_CODE_CHECK_REGISTER_V1__ = VERSION;
  }

  var STORAGE_KEY = 'ATPL_CodeCheckRegister_V1';
  var SYS_REC_ID = '__ATPL_SYS__CODE_REGISTER_V1';
  var SYS_KIND = 'code_register_v1';
  var TOKEN_KEY = 'ATPL_RemoteToken_V1';
  var ALT_TOKEN_KEY = 'ATPL_SharedToken_V1';
  var BUS_NAME = 'ATPL_ERP_TRIGGER_BUS';

  // ---------------- Pure Helpers ----------------
  function cleanText(v) {
    return v == null ? '' : String(v).replace(/\s+/g, ' ').trim();
  }

  function normCode(v) {
    var s = cleanText(v).toUpperCase().replace(/\s+/g, '');
    if (/^\d+\.0+$/.test(s)) s = s.replace(/\.0+$/, '');
    return s;
  }

  function normName(v) {
    return cleanText(v).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  }

  function esc(v) {
    return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) {
      return c === '&' ? '&amp;' : c === '<' ? '&lt;' : c === '>' ? '&gt;' : c === '"' ? '&quot;' : '&#39;';
    });
  }

  function readLS(key, fallback) {
    try {
      if (typeof localStorage === 'undefined') return fallback;
      var raw = localStorage.getItem(key);
      if (!raw) return fallback;
      return JSON.parse(raw);
    } catch (_) {
      return fallback;
    }
  }

  function writeLS(key, val) {
    try {
      if (typeof localStorage === 'undefined') return false;
      localStorage.setItem(key, JSON.stringify(val));
      return true;
    } catch (_) {
      return false;
    }
  }

  function getMasterList(customMaster) {
    if (Array.isArray(customMaster)) return customMaster;
    if (root && root.EM && Array.isArray(root.EM.data) && root.EM.data.length) return root.EM.data;
    if (root && Array.isArray(root.EMP_MASTER_DATA) && root.EMP_MASTER_DATA.length) return root.EMP_MASTER_DATA;
    var keys = ['AroraTextilesEmployeeMasterV3', 'ATPL_EmployeeMaster_V3', 'EM_DATA'];
    for (var i = 0; i < keys.length; i++) {
      var arr = readLS(keys[i], null);
      if (Array.isArray(arr) && arr.length) return arr;
    }
    return [];
  }

  function empCodeOf(e) {
    if (!e) return '';
    return normCode(e.emp_id || e.code || e.empCode || e.id || '');
  }

  function empNameOf(e) {
    if (!e) return '';
    return cleanText(e.name || e.emp_name || e.employee_name || '');
  }

  function isEmpLeft(e) {
    if (!e) return false;
    if (root && typeof root.emIsLeft === 'function') {
      try { return !!root.emIsLeft(e); } catch (_) {}
    }
    var st = String(e.status || '').toUpperCase().trim();
    if (st === 'LEFT' || st === 'EXITED' || st === 'RESIGNED' || st === 'TERMINATED' || st === 'DOL' || st === 'INACTIVE') return true;
    var dol = cleanText(e.dol || e.leaving_date || e.dolField || e.date_of_leaving || '');
    return !!(dol && dol !== 'NA' && dol !== '-' && dol !== '—');
  }

  function isEmpAgeProblem(e) {
    if (!e) return false;
    if (root && typeof root.emIsAgeProblem === 'function') {
      try { return !!root.emIsAgeProblem(e); } catch (_) {}
    }
    var st = String(e.age_status || '').toUpperCase().trim();
    return st === 'AGE_PROBLEM' || st === 'AGEPROBLEM';
  }

  function parseCodeQueries(input) {
    var raw = cleanText(input);
    if (!raw) return [];
    return String(input || '')
      .split(/[\n,;]+/)
      .map(function (s) { return cleanText(s); })
      .filter(Boolean);
  }

  function parseBulkCodeNameLines(text) {
    var lines = String(text || '').split(/\r?\n/);
    var out = [];
    for (var i = 0; i < lines.length; i++) {
      var line = cleanText(lines[i]);
      if (!line) continue;
      // Support "26490, Raju Kumar", "26490\tRaju Kumar", "26490 - Raju Kumar", "26490 Raju Kumar"
      var m = line.match(/^([A-Za-z0-9_-]{2,20})\s*(?:,|\t|\||:|-{1,2}|–)\s*(.+)$/);
      if (!m) {
        m = line.match(/^(\d{3,12})\s+(.+)$/);
      }
      if (m) {
        var code = normCode(m[1]);
        var rest = cleanText(m[2]);
        var parts = rest.split(/\s*,\s*/);
        var name = cleanText(parts[0]);
        var note = parts.length > 1 ? cleanText(parts.slice(1).join(', ')) : '';
        if (code && name) {
          out.push({ code: code, name: name, note: note });
        }
      }
    }
    return out;
  }

  // ---------------- Core Validation Logic ----------------
  function checkSingleQuery(query, masterList, savedEntries) {
    var qRaw = cleanText(query);
    var qCode = normCode(qRaw);
    var qName = normName(qRaw);
    var master = Array.isArray(masterList) ? masterList : getMasterList();
    var saved = Array.isArray(savedEntries) ? savedEntries : loadLocalEntries();

    var masterExactCode = [];
    var masterNameMatches = [];
    for (var i = 0; i < master.length; i++) {
      var e = master[i];
      if (!e || e._atpl_system || e._atpl_deleted) continue;
      var ec = empCodeOf(e);
      var en = empNameOf(e);
      if (qCode && ec === qCode) {
        masterExactCode.push(e);
      } else if (qName && en && normName(en).indexOf(qName) >= 0) {
        masterNameMatches.push(e);
      }
    }

    var savedExactCode = [];
    var savedNameMatches = [];
    for (var j = 0; j < saved.length; j++) {
      var s = saved[j];
      if (!s || s.deleted) continue;
      if (qCode && normCode(s.code) === qCode) {
        savedExactCode.push(s);
      } else if (qName && normName(s.name).indexOf(qName) >= 0) {
        savedNameMatches.push(s);
      }
    }

    var verdict = 'UNKNOWN';
    var badgeText = '🆕 AVAILABLE / NOT FOUND';
    var summary = 'Ye code abhi Employee Master ya Saved Diary me nahi hai.';

    if (masterExactCode.length > 0) {
      var activeOnes = masterExactCode.filter(function (x) { return !isEmpLeft(x); });
      var leftOnes = masterExactCode.filter(function (x) { return isEmpLeft(x); });
      var primary = activeOnes[0] || leftOnes[0];
      var ageProb = isEmpAgeProblem(primary);
      if (activeOnes.length > 0) {
        verdict = ageProb ? 'AGE_PROBLEM' : 'VALID_ACTIVE';
        badgeText = ageProb ? '⚠ VALID (AGE PROBLEM)' : '✅ VALID CODE (ACTIVE)';
        summary = 'Employee Master me ACTIVE hai: ' + (empNameOf(primary) || '—') +
          (primary.dept || primary.department || primary.card ? (' · ' + cleanText(primary.dept || primary.department || primary.card)) : '');
      } else {
        verdict = 'LEFT_DOL';
        badgeText = '🟡 EXITED / LEFT (DOL)';
        var dolDate = cleanText(primary.dol || primary.leaving_date || primary.date_of_leaving || '');
        summary = 'Pehle ' + (empNameOf(primary) || '—') + ' ke naam par tha — ab LEFT/DOL' + (dolDate ? (' (' + dolDate + ')') : '') + ' hai.';
      }
      if (savedExactCode.length > 0) {
        summary += ' | Diary me bhi saved hai (' + savedExactCode[0].name + ').';
      }
    } else if (savedExactCode.length > 0) {
      var sr = savedExactCode[0];
      if (sr.status === 'invalid') {
        verdict = 'SAVED_INVALID';
        badgeText = '❌ MARKED INVALID / BLOCKED';
      } else if (sr.status === 'pending') {
        verdict = 'SAVED_PENDING';
        badgeText = '📝 SAVED (PENDING MASTER)';
      } else {
        verdict = 'SAVED_VALID';
        badgeText = '📌 SAVED VALID IN DIARY';
      }
      summary = 'Diary me saved hai: ' + sr.name + (sr.card ? (' (' + sr.card + ')') : '') +
        (sr.note ? (' — ' + sr.note) : '');
    } else if (masterNameMatches.length > 0 || savedNameMatches.length > 0) {
      verdict = 'NAME_MATCH';
      badgeText = '🔎 NAME MATCH FOUND';
      var totalMatches = masterNameMatches.length + savedNameMatches.length;
      summary = totalMatches + ' matching name record(s) mile.';
    }

    return {
      query: qRaw,
      queryCode: qCode,
      verdict: verdict,
      badgeText: badgeText,
      summary: summary,
      masterExactCode: masterExactCode,
      masterNameMatches: masterNameMatches.slice(0, 12),
      savedExactCode: savedExactCode,
      savedNameMatches: savedNameMatches.slice(0, 12)
    };
  }

  function validateInput(input, masterList, savedEntries) {
    var queries = parseCodeQueries(input);
    if (!queries.length) return [];
    return queries.map(function (q) {
      return checkSingleQuery(q, masterList, savedEntries);
    });
  }

  // ---------------- Storage & Cloud Sync ----------------
  function loadLocalEntries() {
    var raw = readLS(STORAGE_KEY, []);
    if (!Array.isArray(raw)) return [];
    return raw.filter(function (x) { return x && x.code && !x.deleted; });
  }

  function loadAllLocalIncludingTombstones() {
    var raw = readLS(STORAGE_KEY, []);
    return Array.isArray(raw) ? raw : [];
  }

  function saveLocalAll(list) {
    writeLS(STORAGE_KEY, list);
  }

  function mergeRegisters(localList, remoteList) {
    var map = {};
    var put = function (item) {
      if (!item || !item.code) return;
      var k = normCode(item.code);
      if (!k) return;
      var prev = map[k];
      var tsNew = Date.parse(item.updatedAt || item.createdAt || 0) || 0;
      var tsPrev = prev ? (Date.parse(prev.updatedAt || prev.createdAt || 0) || 0) : -1;
      if (!prev || tsNew >= tsPrev) {
        map[k] = Object.assign({}, item, { code: k });
      }
    };
    (Array.isArray(remoteList) ? remoteList : []).forEach(put);
    (Array.isArray(localList) ? localList : []).forEach(put);
    return Object.keys(map).map(function (k) { return map[k]; }).sort(function (a, b) {
      return (Date.parse(b.updatedAt || b.createdAt || 0) || 0) - (Date.parse(a.updatedAt || a.createdAt || 0) || 0);
    });
  }

  function upsertEntries(items, opts) {
    opts = opts || {};
    var existing = loadAllLocalIncludingTombstones();
    var map = {};
    existing.forEach(function (x) {
      if (x && x.code) map[normCode(x.code)] = x;
    });
    var nowIso = new Date().toISOString();
    var added = 0;
    var updated = 0;

    items.forEach(function (item) {
      var code = normCode(item.code);
      var name = cleanText(item.name);
      if (!code || !name) return;
      var prev = map[code];
      if (prev && !prev.deleted) updated++;
      else added++;
      map[code] = {
        code: code,
        name: name,
        card: cleanText(item.card || (prev ? prev.card : '')),
        status: cleanText(item.status || (prev && !prev.deleted ? prev.status : 'valid')) || 'valid',
        note: cleanText(item.note != null ? item.note : (prev ? prev.note : '')),
        createdAt: (prev && prev.createdAt) ? prev.createdAt : nowIso,
        updatedAt: nowIso,
        deleted: false
      };
    });

    var merged = Object.keys(map).map(function (k) { return map[k]; });
    saveLocalAll(merged);
    if (!opts.skipBroadcast) broadcastChange();
    if (!opts.skipCloud) pushCloudRegister(merged);
    return { added: added, updated: updated, active: merged.filter(function (x) { return !x.deleted; }) };
  }

  function deleteEntryByCode(code) {
    var k = normCode(code);
    if (!k) return false;
    var list = loadAllLocalIncludingTombstones();
    var nowIso = new Date().toISOString();
    var found = false;
    var next = list.map(function (x) {
      if (normCode(x.code) === k) {
        found = true;
        return Object.assign({}, x, { deleted: true, updatedAt: nowIso });
      }
      return x;
    });
    if (found) {
      saveLocalAll(next);
      broadcastChange();
      pushCloudRegister(next);
    }
    return found;
  }

  function getCloudToken() {
    try {
      return cleanText(
        (typeof sessionStorage !== 'undefined' && (sessionStorage.getItem(TOKEN_KEY) || sessionStorage.getItem(ALT_TOKEN_KEY))) ||
        (typeof localStorage !== 'undefined' && (localStorage.getItem(TOKEN_KEY) || localStorage.getItem(ALT_TOKEN_KEY))) ||
        ''
      );
    } catch (_) {
      return '';
    }
  }

  function broadcastChange() {
    try {
      if (root && typeof root.BroadcastChannel === 'function') {
        var bc = new root.BroadcastChannel(BUS_NAME);
        bc.postMessage({ type: 'code_register_updated', at: Date.now() });
        bc.close();
      }
    } catch (_) {}
  }

  var state = {
    query: '',
    filter: 'all',
    tableSearch: '',
    editingCode: '',
    syncText: 'Saved locally',
    syncBusy: false
  };

  async function pullCloudRegister(silent) {
    if (!root || !root.ATPLCloudAPI || typeof root.ATPLCloudAPI.request !== 'function') return false;
    var tok = getCloudToken();
    if (!tok || /^(FAST_AUTH_|OFFLINE_|ADMIN_|LOCAL_)/i.test(tok)) return false;
    state.syncBusy = true;
    if (!silent) updateSyncLabel('Syncing cloud…');
    try {
      var res = await root.ATPLCloudAPI.request({ action: 'getSystemRecords', token: tok, kind: SYS_KIND }, { timeout: 10000, cacheMs: 0 });
      if (res && res.ok && Array.isArray(res.records)) {
        var rec = res.records.find(function (r) { return r && (r.emp_id === SYS_REC_ID || r.object_kind === SYS_KIND); });
        if (rec && Array.isArray(rec.entries)) {
          var merged = mergeRegisters(loadAllLocalIncludingTombstones(), rec.entries);
          saveLocalAll(merged);
          updateSyncLabel('Synced (' + new Date().toLocaleTimeString() + ')');
          render();
          return true;
        }
        updateSyncLabel('Cloud Ready');
      }
    } catch (_) {
      if (!silent) updateSyncLabel('Local Saved (Cloud offline)');
    } finally {
      state.syncBusy = false;
    }
    return false;
  }

  async function pushCloudRegister(allEntries) {
    if (!root || !root.ATPLCloudAPI || typeof root.ATPLCloudAPI.request !== 'function') return false;
    var tok = getCloudToken();
    if (!tok || /^(FAST_AUTH_|OFFLINE_|ADMIN_|LOCAL_)/i.test(tok)) return false;
    try {
      var payload = {
        emp_id: SYS_REC_ID,
        _atpl_system: true,
        object_kind: SYS_KIND,
        updated_at: new Date().toISOString(),
        entries: (allEntries || loadAllLocalIncludingTombstones()).slice(0, 2000)
      };
      var res = await root.ATPLCloudAPI.request({
        action: 'upsertEmployeeMaster',
        token: tok,
        emp_id: SYS_REC_ID,
        record_json: JSON.stringify(payload)
      }, { timeout: 12000 });
      if (res && res.ok) {
        updateSyncLabel('Cloud Synced (' + new Date().toLocaleTimeString() + ')');
        return true;
      }
    } catch (_) {
      updateSyncLabel('Saved Locally (Retry Sync later)');
    }
    return false;
  }

  function updateSyncLabel(txt) {
    state.syncText = txt;
    var el = q('ccrSyncLbl');
    if (el) el.textContent = txt;
  }

  // ---------------- Browser UI ----------------
  function q(id) {
    return typeof document !== 'undefined' ? document.getElementById(id) : null;
  }

  function addCss() {
    if (typeof document === 'undefined' || q('ccrStyles')) return;
    var s = document.createElement('style');
    s.id = 'ccrStyles';
    s.textContent =
      '#page-codecheck{font-family:Inter,system-ui,-apple-system,sans-serif}' +
      '#page-codecheck.active{display:flex!important;flex-direction:column!important;flex:1 1 auto!important;min-height:0!important;height:100%!important;overflow-y:auto!important;overflow-x:hidden!important;background:#f8fafc!important}' +
      '.ccr-wrap{padding:18px 22px;max-width:1360px;width:100%;margin:0 auto;box-sizing:border-box}' +
      '.ccr-head{display:flex;justify-content:space-between;align-items:flex-start;gap:12px;flex-wrap:wrap;margin-bottom:14px}' +
      '.ccr-title{font-size:20px;font-weight:900;color:#0f172a;letter-spacing:-0.02em}' +
      '.ccr-sub{font-size:12px;color:#64748b;margin-top:3px;line-height:1.45}' +
      '.ccr-head-actions{display:flex;gap:8px;align-items:center;flex-wrap:wrap}' +
      '.ccr-sync-pill{font-size:11px;font-weight:700;color:#0f766e;background:#f0fdfa;border:1px solid #99f6e4;border-radius:999px;padding:5px 11px}' +
      '.ccr-btn{height:34px;border-radius:8px;border:1px solid #cbd5e1;background:#fff;color:#334155;padding:0 13px;font-size:12px;font-weight:800;cursor:pointer;display:inline-flex;align-items:center;gap:6px}' +
      '.ccr-btn:hover{background:#f1f5f9}' +
      '.ccr-btn.primary{background:#4f46e5;color:#fff;border-color:#4f46e5}.ccr-btn.primary:hover{background:#4338ca}' +
      '.ccr-btn.green{background:#0f766e;color:#fff;border-color:#0f766e}' +
      '.ccr-grid{display:grid;grid-template-columns:1.15fr 1fr;gap:14px;margin-bottom:14px}' +
      '.ccr-card{background:#fff;border:1px solid #e2e8f0;border-radius:12px;padding:16px;box-shadow:0 1px 2px rgba(0,0,0,0.02)}' +
      '.ccr-card h3{margin:0 0 4px;font-size:14px;font-weight:900;color:#0f172a}' +
      '.ccr-card p{margin:0 0 12px;font-size:11.5px;color:#64748b}' +
      '.ccr-checkbar{display:flex;gap:8px;align-items:center}' +
      '.ccr-input{width:100%;height:38px;border:1px solid #cbd5e1;border-radius:8px;padding:0 12px;font-size:13px;color:#0f172a;background:#fff;box-sizing:border-box}' +
      '.ccr-input:focus{outline:none;border-color:#4f46e5;box-shadow:0 0 0 3px rgba(79,70,229,0.12)}' +
      '.ccr-form{display:grid;grid-template-columns:1fr 1.4fr;gap:8px}' +
      '.ccr-form .full{grid-column:1/-1}' +
      '.ccr-lbl{display:block;font-size:10px;font-weight:800;color:#64748b;text-transform:uppercase;margin-bottom:3px;letter-spacing:.03em}' +
      '.ccr-livehint{margin-top:6px;padding:7px 10px;border-radius:8px;font-size:11.5px;font-weight:700;display:none}' +
      '.ccr-livehint.ok{display:block;background:#f0fdf4;border:1px solid #86efac;color:#15803d}' +
      '.ccr-livehint.warn{display:block;background:#fffbeb;border:1px solid #fde68a;color:#92400e}' +
      '.ccr-livehint.info{display:block;background:#eff6ff;border:1px solid #bfdbfe;color:#1d4ed8}' +
      '.ccr-reslist{margin-top:12px;display:flex;flex-direction:column;gap:8px;max-height:300px;overflow-y:auto}' +
      '.ccr-resitem{border:1px solid #e2e8f0;border-radius:10px;padding:11px 13px;background:#f8fafc}' +
      '.ccr-resitem.VALID_ACTIVE,.ccr-resitem.SAVED_VALID{background:#f0fdf4;border-color:#86efac}' +
      '.ccr-resitem.LEFT_DOL,.ccr-resitem.AGE_PROBLEM,.ccr-resitem.SAVED_PENDING{background:#fffbeb;border-color:#fde68a}' +
      '.ccr-resitem.SAVED_INVALID{background:#fef2f2;border-color:#fecaca}' +
      '.ccr-resitem.UNKNOWN{background:#eff6ff;border-color:#bfdbfe}' +
      '.ccr-pill{display:inline-flex;padding:3px 9px;border-radius:999px;font-size:10px;font-weight:900;white-space:nowrap}' +
      '.ccr-pill.ok{background:#dcfce7;color:#15803d}.ccr-pill.warn{background:#fef3c7;color:#b45309}.ccr-pill.bad{background:#fee2e2;color:#dc2626}.ccr-pill.info{background:#dbeafe;color:#1d4ed8}' +
      '.ccr-kpis{display:grid;grid-template-columns:repeat(4,1fr);gap:10px;margin-bottom:14px}' +
      '.ccr-kpi{background:#fff;border:1px solid #e2e8f0;border-radius:10px;padding:11px 14px}' +
      '.ccr-kpi small{display:block;font-size:10px;font-weight:800;text-transform:uppercase;color:#64748b}' +
      '.ccr-kpi b{display:block;font-size:20px;font-weight:900;color:#0f172a;margin-top:3px}' +
      '.ccr-toolbar{display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;background:#fff;border:1px solid #e2e8f0;border-radius:10px 10px 0 0;padding:10px 14px}' +
      '.ccr-filters{display:flex;gap:6px;flex-wrap:wrap}' +
      '.ccr-fbtn{border:1px solid #cbd5e1;background:#f8fafc;color:#475569;border-radius:7px;padding:5px 10px;font-size:11px;font-weight:800;cursor:pointer}' +
      '.ccr-fbtn.active{background:#4f46e5;color:#fff;border-color:#4f46e5}' +
      '.ccr-table-wrap{background:#fff;border:1px solid #e2e8f0;border-top:0;border-radius:0 0 10px 10px;overflow:hidden}' +
      '.ccr-tbl{width:100%;border-collapse:collapse}' +
      '.ccr-tbl th{background:#f8fafc!important;color:#64748b!important;font-size:10px!important;text-transform:uppercase;text-align:left;padding:9px 12px!important;border-bottom:1px solid #e2e8f0!important}' +
      '.ccr-tbl td{padding:9px 12px!important;font-size:12px!important;color:#1e293b;border-bottom:1px solid #f1f5f9!important;vertical-align:middle}' +
      '.ccr-tbl tr:hover td{background:#f8fafc!important}' +
      '.ccr-mini-btn{border:1px solid #cbd5e1;background:#fff;color:#334155;border-radius:6px;padding:4px 8px;font-size:10.5px;font-weight:800;cursor:pointer;margin-right:4px}' +
      '.ccr-mini-btn.del{color:#b91c1c;border-color:#fecaca;background:#fff5f5}' +
      '.ccr-modal{display:none;position:fixed;inset:0;background:rgba(15,23,42,0.55);z-index:9999;align-items:center;justify-content:center;padding:16px}' +
      '.ccr-modal.open{display:flex}' +
      '.ccr-modal-box{background:#fff;border-radius:14px;width:min(560px,100%);padding:18px;box-shadow:0 20px 50px rgba(0,0,0,0.2)}' +
      '@media(max-width:920px){.ccr-grid{grid-template-columns:1fr}.ccr-kpis{grid-template-columns:repeat(2,1fr)}}';
    document.head.appendChild(s);
  }

  function makePage() {
    if (typeof document === 'undefined') return;
    var pg = q('page-codecheck');
    if (!pg) {
      var container = document.querySelector('.main') || document.body;
      pg = document.createElement('div');
      pg.className = 'page';
      pg.id = 'page-codecheck';
      container.appendChild(pg);
    }
    if (pg.getAttribute('data-ccr-built') === '1') return;
    pg.setAttribute('data-ccr-built', '1');
    pg.innerHTML =
      '<div class="ccr-wrap">' +
        '<div class="ccr-head">' +
          '<div>' +
            '<div class="ccr-title">🔖 Code Check &amp; Register</div>' +
            '<div class="ccr-sub">Mam puche "Ye code valid hai kya?" — yahan turant Employee Master check karo, aur naya ya yaad rakhne wala <b>Code + Naam</b> save karke rakho.</div>' +
          '</div>' +
          '<div class="ccr-head-actions">' +
            '<span class="ccr-sync-pill" id="ccrSyncLbl">' + esc(state.syncText) + '</span>' +
            '<button type="button" class="ccr-btn" id="ccrSyncBtn">☁ Sync Now</button>' +
            '<button type="button" class="ccr-btn" id="ccrBulkBtn">📋 Bulk Paste Code, Name</button>' +
            '<button type="button" class="ccr-btn green" id="ccrExportBtn">⬇ Export Excel</button>' +
          '</div>' +
        '</div>' +
        '<div class="ccr-kpis">' +
          '<div class="ccr-kpi"><small>Employee Master Loaded</small><b id="ccrKpiMaster">0</b></div>' +
          '<div class="ccr-kpi"><small>Saved Code Diary</small><b id="ccrKpiSaved">0</b></div>' +
          '<div class="ccr-kpi"><small>Valid / Active Saved</small><b id="ccrKpiValid">0</b></div>' +
          '<div class="ccr-kpi"><small>Pending / Conflict / Invalid</small><b id="ccrKpiWarn">0</b></div>' +
        '</div>' +
        '<div class="ccr-grid">' +
          '<div class="ccr-card">' +
            '<h3>🔍 Instant Code Validator</h3>' +
            '<p>Ek ya multiple codes comma/space se daalo (e.g. <code>26490, 26707</code>) ya employee ka naam likho.</p>' +
            '<div class="ccr-checkbar">' +
              '<input type="text" class="ccr-input" id="ccrCheckInput" placeholder="Code ya Naam daalo (e.g. 26490, 26810)...">' +
              '<button type="button" class="ccr-btn primary" id="ccrCheckBtn">Check</button>' +
              '<button type="button" class="ccr-btn" id="ccrClearCheckBtn">Clear</button>' +
            '</div>' +
            '<div class="ccr-reslist" id="ccrCheckResults"></div>' +
          '</div>' +
          '<div class="ccr-card">' +
            '<h3 id="ccrFormTitle">➕ Code &amp; Name Save Karo (Yaad Rakhne Ke Liye)</h3>' +
            '<p>Naya ya temporary code + naam save karo — agle baar check karte hi naam aur status turant dikhega.</p>' +
            '<form id="ccrSaveForm" class="ccr-form">' +
              '<div><label class="ccr-lbl">Employee Code *</label><input type="text" class="ccr-input" id="ccrInCode" placeholder="e.g. 26810" required></div>' +
              '<div><label class="ccr-lbl">Employee Name *</label><input type="text" class="ccr-input" id="ccrInName" placeholder="e.g. Ramesh Kumar" required></div>' +
              '<div><label class="ccr-lbl">Card / Dept (Optional)</label><input type="text" class="ccr-input" id="ccrInCard" placeholder="e.g. Card-13 / Ring"></div>' +
              '<div><label class="ccr-lbl">Status</label>' +
                '<select class="ccr-input" id="ccrInStatus">' +
                  '<option value="valid">✅ Valid / Allotted</option>' +
                  '<option value="pending">📝 Pending Master Entry</option>' +
                  '<option value="invalid">❌ Invalid / Blocked</option>' +
                '</select>' +
              '</div>' +
              '<div class="full"><label class="ccr-lbl">Remark / Yaad Rakhne Wala Note</label><input type="text" class="ccr-input" id="ccrInNote" placeholder="e.g. Mam ne confirm kiya, December joining"></div>' +
              '<div class="full ccr-livehint" id="ccrLiveHint"></div>' +
              '<div class="full" style="display:flex;gap:8px;margin-top:4px">' +
                '<button type="submit" class="ccr-btn primary" id="ccrSaveBtn">💾 Save Code &amp; Name</button>' +
                '<button type="button" class="ccr-btn" id="ccrCancelEditBtn" style="display:none">Cancel Edit</button>' +
              '</div>' +
            '</form>' +
          '</div>' +
        '</div>' +
        '<div class="ccr-toolbar">' +
          '<div class="ccr-filters">' +
            '<button type="button" class="ccr-fbtn active" data-filter="all">All Saved</button>' +
            '<button type="button" class="ccr-fbtn" data-filter="valid">✅ Valid</button>' +
            '<button type="button" class="ccr-fbtn" data-filter="pending">📝 Pending Master</button>' +
            '<button type="button" class="ccr-fbtn" data-filter="conflict">⚠ Master Match / Left</button>' +
            '<button type="button" class="ccr-fbtn" data-filter="invalid">❌ Invalid</button>' +
          '</div>' +
          '<input type="text" class="ccr-input" id="ccrTableSearch" style="width:240px;height:32px;font-size:12px" placeholder="Search saved Code / Name...">' +
        '</div>' +
        '<div class="ccr-table-wrap" id="ccrTableBox"></div>' +
      '</div>' +
      '<div class="ccr-modal" id="ccrBulkModal">' +
        '<div class="ccr-modal-box">' +
          '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px">' +
            '<b style="font-size:15px">📋 Bulk Paste Code &amp; Name</b>' +
            '<button type="button" class="ccr-mini-btn" id="ccrBulkCloseBtn">✕</button>' +
          '</div>' +
          '<p style="font-size:11.5px;color:#64748b;margin:0 0 8px">Har line me <code>Code, Name</code> ya <code>Code Name</code> paste karo (Excel se direct 2 columns copy-paste bhi chalega):</p>' +
          '<textarea id="ccrBulkText" rows="7" style="width:100%;border:1px solid #cbd5e1;border-radius:8px;padding:10px;font-family:ui-monospace,monospace;font-size:12px;box-sizing:border-box" placeholder="26810, Ramesh Kumar&#10;26811, Suresh Yadav&#10;26812, Mohan"></textarea>' +
          '<div style="display:flex;justify-content:flex-end;gap:8px;margin-top:10px">' +
            '<button type="button" class="ccr-btn" id="ccrBulkCancelBtn">Cancel</button>' +
            '<button type="button" class="ccr-btn primary" id="ccrBulkSaveBtn">💾 Save All Entries</button>' +
          '</div>' +
        '</div>' +
      '</div>';

    wireEvents(pg);
    render();
  }

  function updateFormLiveHint(codeVal) {
    var hint = q('ccrLiveHint');
    if (!hint) return;
    var c = normCode(codeVal);
    if (!c) {
      hint.className = 'ccr-livehint';
      hint.textContent = '';
      return;
    }
    var check = checkSingleQuery(c, getMasterList(), loadLocalEntries());
    if (check.masterExactCode.length > 0) {
      var m = check.masterExactCode[0];
      var left = isEmpLeft(m);
      hint.className = 'ccr-livehint ' + (left ? 'warn' : 'ok');
      hint.textContent = (left ? '⚠ Ye code Master me LEFT/DOL hai: ' : '✅ Ye code Master me ACTIVE hai: ') + empNameOf(m);
      if (!cleanText(q('ccrInName').value)) {
        q('ccrInName').value = empNameOf(m);
      }
    } else if (check.savedExactCode.length > 0 && state.editingCode !== c) {
      hint.className = 'ccr-livehint warn';
      hint.textContent = '📌 Ye code pehle se Diary me saved hai (' + check.savedExactCode[0].name + ') — save karne par update ho jayega.';
    } else {
      hint.className = 'ccr-livehint info';
      hint.textContent = '🆕 Master me nahi mila — save karne par Diary me yaad rahega.';
    }
  }

  function wireEvents(pg) {
    if (q('ccrCheckInput')) {
      q('ccrCheckInput').oninput = function () {
        state.query = this.value;
        renderCheckResults();
      };
    }
    if (q('ccrCheckBtn')) {
      q('ccrCheckBtn').onclick = function () {
        state.query = q('ccrCheckInput') ? q('ccrCheckInput').value : '';
        renderCheckResults();
      };
    }
    if (q('ccrClearCheckBtn')) {
      q('ccrClearCheckBtn').onclick = function () {
        state.query = '';
        if (q('ccrCheckInput')) q('ccrCheckInput').value = '';
        renderCheckResults();
      };
    }
    if (q('ccrInCode')) {
      q('ccrInCode').oninput = function () {
        updateFormLiveHint(this.value);
      };
    }
    if (q('ccrSaveForm')) {
      q('ccrSaveForm').onsubmit = function (ev) {
        ev.preventDefault();
        var code = normCode(q('ccrInCode').value);
        var name = cleanText(q('ccrInName').value);
        if (!code || !name) return;
        upsertEntries([{
          code: code,
          name: name,
          card: cleanText(q('ccrInCard').value),
          status: q('ccrInStatus').value || 'valid',
          note: cleanText(q('ccrInNote').value)
        }]);
        state.editingCode = '';
        q('ccrSaveForm').reset();
        if (q('ccrCancelEditBtn')) q('ccrCancelEditBtn').style.display = 'none';
        if (q('ccrFormTitle')) q('ccrFormTitle').textContent = '➕ Code & Name Save Karo (Yaad Rakhne Ke Liye)';
        updateFormLiveHint('');
        render();
        if (root && typeof root.showToast === 'function') {
          root.showToast('✅ Code ' + code + ' (' + name + ') save ho gaya!');
        }
      };
    }
    if (q('ccrCancelEditBtn')) {
      q('ccrCancelEditBtn').onclick = function () {
        state.editingCode = '';
        if (q('ccrSaveForm')) q('ccrSaveForm').reset();
        this.style.display = 'none';
        if (q('ccrFormTitle')) q('ccrFormTitle').textContent = '➕ Code & Name Save Karo (Yaad Rakhne Ke Liye)';
        updateFormLiveHint('');
      };
    }
    if (q('ccrTableSearch')) {
      q('ccrTableSearch').oninput = function () {
        state.tableSearch = cleanText(this.value).toLowerCase();
        renderSavedTable();
      };
    }
    Array.prototype.forEach.call(pg.querySelectorAll('.ccr-fbtn'), function (b) {
      b.onclick = function () {
        state.filter = this.getAttribute('data-filter') || 'all';
        Array.prototype.forEach.call(pg.querySelectorAll('.ccr-fbtn'), function (x) {
          x.classList.toggle('active', x === b);
        });
        renderSavedTable();
      };
    });
    if (q('ccrBulkBtn')) q('ccrBulkBtn').onclick = function () { if (q('ccrBulkModal')) q('ccrBulkModal').classList.add('open'); };
    if (q('ccrBulkCloseBtn')) q('ccrBulkCloseBtn').onclick = function () { if (q('ccrBulkModal')) q('ccrBulkModal').classList.remove('open'); };
    if (q('ccrBulkCancelBtn')) q('ccrBulkCancelBtn').onclick = function () { if (q('ccrBulkModal')) q('ccrBulkModal').classList.remove('open'); };
    if (q('ccrBulkSaveBtn')) {
      q('ccrBulkSaveBtn').onclick = function () {
        var txt = q('ccrBulkText') ? q('ccrBulkText').value : '';
        var parsed = parseBulkCodeNameLines(txt);
        if (!parsed.length) return;
        var res = upsertEntries(parsed.map(function (p) {
          return { code: p.code, name: p.name, note: p.note, status: 'valid' };
        }));
        if (q('ccrBulkText')) q('ccrBulkText').value = '';
        if (q('ccrBulkModal')) q('ccrBulkModal').classList.remove('open');
        render();
        if (root && typeof root.showToast === 'function') {
          root.showToast('✅ ' + (res.added + res.updated) + ' Code-Name entries save ho gayi!');
        }
      };
    }
    if (q('ccrSyncBtn')) q('ccrSyncBtn').onclick = function () { pullCloudRegister(false); pushCloudRegister(loadAllLocalIncludingTombstones()); };
    if (q('ccrExportBtn')) q('ccrExportBtn').onclick = exportRegisterExcel;
  }

  function exportRegisterExcel() {
    if (typeof XLSX === 'undefined') return;
    var master = getMasterList();
    var saved = loadLocalEntries();
    var rows = [['Code', 'Saved Name', 'Card / Dept', 'Register Status', 'Master Status', 'Master Name', 'Remark / Note', 'Updated At']];
    saved.forEach(function (s) {
      var chk = checkSingleQuery(s.code, master, saved);
      var m = chk.masterExactCode[0] || null;
      var mStatus = m ? (isEmpLeft(m) ? 'LEFT / DOL' : 'ACTIVE') : 'NOT IN MASTER';
      rows.push([
        s.code, s.name, s.card || '', s.status || 'valid', mStatus,
        m ? empNameOf(m) : '', s.note || '', s.updatedAt || ''
      ]);
    });
    var wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows), 'Code Register');
    XLSX.writeFile(wb, 'ATPL_Code_Check_Register.xlsx');
  }

  function pillClass(verdict) {
    if (verdict === 'VALID_ACTIVE' || verdict === 'SAVED_VALID') return 'ok';
    if (verdict === 'LEFT_DOL' || verdict === 'AGE_PROBLEM' || verdict === 'SAVED_PENDING') return 'warn';
    if (verdict === 'SAVED_INVALID') return 'bad';
    return 'info';
  }

  function renderCheckResults() {
    var box = q('ccrCheckResults');
    if (!box) return;
    var queries = parseCodeQueries(state.query);
    if (!queries.length) {
      box.innerHTML = '<div style="padding:14px;text-align:center;color:#94a3b8;font-size:12px">Upar Code ya Naam type karo — turant pata chalega ki code Valid/Active hai, Left ho chuka hai, ya Diary me saved hai.</div>';
      return;
    }
    var master = getMasterList();
    var saved = loadLocalEntries();
    var results = queries.map(function (qr) { return checkSingleQuery(qr, master, saved); });
    var html = '';
    results.forEach(function (r) {
      html += '<div class="ccr-resitem ' + esc(r.verdict) + '">' +
        '<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap">' +
          '<b style="font-size:13px">' + esc(r.query) + '</b>' +
          '<span class="ccr-pill ' + pillClass(r.verdict) + '">' + esc(r.badgeText) + '</span>' +
        '</div>' +
        '<div style="font-size:11.5px;color:#334155;margin-top:4px">' + esc(r.summary) + '</div>';

      if (r.masterNameMatches.length) {
        html += '<div style="margin-top:6px;font-size:11px;color:#475569"><b>Master Matches:</b> ' +
          r.masterNameMatches.slice(0, 5).map(function (m) {
            return esc(empCodeOf(m) + ' · ' + empNameOf(m) + (isEmpLeft(m) ? ' (LEFT)' : ' (ACTIVE)'));
          }).join(' | ') + '</div>';
      }
      if (r.savedNameMatches.length) {
        html += '<div style="margin-top:4px;font-size:11px;color:#1d4ed8"><b>Diary Matches:</b> ' +
          r.savedNameMatches.slice(0, 5).map(function (s) {
            return esc(s.code + ' · ' + s.name);
          }).join(' | ') + '</div>';
      }
      if (r.verdict === 'UNKNOWN' && r.queryCode) {
        html += '<div style="margin-top:6px"><button type="button" class="ccr-mini-btn" data-quick-fill="' + esc(r.queryCode) + '">＋ Save ' + esc(r.queryCode) + ' in Diary</button></div>';
      }
      html += '</div>';
    });
    box.innerHTML = html;
    Array.prototype.forEach.call(box.querySelectorAll('[data-quick-fill]'), function (btn) {
      btn.onclick = function () {
        var c = this.getAttribute('data-quick-fill') || '';
        if (q('ccrInCode')) {
          q('ccrInCode').value = c;
          updateFormLiveHint(c);
          q('ccrInName') && q('ccrInName').focus();
        }
      };
    });
  }

  function renderSavedTable() {
    var box = q('ccrTableBox');
    if (!box) return;
    var master = getMasterList();
    var saved = loadLocalEntries();

    var enriched = saved.map(function (s) {
      var chk = checkSingleQuery(s.code, master, saved);
      var m = chk.masterExactCode[0] || null;
      var masterBadge = '<span class="ccr-pill info">Not in Master</span>';
      var masterInfo = '—';
      var hasConflict = false;
      if (m) {
        var left = isEmpLeft(m);
        masterBadge = left
          ? '<span class="ccr-pill warn">LEFT / DOL</span>'
          : '<span class="ccr-pill ok">ACTIVE IN MASTER</span>';
        masterInfo = empNameOf(m);
        if (left || normName(masterInfo) !== normName(s.name)) hasConflict = true;
      }
      return {
        item: s,
        master: m,
        masterBadge: masterBadge,
        masterInfo: masterInfo,
        hasConflict: hasConflict
      };
    });

    var filtered = enriched.filter(function (row) {
      var s = row.item;
      if (state.filter === 'valid' && s.status !== 'valid') return false;
      if (state.filter === 'pending' && s.status !== 'pending') return false;
      if (state.filter === 'invalid' && s.status !== 'invalid') return false;
      if (state.filter === 'conflict' && !row.hasConflict && !row.master) return false;
      if (state.tableSearch) {
        var blob = (s.code + ' ' + s.name + ' ' + (s.card || '') + ' ' + (s.note || '') + ' ' + row.masterInfo).toLowerCase();
        if (blob.indexOf(state.tableSearch) < 0) return false;
      }
      return true;
    });

    if (!filtered.length) {
      box.innerHTML = '<div style="padding:26px;text-align:center;color:#64748b;font-size:12.5px">Abhi is filter me koi saved Code-Name entry nahi hai. Upar form ya <b>Bulk Paste</b> se add karo.</div>';
      return;
    }

    var html = '<table class="ccr-tbl"><thead><tr>' +
      '<th>Code</th><th>Saved Name</th><th>Card / Dept</th><th>Diary Status</th><th>Live Master Check</th><th>Remark / Note</th><th>Actions</th>' +
      '</tr></thead><tbody>';

    filtered.forEach(function (row) {
      var s = row.item;
      var stPill = s.status === 'invalid'
        ? '<span class="ccr-pill bad">❌ Invalid</span>'
        : (s.status === 'pending'
          ? '<span class="ccr-pill warn">📝 Pending</span>'
          : '<span class="ccr-pill ok">✅ Valid</span>');
      html += '<tr>' +
        '<td><b style="font-family:ui-monospace,monospace">' + esc(s.code) + '</b></td>' +
        '<td><b>' + esc(s.name) + '</b></td>' +
        '<td>' + esc(s.card || '—') + '</td>' +
        '<td>' + stPill + '</td>' +
        '<td>' + row.masterBadge + (row.masterInfo !== '—' ? ('<div style="font-size:10.5px;color:#475569;margin-top:2px">' + esc(row.masterInfo) + '</div>') : '') + '</td>' +
        '<td style="max-width:260px">' + esc(s.note || '—') + '</td>' +
        '<td>' +
          '<button type="button" class="ccr-mini-btn" data-edit="' + esc(s.code) + '">✏ Edit</button>' +
          '<button type="button" class="ccr-mini-btn del" data-del="' + esc(s.code) + '">🗑</button>' +
        '</td>' +
        '</tr>';
    });
    html += '</tbody></table>';
    box.innerHTML = html;

    Array.prototype.forEach.call(box.querySelectorAll('[data-edit]'), function (btn) {
      btn.onclick = function () {
        var code = this.getAttribute('data-edit');
        var found = loadLocalEntries().find(function (x) { return normCode(x.code) === normCode(code); });
        if (!found) return;
        state.editingCode = found.code;
        if (q('ccrInCode')) q('ccrInCode').value = found.code;
        if (q('ccrInName')) q('ccrInName').value = found.name;
        if (q('ccrInCard')) q('ccrInCard').value = found.card || '';
        if (q('ccrInStatus')) q('ccrInStatus').value = found.status || 'valid';
        if (q('ccrInNote')) q('ccrInNote').value = found.note || '';
        if (q('ccrCancelEditBtn')) q('ccrCancelEditBtn').style.display = 'inline-flex';
        if (q('ccrFormTitle')) q('ccrFormTitle').textContent = '✏ Edit Saved Code (' + found.code + ')';
        updateFormLiveHint(found.code);
      };
    });

    Array.prototype.forEach.call(box.querySelectorAll('[data-del]'), function (btn) {
      btn.onclick = function () {
        var code = this.getAttribute('data-del');
        deleteEntryByCode(code);
        render();
      };
    });
  }

  function render() {
    var master = getMasterList();
    var saved = loadLocalEntries();
    if (q('ccrKpiMaster')) q('ccrKpiMaster').textContent = String(master.filter(function (e) { return e && !e._atpl_system && !e._atpl_deleted; }).length);
    if (q('ccrKpiSaved')) q('ccrKpiSaved').textContent = String(saved.length);
    if (q('ccrKpiValid')) q('ccrKpiValid').textContent = String(saved.filter(function (x) { return x.status === 'valid'; }).length);
    if (q('ccrKpiWarn')) q('ccrKpiWarn').textContent = String(saved.filter(function (x) { return x.status !== 'valid'; }).length);
    renderCheckResults();
    renderSavedTable();
  }

  function ensureNav() {
    if (typeof document === 'undefined') return;
    var sub = q('cat-emp');
    if (!sub) return;
    if (!q('vn-codecheck')) {
      var item = document.createElement('div');
      item.className = 'vitem';
      item.id = 'vn-codecheck';
      item.setAttribute('onclick', "goPage('codecheck')");
      item.innerHTML = '<span class="vi">🔖</span>Code Check &amp; Register';
      var anchor = q('vn-emp360') || q('vn-empmaster');
      if (anchor && anchor.parentNode === sub) {
        sub.insertBefore(item, anchor.nextSibling);
      } else {
        sub.appendChild(item);
      }
    }
  }

  function patchGo() {
    if (typeof root === 'undefined' || typeof root.goPage !== 'function' || root.goPage.__ccrWrapped) return;
    var orig = root.goPage;
    function wrapped(name) {
      var r = orig.apply(this, arguments);
      if (name === 'codecheck') {
        ensureNav();
        makePage();
        var sub = q('cat-emp');
        if (sub) sub.classList.remove('collapsed');
        var arr = q('arr-emp');
        if (arr) arr.style.transform = 'rotate(0deg)';
        var vn = q('vn-codecheck');
        if (vn) vn.classList.add('active');
        var pg = q('page-codecheck');
        if (pg) pg.classList.add('active');
        render();
        pullCloudRegister(true);
      }
      return r;
    }
    wrapped.__ccrWrapped = true;
    wrapped.__original = orig;
    root.goPage = wrapped;
  }

  function boot() {
    if (typeof document === 'undefined') return;
    addCss();
    ensureNav();
    makePage();
    patchGo();
    setTimeout(function () { ensureNav(); patchGo(); pullCloudRegister(true); }, 900);
    if (typeof root.BroadcastChannel === 'function') {
      try {
        var bc = new root.BroadcastChannel(BUS_NAME);
        bc.onmessage = function (ev) {
          if (ev && ev.data && ev.data.type === 'code_register_updated') {
            render();
          }
        };
      } catch (_) {}
    }
  }

  var api = {
    version: VERSION,
    validateInput: validateInput,
    checkSingleQuery: checkSingleQuery,
    parseBulkCodeNameLines: parseBulkCodeNameLines,
    upsertEntries: upsertEntries,
    deleteEntryByCode: deleteEntryByCode,
    loadLocalEntries: loadLocalEntries,
    mergeRegisters: mergeRegisters,
    pullCloudRegister: pullCloudRegister,
    pushCloudRegister: pushCloudRegister,
    render: render
  };

  if (root && typeof window !== 'undefined' && root === window) {
    root.ATPLCodeCheckRegisterV1 = api;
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
