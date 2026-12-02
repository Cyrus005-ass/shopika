#!/usr/bin/env node
/**
 * Smoke test après déploiement : vérifie que la version en ligne répond.
 *
 *   node apps/api/scripts/smoke-test.js --api https://api.exemple.com \
 *        [--front https://site.exemple.com ...] [--commit <sha>] [--retries 12] [--delay 10]
 *
 * Contrôles :
 *   API    GET /api/health        → 200 et { ok: true }
 *          GET /api/health/ready  → 200 et { ok: true }  (la base de données répond)
 *          GET /api/version       → 200 ; si la réponse contient « commit » et que --commit est donné,
 *                                   les deux doivent correspondre (sinon l'ancienne version répond encore)
 *   Fronts GET /                  → 200
 *          GET /version.json      → 200 et JSON valide (même règle pour « commit »)
 *
 * Chaque contrôle est retenté --retries fois, toutes les --delay secondes : un déploiement met
 * quelques instants à se propager. Code de sortie 1 si un contrôle échoue définitivement.
 */
'use strict';

function parseArgs(argv) {
  const args = { api: '', fronts: [], commit: '', retries: 12, delay: 10 };
  for (let i = 0; i < argv.length; i++) {
    const key = argv[i];
    const val = argv[i + 1];
    if (key === '--api') { args.api = val; i++; }
    else if (key === '--front') { args.fronts.push(val); i++; }
    else if (key === '--commit') { args.commit = val || ''; i++; }
    else if (key === '--retries') { args.retries = Number(val); i++; }
    else if (key === '--delay') { args.delay = Number(val); i++; }
    else { console.error(`Option inconnue : ${key}`); process.exit(2); }
  }
  if (!args.api) { console.error('Option --api obligatoire.'); process.exit(2); }
  if (!Number.isFinite(args.retries) || args.retries < 1) args.retries = 1;
  if (!Number.isFinite(args.delay) || args.delay < 0) args.delay = 0;
  return args;
}

const trimSlash = (u) => u.replace(/\/+$/, '');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function get(url) {
  const res = await fetch(url, { signal: AbortSignal.timeout(15000), redirect: 'follow', headers: { 'cache-control': 'no-cache' } });
  const text = await res.text();
  return { status: res.status, text };
}

function sameCommit(expected, actual) {
  if (!expected || typeof actual !== 'string' || !actual) return true; // rien à comparer
  const n = Math.min(expected.length, actual.length, 40);
  return n >= 7 && expected.slice(0, n).toLowerCase() === actual.slice(0, n).toLowerCase();
}

/** Chaque contrôle renvoie un message de succès ou lève une erreur. */
function buildChecks({ api, fronts, commit }) {
  const base = trimSlash(api);
  const checks = [];

  const jsonOk = async (path, mustBeOk) => {
    const { status, text } = await get(base + path);
    if (status !== 200) throw new Error(`HTTP ${status}`);
    let body;
    try { body = JSON.parse(text); } catch { throw new Error('réponse non JSON'); }
    if (mustBeOk && body.ok !== true) throw new Error('ok != true');
    return body;
  };

  checks.push({ name: `API ${base}/api/health`, run: async () => { await jsonOk('/api/health', true); return 'ok'; } });
  checks.push({ name: `API ${base}/api/health/ready (base de données)`, run: async () => { await jsonOk('/api/health/ready', true); return 'ok'; } });
  checks.push({
    name: `API ${base}/api/version`,
    run: async () => {
      const body = await jsonOk('/api/version', false);
      if (!sameCommit(commit, body.commit)) throw new Error(`commit en ligne ${String(body.commit).slice(0, 7)} ≠ attendu ${commit.slice(0, 7)}`);
      return `${body.name || '?'} ${body.version || '?'}${body.commit ? ` (${String(body.commit).slice(0, 7)})` : ''}`;
    },
  });

  for (const f of fronts.filter(Boolean)) {
    const root = trimSlash(f);
    checks.push({
      name: `Front ${root}/`,
      run: async () => {
        const { status } = await get(`${root}/`);
        if (status !== 200) throw new Error(`HTTP ${status}`);
        return 'ok';
      },
    });
    checks.push({
      name: `Front ${root}/version.json`,
      run: async () => {
        const { status, text } = await get(`${root}/version.json`);
        if (status !== 200) throw new Error(`HTTP ${status}`);
        let body;
        try { body = JSON.parse(text); } catch { throw new Error('version.json invalide'); }
        if (!sameCommit(commit, body && body.commit)) throw new Error(`commit en ligne ${String(body.commit).slice(0, 7)} ≠ attendu ${commit.slice(0, 7)}`);
        return 'ok';
      },
    });
  }
  return checks;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const checks = buildChecks(args);
  let failed = 0;

  for (const check of checks) {
    let lastError = '';
    let done = false;
    for (let attempt = 1; attempt <= args.retries && !done; attempt++) {
      try {
        const info = await check.run();
        console.log(`✓ ${check.name} — ${info}${attempt > 1 ? ` (essai ${attempt})` : ''}`);
        done = true;
      } catch (err) {
        lastError = err && err.message ? err.message : String(err);
        if (attempt < args.retries) await sleep(args.delay * 1000);
      }
    }
    if (!done) {
      failed++;
      console.error(`✗ ${check.name} — ${lastError} (après ${args.retries} essai(s))`);
    }
  }

  if (failed) {
    console.error(`\n${failed} contrôle(s) en échec.`);
    process.exit(1);
  }
  console.log('\nSmoke test réussi.');
}

if (require.main === module) {
  main().catch((err) => { console.error(err); process.exit(1); });
}

module.exports = { parseArgs, sameCommit, buildChecks };
