'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const { execFileSync } = require('node:child_process');

const DESKTOP_DIR = path.resolve(__dirname, '..');
const ROOT_DIR = path.resolve(DESKTOP_DIR, '..');
const DIST_DIR = path.join(ROOT_DIR, 'dist');
const PROTECTED_DIR = path.join(DESKTOP_DIR, 'protected');
const BUNDLE_KEY_FILE = path.join(DESKTOP_DIR, 'core', 'bundleKey.cjs');

const { ensureKeyPair, signBundleBuffer } = require(path.join(
  ROOT_DIR,
  'tools',
  'license-keygen',
  'keygen-core.cjs'
));

const BUNDLE_MAGIC = Buffer.from('NZMB01', 'ascii');
const SKIP_FILES = new Set(['wrangler.json', '.assetsignore', 'sw.js', 'registerSW.js']);

const MIME_MAP = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.txt': 'text/plain; charset=utf-8',
};

function getMime(rel) {
  return MIME_MAP[path.extname(rel).toLowerCase()] || 'application/octet-stream';
}

function collectFiles(baseDir, relPrefix = '', out = {}) {
  const entries = fs.readdirSync(baseDir, { withFileTypes: true });
  for (const ent of entries) {
    const abs = path.join(baseDir, ent.name);
    const rel = relPrefix ? `${relPrefix}/${ent.name}` : ent.name;
    if (ent.isDirectory()) {
      collectFiles(abs, rel, out);
    } else if (ent.isFile()) {
      if (SKIP_FILES.has(rel) || rel.startsWith('workbox-')) continue;
      const buf = fs.readFileSync(abs);
      out[rel] = {
        b64: buf.toString('base64'),
        ct: getMime(rel),
      };
    }
  }
  return out;
}

function writeFreshBundleKeyModule() {
  const realKey = crypto.randomBytes(32);
  const maskA = crypto.randomBytes(32);
  const maskB = Buffer.alloc(32);
  for (let i = 0; i < 32; i += 1) {
    maskB[i] = (realKey[i] ^ maskA[i]) & 0xff;
  }
  const toArr = (buf) => `[${Array.from(buf).map((b) => `0x${b.toString(16).padStart(2, '0')}`).join(', ')}]`;
  const src =
    `'use strict';\n` +
    `const MASK_A = ${toArr(maskA)};\n` +
    `const MASK_B = ${toArr(maskB)};\n` +
    `function getBundleAesKey() {\n` +
    `  const out = Buffer.alloc(32);\n` +
    `  for (let i = 0; i < 32; i += 1) out[i] = (MASK_A[i] ^ MASK_B[i]) & 0xff;\n` +
    `  return out;\n` +
    `}\n` +
    `module.exports = { getBundleAesKey };\n`;
  fs.writeFileSync(BUNDLE_KEY_FILE, src, 'utf8');
  return realKey;
}

function encryptAndSignDist(aesKey) {
  if (!fs.existsSync(path.join(DIST_DIR, 'index.html'))) {
    throw new Error('Missing root dist/index.html — run `npm run build` first!');
  }
  const files = collectFiles(DIST_DIR);
  const fileCount = Object.keys(files).length;
  const rawJson = Buffer.from(JSON.stringify({ v: 1, files }), 'utf8');
  const compressed = zlib.brotliCompressSync(rawJson, {
    params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 6 },
  });
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', aesKey, iv);
  const encrypted = Buffer.concat([cipher.update(compressed), cipher.final()]);
  const tag = cipher.getAuthTag();
  const bundleBuf = Buffer.concat([BUNDLE_MAGIC, iv, tag, encrypted]);
  const sigText = signBundleBuffer(bundleBuf);

  fs.writeFileSync(path.join(PROTECTED_DIR, 'offline-bundle.nzm'), bundleBuf);
  fs.writeFileSync(path.join(PROTECTED_DIR, 'offline-bundle.sig'), sigText, 'utf8');
  console.log(
    `[protect] Encrypted & Ed25519-signed ${fileCount} offline web files -> offline-bundle.nzm (${(
      bundleBuf.length / 1024
    ).toFixed(1)} KiB)`
  );
}

function bundleAndObfuscate(entryFile, outFile, obfuscateHard) {
  const esbuild = require(path.join(ROOT_DIR, 'node_modules', 'esbuild'));
  const JavaScriptObfuscator = require(path.join(
    DESKTOP_DIR,
    'node_modules',
    'javascript-obfuscator'
  ));

  const built = esbuild.buildSync({
    entryPoints: [entryFile],
    bundle: true,
    platform: 'node',
    target: 'node20',
    format: 'cjs',
    external: ['electron'],
    minify: true,
    write: false,
  });
  const bundledCode = built.outputFiles[0].text;

  const obfuscated = JavaScriptObfuscator.obfuscate(bundledCode, {
    compact: true,
    controlFlowFlattening: obfuscateHard,
    controlFlowFlatteningThreshold: obfuscateHard ? 0.35 : 0,
    deadCodeInjection: false,
    identifierNamesGenerator: 'hexadecimal',
    renameGlobals: false,
    selfDefending: false,
    splitStrings: true,
    splitStringsChunkLength: 12,
    stringArray: true,
    stringArrayCallsTransform: true,
    stringArrayEncoding: ['rc4'],
    stringArrayIndexShift: true,
    stringArrayRotate: true,
    stringArrayShuffle: true,
    stringArrayThreshold: 0.85,
    target: 'node',
    unicodeEscapeSequence: false,
  });

  fs.writeFileSync(outFile, obfuscated.getObfuscatedCode(), 'utf8');
  console.log(
    `[protect] Bundled & obfuscated ${path.basename(entryFile)} -> ${path.relative(
      DESKTOP_DIR,
      outFile
    )} (${(fs.statSync(outFile).size / 1024).toFixed(1)} KiB)`
  );
}

function copyStaticAssets() {
  for (const html of ['launcher.html', 'offline.html']) {
    fs.copyFileSync(path.join(DESKTOP_DIR, html), path.join(PROTECTED_DIR, html));
  }
  const assetsOut = path.join(PROTECTED_DIR, 'assets');
  fs.mkdirSync(assetsOut, { recursive: true });
  for (const icon of ['icon.ico', 'icon.png']) {
    const src = path.join(DESKTOP_DIR, 'assets', icon);
    if (fs.existsSync(src)) {
      fs.copyFileSync(src, path.join(assetsOut, icon));
    }
  }
}

function main() {
  ensureKeyPair();

  if (fs.existsSync(PROTECTED_DIR)) {
    fs.rmSync(PROTECTED_DIR, { recursive: true, force: true });
  }
  fs.mkdirSync(PROTECTED_DIR, { recursive: true });

  // Build fresh web app dist/ unless skipped via flag
  if (!process.argv.includes('--skip-web-build')) {
    console.log('[protect] Building latest web app dist/...');
    const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';
    execFileSync(npmCmd, ['run', 'build'], {
      cwd: ROOT_DIR,
      stdio: 'inherit',
      shell: process.platform === 'win32',
    });
  }

  const origBundleKeySrc = fs.existsSync(BUNDLE_KEY_FILE)
    ? fs.readFileSync(BUNDLE_KEY_FILE, 'utf8')
    : null;
  try {
    const aesKey = writeFreshBundleKeyModule();
    encryptAndSignDist(aesKey);
    bundleAndObfuscate(
      path.join(DESKTOP_DIR, 'main.cjs'),
      path.join(PROTECTED_DIR, 'main.cjs'),
      true
    );
    bundleAndObfuscate(
      path.join(DESKTOP_DIR, 'preload.cjs'),
      path.join(PROTECTED_DIR, 'preload.cjs'),
      false
    );
    copyStaticAssets();
  } finally {
    // Restore placeholder bundleKey.cjs so per-build random AES keys never stay in working tree or git
    if (origBundleKeySrc !== null) {
      fs.writeFileSync(BUNDLE_KEY_FILE, origBundleKeySrc, 'utf8');
    }
  }

  console.log('[protect] All protected desktop assets ready for ASAR + Electron Fuses packaging.');
}

main();
