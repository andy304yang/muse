import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { parseIdentities, chooseIdentity } from '../../scripts/mac-signing.mjs';

const valid = { sha1: 'A'.repeat(40), name: 'Apple Development: Test Developer (TEAM)' };
const revoked = { sha1: 'B'.repeat(40), name: 'Apple Development: Revoked (OLD)' };
test('certificate parser deduplicates and excludes revoked identities', () => {
  assert.deepEqual(parseIdentities(` 1) ${valid.sha1} "${valid.name}"\n 2) ${valid.sha1} "${valid.name}"\n 3) ${revoked.sha1} "${revoked.name}" (CSSMERR_TP_CERT_REVOKED)`), [valid]);
});
test('first run picks a unique development identity, never an arbitrary distribution identity', () => {
  assert.deepEqual(chooseIdentity([valid]), valid);
  assert.throws(() => chooseIdentity([]), /No ad-hoc fallback/);
  assert.throws(() => chooseIdentity([valid, revoked]), /explicit/);
  assert.throws(() => chooseIdentity([{ ...valid, name: 'Developer ID Application: Company' }]), /explicit/);
});
test('pinned missing identity fails instead of silently switching; explicit override is allowed', () => {
  assert.deepEqual(chooseIdentity([valid], valid), valid);
  assert.throws(() => chooseIdentity([valid], revoked), /no automatic identity switch/);
  assert.throws(() => chooseIdentity([valid], undefined, '-'), /Ad-hoc/);
  assert.deepEqual(chooseIdentity([valid], revoked, valid.name), valid);
});
test('native launcher uses signed debug shell, LaunchServices, Vite, and no frontend build', () => {
  const script = readFileSync(new URL('../../scripts/mac-dev.mjs', import.meta.url), 'utf8');
  assert.match(script, /'cargo', \['build', '--locked', '--bin'/);
  assert.match(script, /'--sign', identity.sha1/);
  assert.match(script, /spawn\('\/usr\/bin\/open'/);
  assert.match(script, /JERRY_DEV_RELOAD: '1'/);
  assert.match(script, /Reusing unchanged signed development shell/);
  assert.doesNotMatch(script, /tauri.*build|npm.*run.*build|--bundles|--sign', '-'/);
});
test('development identity matches Info.plist and remains distinct from release', () => {
  const config = JSON.parse(readFileSync(new URL('../src-tauri/tauri.conf.dev.json', import.meta.url), 'utf8'));
  const base = JSON.parse(readFileSync(new URL('../src-tauri/tauri.conf.json', import.meta.url), 'utf8'));
  const plist = readFileSync(new URL('../../scripts/macos-dev-Info.plist', import.meta.url), 'utf8');
  assert.notEqual(config.identifier, base.identifier);
  assert.ok(plist.includes(`<string>${config.identifier}</string>`));
  assert.notEqual(base.bundle.macOS.signingIdentity, '-');
});

test('network defaults restore Wi-Fi and TURN while explicit local mode stays available', () => {
  const data = mkdtempSync(join(tmpdir(), 'jerry-network-'));
  const helper = fileURLToPath(new URL('../../scripts/mac-network.sh', import.meta.url));
  const configure = mode => execFileSync('bash', ['-c',
    'source "$1"; jerry_configure_network "$2" "$3" || exit $?; printf "%s\\n%s\\n%s" "$CONTOP_HOST" "$CONTOP_RELAY_CONFIG" "${CONTOP_ICE_SERVERS-unset}"',
    'network-test', helper, mode, data], { encoding: 'utf8', env: { ...process.env, CONTOP_ICE_SERVERS: '[]' } });
  try {
    assert.equal(configure('auto'), '127.0.0.1\n\n[]');
    assert.throws(() => configure('remote'), /Private relay configuration is missing/);
    writeFileSync(join(data, 'relay.json'), '{}');
    assert.equal(configure('auto'), `0.0.0.0\n${data}/relay.json\nunset`);
    assert.equal(configure('remote'), configure('auto'));
    assert.equal(configure('relay-only'), `127.0.0.1\n${data}/relay.json\nunset`);
    assert.equal(configure('lan'), '0.0.0.0\n\n[]');
    assert.equal(configure('local'), '127.0.0.1\n\n[]');
  } finally { rmSync(data, { recursive: true, force: true }); }
});
