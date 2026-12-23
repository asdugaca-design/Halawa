'use strict';

const { signLicense, verifyLicenseKey, appendLedgerEntry, ensureKeyPair } = require('./keygen-core.cjs');

ensureKeyPair();

const args = process.argv.slice(2);
function getFlag(name) {
  const idx = args.indexOf(name);
  return idx >= 0 && idx + 1 < args.length ? args[idx + 1] : '';
}

if (args.includes('--help') || args.length === 0) {
  console.log('Usage:');
  console.log('  Generate: node tools/license-keygen/cli.cjs --uid NZM-XXXX-XXXX-XXXX --days 365 [--plan pro] [--org "Name"]');
  console.log('  Verify:   node tools/license-keygen/cli.cjs --verify NZM1-... [--uid NZM-XXXX-XXXX-XXXX]');
  process.exit(0);
}

const verifyKey = getFlag('--verify');
if (verifyKey) {
  const uid = getFlag('--uid') || undefined;
  console.log(JSON.stringify(verifyLicenseKey(verifyKey, uid), null, 2));
  process.exit(0);
}

const uid = getFlag('--uid');
const days = Number(getFlag('--days') || 365);
const plan = getFlag('--plan') || 'pro';
const org = getFlag('--org') || '';

const signed = signLicense({ uid, days, plan, org });
appendLedgerEntry({
  jti: signed.payload.jti,
  uid: signed.payload.uid,
  days: signed.payload.days,
  plan: signed.payload.plan,
  org: signed.payload.org,
  issuedAtIso: signed.issuedAtIso,
  expiresAtIso: signed.expiresAtIso,
  activationKey: signed.activationKey,
});
console.log(JSON.stringify(signed, null, 2));
