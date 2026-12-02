#!/usr/bin/env node
/**
 * Garde-fou « mise à jour sans interruption ».
 *
 * La base est migrée AVANT le nouveau code (voir .github/workflows/ci-cd.yml, job migrate-production) :
 * pendant quelques minutes, l'ANCIENNE version du code tourne sur la NOUVELLE base. Une migration
 * ne doit donc jamais casser l'ancien code. Ce script refuse, dans les nouvelles migrations :
 *
 *   1. DROP TABLE
 *   2. DROP COLUMN (y compris « ALTER TABLE t DROP "colonne" »)
 *   3. RENAME d'une table ou d'une colonne
 *   4. ADD COLUMN ... NOT NULL sans valeur par défaut
 *
 * Seules les migrations dont le dossier est >= 20261121000000 sont contrôlées : les plus anciennes
 * sont déjà en production. Changer le point de départ : CHECK_MIGRATIONS_FROM=<horodatage>.
 *
 * Exception volontaire (à justifier en revue) : ajouter dans le fichier migration.sql la ligne
 *   -- check-migrations: allow <raison>
 *
 * Usage : node scripts/check-migrations.js [--all]
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const MIGRATIONS_DIR = path.resolve(__dirname, '..', 'prisma', 'migrations');
const DEFAULT_FROM = '20261121000000';
const ALLOW_MARKER = /--\s*check-migrations:\s*allow/i;

/** Retire les commentaires SQL (-- ... et /* ... *\/) en respectant les chaînes entre quotes. */
function stripComments(sql) {
  let out = '';
  let i = 0;
  let quote = null;
  while (i < sql.length) {
    const c = sql[i];
    const n = sql[i + 1];
    if (quote) {
      out += c;
      if (c === quote) quote = null;
      i++;
    } else if (c === "'" || c === '"') {
      quote = c;
      out += c;
      i++;
    } else if (c === '-' && n === '-') {
      while (i < sql.length && sql[i] !== '\n') i++;
    } else if (c === '/' && n === '*') {
      i += 2;
      while (i < sql.length && !(sql[i] === '*' && sql[i + 1] === '/')) i++;
      i += 2;
      out += ' ';
    } else {
      out += c;
      i++;
    }
  }
  return out;
}

/** Découpe sur `sep` en ignorant ce qui est entre quotes ou parenthèses. */
function splitTopLevel(text, sep) {
  const parts = [];
  let cur = '';
  let depth = 0;
  let quote = null;
  for (const c of text) {
    if (quote) {
      cur += c;
      if (c === quote) quote = null;
      continue;
    }
    if (c === "'" || c === '"') {
      quote = c;
      cur += c;
    } else if (c === '(') {
      depth++;
      cur += c;
    } else if (c === ')') {
      depth--;
      cur += c;
    } else if (c === sep && depth === 0) {
      parts.push(cur);
      cur = '';
    } else {
      cur += c;
    }
  }
  if (cur.trim()) parts.push(cur);
  return parts.map((p) => p.trim()).filter(Boolean);
}

const IDENT = '(?:"[^"]*"|\\w+)';
const ALTER_TABLE = new RegExp(`^ALTER\\s+TABLE\\s+(?:IF\\s+EXISTS\\s+)?(?:ONLY\\s+)?${IDENT}(?:\\s*\\.\\s*${IDENT})?\\s+([\\s\\S]+)$`, 'i');
const NOT_A_COLUMN = /^ADD\s+(?:CONSTRAINT|PRIMARY|FOREIGN|UNIQUE|CHECK|EXCLUDE)\b/i;

/** Renvoie la liste des problèmes d'un script SQL : [{ rule, statement }]. */
function analyzeSql(rawSql) {
  const problems = [];
  const statements = splitTopLevel(stripComments(rawSql), ';');

  for (const stmt of statements) {
    const flat = stmt.replace(/\s+/g, ' ').trim();

    if (/^DROP\s+TABLE\b/i.test(flat)) {
      problems.push({ rule: 'DROP TABLE interdit', statement: flat });
      continue;
    }

    const m = ALTER_TABLE.exec(flat);
    if (!m) continue;

    for (const clause of splitTopLevel(m[1], ',')) {
      const c = clause.replace(/\s+/g, ' ').trim();

      // 2. suppression de colonne : « DROP COLUMN x » ou « DROP x » (mais pas DROP CONSTRAINT)
      if (/^DROP\s+COLUMN\b/i.test(c) || /^DROP\s+(?!CONSTRAINT\b)\S/i.test(c)) {
        problems.push({ rule: 'DROP COLUMN interdit', statement: flat });
      }

      // 3. renommage de table ou de colonne (renommer une contrainte est sans danger)
      if (/^RENAME\b/i.test(c) && !/^RENAME\s+CONSTRAINT\b/i.test(c)) {
        problems.push({ rule: 'RENAME de table ou de colonne interdit', statement: flat });
      }

      // 4. nouvelle colonne obligatoire sans valeur par défaut
      if (/^ADD\b/i.test(c) && (/^ADD\s+COLUMN\b/i.test(c) || !NOT_A_COLUMN.test(c))) {
        const hasDefault = /\bDEFAULT\b/i.test(c) || /\bGENERATED\b/i.test(c) || /\b(?:SMALL|BIG)?SERIAL\b/i.test(c);
        if (/\bNOT\s+NULL\b/i.test(c) && !hasDefault) {
          problems.push({ rule: 'ADD COLUMN ... NOT NULL sans DEFAULT interdit', statement: flat });
        }
      }
    }
  }
  return problems;
}

function listMigrations(from) {
  if (!fs.existsSync(MIGRATIONS_DIR)) {
    throw new Error(`Dossier de migrations introuvable : ${MIGRATIONS_DIR}`);
  }
  return fs
    .readdirSync(MIGRATIONS_DIR, { withFileTypes: true })
    .filter((d) => d.isDirectory() && /^\d{14}_/.test(d.name) && d.name >= from)
    .map((d) => d.name)
    .sort();
}

function main() {
  const from = process.argv.includes('--all') ? '0' : process.env.CHECK_MIGRATIONS_FROM || DEFAULT_FROM;
  let names;
  try {
    names = listMigrations(from);
  } catch (err) {
    console.error(`✗ ${err.message}`);
    process.exit(1);
  }

  let failures = 0;
  for (const name of names) {
    const file = path.join(MIGRATIONS_DIR, name, 'migration.sql');
    if (!fs.existsSync(file)) {
      console.error(`✗ ${name} : migration.sql absent`);
      failures++;
      continue;
    }
    const sql = fs.readFileSync(file, 'utf8');
    if (ALLOW_MARKER.test(sql)) {
      console.log(`! ${name} : exception déclarée (check-migrations: allow), non contrôlée`);
      continue;
    }
    const problems = analyzeSql(sql);
    if (!problems.length) {
      console.log(`✓ ${name}`);
      continue;
    }
    failures += problems.length;
    for (const p of problems) {
      const text = p.statement.length > 140 ? `${p.statement.slice(0, 140)}…` : p.statement;
      console.error(`✗ ${name} : ${p.rule}\n    ${text}`);
    }
  }

  if (failures) {
    console.error(
      `\n${failures} problème(s). L'ancienne version du code tourne sur la nouvelle base pendant un déploiement :\n` +
        'procédez en 2 étapes (ajouter d\'abord, supprimer/renommer dans une migration ultérieure),\n' +
        'ou ajoutez « -- check-migrations: allow <raison> » si c\'est voulu.'
    );
    process.exit(1);
  }
  console.log(`\nMigrations contrôlées : ${names.length}. Aucune incompatibilité.`);
}

if (require.main === module) main();

module.exports = { analyzeSql, stripComments, splitTopLevel };
