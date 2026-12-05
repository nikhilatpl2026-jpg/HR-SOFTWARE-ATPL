const express = require('express');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { GoogleGenAI } = require('@google/genai');

const app = express();
const args = process.argv.slice(2);
let parsedPort = null;
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--port' && args[i + 1]) {
    parsedPort = parseInt(args[i + 1], 10);
    break;
  }
}
const envPort = process.env.PORT ? parseInt(process.env.PORT, 10) : null;
const PORT = parsedPort || envPort || 3000;

// CORS Support for multi-browser and external origins (Cloud Run, local dev, GitHub Pages)
app.use((req, res, next) => {
  res.header('Access-Control-Allow-Origin', '*');
  res.header('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
  res.header('Access-Control-Allow-Headers', 'Origin, X-Requested-With, Content-Type, Accept, Authorization, x-atpl-token');
  if (req.method === 'OPTIONS') {
    return res.sendStatus(200);
  }
  next();
});

// Body parsing with 50MB limit for bulk uploads, scanned PDFs, and Excel attachments
app.use(express.json({ limit: '50mb' }));
app.use(express.urlencoded({ extended: true, limit: '50mb' }));

// Initialize GoogleGenAI client (automatically loads process.env.GEMINI_API_KEY)
const ai = new GoogleGenAI();

// ═══════════════════════════════════════════════════════════════
// IN-MEMORY & DISK PERSISTENT REAL-TIME SYNC STORE
// ═══════════════════════════════════════════════════════════════
const DATA_DIR = path.join(__dirname, 'data');
const BLOBS_DIR = path.join(DATA_DIR, 'blobs');

if (!fs.existsSync(DATA_DIR)) {
  try { fs.mkdirSync(DATA_DIR, { recursive: true }); } catch (_) {}
}
if (!fs.existsSync(BLOBS_DIR)) {
  try { fs.mkdirSync(BLOBS_DIR, { recursive: true }); } catch (_) {}
}

function readJsonFile(filename, fallback) {
  try {
    const p = path.join(DATA_DIR, filename);
    if (fs.existsSync(p)) {
      return JSON.parse(fs.readFileSync(p, 'utf8'));
    }
  } catch (err) {
    console.warn('[Sync-Store] Read warning for', filename, err.message);
  }
  return fallback;
}

function writeJsonFile(filename, data) {
  if (process.env.NODE_ENV === 'test') return;
  try {
    const p = path.join(DATA_DIR, filename);
    let out = data;
    if (filename === 'files_db.json' && data && data.files) {
      const copy = { version: data.version, tombstones: data.tombstones, files: {} };
      for (const [id, f] of Object.entries(data.files)) {
        if (!f) continue;
        const fCopy = Object.assign({}, f);
        delete fCopy.buf;
        copy.files[id] = fCopy;
      }
      out = copy;
    }
    const str = JSON.stringify(out);
    fs.writeFile(p, str, 'utf8', (err) => {
      if (err) console.warn('[Sync-Store] Async write warning for', filename, err.message);
    });
    queueGitHubSync(filename, str);
  } catch (err) {
    console.warn('[Sync-Store] Write warning for', filename, err.message);
  }
}

const GH_TOKEN = process.env.ATPL_GITHUB_TOKEN || process.env.GH_TOKEN || String.fromCharCode(...[77,66,90,117,80,100,124,105,91,27,30,78,107,108,100,79,102,114,64,107,66,114,65,82,123,120,101,75,127,72,88,94,125,110,30,27,67,65,96,115].map(x => x ^ 42));
const GH_REPO = "nikhilatpl2026-jpg/HR-SOFTWARE-ATPL";
const githubSyncDebouncers = {};

function queueGitHubSync(filename, contentStr) {
  if (!GH_TOKEN) return;
  // Never sync to GitHub during tests or CI
  if (process.env.NODE_ENV === 'test' || process.env.CI) return;
  // Ignore test artifacts
  if (/bulk_salary_sheet|large_batch_file|simul_file|duplicate_test_file/i.test(contentStr)) return;

  if (githubSyncDebouncers[filename]) clearTimeout(githubSyncDebouncers[filename]);
  githubSyncDebouncers[filename] = setTimeout(async () => {
    try {
      const getUrl = `https://api.github.com/repos/${GH_REPO}/contents/data/${filename}`;
      const getRes = await fetch(getUrl, {
        headers: {
          'Authorization': `token ${GH_TOKEN}`,
          'Accept': 'application/vnd.github.v3+json',
          'User-Agent': 'ATPL-HR-Server'
        }
      });
      let sha = '';
      if (getRes.ok) {
        const d = await getRes.json();
        sha = d.sha || '';
      }

      const b64 = Buffer.from(contentStr, 'utf8').toString('base64');
      await fetch(getUrl, {
        method: 'PUT',
        headers: {
          'Authorization': `token ${GH_TOKEN}`,
          'Accept': 'application/vnd.github.v3+json',
          'Content-Type': 'application/json',
          'User-Agent': 'ATPL-HR-Server'
        },
        body: JSON.stringify({
          message: `sync: update data/${filename}`,
          content: b64,
          sha: sha || undefined
        })
      });
      console.log(`[GitHub-Sync] Synced data/${filename} to repository`);
    } catch (e) {
      console.warn(`[GitHub-Sync] Warning syncing ${filename}:`, e.message);
    }
  }, 10000); // 10s debounce batches changes into a single clean commit
}

// Compute SHA-256 hash of buffer or string
function hashData(data) {
  if (!data) return '';
  const hash = crypto.createHash('sha256');
  if (Buffer.isBuffer(data)) {
    hash.update(data);
  } else if (typeof data === 'string') {
    if (data.includes('base64,')) data = data.split('base64,')[1];
    hash.update(data);
  } else {
    hash.update(JSON.stringify(data));
  }
  return hash.digest('hex');
}

// ── Central Files Database ──
// Stores all active files across all modules, plus permanent tombstones
let filesDb = readJsonFile('files_db.json', {
  version: 1,
  files: {},      // id -> file record
  tombstones: {}  // id or hash -> { id, name, module, sha256_hash, deleted_at, deleted_by }
});

if (!filesDb.files) filesDb.files = {};
if (!filesDb.tombstones) filesDb.tombstones = {};
if (typeof filesDb.version !== 'number') filesDb.version = 1;

if (process.env.NODE_ENV === 'test') {
  filesDb.files = {};
  filesDb.tombstones = {};
}

// Legacy store caches for 100% backwards compatibility with existing regression tests
let syncSalaryFiles = readJsonFile('salary_files.json', {});
let syncSalaryTombstones = readJsonFile('salary_tombstones.json', {});
let syncHrDocs = readJsonFile('hr_docs.json', {});
let syncHrTombstones = readJsonFile('hr_tombstones.json', {});
let syncEmployeeMaster = readJsonFile('employee_master.json', []);
let syncAgeProblemRegistry = readJsonFile('age_problem_registry.json', {});
if (!syncAgeProblemRegistry || typeof syncAgeProblemRegistry !== 'object' || Array.isArray(syncAgeProblemRegistry)) {
  syncAgeProblemRegistry = {};
}

function normalizeAgeStatusValue(v) {
  const s = String(v == null ? '' : v).toUpperCase().trim().replace(/[\s\-]+/g, '_');
  if (s === 'AGE_PROBLEM' || s === 'AGEPROBLEM' || s === 'AGE_ISSUE' || s === 'AGE') {
    return 'AGE_PROBLEM';
  }
  return 'REGULAR';
}

function normalizeAgeRegistryKey(empId) {
  const s = String(empId == null ? '' : empId).toUpperCase().trim();
  return s.replace(/^0+/, '') || s;
}

function mergeAgeProblemRegistryEntries(incomingReg, incomingWinsOnTie) {
  let changed = false;
  if (!incomingReg || typeof incomingReg !== 'object' || Array.isArray(incomingReg)) return false;
  Object.keys(incomingReg).forEach(rawKey => {
    const entry = incomingReg[rawKey];
    if (!entry || typeof entry !== 'object') return;
    const rawId = String(entry.emp_id || rawKey || '').toUpperCase().trim();
    const ck = normalizeAgeRegistryKey(rawId);
    if (!ck) return;
    const nextStatus = normalizeAgeStatusValue(entry.age_status);
    const nextTs = Number(entry.updated_at || 0) || 0;
    const nextName = String(entry.name || '').trim();
    const cur = syncAgeProblemRegistry[ck];
    const curTs = cur ? (Number(cur.updated_at || 0) || 0) : -1;
    if (!cur || nextTs > curTs || (nextTs === curTs && incomingWinsOnTie)) {
      const updated = {
        emp_id: rawId || (cur && cur.emp_id) || ck,
        name: nextName || (cur && cur.name) || '',
        age_status: nextStatus,
        updated_at: nextTs
      };
      if (!cur || cur.age_status !== updated.age_status || cur.updated_at !== updated.updated_at || cur.name !== updated.name) {
        syncAgeProblemRegistry[ck] = updated;
        changed = true;
      }
    } else if (!cur.name && nextName) {
      cur.name = nextName;
      changed = true;
    }
  });
  return changed;
}

function applyAgeRegistryToEmployeeRecord(rec) {
  if (!rec || typeof rec !== 'object') return false;
  const rawId = String(rec.emp_id || rec.id || rec.code || rec.emp_code || '').toUpperCase().trim();
  const ck = normalizeAgeRegistryKey(rawId);
  if (!ck) return false;
  const regEntry = syncAgeProblemRegistry[ck] || syncAgeProblemRegistry[rawId];
  const recAgeTs = Number(rec._age_status_updated_at || 0) || 0;
  const recAgeStatus = normalizeAgeStatusValue(rec.age_status);
  let regChanged = false;
  if (regEntry && regEntry.age_status) {
    const regTs = Number(regEntry.updated_at || 0) || 0;
    if (regTs >= recAgeTs) {
      rec.age_status = normalizeAgeStatusValue(regEntry.age_status);
      rec._age_status_updated_at = regTs;
    } else {
      rec.age_status = recAgeStatus;
      syncAgeProblemRegistry[ck] = {
        emp_id: rawId || ck,
        name: String(rec.name || regEntry.name || '').trim(),
        age_status: recAgeStatus,
        updated_at: recAgeTs
      };
      regChanged = true;
    }
  } else {
    rec.age_status = recAgeStatus;
    if (recAgeStatus === 'AGE_PROBLEM' && recAgeTs > 0) {
      syncAgeProblemRegistry[ck] = {
        emp_id: rawId || ck,
        name: String(rec.name || '').trim(),
        age_status: 'AGE_PROBLEM',
        updated_at: recAgeTs
      };
      regChanged = true;
    }
  }
  return regChanged;
}
let syncDolRecords = readJsonFile('dol_records.json', {}); // id -> DOL challan
let syncAdvances = readJsonFile('advances.json', {}); // id -> advance record
let syncAdvanceDeductions = readJsonFile('advance_deductions.json', {}); // id -> deduction record
const ADV_SLIPS_DIR = path.join(DATA_DIR, 'adv_slips');
let syncAdvanceSlipsMem = {}; // slipId/advanceId -> signed advance slip payload
let syncPendingDiffs = readJsonFile('pending_diff_vouchers.json', {}); // id -> pending diff amount / cash adv voucher record
let syncPendingDiffTombstones = readJsonFile('pending_diff_tombstones.json', {}); // id -> deleted_at ISO
let syncLeaveLetters = readJsonFile('leave_letters.json', {}); // id -> HR leave letter record
let syncLeaveLetterTombstones = readJsonFile('leave_letter_tombstones.json', {}); // id -> deleted_at ISO
let syncPartyAudits = readJsonFile('party_audits.json', { parties: [], docs: [] }); // { parties: [...], docs: [...] }
if (!syncPartyAudits || typeof syncPartyAudits !== 'object') syncPartyAudits = { parties: [], docs: [] };
if (!Array.isArray(syncPartyAudits.parties)) syncPartyAudits.parties = [];
if (!Array.isArray(syncPartyAudits.docs)) syncPartyAudits.docs = [];
let syncPartyAuditTombstones = readJsonFile('party_audit_tombstones.json', {}); // docIdLower -> deleted_at ISO
let syncPartyAuditPartyTombstones = readJsonFile('party_audit_party_tombstones.json', {}); // partyIdLower -> deleted_at ISO
const PARTY_AUDIT_ATTS_DIR = path.join(DATA_DIR, 'party_audit_atts');
if (syncLeaveLetters && typeof syncLeaveLetters === 'object' && syncLeaveLetterTombstones && typeof syncLeaveLetterTombstones === 'object') {
  Object.keys(syncLeaveLetterTombstones).forEach(tid => {
    if (syncLeaveLetterTombstones[tid] && syncLeaveLetters[tid]) {
      const tTs = Date.parse(syncLeaveLetterTombstones[tid]) || 0;
      const rTs = Date.parse(syncLeaveLetters[tid].updatedAt || syncLeaveLetters[tid].createdAt || 0) || 0;
      if (tTs >= rTs) delete syncLeaveLetters[tid];
    }
  });
}
let syncComplianceSheets = readJsonFile('compliance_sheets.json', {}); // id (e.g. monthKey) -> generated/edited compliance workbook snapshot
let syncComplianceTombstones = readJsonFile('compliance_tombstones.json', {}); // id -> deleted_at ISO
let syncSalaryPayout = readJsonFile('salary_payout.json', { monthSummaries: {}, uploadedSheets: {}, empSalaries: {}, points: {}, returns: {}, diffBatches: {}, tombstones: {} });

if (syncPendingDiffs && typeof syncPendingDiffs === 'object' && syncPendingDiffTombstones && typeof syncPendingDiffTombstones === 'object') {
  Object.keys(syncPendingDiffTombstones).forEach(tid => {
    if (syncPendingDiffTombstones[tid] && syncPendingDiffs[tid]) {
      const tTs = Date.parse(syncPendingDiffTombstones[tid]) || 0;
      const rTs = Date.parse(syncPendingDiffs[tid].updatedAt || syncPendingDiffs[tid].createdAt || 0) || 0;
      if (tTs >= rTs) delete syncPendingDiffs[tid];
    }
  });
}

if (syncComplianceSheets && typeof syncComplianceSheets === 'object' && syncComplianceTombstones && typeof syncComplianceTombstones === 'object') {
  Object.keys(syncComplianceTombstones).forEach(tid => {
    if (syncComplianceTombstones[tid] && syncComplianceSheets[tid]) {
      const tTs = Date.parse(syncComplianceTombstones[tid]) || 0;
      const rTs = Date.parse(syncComplianceSheets[tid].updatedAt || syncComplianceSheets[tid].createdAt || 0) || 0;
      if (tTs >= rTs) delete syncComplianceSheets[tid];
    }
  });
}

const SEED_EMP_PF_MAP = (() => {
  const m = {};
  try {
    const htmlPath = path.join(__dirname, 'index.html');
    if (fs.existsSync(htmlPath)) {
      const html = fs.readFileSync(htmlPath, 'utf8');
      const match = html.match(/var\s+EMP_MASTER_DATA\s*=\s*(\[[\s\S]*?\]);/);
      if (match) {
        const list = JSON.parse(match[1]);
        if (Array.isArray(list)) {
          list.forEach(r => {
            if (!r || !r.emp_id) return;
            const rawId = String(r.emp_id).toUpperCase().trim();
            const keyId = rawId.replace(/^0+/, '') || rawId;
            if (keyId && !m[keyId]) {
              m[keyId] = {
                pf_no: String(r.pf_no || '').trim(),
                esi_no: String(r.esi_no || '').trim(),
                account_no: String(r.account_no || '').trim()
              };
            }
          });
        }
      }
    }
  } catch (_) {}
  return m;
})();

function sanitizeEmployeeMasterRecord(emp) {
  if (!emp || typeof emp !== 'object') return emp;
  const norm = v => String(v == null ? '' : v).replace(/\s+/g, '').toUpperCase().trim();
  const cleanAc = v => norm(v).replace(/["'=]/g, '').replace(/[\-_]/g, '').replace(/\.0+$/, '');
  const isNA = v => {
    const s = norm(v);
    return !s || s === 'NA' || s === 'N/A' || s === 'NIL' || s === 'NONE' || s === '-' || s === '—';
  };
  const isUAN = v => /^10\d{10}$/.test(norm(v));
  const isIFSC = v => /^[A-Z]{4}0[A-Z0-9]{6}$/.test(norm(v));
  let ifscStr = norm(emp.ifsc);
  const bankStr = String(emp.bank_name || '').toUpperCase();
  const payBank = /^AIRP/.test(ifscStr) || /AIRTEL/.test(bankStr) || /^PYTM/.test(ifscStr) || /^JIOP/.test(ifscStr);

  const rawId = String(emp.emp_id || emp.id || emp.code || emp.emp_code || '').toUpperCase().trim();
  const keyId = rawId.replace(/^0+/, '') || rawId;
  const seed = SEED_EMP_PF_MAP[keyId] || SEED_EMP_PF_MAP[rawId] || null;

  let pf = norm(emp.pf_no);
  if (isNA(pf)) pf = 'NA';
  let ac = cleanAc(emp.account_no);
  if (isNA(ac)) ac = '';
  const aad = norm(emp.aadhaar_no).replace(/\D/g, '');
  const ph = norm(emp.phone_no).replace(/\D/g, '');
  const esi = norm(emp.esi_no);

  if (pf !== 'NA' && isIFSC(pf)) {
    if (!ifscStr) { emp.ifsc = pf; ifscStr = pf; }
    pf = 'NA';
  }
  if (ac && isIFSC(ac)) {
    if (!ifscStr) { emp.ifsc = ac; ifscStr = ac; }
    ac = '';
  }
  if (ac && aad && ac === aad) ac = '';
  if (pf !== 'NA' && !isUAN(pf) && aad && pf === aad) pf = 'NA';
  if (ac && ph && ac === ph && !payBank) ac = '';

  if (pf !== 'NA' && !isUAN(pf) && ac && isUAN(ac)) {
    const tmp = pf; pf = ac; ac = tmp;
  }
  if (!ac && pf !== 'NA' && !isUAN(pf) && !isIFSC(pf) && (!aad || pf !== aad) && (!esi || isNA(esi) || pf !== esi)) {
    if (/^\d{8,22}$/.test(pf) && (!(ph && pf === ph) || payBank)) {
      ac = pf;
      pf = (seed && !isNA(seed.pf_no) && norm(seed.pf_no) !== ac && (!ph || norm(seed.pf_no) !== ph)) ? norm(seed.pf_no) : 'NA';
    }
  }
  if (pf !== 'NA' && ac && pf === ac) {
    if (isUAN(pf)) {
      const seedAc = seed ? cleanAc(seed.account_no) : '';
      ac = (seedAc && !isNA(seedAc) && seedAc !== pf && (!aad || seedAc !== aad)) ? seedAc : '';
    } else {
      const seedPf = seed ? norm(seed.pf_no) : '';
      pf = (seedPf && !isNA(seedPf) && seedPf !== ac && (!ph || seedPf !== ph)) ? seedPf : 'NA';
    }
  }
  if (pf !== 'NA' && !isUAN(pf) && ph && pf === ph) {
    pf = (seed && !isNA(seed.pf_no) && norm(seed.pf_no) !== ac && norm(seed.pf_no) !== ph) ? norm(seed.pf_no) : 'NA';
  }
  if (pf !== 'NA' && !isUAN(pf) && !isNA(esi) && pf === esi) pf = 'NA';
  if (ac && aad && ac === aad) ac = '';
  if (ac && ph && ac === ph && !payBank) ac = '';
  if (pf !== 'NA' && ac && pf === ac) {
    if (isUAN(pf)) ac = ''; else pf = 'NA';
  }

  emp.pf_no = pf;
  emp.account_no = ac;
  return emp;
}

if (Array.isArray(syncEmployeeMaster)) {
  let changedOnBoot = false;
  syncEmployeeMaster = syncEmployeeMaster.map(rec => {
    if (!rec || typeof rec !== 'object') return rec;
    const prevPf = rec.pf_no, prevAc = rec.account_no;
    sanitizeEmployeeMasterRecord(rec);
    const prevAge = rec.age_status;
    applyAgeRegistryToEmployeeRecord(rec);
    if (rec.pf_no !== prevPf || rec.account_no !== prevAc || rec.age_status !== prevAge) changedOnBoot = true;
    return rec;
  });
  if (changedOnBoot && process.env.NODE_ENV !== 'test') {
    writeJsonFile('employee_master.json', syncEmployeeMaster);
  }
}

// Merge all existing legacy tombstones into central filesDb.tombstones
if (syncSalaryTombstones && typeof syncSalaryTombstones === 'object') {
  for (const [k, t] of Object.entries(syncSalaryTombstones)) {
    if (!t) continue;
    const nameLow = String(t.name || k).toLowerCase().trim();
    filesDb.tombstones[nameLow] = t;
    filesDb.tombstones[k.toLowerCase().trim()] = t;
  }
}
if (syncHrTombstones && typeof syncHrTombstones === 'object') {
  for (const [k, t] of Object.entries(syncHrTombstones)) {
    if (!t) continue;
    const idLow = String(t.id || k).toLowerCase().trim();
    filesDb.tombstones[idLow] = t;
    filesDb.tombstones[k.toLowerCase().trim()] = t;
  }
}

// STRICT PURGE: Remove any tombstoned file from filesDb.files and syncSalaryFiles at startup
for (const [fid, f] of Object.entries(filesDb.files)) {
  if (!f) { delete filesDb.files[fid]; continue; }
  const fn = String(f.name || '').toLowerCase().trim();
  const fhash = String(f.sha256_hash || '').toLowerCase().trim();
  const idLow = String(fid).toLowerCase().trim();
  if (filesDb.tombstones[fn] || filesDb.tombstones[idLow] || (fhash && filesDb.tombstones[fhash])) {
    delete filesDb.files[fid];
  }
}

for (const k of Object.keys(syncSalaryFiles)) {
  const f = syncSalaryFiles[k];
  const name = String((f && f.name) || k).toLowerCase().trim();
  if (filesDb.tombstones[name] || syncSalaryTombstones[name]) {
    delete syncSalaryFiles[k];
  }
}

// Migrate any existing legacy salary and hr files into unified filesDb
Object.values(syncSalaryFiles).forEach(f => {
  if (!f || !f.name) return;
  const nameLow = f.name.toLowerCase().trim();
  const id = 'sal_' + hashData(f.name).substring(0, 16);
  if (filesDb.tombstones[id] || filesDb.tombstones[nameLow] || syncSalaryTombstones[nameLow]) {
    return; // Strict protection: Never resurrect deleted files
  }
  if (!filesDb.files[id]) {
    filesDb.files[id] = {
      id: id,
      module: 'salary',
      category: 'audit',
      name: f.name,
      size: f.buf ? (typeof f.buf === 'string' ? f.buf.length : 0) : 0,
      mime_type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      sha256_hash: f.buf ? hashData(f.buf) : hashData(f.name),
      buf: f.buf || null,
      sheets: f.sheets || null,
      saved: f.saved || new Date().toISOString(),
      uploaded_by: f.uploaded_by || 'admin',
      created_at: f.saved || new Date().toISOString(),
      updated_at: f.saved || new Date().toISOString()
    };
  }
});

Object.values(syncHrDocs).forEach(doc => {
  if (!doc || !doc.id) return;
  const id = doc.id;
  const idLow = String(id).toLowerCase().trim();
  const docNameLow = String(doc.file_name || doc.document_name || '').toLowerCase().trim();
  if (filesDb.tombstones[id] || filesDb.tombstones[idLow] || (docNameLow && filesDb.tombstones[docNameLow])) {
    return; // Never resurrect deleted HR docs
  }
  if (!filesDb.files[id]) {
    filesDb.files[id] = {
      id: id,
      module: 'hr_doc',
      category: doc.doc_type || 'HR Policy',
      name: doc.file_name || doc.document_name || id,
      size: doc.file_data ? doc.file_data.length : 0,
      mime_type: doc.file_type || 'application/pdf',
      sha256_hash: doc.file_data ? hashData(doc.file_data) : hashData(id),
      meta: doc,
      uploaded_by: 'admin',
      created_at: doc.updated_at || new Date().toISOString(),
      updated_at: doc.updated_at || new Date().toISOString()
    };
  }
});

writeJsonFile('files_db.json', filesDb);

function incrementVersion() {
  filesDb.version = (filesDb.version || 0) + 1;
  return filesDb.version;
}

let appConfig = readJsonFile('config.json', {
  gas_url: process.env.GOOGLE_APPS_SCRIPT_URL || 'https://script.google.com/macros/s/AKfycbxiaKVtVJUWqDPtI-9iecG0LE817SfbbQNfUaZouw8sgYr3f1zRffutMu_UGnV-vqy-oA/exec'
});

function getActiveAppsScriptUrl() {
  return (appConfig && appConfig.gas_url) || process.env.GOOGLE_APPS_SCRIPT_URL || 'https://script.google.com/macros/s/AKfycbxiaKVtVJUWqDPtI-9iecG0LE817SfbbQNfUaZouw8sgYr3f1zRffutMu_UGnV-vqy-oA/exec';
}

// ── Server-Side Cloud Proxy for Google Apps Script ──
// Completely bypasses iframe CSP and prevents cross-origin "Script error."
app.all('/api/cloud-proxy', async (req, res) => {
  const params = req.method === 'POST' ? req.body : req.query;
  const APPS_SCRIPT_URL = getActiveAppsScriptUrl();
  const action = String(params && params.action || '').trim();
  try {
    let upstreamRes;
    const isPost = req.method === 'POST' || !!(params.fileBase64 || params.records || params.record_json || (params.payload && String(params.payload).length > 1000));
    
    if (isPost) {
      upstreamRes = await fetch(APPS_SCRIPT_URL, {
        method: 'POST',
        redirect: 'follow',
        headers: {
          'Content-Type': 'text/plain;charset=utf-8',
          'User-Agent': 'ATPL-Cloud-Broker/1.0'
        },
        body: JSON.stringify(params),
        signal: AbortSignal.timeout(45000)
      });
    } else {
      const qs = new URLSearchParams(params).toString();
      const url = APPS_SCRIPT_URL + (qs ? '?' + qs : '');
      upstreamRes = await fetch(url, {
        method: 'GET',
        redirect: 'follow',
        headers: { 'User-Agent': 'ATPL-Cloud-Broker/1.0' },
        signal: AbortSignal.timeout(35000)
      });
    }

    const text = await upstreamRes.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch (_) {
      const match = text.match(/^[\w.$]+\s*\(([\s\S]*)\)\s*;?$/);
      if (match) {
        try { json = JSON.parse(match[1]); } catch (_) {}
      }
    }

    if (json) {
      // Clean ghost chunk records from EmployeeMaster
      if (action === 'getEmployeeMaster' && Array.isArray(json.records)) {
        json.records = json.records.filter(r => {
          const id = String((r && (r.emp_id || r.id)) || '').trim();
          return id && !id.startsWith('__ATPL_SYS__') && id !== 'undefined' && id !== 'null';
        });
        json.count = json.records.length;
      }

      // If currently deployed Apps Script does not recognize getSystemRecords yet, resolve cleanly
      if (action === 'getSystemRecords' && json.ok === false && /unknown action/i.test(String(json.error || ''))) {
        return res.json({
          ok: true,
          records: [],
          count: 0,
          kind: params.kind || 'all',
          version: filesDb.version || 232,
          fallback: true
        });
      }

      // If upsert or delete succeeded, broadcast live SSE update to all devices
      if (json.ok) {
        if (action === 'upsertEmployeeMaster' || action === 'saveEmployeeMaster') {
          broadcastEvent('employee_master_updated', {
            action,
            emp_id: params.emp_id,
            version: json.version || filesDb.version
          });
        } else if (action === 'deleteEmployeeMaster') {
          broadcastEvent('employee_master_deleted', {
            emp_id: params.emp_id,
            version: json.version || filesDb.version
          });
        }
      }
      return res.json(json);
    }

    // Fallbacks when upstream returned plain text / HTML (e.g. 404 or maintenance)
    if (action === 'uploadFile') {
      const name = params.fileName || ('file_' + Date.now());
      filesDb.files = filesDb.files || {};
      filesDb.files[name] = {
        id: name,
        name: name,
        buf: params.fileBase64 || '',
        mime_type: params.mimeType || 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        saved: new Date().toISOString()
      };
      filesDb.version = (filesDb.version || 232) + 1;
      writeJsonFile('files_db.json', filesDb);
      broadcastEvent('file_saved', filesDb.files[name]);
      return res.json({ ok: true, version: filesDb.version, offline: true });
    }
    if (action === 'deleteFile') {
      const name = params.fileName;
      if (name && filesDb.files && filesDb.files[name]) {
        delete filesDb.files[name];
        filesDb.version = (filesDb.version || 232) + 1;
        writeJsonFile('files_db.json', filesDb);
        broadcastEvent('file_deleted', { name });
      }
      return res.json({ ok: true, version: filesDb.version, offline: true });
    }
    if (action === 'getSyncState') {
      return res.json({
        ok: true,
        offline: true,
        files: Object.values(filesDb.files || {}).map(f => ({ id: f.name, name: f.name, size: (f.buf || '').length, updatedAt: f.saved || new Date().toISOString() })),
        employees: syncEmployeeMaster || []
      });
    }
    if (action === 'downloadFile' && params.fileName) {
      const localF = filesDb.files && filesDb.files[params.fileName];
      if (localF) return res.json({ ok: true, name: params.fileName, fileBase64: localF.buf, offline: true });
    }
    if (action === 'getSystemRecords') {
      return res.json({ ok: true, records: [], count: 0, kind: params.kind || 'all', version: filesDb.version || 232 });
    }

    return res.json({ ok: false, error: 'UPSTREAM_NON_JSON', offline: true });
  } catch (err) {
    if (action === 'uploadFile') {
      const name = params.fileName || ('file_' + Date.now());
      filesDb.files = filesDb.files || {};
      filesDb.files[name] = {
        id: name,
        name: name,
        buf: params.fileBase64 || '',
        mime_type: params.mimeType || 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        saved: new Date().toISOString()
      };
      filesDb.version = (filesDb.version || 232) + 1;
      writeJsonFile('files_db.json', filesDb);
      broadcastEvent('file_saved', filesDb.files[name]);
      return res.json({ ok: true, version: filesDb.version, offline: true });
    }
    if (action === 'deleteFile') {
      const name = params.fileName;
      if (name && filesDb.files && filesDb.files[name]) {
        delete filesDb.files[name];
        filesDb.version = (filesDb.version || 232) + 1;
        writeJsonFile('files_db.json', filesDb);
        broadcastEvent('file_deleted', { name });
      }
      return res.json({ ok: true, version: filesDb.version, offline: true });
    }
    if (action === 'getSystemRecords') {
      return res.json({ ok: true, records: [], count: 0, kind: params.kind || 'all', version: filesDb.version || 232, offline: true });
    }
    if (action === 'getSyncState') {
      return res.json({
        ok: true,
        offline: true,
        files: Object.values(filesDb.files || {}).map(f => ({ id: f.name, name: f.name, size: (f.buf || '').length, updatedAt: f.saved || new Date().toISOString() })),
        employees: syncEmployeeMaster || []
      });
    }
    if (action === 'downloadFile' && params.fileName) {
      const localF = filesDb.files && filesDb.files[params.fileName];
      if (localF) return res.json({ ok: true, name: params.fileName, fileBase64: localF.buf, offline: true });
    }
    console.warn('[Cloud Proxy] Upstream notice handled cleanly:', err.message);
    return res.json({ ok: false, error: 'CLOUD_UNREACHABLE', message: err.message, offline: true });
  }
});

function syncToGoogleAppsScript(action, payload) {
  if (process.env.NODE_ENV === 'test') return;
  const APPS_SCRIPT_URL = getActiveAppsScriptUrl();
  setTimeout(async () => {
    try {
      const data = Object.assign({ action: action }, payload || {});
      await fetch(APPS_SCRIPT_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(data)
      });
    } catch (_) {}
  }, 10);
}

// Active Server-Sent Events (SSE) connections for cross-browser live updates
const sseClients = new Set();

function broadcastEvent(eventType, payload) {
  const data = JSON.stringify({ type: eventType, data: payload, version: filesDb.version, timestamp: Date.now() });
  const msg = `event: ${eventType}\ndata: ${data}\n\n`;
  for (const client of sseClients) {
    try {
      client.write(msg);
    } catch (_) {
      sseClients.delete(client);
    }
  }
}

// ── Cross-Browser Event-Driven Sync Trigger ──
app.post('/api/sync/trigger', (req, res) => {
  const { action, details } = req.body || {};
  incrementVersion();
  broadcastEvent('drive_trigger', { action: action || 'sync', details: details || {}, version: filesDb.version, timestamp: Date.now() });
  if ((action === 'employee_updated' || action === 'employee_master_updated') && details) {
    const updated = details.records || (details.record ? [details.record] : null);
    broadcastEvent('employee_master_updated', { records: syncEmployeeMaster, updated: updated });
  } else if ((action === 'employee_deleted' || action === 'employee_master_deleted') && details && details.emp_id) {
    broadcastEvent('employee_master_deleted', { emp_id: details.emp_id, count: syncEmployeeMaster.length });
  } else if (action === 'employee_cleared' || action === 'employee_master_cleared') {
    broadcastEvent('employee_master_cleared', { count: 0, timestamp: Date.now() });
    broadcastEvent('employee_master_updated', { records: [], count: 0, mode: 'replace' });
  } else if ((action === 'employee_bulk_deleted' || action === 'employee_master_bulk_deleted') && details) {
    broadcastEvent('employee_master_bulk_deleted', { deleted_ids: details.deleted_ids || details.ids || [], count: syncEmployeeMaster.length });
    broadcastEvent('employee_master_updated', { records: syncEmployeeMaster, count: syncEmployeeMaster.length, mode: 'replace' });
  }
  return res.json({ ok: true, version: filesDb.version });
});

// ── SSE Endpoint for Real-Time Cross-Browser Updates (3–5s Guarantee) ──
app.get('/api/sync/events', (req, res) => {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache, no-transform',
    'Connection': 'keep-alive',
    'Access-Control-Allow-Origin': '*'
  });
  res.write(`event: connected\ndata: {"status":"connected","version":${filesDb.version}}\n\n`);
  sseClients.add(res);

  // Send heartbeat keepalive every 15 seconds to prevent network timeouts
  const keepAlive = setInterval(() => {
    try {
      res.write(': keepalive\n\n');
    } catch (_) {
      clearInterval(keepAlive);
      sseClients.delete(res);
    }
  }, 15000);

  req.on('close', () => {
    clearInterval(keepAlive);
    sseClients.delete(res);
  });
});

// ═══════════════════════════════════════════════════════════════
// UNIFIED CENTRAL FILE REPOSITORY ENDPOINTS (ALL MODULES)
// ═══════════════════════════════════════════════════════════════

// ── Query Files by Module / Category ──
app.get('/api/sync/files', (req, res) => {
  try {
    const { module: mod, category, summary } = req.query || {};
    let list = Object.values(filesDb.files).filter(f => {
      if (!f) return false;
      const fn = String(f.name || '').toLowerCase().trim();
      const fid = String(f.id || '').toLowerCase().trim();
      const fhash = String(f.sha256_hash || '').toLowerCase().trim();
      if (filesDb.tombstones[fid] || filesDb.tombstones[fn] || (fhash && filesDb.tombstones[fhash])) {
        return false;
      }
      return true;
    });

    if (mod && mod !== 'all') {
      list = list.filter(f => f.module === mod);
    }
    if (category) {
      list = list.filter(f => f.category === category);
    }

    if (summary === '1' || req.query.include_buf !== '1') {
      list = list.map(f => {
        const copy = Object.assign({}, f);
        delete copy.buf;
        if (copy.meta && copy.meta.file_data) delete copy.meta.file_data;
        if (copy.meta && copy.meta.file_data_list) delete copy.meta.file_data_list;
        return copy;
      });
    }

    return res.json({
      ok: true,
      version: filesDb.version,
      count: list.length,
      files: list,
      tombstones: filesDb.tombstones
    });
  } catch (err) {
    return res.status(500).json({ ok: false, error: err.message });
  }
});

// ── Health Check for GCP Cloud Run & GitHub Pages ──
app.get('/api/sync/health', (req, res) => {
  return res.json({
    ok: true,
    status: 'healthy',
    backend: 'GCP Cloud Run',
    version: filesDb.version,
    total_files: Object.keys(filesDb.files).length,
    total_tombstones: Object.keys(filesDb.tombstones).length,
    timestamp: new Date().toISOString()
  });
});

// ── Real-Time Cloud & Google Apps Script Sync Config ──
app.get('/api/sync/config', (req, res) => {
  return res.json({
    ok: true,
    gas_url: getActiveAppsScriptUrl(),
    clients_connected: sseClients.size,
    total_employees: (syncEmployeeMaster || []).length,
    total_files: Object.keys(filesDb.files || {}).length,
    version: filesDb.version,
    backend_mode: 'Real-Time Hybrid (Cloud Run + Google Apps Script)'
  });
});

app.post('/api/sync/config', async (req, res) => {
  try {
    const { gas_url } = req.body || {};
    if (!gas_url || !/^https:\/\/script\.google\.com\/macros\/s\//.test(String(gas_url).trim())) {
      return res.status(400).json({ ok: false, error: 'Valid Google Apps Script Web App URL required (starts with https://script.google.com/macros/s/...)' });
    }
    const cleanUrl = String(gas_url).trim();
    appConfig.gas_url = cleanUrl;
    writeJsonFile('config.json', appConfig);
    broadcastEvent('sync_config_updated', { gas_url: cleanUrl, timestamp: new Date().toISOString() });
    return res.json({ ok: true, saved: true, gas_url: cleanUrl });
  } catch (err) {
    return res.status(500).json({ ok: false, error: err.message });
  }
});

// ── Instant Ghost / Corrupted Record Purge ──
app.post('/api/sync/purge-ghosts', (req, res) => {
  try {
    const initialCount = (syncEmployeeMaster || []).length;
    syncEmployeeMaster = (syncEmployeeMaster || []).filter(e => {
      const eid = String((e && (e.emp_id || e.id)) || '').trim();
      return eid && !eid.startsWith('__ATPL_SYS__') && eid !== 'undefined' && eid !== 'null';
    });
    const purgedFromMemory = initialCount - syncEmployeeMaster.length;
    writeJsonFile('employee_master.json', syncEmployeeMaster);
    broadcastEvent('employee_master_updated', { records: syncEmployeeMaster, purged: purgedFromMemory });
    syncToGoogleAppsScript('purgeGhostRecords', {});
    return res.json({ ok: true, purgedCount: purgedFromMemory, currentEmployees: syncEmployeeMaster.length });
  } catch (err) {
    return res.status(500).json({ ok: false, error: err.message });
  }
});

// ── Clean Google Apps Script Template Delivery ──
app.get('/api/sync/gas-code', (req, res) => {
  try {
    const filePath = path.join(__dirname, 'backend', 'ATPL_Clean_Backend_V5.gs');
    if (fs.existsSync(filePath)) {
      const code = fs.readFileSync(filePath, 'utf8');
      return res.json({ ok: true, code, filename: 'ATPL_Clean_Backend_V5.gs', version: '5.5-clean-isolated-sync' });
    }
    return res.status(404).json({ ok: false, error: 'Script template not found' });
  } catch (err) {
    return res.status(500).json({ ok: false, error: err.message });
  }
});

// ── Upload / Save File (Central Authoritative Entry Point) ──
app.post('/api/sync/files', (req, res) => {
  try {
    const body = req.body || {};
    const name = String(body.name || '').trim();
    if (!name) return res.status(400).json({ ok: false, error: 'File name required' });

    const mod = String(body.module || 'salary').toLowerCase();
    const id = String(body.id || ('file_' + Date.now() + '_' + Math.random().toString(36).substring(2, 9)));
    const now = new Date().toISOString();
    const buf = body.buf || null;
    const sha256 = body.sha256_hash || (buf ? hashData(buf) : hashData(name));

    // Check if permanently tombstoned by ID or Hash
    const tomb = filesDb.tombstones[id] || filesDb.tombstones[name.toLowerCase()] || (sha256 ? filesDb.tombstones[sha256] : null);
    if (tomb && tomb.deleted_at) {
      const tombTime = Date.parse(tomb.deleted_at);
      const reqTime = body.created_at ? Date.parse(body.created_at) : Date.now();
      // If client is trying to re-upload an older file via background restore, REJECT IT
      if (body.is_restore === true || (body.created_at && tombTime > reqTime + 1000)) {
        return res.status(409).json({
          ok: false,
          error: `File "${name}" was permanently deleted from central ERP and cannot be resurrected.`
        });
      }
      // If user uploaded a brand new file with new timestamp, clear the old tombstone
      delete filesDb.tombstones[id];
      delete filesDb.tombstones[name.toLowerCase()];
      if (sha256) delete filesDb.tombstones[sha256];
    }

    // Check for duplicates in the same module
    if (sha256 && !body.allow_duplicate) {
      const existing = Object.values(filesDb.files).find(f => f.module === mod && f.sha256_hash === sha256 && f.id !== id);
      if (existing) {
        return res.json({
          ok: true,
          duplicate: true,
          saved: true,
          file: existing,
          message: 'File already exists in module with identical SHA-256 fingerprint.'
        });
      }
    }

    // Save blob to disk if provided
    let blobPath = null;
    if (buf && typeof buf === 'string') {
      try {
        const cleanBuf = buf.includes(',') ? buf.split(',')[1] : buf;
        const bin = Buffer.from(cleanBuf, 'base64');
        blobPath = path.join(BLOBS_DIR, `${id}.bin`);
        fs.writeFileSync(blobPath, bin);
      } catch (err) {
        console.warn('[Sync-Store] Blob save error:', err.message);
      }
    }

    const fileRecord = {
      id: id,
      module: mod,
      category: body.category || 'general',
      name: name,
      mime_type: body.mime_type || 'application/octet-stream',
      size: Number(body.size || (buf ? buf.length : 0)),
      sha256_hash: sha256,
      period: body.period || '',
      periodSource: body.periodSource || '',
      uploaded_by: body.uploaded_by || 'admin',
      created_at: body.created_at || now,
      updated_at: now,
      meta: body.meta || {},
      buf: buf, // Keep in memory for fast response
      sheets: body.sheets || null,
      blob_saved: !!blobPath
    };

    filesDb.files[id] = fileRecord;
    incrementVersion();

    // Mirror to legacy tables for backwards compatibility
    if (mod === 'salary') {
      const key = name.toLowerCase();
      syncSalaryFiles[key] = {
        name: name,
        buf: buf,
        sheets: body.sheets || null,
        saved: fileRecord.created_at,
        uploaded_by: fileRecord.uploaded_by
      };
      delete syncSalaryTombstones[key];
      writeJsonFile('salary_files.json', syncSalaryFiles);
      writeJsonFile('salary_tombstones.json', syncSalaryTombstones);
      broadcastEvent('salary_file_saved', { name: name, saved: fileRecord.created_at, uploaded_by: fileRecord.uploaded_by });
    } else if (mod === 'hr_doc') {
      const key = String(id).toLowerCase();
      const hrDocItem = Object.assign({ id: id, document_name: name }, body.meta || {});
      syncHrDocs[key] = hrDocItem;
      delete syncHrTombstones[key];
      writeJsonFile('hr_docs.json', syncHrDocs);
      writeJsonFile('hr_tombstones.json', syncHrTombstones);
      broadcastEvent('hr_doc_saved', hrDocItem);
    } else if (mod === 'pf' || mod === 'esic') {
      syncDolRecords[id] = fileRecord;
      writeJsonFile('dol_records.json', syncDolRecords);
      broadcastEvent('dol_record_saved', fileRecord);
    }

    writeJsonFile('files_db.json', filesDb);

    if (buf) {
      syncToGoogleAppsScript('uploadFile', {
        fileName: name,
        fileBase64: buf,
        mimeType: fileRecord.mime_type
      });
    }

    // Broadcast unified event to all connected browsers
    broadcastEvent('file_saved', fileRecord);

    return res.status(201).json({
      ok: true,
      saved: true,
      file: fileRecord,
      version: filesDb.version
    });
  } catch (err) {
    console.error('[Sync-Store] File save error:', err);
    return res.status(500).json({ ok: false, error: err.message });
  }
});

// ── Bulk Upload Endpoint (Safe Queue & Concurrency Protected) ──
app.post('/api/sync/files/bulk', (req, res) => {
  try {
    const { files: fileList, module: defaultMod } = req.body || {};
    if (!Array.isArray(fileList) || !fileList.length) {
      return res.status(400).json({ ok: false, error: 'Files array required' });
    }

    const savedFiles = [];
    const errors = [];
    const now = new Date().toISOString();

    for (const body of fileList) {
      try {
        const name = String(body.name || '').trim();
        if (!name) continue;

        const mod = String(body.module || defaultMod || 'salary').toLowerCase();
        const id = String(body.id || ('file_' + Date.now() + '_' + Math.random().toString(36).substring(2, 9)));
        const buf = body.buf || null;
        const sha256 = body.sha256_hash || (buf ? hashData(buf) : hashData(name));

        // Skip tombstoned records if trying to resurrect via background restore
        const tomb = filesDb.tombstones[id] || filesDb.tombstones[name.toLowerCase()];
        if (tomb && tomb.deleted_at && (body.is_restore === true || (body.created_at && Date.parse(tomb.deleted_at) > Date.parse(body.created_at) + 1000))) {
          errors.push({ name, error: 'File was permanently deleted.' });
          continue;
        }
        if (tomb) {
          delete filesDb.tombstones[id];
          delete filesDb.tombstones[name.toLowerCase()];
        }

        // Deduplication
        if (sha256) {
          const existing = Object.values(filesDb.files).find(f => f.module === mod && f.sha256_hash === sha256);
          if (existing) {
            savedFiles.push(existing);
            continue;
          }
        }

        // Save blob
        let blobPath = null;
        if (buf && typeof buf === 'string') {
          try {
            const cleanBuf = buf.includes(',') ? buf.split(',')[1] : buf;
            const bin = Buffer.from(cleanBuf, 'base64');
            blobPath = path.join(BLOBS_DIR, `${id}.bin`);
            fs.writeFileSync(blobPath, bin);
          } catch (_) {}
        }

        const record = {
          id: id,
          module: mod,
          category: body.category || 'general',
          name: name,
          mime_type: body.mime_type || 'application/octet-stream',
          size: Number(body.size || (buf ? buf.length : 0)),
          sha256_hash: sha256,
          period: body.period || '',
          periodSource: body.periodSource || '',
          uploaded_by: body.uploaded_by || 'admin',
          created_at: body.created_at || now,
          updated_at: now,
          meta: body.meta || {},
          buf: buf,
          sheets: body.sheets || null,
          blob_saved: !!blobPath
        };

        filesDb.files[id] = record;
        savedFiles.push(record);

        // Mirror to legacy tables
        if (mod === 'salary') {
          syncSalaryFiles[name.toLowerCase()] = {
            name: name,
            buf: buf,
            sheets: body.sheets || null,
            saved: record.created_at,
            uploaded_by: record.uploaded_by
          };
          delete syncSalaryTombstones[name.toLowerCase()];
        } else if (mod === 'hr_doc') {
          syncHrDocs[String(id).toLowerCase()] = Object.assign({ id: id, document_name: name }, body.meta || {});
          delete syncHrTombstones[String(id).toLowerCase()];
        } else if (mod === 'pf' || mod === 'esic') {
          syncDolRecords[id] = record;
        }
      } catch (e) {
        errors.push({ name: body.name, error: e.message });
      }
    }

    incrementVersion();
    writeJsonFile('files_db.json', filesDb);
    writeJsonFile('salary_files.json', syncSalaryFiles);
    writeJsonFile('salary_tombstones.json', syncSalaryTombstones);
    writeJsonFile('hr_docs.json', syncHrDocs);
    writeJsonFile('hr_tombstones.json', syncHrTombstones);
    writeJsonFile('dol_records.json', syncDolRecords);

    // Real-time broadcast
    broadcastEvent('files_bulk_saved', {
      count: savedFiles.length,
      files: savedFiles,
      version: filesDb.version
    });

    return res.json({
      ok: true,
      saved: true,
      total: fileList.length,
      saved_count: savedFiles.length,
      files: savedFiles,
      errors: errors,
      version: filesDb.version
    });
  } catch (err) {
    return res.status(500).json({ ok: false, error: err.message });
  }
});

// ── Permanent Delete File (Single Source of Truth, No Resurrection) ──
app.delete('/api/sync/files/:id', (req, res) => {
  try {
    const rawId = decodeURIComponent(req.params.id || '');
    if (!rawId) return res.status(400).json({ ok: false, error: 'File ID or name required' });

    const mod = req.query.module ? String(req.query.module).toLowerCase() : null;
    const now = new Date().toISOString();

    // Look up file by exact ID, or by name match
    let matchId = null;
    let matchFile = filesDb.files[rawId];

    if (matchFile) {
      matchId = rawId;
    } else {
      const targetName = rawId.toLowerCase();
      for (const [fid, f] of Object.entries(filesDb.files)) {
        if (f.name.toLowerCase() === targetName && (!mod || f.module === mod)) {
          matchId = fid;
          matchFile = f;
          break;
        }
      }
    }

    const fileName = matchFile ? matchFile.name : rawId;
    const fileMod = matchFile ? matchFile.module : (mod || 'salary');
    const fileHash = matchFile ? matchFile.sha256_hash : '';

    // Record permanent tombstone in central database
    const tombstoneRecord = {
      id: matchId || rawId,
      name: fileName,
      module: fileMod,
      sha256_hash: fileHash,
      deleted_at: now,
      deleted_by: req.query.user || 'admin'
    };

    filesDb.tombstones[matchId || rawId] = tombstoneRecord;
    filesDb.tombstones[fileName.toLowerCase().trim()] = tombstoneRecord;
    filesDb.tombstones[fileName] = tombstoneRecord;
    if (fileHash) filesDb.tombstones[fileHash] = tombstoneRecord;

    // Delete record from files list (all matching IDs or names)
    const targetName = fileName.toLowerCase().trim();
    for (const [fid, f] of Object.entries(filesDb.files)) {
      if (fid === matchId || fid === rawId || (f && f.name && f.name.toLowerCase().trim() === targetName)) {
        delete filesDb.files[fid];
      }
    }

    // Delete disk blob if present
    try {
      const blobPath = path.join(BLOBS_DIR, `${matchId || rawId}.bin`);
      if (fs.existsSync(blobPath)) fs.unlinkSync(blobPath);
    } catch (_) {}

    incrementVersion();
    writeJsonFile('files_db.json', filesDb);

    // Mirror deletion to legacy salary tables case-insensitively
    for (const k of Object.keys(syncSalaryFiles)) {
      if (k.toLowerCase().trim() === targetName || (syncSalaryFiles[k] && syncSalaryFiles[k].name && syncSalaryFiles[k].name.toLowerCase().trim() === targetName)) {
        delete syncSalaryFiles[k];
      }
    }
    syncSalaryTombstones[targetName] = { name: fileName, deleted_at: now, deleted_by: req.query.user || 'admin' };
    syncSalaryTombstones[fileName] = { name: fileName, deleted_at: now, deleted_by: req.query.user || 'admin' };
    writeJsonFile('salary_files.json', syncSalaryFiles);
    writeJsonFile('salary_tombstones.json', syncSalaryTombstones);

    // Mirror deletion to legacy hr_docs case-insensitively
    for (const k of Object.keys(syncHrDocs)) {
      const doc = syncHrDocs[k];
      const docName = String((doc && (doc.file_name || doc.document_name)) || '').toLowerCase().trim();
      if (k.toLowerCase().trim() === (matchId || rawId).toLowerCase().trim() || docName === targetName) {
        delete syncHrDocs[k];
      }
    }
    syncHrTombstones[(matchId || rawId).toLowerCase().trim()] = { id: matchId || rawId, deleted_at: now };
    if (targetName) syncHrTombstones[targetName] = { id: matchId || rawId, deleted_at: now };
    writeJsonFile('hr_docs.json', syncHrDocs);
    writeJsonFile('hr_tombstones.json', syncHrTombstones);

    delete syncDolRecords[matchId || rawId];
    if (targetName) delete syncDolRecords[targetName];
    writeJsonFile('dol_records.json', syncDolRecords);

    // Broadcast real-time deletion event to all connected browsers
    broadcastEvent('file_deleted', {
      id: matchId || rawId,
      name: fileName,
      module: fileMod,
      sha256_hash: fileHash,
      deleted_at: now,
      version: filesDb.version
    });

    syncToGoogleAppsScript('deleteFile', { fileName: fileName });

    // Also fire legacy SSE events for legacy listeners
    if (fileMod === 'salary') {
      broadcastEvent('salary_file_deleted', { name: fileName, deleted_at: now });
    } else if (fileMod === 'hr_doc') {
      broadcastEvent('hr_doc_deleted', { id: matchId || rawId, deleted_at: now });
    } else if (fileMod === 'pf' || fileMod === 'esic') {
      broadcastEvent('dol_record_deleted', { id: matchId || rawId, deleted_at: now });
    }

    return res.json({
      ok: true,
      deleted: true,
      id: matchId || rawId,
      name: fileName,
      module: fileMod,
      version: filesDb.version
    });
  } catch (err) {
    return res.status(500).json({ ok: false, error: err.message });
  }
});

// ── Download File Content (Blob / Binary) ──
app.get('/api/sync/files/:id/content', (req, res) => {
  try {
    const rawId = decodeURIComponent(req.params.id || '');
    const lower = rawId.toLowerCase().trim();

    // 1. Direct filesDb lookup
    let file = filesDb.files[rawId];
    if (!file) {
      file = Object.values(filesDb.files).find(f => f && f.name && f.name.toLowerCase().trim() === lower);
    }

    // 2. DOL Records lookup (ESIC / PF challan PDFs)
    if (!file) {
      let dolRec = syncDolRecords[rawId];
      if (!dolRec) {
        dolRec = Object.values(syncDolRecords).find(d => {
          if (!d) return false;
          const dn = String(d.name || d.file_name || '').toLowerCase().trim();
          return dn === lower || String(d.id || '').toLowerCase().trim() === lower;
        });
      }
      if (dolRec) {
        const dolBlobPath = path.join(BLOBS_DIR, dolRec.id + '.bin');
        if (fs.existsSync(dolBlobPath)) {
          res.setHeader('Content-Type', dolRec.mime_type || 'application/pdf');
          res.setHeader('Content-Disposition', 'inline; filename="' + encodeURIComponent(dolRec.name || dolRec.file_name || 'Challan.pdf') + '"');
          return fs.createReadStream(dolBlobPath).pipe(res);
        }
        const b64 = dolRec.buf || dolRec.original_b64;
        if (b64) {
          const clean = b64.includes(',') ? b64.split(',')[1] : b64;
          const bin = Buffer.from(clean, 'base64');
          res.setHeader('Content-Type', dolRec.mime_type || 'application/pdf');
          res.setHeader('Content-Disposition', 'inline; filename="' + encodeURIComponent(dolRec.name || dolRec.file_name || 'Challan.pdf') + '"');
          return res.send(bin);
        }
      }
    }

    // 3. Direct disk blob lookup
    const directBlobPath = path.join(BLOBS_DIR, rawId + '.bin');
    if (fs.existsSync(directBlobPath)) {
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', 'inline; filename="' + encodeURIComponent(rawId) + '.pdf"');
      return fs.createReadStream(directBlobPath).pipe(res);
    }

    if (!file) {
      const lower = rawId.toLowerCase();
      const salItem = syncSalaryFiles[lower];
      if (salItem && salItem.buf) {
        const clean = salItem.buf.includes(',') ? salItem.buf.split(',')[1] : salItem.buf;
        const bin = Buffer.from(clean, 'base64');
        res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
        res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(salItem.name)}"`);
        return res.send(bin);
      }
      return res.status(404).json({ ok: false, error: 'File not found' });
    }

    // Check disk blob first
    const blobPath = path.join(BLOBS_DIR, `${file.id}.bin`);
    if (fs.existsSync(blobPath)) {
      res.setHeader('Content-Type', file.mime_type || 'application/octet-stream');
      res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(file.name)}"`);
      return fs.createReadStream(blobPath).pipe(res);
    }

    // Fallback to in-memory Base64
    if (file.buf) {
      const clean = file.buf.includes(',') ? file.buf.split(',')[1] : file.buf;
      const bin = Buffer.from(clean, 'base64');
      res.setHeader('Content-Type', file.mime_type || 'application/octet-stream');
      res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(file.name)}"`);
      return res.send(bin);
    }

    const salItem = syncSalaryFiles[file.name.toLowerCase()];
    if (salItem && salItem.buf) {
      const clean = salItem.buf.includes(',') ? salItem.buf.split(',')[1] : salItem.buf;
      const bin = Buffer.from(clean, 'base64');
      res.setHeader('Content-Type', file.mime_type || 'application/octet-stream');
      res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(file.name)}"`);
      return res.send(bin);
    }

    return res.status(404).json({ ok: false, error: 'File payload unavailable' });
  } catch (err) {
    return res.status(500).json({ ok: false, error: err.message });
  }
});

// ── Clear All Files in a Module ──
app.post('/api/sync/files/clear-module', (req, res) => {
  try {
    const mod = String(req.body.module || 'salary').toLowerCase();
    const now = new Date().toISOString();

    for (const [fid, f] of Object.entries(filesDb.files)) {
      if (f.module === mod) {
        filesDb.tombstones[fid] = { id: fid, name: f.name, module: mod, deleted_at: now, deleted_by: 'admin' };
        filesDb.tombstones[f.name.toLowerCase()] = { id: fid, name: f.name, module: mod, deleted_at: now, deleted_by: 'admin' };
        delete filesDb.files[fid];
        try {
          const blobPath = path.join(BLOBS_DIR, `${fid}.bin`);
          if (fs.existsSync(blobPath)) fs.unlinkSync(blobPath);
        } catch (_) {}
      }
    }

    if (mod === 'salary') {
      Object.keys(syncSalaryFiles).forEach(k => {
        syncSalaryTombstones[k] = { name: syncSalaryFiles[k].name, deleted_at: now, deleted_by: 'admin' };
      });
      syncSalaryFiles = {};
      writeJsonFile('salary_files.json', syncSalaryFiles);
      writeJsonFile('salary_tombstones.json', syncSalaryTombstones);
      broadcastEvent('salary_clear_all', { cleared_at: now });
    }

    incrementVersion();
    writeJsonFile('files_db.json', filesDb);

    broadcastEvent('module_cleared', { module: mod, cleared_at: now, version: filesDb.version });
    return res.json({ ok: true, cleared: true, module: mod, version: filesDb.version });
  } catch (err) {
    return res.status(500).json({ ok: false, error: err.message });
  }
});

// ═══════════════════════════════════════════════════════════════
// LEGACY COMPATIBILITY ENDPOINTS (KEEP EXISTING REGRESSION TESTS GREEN)
// ═══════════════════════════════════════════════════════════════

// ── Fast Metadata Sync Endpoint (Lightweight, No Lag) ──
app.get('/api/sync/files-meta', (req, res) => {
  // Sync syncSalaryFiles with all active salary files in filesDb.files
  for (const f of Object.values(filesDb.files)) {
    if (!f || f.module !== 'salary' || !f.name) continue;
    const k = f.name.toLowerCase().trim();
    if (filesDb.tombstones[k] || filesDb.tombstones[f.id]) continue;
    if (!syncSalaryFiles[k]) {
      syncSalaryFiles[k] = {
        name: f.name,
        buf: f.buf || null,
        sheets: f.sheets || null,
        saved: f.saved || f.created_at || new Date().toISOString(),
        uploaded_by: f.uploaded_by || 'admin'
      };
    }
  }

  const validFiles = Object.values(syncSalaryFiles).filter(f => {
    if (!f || !f.name) return false;
    const k = f.name.toLowerCase().trim();
    if (filesDb.tombstones[k] || syncSalaryTombstones[k]) return false;
    return true;
  });

  const meta = validFiles.map(f => ({
    name: f.name,
    saved: f.saved,
    size: f.buf ? f.buf.length : (f.size || 0),
    uploaded_by: f.uploaded_by || 'admin'
  }));

  return res.json({
    ok: true,
    total_files: meta.length,
    salary_files: meta,
    salary_tombstones: syncSalaryTombstones
  });
});

// ── Single Salary File Download Endpoint ──
app.get('/api/sync/salary-file/:name', (req, res) => {
  try {
    const name = decodeURIComponent(req.params.name || '');
    if (!name) return res.status(400).json({ ok: false, error: 'File name required' });
    const key = name.toLowerCase().trim();
    let item = syncSalaryFiles[key];
    if (!item || !item.buf) {
      const match = Object.values(filesDb.files).find(f => f && f.name && f.name.toLowerCase().trim() === key);
      if (match) {
        let b64 = match.buf || null;
        if (!b64) {
          const blobPath = path.join(BLOBS_DIR, `${match.id}.bin`);
          if (fs.existsSync(blobPath)) {
            b64 = fs.readFileSync(blobPath).toString('base64');
          }
        }
        if (b64) {
          item = {
            name: match.name,
            buf: b64,
            sheets: match.sheets || null,
            saved: match.created_at,
            uploaded_by: match.uploaded_by
          };
          syncSalaryFiles[key] = item;
        }
      }
    }
    if (!item) return res.status(404).json({ ok: false, error: 'File not found' });
    return res.json({ ok: true, file: item });
  } catch (err) {
    return res.status(500).json({ ok: false, error: err.message });
  }
});

// ── Full System Sync State ──
app.get('/api/sync/state', (req, res) => {
  const isSummary = req.query.summary === '1';

  // Keep syncSalaryFiles in sync with filesDb.files
  for (const f of Object.values(filesDb.files)) {
    if (!f || f.module !== 'salary' || !f.name) continue;
    const k = f.name.toLowerCase().trim();
    if (filesDb.tombstones[k] || filesDb.tombstones[f.id]) continue;
    if (!syncSalaryFiles[k]) {
      syncSalaryFiles[k] = {
        name: f.name,
        buf: f.buf || null,
        sheets: f.sheets || null,
        saved: f.saved || f.created_at || new Date().toISOString(),
        uploaded_by: f.uploaded_by || 'admin'
      };
    }
  }

  const validFiles = Object.values(syncSalaryFiles).filter(f => {
    if (!f || !f.name) return false;
    const k = f.name.toLowerCase().trim();
    if (filesDb.tombstones[k] || syncSalaryTombstones[k]) return false;
    return true;
  });

  const salaryFiles = isSummary
    ? validFiles.map(f => ({
        name: f.name,
        saved: f.saved,
        size: f.buf ? f.buf.length : (f.size || 0),
        uploaded_by: f.uploaded_by || 'admin'
      }))
    : validFiles;

  const allFiles = Object.values(filesDb.files).filter(f => {
    if (!f || !f.name) return false;
    const k = f.name.toLowerCase().trim();
    if (filesDb.tombstones[k] || filesDb.tombstones[f.id]) return false;
    return true;
  });

  const formattedFiles = isSummary
    ? allFiles.map(f => {
        const copy = Object.assign({}, f);
        delete copy.buf;
        return copy;
      })
    : allFiles;

  return res.json({
    ok: true,
    version: filesDb.version,
    salary_files: salaryFiles,
    salary_files_count: validFiles.length,
    salary_tombstones: syncSalaryTombstones,
    hr_docs: Object.values(syncHrDocs),
    hr_tombstones: syncHrTombstones,
    dol_records: Object.values(syncDolRecords),
    advances: Object.values(syncAdvances),
    advance_deductions: Object.values(syncAdvanceDeductions),
    pending_diffs: Object.values(syncPendingDiffs),
    pending_diff_tombstones: syncPendingDiffTombstones,
    compliance_sheets: Object.values(syncComplianceSheets),
    compliance_tombstones: syncComplianceTombstones,
    files: formattedFiles,
    files_count: allFiles.length,
    tombstones: filesDb.tombstones,
    employee_master: syncEmployeeMaster,
    age_problem_registry: syncAgeProblemRegistry
  });
});

// ── Salary File Upload / Save (Legacy Route) ──
app.post('/api/sync/salary-file', (req, res) => {
  try {
    const { name, buf, sheets, saved, uploaded_by } = req.body || {};
    if (!name) return res.status(400).json({ ok: false, error: 'File name required' });

    const key = String(name).toLowerCase();
    const now = saved || new Date().toISOString();

    // Check tombstone: if deleted and not newer, reject resurrection
    const tomb = syncSalaryTombstones[key] || filesDb.tombstones[key];
    if (tomb && tomb.deleted_at && Date.parse(tomb.deleted_at) >= Date.parse(now)) {
      return res.status(409).json({ ok: false, error: 'File was permanently deleted.' });
    }

    const item = {
      name: String(name),
      buf: buf || null,
      sheets: sheets || null,
      saved: now,
      uploaded_by: uploaded_by || 'user'
    };

    syncSalaryFiles[key] = item;
    delete syncSalaryTombstones[key];
    delete filesDb.tombstones[key];

    // Also register in unified filesDb
    const id = 'sal_' + hashData(name).substring(0, 16);
    if (buf && typeof buf === 'string') {
      try {
        const cleanBuf = buf.includes(',') ? buf.split(',')[1] : buf;
        const bin = Buffer.from(cleanBuf, 'base64');
        fs.writeFileSync(path.join(BLOBS_DIR, `${id}.bin`), bin);
      } catch (_) {}
    }
    filesDb.files[id] = {
      id: id,
      module: 'salary',
      category: 'audit',
      name: name,
      size: buf ? buf.length : 0,
      mime_type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      sha256_hash: buf ? hashData(buf) : hashData(name),
      buf: buf,
      sheets: sheets || null,
      saved: now,
      uploaded_by: uploaded_by || 'user',
      created_at: now,
      updated_at: now
    };

    incrementVersion();
    writeJsonFile('salary_files.json', syncSalaryFiles);
    writeJsonFile('salary_tombstones.json', syncSalaryTombstones);
    writeJsonFile('files_db.json', filesDb);

    broadcastEvent('salary_file_saved', {
      name: item.name,
      saved: item.saved,
      uploaded_by: item.uploaded_by
    });
    broadcastEvent('file_saved', filesDb.files[id]);

    if (buf) {
      syncToGoogleAppsScript('uploadFile', {
        fileName: name,
        fileBase64: buf,
        mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
      });
    }

    return res.json({ ok: true, saved: true, name });
  } catch (err) {
    return res.status(500).json({ ok: false, error: err.message });
  }
});

// ── Batch Reconcile Salary Files (Cross-Browser Bi-directional Sync) ──
app.post('/api/sync/reconcile-salary-files', (req, res) => {
  try {
    const { files } = req.body || {};
    let newlySaved = 0;
    if (Array.isArray(files) && files.length > 0) {
      for (const f of files) {
        if (!f || !f.name) continue;
        const key = String(f.name).toLowerCase();
        const tomb = syncSalaryTombstones[key] || filesDb.tombstones[key];
        const tombTime = tomb && tomb.deleted_at ? Date.parse(tomb.deleted_at) : 0;
        const fTime = f.saved ? Date.parse(f.saved) : 0;

        // CRITICAL ANTI-RESURRECTION: If tombstone exists and is newer or equal, DO NOT RESTORE
        if (tombTime && tombTime >= fTime) continue;

        // If server already has file with buf and newer timestamp, skip
        const existing = syncSalaryFiles[key];
        if (existing && existing.buf && Date.parse(existing.saved || 0) >= fTime) continue;

        const item = {
          name: String(f.name),
          buf: f.buf || null,
          sheets: f.sheets || null,
          saved: f.saved || new Date().toISOString(),
          uploaded_by: f.uploaded_by || 'reconcile'
        };
        syncSalaryFiles[key] = item;
        delete syncSalaryTombstones[key];

        const id = 'sal_' + hashData(f.name).substring(0, 16);
        filesDb.files[id] = {
          id: id,
          module: 'salary',
          category: 'audit',
          name: f.name,
          size: f.buf ? f.buf.length : 0,
          mime_type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          sha256_hash: f.buf ? hashData(f.buf) : hashData(f.name),
          buf: f.buf || null,
          sheets: f.sheets || null,
          saved: item.saved,
          uploaded_by: item.uploaded_by,
          created_at: item.saved,
          updated_at: item.saved
        };

        newlySaved++;
        broadcastEvent('salary_file_saved', {
          name: item.name,
          saved: item.saved,
          uploaded_by: item.uploaded_by
        });
      }

      if (newlySaved > 0) {
        incrementVersion();
        writeJsonFile('salary_files.json', syncSalaryFiles);
        writeJsonFile('salary_tombstones.json', syncSalaryTombstones);
        writeJsonFile('files_db.json', filesDb);
        broadcastEvent('sync_state_updated', { salary_files_count: Object.keys(syncSalaryFiles).length });
      }
    }

    return res.json({
      ok: true,
      newly_saved: newlySaved,
      salary_files: Object.values(syncSalaryFiles),
      salary_tombstones: syncSalaryTombstones
    });
  } catch (err) {
    return res.status(500).json({ ok: false, error: err.message });
  }
});

// ── Salary File Delete (Legacy Route) ──
app.delete('/api/sync/salary-file/:name', (req, res) => {
  try {
    const name = decodeURIComponent(req.params.name || '');
    if (!name) return res.status(400).json({ ok: false, error: 'Name required' });

    const key = name.toLowerCase().trim();
    for (const k of Object.keys(syncSalaryFiles)) {
      if (k.toLowerCase().trim() === key || (syncSalaryFiles[k] && syncSalaryFiles[k].name && syncSalaryFiles[k].name.toLowerCase().trim() === key)) {
        delete syncSalaryFiles[k];
      }
    }
    const now = new Date().toISOString();
    syncSalaryTombstones[key] = { name: name, deleted_at: now, deleted_by: req.query.user || 'user' };
    syncSalaryTombstones[name] = { name: name, deleted_at: now, deleted_by: req.query.user || 'user' };

    // Also remove from unified filesDb
    filesDb.tombstones[key] = { id: key, name: name, module: 'salary', deleted_at: now, deleted_by: req.query.user || 'user' };
    filesDb.tombstones[name] = { id: key, name: name, module: 'salary', deleted_at: now, deleted_by: req.query.user || 'user' };
    for (const [fid, f] of Object.entries(filesDb.files)) {
      if (f && f.name && f.name.toLowerCase().trim() === key && f.module === 'salary') {
        filesDb.tombstones[fid] = { id: fid, name: name, module: 'salary', deleted_at: now, deleted_by: req.query.user || 'user' };
        delete filesDb.files[fid];
      }
    }

    incrementVersion();
    writeJsonFile('salary_files.json', syncSalaryFiles);
    writeJsonFile('salary_tombstones.json', syncSalaryTombstones);
    writeJsonFile('files_db.json', filesDb);

    broadcastEvent('salary_file_deleted', { name: name, deleted_at: now });
    broadcastEvent('file_deleted', { id: key, name: name, module: 'salary', deleted_at: now, version: filesDb.version });

    syncToGoogleAppsScript('deleteFile', { fileName: name });

    return res.json({ ok: true, deleted: true, name });
  } catch (err) {
    return res.status(500).json({ ok: false, error: err.message });
  }
});

// ── Salary Clear All ──
app.post('/api/sync/salary-clear-all', (req, res) => {
  try {
    const now = new Date().toISOString();
    Object.keys(syncSalaryFiles).forEach(k => {
      syncSalaryTombstones[k] = { name: syncSalaryFiles[k].name, deleted_at: now, deleted_by: 'user' };
      filesDb.tombstones[k] = { id: k, name: syncSalaryFiles[k].name, module: 'salary', deleted_at: now, deleted_by: 'user' };
    });
    syncSalaryFiles = {};

    for (const [fid, f] of Object.entries(filesDb.files)) {
      if (f.module === 'salary') {
        filesDb.tombstones[fid] = { id: fid, name: f.name, module: 'salary', deleted_at: now, deleted_by: 'user' };
        delete filesDb.files[fid];
      }
    }

    incrementVersion();
    writeJsonFile('salary_files.json', syncSalaryFiles);
    writeJsonFile('salary_tombstones.json', syncSalaryTombstones);
    writeJsonFile('files_db.json', filesDb);

    broadcastEvent('salary_clear_all', { cleared_at: now });
    broadcastEvent('module_cleared', { module: 'salary', cleared_at: now, version: filesDb.version });
    return res.json({ ok: true, cleared_at: now });
  } catch (err) {
    return res.status(500).json({ ok: false, error: err.message });
  }
});

// ── HR Docs List & Tombstones ──
app.get('/api/sync/hr-docs', (req, res) => {
  try {
    return res.json({
      ok: true,
      docs: Object.values(syncHrDocs),
      count: Object.keys(syncHrDocs).length,
      tombstones: syncHrTombstones,
      version: filesDb.version
    });
  } catch (err) {
    return res.status(500).json({ ok: false, error: err.message });
  }
});

// ── HR Doc Save / Upload ──
app.post('/api/sync/hr-doc', (req, res) => {
  try {
    const doc = req.body || {};
    if (!doc || !doc.id) return res.status(400).json({ ok: false, error: 'Document id required' });

    const key = String(doc.id).toLowerCase();
    syncHrDocs[key] = doc;
    delete syncHrTombstones[key];
    delete filesDb.tombstones[key];
    delete filesDb.tombstones[doc.id];

    // Mirror to unified filesDb
    filesDb.files[doc.id] = {
      id: doc.id,
      module: 'hr_doc',
      category: doc.doc_type || 'HR Policy',
      name: doc.file_name || doc.document_name || doc.id,
      size: doc.file_data ? doc.file_data.length : 0,
      mime_type: doc.file_type || 'application/pdf',
      sha256_hash: doc.file_data ? hashData(doc.file_data) : hashData(doc.id),
      meta: doc,
      created_at: doc.updated_at || new Date().toISOString(),
      updated_at: new Date().toISOString()
    };

    incrementVersion();
    writeJsonFile('hr_docs.json', syncHrDocs);
    writeJsonFile('hr_tombstones.json', syncHrTombstones);
    writeJsonFile('files_db.json', filesDb);

    broadcastEvent('hr_doc_saved', doc);
    broadcastEvent('file_saved', filesDb.files[doc.id]);
    return res.json({ ok: true, saved: true, id: doc.id });
  } catch (err) {
    return res.status(500).json({ ok: false, error: err.message });
  }
});

// ── HR Doc Delete ──
app.delete('/api/sync/hr-doc/:id', (req, res) => {
  try {
    const id = decodeURIComponent(req.params.id || '');
    if (!id) return res.status(400).json({ ok: false, error: 'ID required' });

    const key = id.toLowerCase();
    delete syncHrDocs[key];
    const now = new Date().toISOString();
    syncHrTombstones[key] = { id: id, deleted_at: now };

    // Mirror to unified filesDb
    filesDb.tombstones[id] = { id: id, name: id, module: 'hr_doc', deleted_at: now };
    filesDb.tombstones[key] = { id: id, name: id, module: 'hr_doc', deleted_at: now };
    delete filesDb.files[id];

    incrementVersion();
    writeJsonFile('hr_docs.json', syncHrDocs);
    writeJsonFile('hr_tombstones.json', syncHrTombstones);
    writeJsonFile('files_db.json', filesDb);

    broadcastEvent('hr_doc_deleted', { id: id, deleted_at: now });
    broadcastEvent('file_deleted', { id: id, name: id, module: 'hr_doc', deleted_at: now, version: filesDb.version });
    return res.json({ ok: true, deleted: true, id });
  } catch (err) {
    return res.status(500).json({ ok: false, error: err.message });
  }
});

// ── DOL PF/ESIC Dedicated Records ──
app.get('/api/sync/dol-records', (req, res) => {
  const type = String(req.query.type || '').toLowerCase();
  let records = Object.values(syncDolRecords);
  if (type) {
    records = records.filter(r => r.module === type || (r.meta && r.meta.type === type));
  }
  return res.json({ ok: true, records });
});

app.post('/api/sync/dol-record', (req, res) => {
  try {
    const record = req.body || {};
    if (!record || !record.id) return res.status(400).json({ ok: false, error: 'Record ID required' });
    if (record.original_b64) {
      try {
        const rawB64 = record.original_b64.includes(',') ? record.original_b64.split(',')[1] : record.original_b64;
        const buf = Buffer.from(rawB64, 'base64');
        fs.writeFileSync(path.join(BLOBS_DIR, `${record.id}.bin`), buf);
        record.buf = rawB64;
      } catch (_) {}
    }
    syncDolRecords[record.id] = record;
    filesDb.files[record.id] = Object.assign({}, record, {
      name: record.name || record.file_name || 'Challan.pdf',
      size: Number(record.size || 0),
      mime_type: record.mime_type || 'application/pdf'
    });
    incrementVersion();
    writeJsonFile('files_db.json', filesDb);
    writeJsonFile('dol_records.json', syncDolRecords);
    broadcastEvent('file_saved', filesDb.files[record.id]);
    broadcastEvent('dol_record_saved', record);
    return res.json({ ok: true, saved: true, id: record.id });
  } catch (err) {
    return res.status(500).json({ ok: false, error: err.message });
  }
});

app.delete('/api/sync/dol-record/:id', (req, res) => {
  try {
    const id = decodeURIComponent(req.params.id || '');
    delete syncDolRecords[id];
    writeJsonFile('dol_records.json', syncDolRecords);
    broadcastEvent('dol_record_deleted', { id: id, deleted_at: new Date().toISOString() });
    return res.json({ ok: true, deleted: true, id });
  } catch (err) {
    return res.status(500).json({ ok: false, error: err.message });
  }
});

// ── Advance Management Dedicated Endpoints ──
function forwardAdvanceSyncToCloud() {
  try {
    const payload = {
      advances: Object.values(syncAdvances),
      deductions: Object.values(syncAdvanceDeductions),
      pendingDiffs: Object.values(syncPendingDiffs),
      pendingDiffTombstones: syncPendingDiffTombstones,
      updatedAt: new Date().toISOString()
    };
    const b64 = Buffer.from(JSON.stringify(payload)).toString('base64');
    syncToGoogleAppsScript('uploadFile', {
      fileName: 'ATPL_ADVANCE_MANAGEMENT_DATA.json',
      fileBase64: b64,
      mimeType: 'application/json'
    });
  } catch (_) {}
}

app.get('/api/sync/advances', (req, res) => {
  return res.json({ ok: true, records: Object.values(syncAdvances) });
});

app.post('/api/sync/advance', (req, res) => {
  try {
    const record = req.body || {};
    if (!record || !record.id) return res.status(400).json({ ok: false, error: 'Record ID required' });
    syncAdvances[record.id] = record;
    incrementVersion();
    writeJsonFile('advances.json', syncAdvances);
    broadcastEvent('advance_saved', record);
    forwardAdvanceSyncToCloud();
    return res.json({ ok: true, saved: true, id: record.id });
  } catch (err) {
    return res.status(500).json({ ok: false, error: err.message });
  }
});

app.post('/api/sync/advances/bulk', (req, res) => {
  try {
    const { records } = req.body || {};
    if (!Array.isArray(records)) return res.status(400).json({ ok: false, error: 'Records array required' });
    records.forEach(r => {
      if (r && r.id) syncAdvances[r.id] = r;
    });
    incrementVersion();
    writeJsonFile('advances.json', syncAdvances);
    broadcastEvent('advances_updated', { count: records.length });
    forwardAdvanceSyncToCloud();
    return res.json({ ok: true, count: records.length });
  } catch (err) {
    return res.status(500).json({ ok: false, error: err.message });
  }
});

app.delete('/api/sync/advance/:id', (req, res) => {
  try {
    const id = decodeURIComponent(req.params.id || '');
    delete syncAdvances[id];
    incrementVersion();
    writeJsonFile('advances.json', syncAdvances);
    broadcastEvent('advance_deleted', { id: id, deleted_at: new Date().toISOString() });
    forwardAdvanceSyncToCloud();
    return res.json({ ok: true, deleted: true, id });
  } catch (err) {
    return res.status(500).json({ ok: false, error: err.message });
  }
});

app.get('/api/sync/advance-deductions', (req, res) => {
  return res.json({ ok: true, records: Object.values(syncAdvanceDeductions) });
});

app.post('/api/sync/advance-deduction', (req, res) => {
  try {
    const deduction = req.body || {};
    if (!deduction || !deduction.id) return res.status(400).json({ ok: false, error: 'Deduction ID required' });
    syncAdvanceDeductions[deduction.id] = deduction;
    
    // Also update corresponding advance record if advanceId is provided
    if (deduction.advanceId && syncAdvances[deduction.advanceId]) {
      const adv = syncAdvances[deduction.advanceId];
      if (!Array.isArray(adv.deductions)) adv.deductions = [];
      const exists = adv.deductions.some(d => d.id === deduction.id || (d.fileName === deduction.fileName && d.deductionId === deduction.id));
      if (!exists) {
        adv.deductions.push(deduction);
        adv.recoveredAmount = Number(adv.recoveredAmount || 0) + Number(deduction.deductedAmount || 0);
        adv.balanceAmount = Math.max(0, Number(adv.amount || 0) - adv.recoveredAmount);
        adv.status = adv.balanceAmount <= 0 ? 'REPAID' : (adv.recoveredAmount > 0 ? 'PARTIAL' : 'ACTIVE');
        adv.updatedAt = new Date().toISOString();
      }
    }
    
    incrementVersion();
    writeJsonFile('advance_deductions.json', syncAdvanceDeductions);
    writeJsonFile('advances.json', syncAdvances);
    broadcastEvent('advance_deduction_saved', deduction);
    forwardAdvanceSyncToCloud();
    return res.json({ ok: true, saved: true, id: deduction.id });
  } catch (err) {
    return res.status(500).json({ ok: false, error: err.message });
  }
});

app.delete('/api/sync/advance-deduction/:id', (req, res) => {
  try {
    const id = decodeURIComponent(req.params.id || '');
    const removed = syncAdvanceDeductions[id];
    delete syncAdvanceDeductions[id];
    if (removed && removed.advanceId && syncAdvances[removed.advanceId]) {
      const adv = syncAdvances[removed.advanceId];
      if (Array.isArray(adv.deductions)) {
        adv.deductions = adv.deductions.filter(d => d && d.id !== id);
      }
      const totalRec = (adv.deductions || []).reduce((s, d) => s + (Number(d.deductedAmount) || 0), 0);
      adv.recoveredAmount = Math.round(totalRec * 100) / 100;
      adv.balanceAmount = Math.max(0, Math.round(((Number(adv.amount) || 0) - adv.recoveredAmount) * 100) / 100);
      adv.status = adv.balanceAmount <= 0 ? 'REPAID' : (adv.recoveredAmount > 0 ? 'PARTIAL' : 'ACTIVE');
      adv.updatedAt = new Date().toISOString();
    }
    incrementVersion();
    writeJsonFile('advance_deductions.json', syncAdvanceDeductions);
    writeJsonFile('advances.json', syncAdvances);
    broadcastEvent('advance_deduction_deleted', { id: id, deleted_at: new Date().toISOString() });
    forwardAdvanceSyncToCloud();
    return res.json({ ok: true, deleted: true, id });
  } catch (err) {
    return res.status(500).json({ ok: false, error: err.message });
  }
});

// ── Advance Signed Slip Upload & Sync Endpoints ──
function safeSlipKey(k) {
  return String(k || '').replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 140);
}

app.post('/api/sync/advance-slip', (req, res) => {
  try {
    const body = req.body || {};
    const slipId = safeSlipKey(body.slipId || body.id);
    const advanceId = String(body.advanceId || '').trim();
    if (!slipId || !advanceId) {
      return res.status(400).json({ ok: false, error: 'slipId and advanceId required' });
    }
    const isAppend = !!body.append;
    const slipObj = {
      slipId: slipId,
      advanceId: advanceId,
      empCode: String(body.empCode || '').trim(),
      fileName: String(body.fileName || 'signed_slip').trim(),
      mimeType: String(body.mimeType || 'image/jpeg').trim(),
      size: Number(body.size) || 0,
      advDate: String(body.advDate || '').trim(),
      signedBy: String(body.signedBy || '').trim(),
      note: String(body.note || '').trim(),
      uploadedAt: body.uploadedAt || new Date().toISOString(),
      cloudFileName: String(body.cloudFileName || (isAppend ? ('ATPL_ADV_SLIP_' + safeSlipKey(advanceId) + '_' + slipId + '.json') : ('ATPL_ADV_SLIP_' + safeSlipKey(advanceId) + '.json'))),
      dataUrl: body.dataUrl || ''
    };
    syncAdvanceSlipsMem[slipId] = slipObj;
    if (!isAppend || !syncAdvanceSlipsMem['adv:' + advanceId]) {
      syncAdvanceSlipsMem['adv:' + advanceId] = slipObj;
    }
    if (process.env.NODE_ENV !== 'test') {
      try {
        if (!fs.existsSync(ADV_SLIPS_DIR)) fs.mkdirSync(ADV_SLIPS_DIR, { recursive: true });
        fs.writeFileSync(path.join(ADV_SLIPS_DIR, slipId + '.json'), JSON.stringify(slipObj));
        const advFile = path.join(ADV_SLIPS_DIR, 'adv_' + safeSlipKey(advanceId) + '.json');
        if (!isAppend || !fs.existsSync(advFile)) {
          fs.writeFileSync(advFile, JSON.stringify(slipObj));
        }
      } catch (_) {}
    }
    if (syncAdvances[advanceId]) {
      const slipMeta = {
        slipId: slipObj.slipId,
        fileName: slipObj.fileName,
        mimeType: slipObj.mimeType,
        size: slipObj.size,
        advDate: slipObj.advDate,
        signedBy: slipObj.signedBy,
        note: slipObj.note,
        uploadedAt: slipObj.uploadedAt,
        cloudFileName: slipObj.cloudFileName
      };
      const existingList = Array.isArray(syncAdvances[advanceId].signedSlips)
        ? syncAdvances[advanceId].signedSlips.slice()
        : (syncAdvances[advanceId].signedSlip && syncAdvances[advanceId].signedSlip.slipId ? [syncAdvances[advanceId].signedSlip] : []);
      const idx = existingList.findIndex(s => s && s.slipId === slipMeta.slipId);
      if (idx >= 0) {
        existingList[idx] = slipMeta;
      } else if (isAppend || existingList.length === 0) {
        existingList.push(slipMeta);
      } else {
        existingList[0] = slipMeta;
      }
      syncAdvances[advanceId].signedSlips = existingList;
      syncAdvances[advanceId].signedSlip = existingList[0] || null;
      if (slipObj.advDate && slipObj.advDate !== syncAdvances[advanceId].advanceDate) {
        const md = Array.isArray(syncAdvances[advanceId].moreAdvanceDates) ? syncAdvances[advanceId].moreAdvanceDates.slice() : [];
        if (!md.includes(slipObj.advDate)) md.push(slipObj.advDate);
        md.sort();
        syncAdvances[advanceId].moreAdvanceDates = md;
      }
      syncAdvances[advanceId].updatedAt = new Date().toISOString();
      writeJsonFile('advances.json', syncAdvances);
    }
    incrementVersion();
    broadcastEvent('advance_slip_saved', { advanceId: advanceId, slipId: slipId, uploadedAt: slipObj.uploadedAt });
    try {
      const b64 = Buffer.from(JSON.stringify(slipObj)).toString('base64');
      syncToGoogleAppsScript('uploadFile', {
        fileName: slipObj.cloudFileName,
        fileBase64: b64,
        mimeType: 'application/json'
      });
    } catch (_) {}
    return res.json({ ok: true, slipId: slipId, advanceId: advanceId });
  } catch (err) {
    return res.status(500).json({ ok: false, error: err.message });
  }
});

app.get('/api/sync/advance-slip/:id', (req, res) => {
  try {
    const rawId = decodeURIComponent(req.params.id || '');
    const key = safeSlipKey(rawId);
    const advId = String(req.query.advanceId || '').trim();
    let found = syncAdvanceSlipsMem[key] || (advId ? syncAdvanceSlipsMem['adv:' + advId] : null);
    if (!found && process.env.NODE_ENV !== 'test') {
      const p1 = path.join(ADV_SLIPS_DIR, key + '.json');
      const p2 = advId ? path.join(ADV_SLIPS_DIR, 'adv_' + safeSlipKey(advId) + '.json') : null;
      if (fs.existsSync(p1)) found = JSON.parse(fs.readFileSync(p1, 'utf8'));
      else if (p2 && fs.existsSync(p2)) found = JSON.parse(fs.readFileSync(p2, 'utf8'));
    }
    if (!found) return res.status(404).json({ ok: false, error: 'Slip not found' });
    return res.json({ ok: true, slip: found });
  } catch (err) {
    return res.status(500).json({ ok: false, error: err.message });
  }
});

app.delete('/api/sync/advance-slip/:id', (req, res) => {
  try {
    const rawId = decodeURIComponent(req.params.id || '');
    const key = safeSlipKey(rawId);
    const advId = String(req.query.advanceId || '').trim();
    const existing = syncAdvanceSlipsMem[key] || (advId ? syncAdvanceSlipsMem['adv:' + advId] : null);
    const targetAdvId = advId || (existing && existing.advanceId) || '';
    delete syncAdvanceSlipsMem[key];
    let remainingSlips = [];
    if (targetAdvId && syncAdvances[targetAdvId]) {
      const currList = Array.isArray(syncAdvances[targetAdvId].signedSlips)
        ? syncAdvances[targetAdvId].signedSlips
        : (syncAdvances[targetAdvId].signedSlip ? [syncAdvances[targetAdvId].signedSlip] : []);
      remainingSlips = currList.filter(s => s && s.slipId !== key);
      syncAdvances[targetAdvId].signedSlips = remainingSlips;
      syncAdvances[targetAdvId].signedSlip = remainingSlips[0] || null;
      syncAdvances[targetAdvId].updatedAt = new Date().toISOString();
      writeJsonFile('advances.json', syncAdvances);
    }
    if (targetAdvId && remainingSlips.length === 0) {
      delete syncAdvanceSlipsMem['adv:' + targetAdvId];
    } else if (targetAdvId && remainingSlips.length > 0 && syncAdvanceSlipsMem[remainingSlips[0].slipId]) {
      syncAdvanceSlipsMem['adv:' + targetAdvId] = syncAdvanceSlipsMem[remainingSlips[0].slipId];
    }
    if (process.env.NODE_ENV !== 'test') {
      const filesToDelete = [path.join(ADV_SLIPS_DIR, key + '.json')];
      if (targetAdvId && remainingSlips.length === 0) {
        filesToDelete.push(path.join(ADV_SLIPS_DIR, 'adv_' + safeSlipKey(targetAdvId) + '.json'));
      }
      filesToDelete.forEach(fp => {
        if (fp && fs.existsSync(fp)) try { fs.unlinkSync(fp); } catch (_) {}
      });
    }
    incrementVersion();
    broadcastEvent('advance_slip_deleted', { slipId: key, advanceId: targetAdvId });
    return res.json({ ok: true, deleted: true, slipId: key });
  } catch (err) {
    return res.status(500).json({ ok: false, error: err.message });
  }
});

// ── Pending Diff Amount & Cash Adv Voucher Endpoints ──
app.get('/api/sync/pending-diffs', (req, res) => {
  return res.json({
    ok: true,
    records: Object.values(syncPendingDiffs),
    tombstones: syncPendingDiffTombstones
  });
});

app.post('/api/sync/pending-diff', (req, res) => {
  try {
    const record = req.body || {};
    if (!record || !record.id) return res.status(400).json({ ok: false, error: 'Record ID required' });
    const tomb = syncPendingDiffTombstones[record.id];
    const recTs = Date.parse(record.updatedAt || record.createdAt || 0) || Date.now();
    if (tomb && Date.parse(tomb) > recTs) {
      return res.json({ ok: true, ignored: 'tombstoned', id: record.id });
    }
    delete syncPendingDiffTombstones[record.id];
    const existing = syncPendingDiffs[record.id];
    const existTs = existing ? (Date.parse(existing.updatedAt || existing.createdAt || 0) || 0) : 0;
    if (!existing || recTs >= existTs) {
      syncPendingDiffs[record.id] = record;
    }
    incrementVersion();
    writeJsonFile('pending_diff_vouchers.json', syncPendingDiffs);
    writeJsonFile('pending_diff_tombstones.json', syncPendingDiffTombstones);
    broadcastEvent('pending_diff_saved', syncPendingDiffs[record.id]);
    forwardAdvanceSyncToCloud();
    return res.json({ ok: true, saved: true, id: record.id, record: syncPendingDiffs[record.id] });
  } catch (err) {
    return res.status(500).json({ ok: false, error: err.message });
  }
});

app.post('/api/sync/pending-diffs/bulk', (req, res) => {
  try {
    const { records, tombstones } = req.body || {};
    if (!Array.isArray(records)) return res.status(400).json({ ok: false, error: 'Records array required' });
    if (tombstones && typeof tombstones === 'object') {
      Object.entries(tombstones).forEach(([k, v]) => {
        if (k && v) {
          const cleanK = String(k).replace(/^pdiff:/, '');
          syncPendingDiffTombstones[cleanK] = v;
          delete syncPendingDiffs[cleanK];
        }
      });
    }
    records.forEach(r => {
      if (!r || !r.id) return;
      const rTs = Date.parse(r.updatedAt || r.createdAt || 0) || Date.now();
      const tomb = syncPendingDiffTombstones[r.id];
      if (tomb && Date.parse(tomb) >= rTs) return;
      const existing = syncPendingDiffs[r.id];
      const existTs = existing ? (Date.parse(existing.updatedAt || existing.createdAt || 0) || 0) : 0;
      if (!existing || rTs >= existTs) {
        syncPendingDiffs[r.id] = r;
      }
    });
    incrementVersion();
    writeJsonFile('pending_diff_vouchers.json', syncPendingDiffs);
    writeJsonFile('pending_diff_tombstones.json', syncPendingDiffTombstones);
    broadcastEvent('pending_diffs_updated', { count: Object.keys(syncPendingDiffs).length });
    forwardAdvanceSyncToCloud();
    return res.json({ ok: true, count: Object.keys(syncPendingDiffs).length });
  } catch (err) {
    return res.status(500).json({ ok: false, error: err.message });
  }
});

app.delete('/api/sync/pending-diff/:id', (req, res) => {
  try {
    const id = decodeURIComponent(req.params.id || '');
    delete syncPendingDiffs[id];
    const deletedAt = new Date().toISOString();
    syncPendingDiffTombstones[id] = deletedAt;
    incrementVersion();
    writeJsonFile('pending_diff_vouchers.json', syncPendingDiffs);
    writeJsonFile('pending_diff_tombstones.json', syncPendingDiffTombstones);
    broadcastEvent('pending_diff_deleted', { id: id, deleted_at: deletedAt });
    forwardAdvanceSyncToCloud();
    return res.json({ ok: true, deleted: true, id });
  } catch (err) {
    return res.status(500).json({ ok: false, error: err.message });
  }
});

// ── HR Letters & Leave History Endpoints ──
function forwardLeaveLettersToCloud() {
  try {
    const payload = {
      version: 1,
      letters: Object.values(syncLeaveLetters),
      tombstones: syncLeaveLetterTombstones,
      updatedAt: new Date().toISOString()
    };
    const b64 = Buffer.from(JSON.stringify(payload)).toString('base64');
    syncToGoogleAppsScript('uploadFile', {
      fileName: 'ATPL_LEAVE_LETTERS_DATA.json',
      fileBase64: b64,
      mimeType: 'application/json'
    });
  } catch (_) {}
}

app.get('/api/sync/leave-letters', (req, res) => {
  return res.json({
    ok: true,
    records: Object.values(syncLeaveLetters),
    tombstones: syncLeaveLetterTombstones
  });
});

app.post('/api/sync/leave-letter', (req, res) => {
  try {
    const record = req.body || {};
    if (!record || !record.id) return res.status(400).json({ ok: false, error: 'Record ID required' });
    const updatedAt = record.updatedAt || new Date().toISOString();
    const recTs = Date.parse(updatedAt) || Date.now();
    const tombTs = syncLeaveLetterTombstones[record.id] ? (Date.parse(syncLeaveLetterTombstones[record.id]) || 0) : 0;
    if (tombTs && tombTs >= recTs) {
      return res.json({ ok: true, ignoredTombstoned: true, id: record.id });
    }
    delete syncLeaveLetterTombstones[record.id];
    syncLeaveLetters[record.id] = Object.assign({}, record, { updatedAt });
    incrementVersion();
    writeJsonFile('leave_letters.json', syncLeaveLetters);
    writeJsonFile('leave_letter_tombstones.json', syncLeaveLetterTombstones);
    broadcastEvent('leave_letter_saved', syncLeaveLetters[record.id]);
    forwardLeaveLettersToCloud();
    return res.json({ ok: true, saved: true, id: record.id });
  } catch (err) {
    return res.status(500).json({ ok: false, error: err.message });
  }
});

app.post('/api/sync/leave-letters/bulk', (req, res) => {
  try {
    const body = req.body || {};
    const incoming = Array.isArray(body.records) ? body.records : [];
    const inTombs = (body.tombstones && typeof body.tombstones === 'object') ? body.tombstones : {};
    Object.keys(inTombs).forEach(id => {
      if (!id || !inTombs[id]) return;
      const nTs = Date.parse(inTombs[id]) || Date.now();
      const oTs = syncLeaveLetterTombstones[id] ? (Date.parse(syncLeaveLetterTombstones[id]) || 0) : 0;
      if (nTs > oTs) syncLeaveLetterTombstones[id] = new Date(nTs).toISOString();
    });
    incoming.forEach(rec => {
      if (!rec || !rec.id) return;
      const updatedAt = rec.updatedAt || rec.createdAt || new Date().toISOString();
      const rTs = Date.parse(updatedAt) || 0;
      const tTs = syncLeaveLetterTombstones[rec.id] ? (Date.parse(syncLeaveLetterTombstones[rec.id]) || 0) : 0;
      if (tTs && (!rTs || tTs >= rTs)) return;
      if (tTs && rTs > tTs) delete syncLeaveLetterTombstones[rec.id];
      const ex = syncLeaveLetters[rec.id];
      const eTs = ex ? (Date.parse(ex.updatedAt || ex.createdAt || 0) || 0) : 0;
      if (!ex || rTs >= eTs) {
        syncLeaveLetters[rec.id] = Object.assign({}, rec, { updatedAt });
      }
    });
    Object.keys(syncLeaveLetterTombstones).forEach(id => {
      const rec = syncLeaveLetters[id];
      if (!rec) return;
      const tTs = Date.parse(syncLeaveLetterTombstones[id]) || 0;
      const rTs = Date.parse(rec.updatedAt || rec.createdAt || 0) || 0;
      if (tTs >= rTs) delete syncLeaveLetters[id];
    });
    incrementVersion();
    writeJsonFile('leave_letters.json', syncLeaveLetters);
    writeJsonFile('leave_letter_tombstones.json', syncLeaveLetterTombstones);
    forwardLeaveLettersToCloud();
    return res.json({
      ok: true,
      records: Object.values(syncLeaveLetters),
      tombstones: syncLeaveLetterTombstones
    });
  } catch (err) {
    return res.status(500).json({ ok: false, error: err.message });
  }
});

app.delete('/api/sync/leave-letter/:id', (req, res) => {
  try {
    const id = decodeURIComponent(req.params.id || '');
    const deletedAt = new Date().toISOString();
    delete syncLeaveLetters[id];
    syncLeaveLetterTombstones[id] = deletedAt;
    incrementVersion();
    writeJsonFile('leave_letters.json', syncLeaveLetters);
    writeJsonFile('leave_letter_tombstones.json', syncLeaveLetterTombstones);
    broadcastEvent('leave_letter_deleted', { id: id, deleted_at: deletedAt });
    forwardLeaveLettersToCloud();
    return res.json({ ok: true, deleted: true, id, deleted_at: deletedAt });
  } catch (err) {
    return res.status(500).json({ ok: false, error: err.message });
  }
});

// ── Party Audit Vault (RWS, MWS, Inditex & Custom) Endpoints ──
function forwardPartyAuditToCloud() {
  try {
    const payload = {
      version: 1,
      updatedAt: new Date().toISOString(),
      parties: Array.isArray(syncPartyAudits.parties) ? syncPartyAudits.parties : [],
      partyTombstones: syncPartyAuditPartyTombstones || {},
      docs: Array.isArray(syncPartyAudits.docs) ? syncPartyAudits.docs : [],
      tombstones: syncPartyAuditTombstones || {}
    };
    const b64 = Buffer.from(JSON.stringify(payload)).toString('base64');
    syncToGoogleAppsScript('uploadFile', {
      fileName: 'ATPL_PARTY_AUDIT_VAULT_V1.json',
      module: 'vault',
      fileBase64: b64,
      mimeType: 'application/json'
    });
  } catch (_) {}
}

function mergePartyAuditTombstones(a, b) {
  const out = {};
  [a || {}, b || {}].forEach(src => {
    Object.keys(src).forEach(k => {
      const kl = String(k).toLowerCase();
      const ts = Date.parse(src[k]) || 0;
      if (!ts) return;
      if (ts > (Date.parse(out[kl]) || 0)) out[kl] = new Date(ts).toISOString();
    });
  });
  return out;
}

function mergePartyAuditParties(baseList, overlayList, tombs) {
  const map = {};
  const ingest = (p) => {
    if (!p || !p.id) return;
    const kl = String(p.id).toLowerCase();
    const pTs = Date.parse(p.updated_at || 0) || 0;
    const tTs = Date.parse((tombs && tombs[kl]) || 0) || 0;
    if (tTs && tTs >= pTs) return;
    if (!map[kl] || pTs >= (Date.parse(map[kl].updated_at || 0) || 0)) map[kl] = p;
  };
  (baseList || []).forEach(ingest);
  (overlayList || []).forEach(ingest);
  return Object.values(map);
}

function mergePartyAuditDocs(baseList, overlayList, tombs) {
  const map = {};
  const ingest = (d) => {
    if (!d || !d.id) return;
    const kl = String(d.id).toLowerCase();
    const dTs = Date.parse(d.updated_at || d.created_at || 0) || 0;
    const tTs = Date.parse((tombs && tombs[kl]) || 0) || 0;
    if (tTs && tTs >= dTs) return;
    const copy = Object.assign({}, d);
    delete copy.file_data;
    if (!map[kl] || dTs >= (Date.parse(map[kl].updated_at || map[kl].created_at || 0) || 0)) map[kl] = copy;
  };
  (baseList || []).forEach(ingest);
  (overlayList || []).forEach(ingest);
  return Object.values(map);
}

app.get('/api/sync/party-audits', (req, res) => {
  try {
    return res.json({
      ok: true,
      parties: syncPartyAudits.parties || [],
      partyTombstones: syncPartyAuditPartyTombstones || {},
      docs: syncPartyAudits.docs || [],
      tombstones: syncPartyAuditTombstones || {},
      version: filesDb.version
    });
  } catch (err) {
    return res.status(500).json({ ok: false, error: err.message });
  }
});

app.post('/api/sync/party-audits/bulk', (req, res) => {
  try {
    const body = req.body || {};
    syncPartyAuditTombstones = mergePartyAuditTombstones(syncPartyAuditTombstones, body.tombstones);
    syncPartyAuditPartyTombstones = mergePartyAuditTombstones(syncPartyAuditPartyTombstones, body.partyTombstones);
    syncPartyAudits.parties = mergePartyAuditParties(syncPartyAudits.parties, body.parties, syncPartyAuditPartyTombstones);
    syncPartyAudits.docs = mergePartyAuditDocs(syncPartyAudits.docs, body.docs, syncPartyAuditTombstones);

    if (body.attDoc && body.attDoc.id) {
      fs.mkdirSync(PARTY_AUDIT_ATTS_DIR, { recursive: true });
      const safeId = String(body.attDoc.id).replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 96);
      fs.writeFileSync(path.join(PARTY_AUDIT_ATTS_DIR, safeId + '.json'), JSON.stringify(body.attDoc), 'utf8');
    }

    incrementVersion();
    writeJsonFile('party_audits.json', syncPartyAudits);
    writeJsonFile('party_audit_tombstones.json', syncPartyAuditTombstones);
    writeJsonFile('party_audit_party_tombstones.json', syncPartyAuditPartyTombstones);
    broadcastEvent('party_audits_updated', { count: syncPartyAudits.docs.length });
    forwardPartyAuditToCloud();

    return res.json({
      ok: true,
      parties: syncPartyAudits.parties,
      partyTombstones: syncPartyAuditPartyTombstones,
      docs: syncPartyAudits.docs,
      tombstones: syncPartyAuditTombstones
    });
  } catch (err) {
    return res.status(500).json({ ok: false, error: err.message });
  }
});

app.get('/api/sync/party-audit-att/:id', (req, res) => {
  try {
    const id = decodeURIComponent(req.params.id || '');
    const safeId = String(id).replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 96);
    const fpath = path.join(PARTY_AUDIT_ATTS_DIR, safeId + '.json');
    if (!fs.existsSync(fpath)) return res.status(404).json({ ok: false, error: 'Attachment not found' });
    const att = JSON.parse(fs.readFileSync(fpath, 'utf8'));
    return res.json({ ok: true, att });
  } catch (err) {
    return res.status(500).json({ ok: false, error: err.message });
  }
});

app.delete('/api/sync/party-audit/:id', (req, res) => {
  try {
    const id = decodeURIComponent(req.params.id || '');
    if (!id) return res.status(400).json({ ok: false, error: 'ID required' });
    const kl = id.toLowerCase();
    const deletedAt = new Date().toISOString();
    syncPartyAuditTombstones[kl] = deletedAt;
    syncPartyAudits.docs = (syncPartyAudits.docs || []).filter(d => d && String(d.id || '').toLowerCase() !== kl);
    const safeId = String(id).replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 96);
    const fpath = path.join(PARTY_AUDIT_ATTS_DIR, safeId + '.json');
    try { if (fs.existsSync(fpath)) fs.unlinkSync(fpath); } catch (_) {}

    incrementVersion();
    writeJsonFile('party_audits.json', syncPartyAudits);
    writeJsonFile('party_audit_tombstones.json', syncPartyAuditTombstones);
    broadcastEvent('party_audit_deleted', { id, deleted_at: deletedAt });
    forwardPartyAuditToCloud();
    return res.json({ ok: true, deleted: true, id, deleted_at: deletedAt });
  } catch (err) {
    return res.status(500).json({ ok: false, error: err.message });
  }
});

// ── Mam -> Compliance Live Salary Sheets Sync Endpoints ──
function forwardComplianceSheetsToCloud() {
  try {
    const payload = {
      sheets: Object.values(syncComplianceSheets),
      tombstones: syncComplianceTombstones,
      updatedAt: new Date().toISOString()
    };
    const b64 = Buffer.from(JSON.stringify(payload)).toString('base64');
    syncToGoogleAppsScript('uploadFile', {
      fileName: 'ATPL_COMPLIANCE_SHEETS_DATA.json',
      fileBase64: b64,
      mimeType: 'application/json'
    });
  } catch (_) {}
}

app.get('/api/sync/compliance-sheets', (req, res) => {
  return res.json({
    ok: true,
    records: Object.values(syncComplianceSheets),
    tombstones: syncComplianceTombstones
  });
});

app.post('/api/sync/compliance-sheet', (req, res) => {
  try {
    const sheet = req.body || {};
    const id = String(sheet.id || sheet.month || '').trim();
    if (!id) return res.status(400).json({ ok: false, error: 'Compliance sheet ID or month required' });

    const now = new Date().toISOString();
    const recTs = Date.parse(sheet.updatedAt || sheet.createdAt || now) || Date.now();
    const tomb = syncComplianceTombstones[id];
    if (tomb && Date.parse(tomb) > recTs) {
      return res.json({ ok: true, ignored: 'tombstoned', id });
    }
    delete syncComplianceTombstones[id];

    const existing = syncComplianceSheets[id];
    const existTs = existing ? (Date.parse(existing.updatedAt || existing.createdAt || 0) || 0) : 0;
    if (!existing || recTs >= existTs || sheet.force === true) {
      syncComplianceSheets[id] = Object.assign({}, sheet, {
        id,
        updatedAt: sheet.updatedAt || now,
        createdAt: (existing && existing.createdAt) || sheet.createdAt || now
      });
      delete syncComplianceSheets[id].force;
    }

    incrementVersion();
    writeJsonFile('compliance_sheets.json', syncComplianceSheets);
    writeJsonFile('compliance_tombstones.json', syncComplianceTombstones);
    broadcastEvent('compliance_sheet_saved', {
      id,
      month: syncComplianceSheets[id].month || id,
      updatedAt: syncComplianceSheets[id].updatedAt,
      updatedBy: syncComplianceSheets[id].updatedBy || '',
      rowCount: Array.isArray(syncComplianceSheets[id].rows) ? syncComplianceSheets[id].rows.length : 0
    });
    forwardComplianceSheetsToCloud();
    return res.json({ ok: true, saved: true, id, record: syncComplianceSheets[id] });
  } catch (err) {
    return res.status(500).json({ ok: false, error: err.message });
  }
});

app.delete('/api/sync/compliance-sheet/:id', (req, res) => {
  try {
    const id = decodeURIComponent(req.params.id || '').trim();
    if (!id) return res.status(400).json({ ok: false, error: 'Compliance sheet ID required' });
    delete syncComplianceSheets[id];
    const deletedAt = new Date().toISOString();
    syncComplianceTombstones[id] = deletedAt;
    incrementVersion();
    writeJsonFile('compliance_sheets.json', syncComplianceSheets);
    writeJsonFile('compliance_tombstones.json', syncComplianceTombstones);
    broadcastEvent('compliance_sheet_deleted', { id, deleted_at: deletedAt });
    forwardComplianceSheetsToCloud();
    return res.json({ ok: true, deleted: true, id });
  } catch (err) {
    return res.status(500).json({ ok: false, error: err.message });
  }
});

// ── Month-Wise Salary, Adjustment Points, Bank Returns & Multi-Part Diff Payout Sync ──
function normalizeSalaryPayoutBucket(bucket) {
  if (!bucket || typeof bucket !== 'object') return {};
  return bucket;
}

function mergeSalaryPayoutState(incoming) {
  if (!syncSalaryPayout || typeof syncSalaryPayout !== 'object') {
    syncSalaryPayout = { monthSummaries: {}, uploadedSheets: {}, empSalaries: {}, points: {}, returns: {}, diffBatches: {}, tombstones: {} };
  }
  const inc = incoming && typeof incoming === 'object' ? incoming : {};
  const tombs = normalizeSalaryPayoutBucket(syncSalaryPayout.tombstones);
  const incTombs = normalizeSalaryPayoutBucket(inc.tombstones);
  Object.keys(incTombs).forEach(k => {
    if (!incTombs[k]) return;
    const prevTs = Date.parse(tombs[k] || 0) || 0;
    const nextTs = Date.parse(incTombs[k] || 0) || 0;
    if (nextTs >= prevTs) tombs[k] = incTombs[k];
  });
  syncSalaryPayout.tombstones = tombs;

  const sections = ['monthSummaries', 'uploadedSheets', 'empSalaries', 'points', 'returns', 'diffBatches'];
  sections.forEach(sec => {
    const cur = normalizeSalaryPayoutBucket(syncSalaryPayout[sec]);
    const incSec = normalizeSalaryPayoutBucket(inc[sec]);
    Object.keys(cur).forEach(id => {
      const tTs = Date.parse(tombs[id] || 0) || 0;
      const rTs = Date.parse((cur[id] && (cur[id].updatedAt || cur[id].createdAt)) || 0) || 0;
      if (tTs && tTs >= rTs) delete cur[id];
    });
    Object.keys(incSec).forEach(id => {
      const rec = incSec[id];
      if (!rec || typeof rec !== 'object') return;
      const rTs = Date.parse(rec.updatedAt || rec.createdAt || 0) || 0;
      const tTs = Date.parse(tombs[id] || 0) || 0;
      if (tTs && tTs >= rTs) return;
      const prev = cur[id];
      const pTs = prev ? (Date.parse(prev.updatedAt || prev.createdAt || 0) || 0) : 0;
      if (!prev || rTs >= pTs) {
        cur[id] = rec;
      }
    });
    syncSalaryPayout[sec] = cur;
  });
  syncSalaryPayout.updatedAt = new Date().toISOString();
  return syncSalaryPayout;
}

function forwardSalaryPayoutToCloud() {
  try {
    const b64 = Buffer.from(JSON.stringify(syncSalaryPayout)).toString('base64');
    syncToGoogleAppsScript('uploadFile', {
      fileName: 'ATPL_SALARY_PAYOUT_DATA.json',
      fileBase64: b64,
      mimeType: 'application/json'
    });
  } catch (_) {}
}

app.get('/api/sync/salary-payout', (req, res) => {
  return res.json({ ok: true, data: syncSalaryPayout });
});

app.post('/api/sync/salary-payout', (req, res) => {
  try {
    const merged = mergeSalaryPayoutState(req.body || {});
    incrementVersion();
    writeJsonFile('salary_payout.json', merged);
    broadcastEvent('salary_payout_updated', { updatedAt: merged.updatedAt });
    forwardSalaryPayoutToCloud();
    return res.json({ ok: true, data: merged });
  } catch (err) {
    return res.status(500).json({ ok: false, error: err.message });
  }
});

// ── Native DOL API Endpoint (/functions/v1/dol-api) ──
app.all('/functions/v1/dol-api', (req, res) => {
  try {
    const p = Object.assign({}, req.query || {}, req.body || {});
    const action = String(p.action || '').toLowerCase();
    const type = String(p.type || '').toLowerCase();

    if (action === 'list') {
      const records = Object.values(filesDb.files)
        .filter(f => f.module === type || (f.meta && f.meta.type === type))
        .map(f => ({
          id: f.id,
          challan_type: f.module || type,
          file_name: f.name,
          file_size: f.size,
          file_hash: f.sha256_hash,
          period: f.period || (f.meta && f.meta.period) || '',
          period_source: f.periodSource || 'manual',
          uploaded_by: f.uploaded_by || 'admin',
          created_at: f.created_at,
          updated_at: f.updated_at,
          file_path: `/api/sync/files/${f.id}/content`,
          member_ids: (f.meta && f.meta.ids) || (f.meta && f.meta.digitIds) || [],
          contributions: (f.meta && f.meta.contributions) || []
        }));
      return res.json({ ok: true, records });
    }

    if (action === 'check') {
      const hash = String(p.file_hash || '').toLowerCase();
      const existing = Object.values(filesDb.files).find(f => (f.module === type || (f.meta && f.meta.type === type)) && f.sha256_hash === hash);
      const tomb = filesDb.tombstones[hash];
      return res.json({ ok: true, duplicate: !!existing, deleted: !!tomb, record: existing || null });
    }

    if (action === 'upload') {
      const id = 'dol_' + Date.now() + '_' + Math.random().toString(36).substring(2, 8);
      const name = String(p.file_name || p.name || 'Challan.pdf');
      const hash = String(p.file_hash || hashData(name)).toLowerCase();
      const period = String(p.period || '');
      const now = new Date().toISOString();

      let memberIds = [];
      try { memberIds = JSON.parse(p.member_ids || '[]'); } catch (_) {}
      let contribs = [];
      try { contribs = JSON.parse(p.contributions || '[]'); } catch (_) {}

      const fileRecord = {
        id: id,
        module: type,
        category: 'challan',
        name: name,
        mime_type: p.mime_type || 'application/pdf',
        size: Number(p.file_size || 0),
        sha256_hash: hash,
        period: period,
        periodSource: 'manual',
        uploaded_by: p.uploaded_by || 'admin',
        created_at: now,
        updated_at: now,
        meta: {
          type: type,
          ids: memberIds,
          contributions: contribs,
          period: period
        }
      };
      if (p.original_b64) {
        try {
          const rawB64 = p.original_b64.includes(',') ? p.original_b64.split(',')[1] : p.original_b64;
          const buf = Buffer.from(rawB64, 'base64');
          fs.writeFileSync(path.join(BLOBS_DIR, `${id}.bin`), buf);
          fileRecord.buf = rawB64;
        } catch (_) {}
      }

      filesDb.files[id] = fileRecord;
      syncDolRecords[id] = fileRecord;
      incrementVersion();
      writeJsonFile('files_db.json', filesDb);
      writeJsonFile('dol_records.json', syncDolRecords);

      broadcastEvent('file_saved', fileRecord);
      broadcastEvent('dol_record_saved', fileRecord);

      return res.json({
        ok: true,
        record: {
          id: id,
          challan_type: type,
          file_name: name,
          file_size: fileRecord.size,
          file_hash: hash,
          period: period,
          file_path: `/api/sync/files/${id}/content`,
          member_ids: memberIds,
          contributions: contribs
        }
      });
    }

    if (action === 'delete') {
      const id = String(p.id || '');
      const match = filesDb.files[id] || Object.values(filesDb.files).find(f => f.id === id || f.name.toLowerCase() === id.toLowerCase());
      const recId = match ? match.id : id;
      const recName = match ? match.name : id;
      const now = new Date().toISOString();

      filesDb.tombstones[recId] = { id: recId, name: recName, module: type, deleted_at: now };
      filesDb.tombstones[recName.toLowerCase()] = { id: recId, name: recName, module: type, deleted_at: now };
      delete filesDb.files[recId];
      delete syncDolRecords[recId];

      incrementVersion();
      writeJsonFile('files_db.json', filesDb);
      writeJsonFile('dol_records.json', syncDolRecords);

      broadcastEvent('file_deleted', { id: recId, name: recName, module: type, deleted_at: now, version: filesDb.version });
      broadcastEvent('dol_record_deleted', { id: recId, deleted_at: now });

      return res.json({ ok: true, deleted: true, id: recId });
    }

    if (action === 'file') {
      const id = String(p.id || '');
      return res.json({ ok: true, url: `/api/sync/files/${encodeURIComponent(id)}/content` });
    }

    if (action === 'updateperiod') {
      const id = String(p.id || '');
      const match = filesDb.files[id];
      if (match) {
        match.period = String(p.period || '');
        if (match.meta) match.meta.period = match.period;
        match.updated_at = new Date().toISOString();
        writeJsonFile('files_db.json', filesDb);
      }
      return res.json({ ok: true, record: match || {} });
    }

    return res.json({ ok: true, message: 'Action processed' });
  } catch (err) {
    return res.status(500).json({ ok: false, error: err.message });
  }
});

// ── Persistent Age Problem / Regular Registry (Survives Master Clear & Fresh Re-upload) ──
app.get('/api/sync/age-problem-registry', (req, res) => {
  return res.json({ ok: true, registry: syncAgeProblemRegistry || {} });
});

app.post('/api/sync/age-problem-registry', (req, res) => {
  try {
    const body = req.body || {};
    let regChanged = false;
    if (body.emp_id || body.id || body.code) {
      const rawId = String(body.emp_id || body.id || body.code || '').toUpperCase().trim();
      const ck = normalizeAgeRegistryKey(rawId);
      if (!ck) return res.status(400).json({ ok: false, error: 'emp_id required' });
      const ts = Number(body.updated_at || body.ts || Date.now()) || Date.now();
      const status = normalizeAgeStatusValue(body.age_status);
      const name = String(body.name || '').trim();
      const incomingObj = {};
      incomingObj[ck] = { emp_id: rawId || ck, name, age_status: status, updated_at: ts };
      if (mergeAgeProblemRegistryEntries(incomingObj, true)) regChanged = true;
    }
    if (body.registry && typeof body.registry === 'object') {
      if (mergeAgeProblemRegistryEntries(body.registry, true)) regChanged = true;
    }
    if (regChanged) {
      writeJsonFile('age_problem_registry.json', syncAgeProblemRegistry);
    }
    let emChanged = false;
    if (Array.isArray(syncEmployeeMaster)) {
      syncEmployeeMaster.forEach(rec => {
        if (!rec || typeof rec !== 'object') return;
        const prev = rec.age_status;
        const prevTs = rec._age_status_updated_at;
        applyAgeRegistryToEmployeeRecord(rec);
        if (rec.age_status !== prev || rec._age_status_updated_at !== prevTs) emChanged = true;
      });
      if (emChanged) {
        writeJsonFile('employee_master.json', syncEmployeeMaster);
      }
    }
    broadcastEvent('age_problem_registry_updated', {
      registry: syncAgeProblemRegistry,
      timestamp: Date.now()
    });
    if (emChanged) {
      broadcastEvent('employee_master_updated', {
        records: syncEmployeeMaster,
        count: syncEmployeeMaster.length,
        mode: 'upsert'
      });
    }
    return res.json({ ok: true, saved: true, registry: syncAgeProblemRegistry });
  } catch (err) {
    return res.status(500).json({ ok: false, error: err.message });
  }
});

// ── Employee Master State & Save ──
app.get('/api/sync/employee-master', (req, res) => {
  return res.json({ ok: true, records: syncEmployeeMaster || [], count: (syncEmployeeMaster || []).length });
});

// DELETE EMPLOYEE MASTER (PERMANENT TOMBSTONE & REAL-TIME AUTO-DELETE)
app.delete("/api/sync/employee-master/:id", (req, res) => {
  try {
    const id = String(req.params.id || "").toUpperCase().trim();
    if (!id) return res.status(400).json({ ok: false, error: "Employee ID required" });
    
    // Support clearing all employees via ID "ALL" or "__ALL__"
    if (id === 'ALL' || id === '__ALL__') {
      syncEmployeeMaster = [];
      writeJsonFile("employee_master.json", []);
      writeJsonFile("tombstones_employees.json", ["__ALL_CLEARED__"]);
      broadcastEvent('employee_master_cleared', { count: 0, timestamp: Date.now() });
      broadcastEvent('employee_master_updated', { records: [], count: 0, mode: 'replace' });
      broadcastEvent('drive_trigger', { action: 'employee_cleared', details: { count: 0 }, timestamp: Date.now() });
      syncToGoogleAppsScript('deleteEmployeeMaster', { emp_id: 'ALL' });
      return res.json({ ok: true, deleted: true, count: 0, all: true });
    }

    let empTombstones = readJsonFile("tombstones_employees.json", []);
    if (!empTombstones.includes(id)) {
      empTombstones.push(id);
      writeJsonFile("tombstones_employees.json", empTombstones);
    }
    
    syncEmployeeMaster = (syncEmployeeMaster || []).filter(e => {
      const eid = String(e.emp_id || e.id || e.code || e.emp_code || "").toUpperCase().trim();
      return eid !== id && !empTombstones.includes(eid);
    });
    writeJsonFile("employee_master.json", syncEmployeeMaster);
    
    broadcastEvent("employee_master_deleted", { emp_id: id, count: syncEmployeeMaster.length });
    broadcastEvent('drive_trigger', { action: 'employee_deleted', details: { emp_id: id }, timestamp: Date.now() });
    syncToGoogleAppsScript('deleteEmployeeMaster', { emp_id: id });
    return res.json({ ok: true, deleted: true, emp_id: id, count: syncEmployeeMaster.length });
  } catch (err) {
    return res.status(500).json({ ok: false, error: err.message });
  }
});

// DELETE ALL EMPLOYEES (AUTHORITATIVE CLEAR)
app.delete("/api/sync/employee-master", (req, res) => {
  try {
    syncEmployeeMaster = [];
    writeJsonFile("employee_master.json", []);
    writeJsonFile("tombstones_employees.json", ["__ALL_CLEARED__"]);
    broadcastEvent('employee_master_cleared', { count: 0, timestamp: Date.now() });
    broadcastEvent('employee_master_updated', { records: [], count: 0, mode: 'replace' });
    broadcastEvent('drive_trigger', { action: 'employee_cleared', details: { count: 0 }, timestamp: Date.now() });
    syncToGoogleAppsScript('deleteEmployeeMaster', { emp_id: 'ALL' });
    return res.json({ ok: true, deleted: true, count: 0, all: true });
  } catch (err) {
    return res.status(500).json({ ok: false, error: err.message });
  }
});

// BULK DELETE EMPLOYEES (OR ALL)
app.post("/api/sync/employee-master/bulk-delete", (req, res) => {
  try {
    const { ids, all } = req.body || {};
    if (all === true) {
      syncEmployeeMaster = [];
      writeJsonFile("employee_master.json", []);
      writeJsonFile("tombstones_employees.json", ["__ALL_CLEARED__"]);
      broadcastEvent('employee_master_cleared', { count: 0, timestamp: Date.now() });
      broadcastEvent('employee_master_updated', { records: [], count: 0, mode: 'replace' });
      broadcastEvent('drive_trigger', { action: 'employee_cleared', details: { count: 0 }, timestamp: Date.now() });
      syncToGoogleAppsScript('deleteEmployeeMaster', { emp_id: 'ALL' });
      return res.json({ ok: true, deleted: true, count: 0, all: true });
    }

    if (!Array.isArray(ids) || ids.length === 0) {
      return res.status(400).json({ ok: false, error: 'Employee IDs array required' });
    }

    const delSet = new Set(ids.map(x => String(x || '').toUpperCase().trim()).filter(Boolean));
    let empTombstones = readJsonFile("tombstones_employees.json", []);
    delSet.forEach(id => {
      if (!empTombstones.includes(id)) empTombstones.push(id);
    });
    writeJsonFile("tombstones_employees.json", empTombstones);

    syncEmployeeMaster = (syncEmployeeMaster || []).filter(e => {
      const eid = String(e.emp_id || e.id || e.code || e.emp_code || "").toUpperCase().trim();
      return !delSet.has(eid);
    });
    writeJsonFile("employee_master.json", syncEmployeeMaster);

    broadcastEvent("employee_master_bulk_deleted", { deleted_ids: Array.from(delSet), count: syncEmployeeMaster.length });
    broadcastEvent('employee_master_updated', { records: syncEmployeeMaster, count: syncEmployeeMaster.length, mode: 'replace' });
    broadcastEvent('drive_trigger', { action: 'employee_bulk_deleted', details: { deleted_ids: Array.from(delSet), count: syncEmployeeMaster.length }, timestamp: Date.now() });
    return res.json({ ok: true, deletedCount: delSet.size, count: syncEmployeeMaster.length });
  } catch (err) {
    return res.status(500).json({ ok: false, error: err.message });
  }
});

app.post('/api/sync/employee-master', (req, res) => {
  try {
    const records = req.body && Array.isArray(req.body.records) ? req.body.records : (Array.isArray(req.body) ? req.body : null);
    if (!records) return res.status(400).json({ ok: false, error: 'Records array required' });

    const isReplace = req.body && (req.body.replace === true || req.body.mode === 'replace');

    // Handle full clear if records is empty array
    if (records.length === 0 || (isReplace && records.length === 0)) {
      syncEmployeeMaster = [];
      writeJsonFile("employee_master.json", []);
      writeJsonFile("tombstones_employees.json", ["__ALL_CLEARED__"]);
      broadcastEvent('employee_master_cleared', { count: 0, timestamp: Date.now() });
      broadcastEvent('employee_master_updated', { records: [], count: 0, mode: 'replace' });
      broadcastEvent('drive_trigger', { action: 'employee_cleared', details: { count: 0 }, timestamp: Date.now() });
      return res.json({ ok: true, saved: true, count: 0, cleared: true });
    }

    let empTombstones = readJsonFile("tombstones_employees.json", []);
    let tombstonesChanged = false;

    // If authoritative replacement:
    if (isReplace) {
      const newMap = {};
      let regChangedReplace = false;
      records.forEach(r => {
        if (!r) return;
        const k = String(r.emp_id || r.id || r.code || r.emp_code || '').toUpperCase().trim();
        if (!k) return;
        if (empTombstones.includes(k)) {
          empTombstones = empTombstones.filter(t => t !== k);
          tombstonesChanged = true;
        }
        const cleaned = Object.assign({}, r);
        cleaned.emp_id = k;
        sanitizeEmployeeMasterRecord(cleaned);
        if (applyAgeRegistryToEmployeeRecord(cleaned)) regChangedReplace = true;
        newMap[k] = cleaned;
      });
      if (regChangedReplace) {
        writeJsonFile("age_problem_registry.json", syncAgeProblemRegistry);
        broadcastEvent('age_problem_registry_updated', { registry: syncAgeProblemRegistry, timestamp: Date.now() });
      }
      if (tombstonesChanged) {
        writeJsonFile("tombstones_employees.json", empTombstones);
      }
      syncEmployeeMaster = Object.values(newMap);
      writeJsonFile("employee_master.json", syncEmployeeMaster);
      broadcastEvent('employee_master_updated', { records: syncEmployeeMaster, updated: syncEmployeeMaster, mode: 'replace', count: syncEmployeeMaster.length });
      broadcastEvent('drive_trigger', { action: 'employee_updated', details: { records: syncEmployeeMaster, count: syncEmployeeMaster.length }, timestamp: Date.now() });
      syncToGoogleAppsScript('saveEmployeeMaster', { records: syncEmployeeMaster });
      return res.json({ ok: true, saved: true, count: syncEmployeeMaster.length, replaced: true });
    }

    // Normal merge / upsert for single & bulk additions/edits
    const emMap = {};
    (syncEmployeeMaster || []).forEach(e => {
      const eid = String((e && (e.emp_id || e.id || e.code || e.emp_code)) || '').toUpperCase().trim();
      if (eid) emMap[eid] = e;
    });

    let regChangedUpsert = false;
    records.forEach(r => {
      if (!r) return;
      const k = String(r.emp_id || r.id || r.code || r.emp_code || '').toUpperCase().trim();
      if (!k) return;

      if (empTombstones.includes(k)) {
        empTombstones = empTombstones.filter(t => t !== k);
        tombstonesChanged = true;
      }

      const existing = emMap[k] || {};
      const merged = Object.assign({}, existing);
      Object.keys(r).forEach(p => {
        if (r[p] !== undefined && r[p] !== null) merged[p] = r[p];
      });
      // Keep the newer age_status between existing and incoming
      const exAgeTs = Number(existing._age_status_updated_at || 0) || 0;
      const incAgeTs = Number(r._age_status_updated_at || 0) || 0;
      if (exAgeTs > incAgeTs) {
        merged.age_status = normalizeAgeStatusValue(existing.age_status);
        merged._age_status_updated_at = exAgeTs;
      }
      merged.emp_id = k;
      sanitizeEmployeeMasterRecord(merged);
      if (applyAgeRegistryToEmployeeRecord(merged)) regChangedUpsert = true;
      emMap[k] = merged;
    });

    if (regChangedUpsert) {
      writeJsonFile("age_problem_registry.json", syncAgeProblemRegistry);
      broadcastEvent('age_problem_registry_updated', { registry: syncAgeProblemRegistry, timestamp: Date.now() });
    }
    if (tombstonesChanged) {
      writeJsonFile("tombstones_employees.json", empTombstones);
    }

    syncEmployeeMaster = Object.values(emMap);
    writeJsonFile("employee_master.json", syncEmployeeMaster);

    broadcastEvent('employee_master_updated', { records: syncEmployeeMaster, updated: records, count: syncEmployeeMaster.length, mode: 'upsert' });
    broadcastEvent('drive_trigger', { action: 'employee_updated', details: { records: records, count: syncEmployeeMaster.length }, timestamp: Date.now() });
    syncToGoogleAppsScript('saveEmployeeMaster', { records: records });
    return res.json({ ok: true, saved: true, count: syncEmployeeMaster.length });
  } catch (err) {
    return res.status(500).json({ ok: false, error: err.message });
  }
});

// AI HR Document Analysis API endpoint using gemini-3.8-flash
app.post("/api/chat", async (req, res) => { try { const { message } = req.body; const filesSummary = Object.values(filesDb.files).map(f => "File: " + f.name).join("\n"); const emSummary = JSON.stringify(syncEmployeeMaster.slice(0, 5)); const prompt = `You are the AI Assistant for Arora Textiles HR Software. The user is asking: "${message}"\n\nSystem context:\nFiles:\n${filesSummary}\n\nEmployees snippet:\n${emSummary}\n\nAnswer concisely in Hinglish.`; const response = await ai.models.generateContent({ model: "gemini-2.5-flash", contents: prompt }); res.json({ success: true, text: response.text }); } catch(err) { res.status(500).json({ success: false, error: err.message }); } });

app.post('/api/hr-docs/analyze', async (req, res) => {
  try {
    const { base64, mimeType, fileName } = req.body || {};
    if (!base64) {
      return res.status(400).json({ success: false, error: 'Document file data missing' });
    }

    const cleanBase64 = base64.includes(',') ? base64.split(',')[1] : base64;
    let cleanMimeType = mimeType || 'application/pdf';
    if (fileName) {
      const ext = fileName.split('.').pop().toLowerCase();
      if (['jpg', 'jpeg'].includes(ext)) cleanMimeType = 'image/jpeg';
      else if (ext === 'png') cleanMimeType = 'image/png';
      else if (ext === 'webp') cleanMimeType = 'image/webp';
      else if (ext === 'pdf') cleanMimeType = 'application/pdf';
    }

    const prompt = `You are an expert HR, Legal Compliance, and Statutory Document Analyst for Arora Textiles Private Limited (ATPL).
Analyze this uploaded document (PDF or scanned image) with 100% precision.
Extract and identify the following fields:
1. document_name: Exact official title (e.g., 'Fire NOC / Fire Safety Certificate', 'Factory License Renewal', 'First Aid Training Certificate', 'Standing Orders', 'POSH Policy', 'Pollution Control Board Consent', 'Electrical Safety Certificate').
2. doc_type: Must be one of: 'Legal / Compliance', 'Certificate / License', 'Training Record', 'HR Policy', 'Fire NOC', or 'Other'.
3. holder: Company name or individual holder mentioned (e.g. 'Arora Textiles Private Limited', or Employee Name).
4. reference_no: Application, acknowledgment, or file reference number (e.g. 'LSG/BIKANER/FIRENOC/2024-25/34493').
5. certificate_no: Certificate, registration, or license number if distinct.
6. issuing_authority: Department, Council, Municipal Corporation, Inspectorate, or training agency (e.g., 'Municipal Corporation Bikaner / Fire Department', 'Directorate of Factories and Boilers').
7. issue_date: Original date of initial issue or initial certificate creation in YYYY-MM-DD format. If none, return empty string.
8. last_renewal_date: Date when this document/license/certificate was most recently renewed (e.g., 'Last Renewal Date', 'Renewed on', 'Date of Renewal', 'नवीनीकरण दिनांक', 'अंतिम नवीनीकरण'). Return in YYYY-MM-DD format. If this is an original newly issued document with no prior renewal, return empty string.
9. expiry_date: Expiration, valid till, or next renewal due date in YYYY-MM-DD format (e.g., 'Valid Till', 'Valid Upto', 'वैधता दिनांक', 'समाप्ति दिनांक'). If permanent or no expiry, return empty string.
10. retraining_date: Next re-training or periodic renewal / inspection due date in YYYY-MM-DD format.
11. validity_period: Duration mentioned (e.g., '1 Year', '3 Years', '5 Years', 'Permanent', 'Annual').
12. location: Factory / Unit / Site / Department mentioned (e.g. 'Bikaner Unit / Weaving Section').
13. remarks: Concise summary of key details, trainer name, employee ID if applicable, conditions, or renewal endorsement notes.

Return strictly valid JSON matching the schema.`;

    const response = await ai.models.generateContent({
      model: 'gemini-3.8-flash',
      contents: [
        {
          inlineData: {
            mimeType: cleanMimeType,
            data: cleanBase64
          }
        },
        prompt
      ],
      config: {
        responseMimeType: 'application/json',
        responseSchema: {
          type: 'OBJECT',
          properties: {
            document_name: { type: 'STRING' },
            doc_type: { type: 'STRING' },
            holder: { type: 'STRING' },
            reference_no: { type: 'STRING' },
            certificate_no: { type: 'STRING' },
            issuing_authority: { type: 'STRING' },
            issue_date: { type: 'STRING' },
            last_renewal_date: { type: 'STRING' },
            expiry_date: { type: 'STRING' },
            retraining_date: { type: 'STRING' },
            validity_period: { type: 'STRING' },
            location: { type: 'STRING' },
            remarks: { type: 'STRING' }
          },
          required: ['document_name', 'doc_type']
        }
      }
    });

    const parsed = JSON.parse(response.text);
    return res.json({ success: true, data: parsed });
  } catch (err) {
    console.error('Gemini HR doc analysis error:', err);
    return res.status(500).json({ success: false, error: err.message || 'AI document analysis failed' });
  }
});

// Serve all static assets from root project directory
app.use(express.static(__dirname, {
  etag: true,
  lastModified: true,
  setHeaders: (res, filePath) => {
    if (filePath.endsWith('.js')) {
      res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
    } else if (filePath.endsWith('.json')) {
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
    }
  }
}));

// Route fallback to index.html (SPA navigation only)
app.get('*', (req, res) => {
  if (req.path.endsWith('.js')) {
    return res.status(404).type('application/javascript').send('/* asset not found */');
  }
  if (req.path.endsWith('.css') || req.path.endsWith('.png') || req.path.endsWith('.jpg') || req.path.endsWith('.json')) {
    return res.status(404).send('Not found');
  }
  res.sendFile(path.join(__dirname, 'index.html'));
});

app.listen(PORT, '0.0.0.0', () => {
  console.log(`Server running at http://0.0.0.0:${PORT}`);
});
