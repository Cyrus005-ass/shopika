/**
 * build-update-kit.cjs — génère dist/sw.js et dist/version.json après le build.
 * Utilisé par les apps statiques (web, merchant, admin) pour la mise à jour sans interruption.
 */
'use strict';

const fs = require('fs');
const path = require('path');

function buildUpdateKit({ root, prefix, spa = false, releaseFile, pkgFile }) {
  const version = (pkgFile && fs.existsSync(pkgFile))
    ? JSON.parse(fs.readFileSync(pkgFile, 'utf8')).version || '1.0.0'
    : '1.0.0';

  const release = {};
  if (releaseFile && fs.existsSync(releaseFile)) {
    try {
      Object.assign(release, JSON.parse(fs.readFileSync(releaseFile, 'utf8')));
    } catch {}
  }

  const swPath = path.join(root, 'sw.js');
  const versionPath = path.join(root, 'version.json');

  const swContent = `// Service Worker généré par build-update-kit (${prefix})\nconst CACHE_NAME = '${prefix}-v${version}';\nself.addEventListener('install', (e) => { e.waitUntil(caches.open(CACHE_NAME)); });\n`;

  fs.writeFileSync(swPath, swContent);
  fs.writeFileSync(versionPath, JSON.stringify({ version, prefix, ...release, builtAt: new Date().toISOString() }, null, 2));

  console.log(`[build-update-kit] sw.js et version.json générés (${prefix} v${version})`);
}

module.exports = { buildUpdateKit };
