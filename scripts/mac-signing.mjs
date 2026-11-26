import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

// Certificate names/fingerprints are public metadata. Private keys stay in Keychain.
export function parseIdentities(output) {
  return [...new Map(output.split('\n').flatMap(line => {
    const match = line.match(/^\s*\d+\) ([A-Fa-f0-9]{40}) "([^"]+)"\s*$/);
    return match ? [[match[1], { sha1: match[1], name: match[2] }]] : [];
  })).values()];
}

export function chooseIdentity(identities, pinned, requested) {
  const selector = requested || pinned?.sha1;
  if (selector) {
    if (selector === '-') throw new Error('Ad-hoc signing is disabled for jerry助手.');
    const matches = identities.filter(item => item.sha1 === selector || item.name === selector);
    if (matches.length !== 1) throw new Error('Pinned/requested signing certificate is missing, revoked or ambiguous. Set JERRY_SIGNING_IDENTITY explicitly; no automatic identity switch.');
    return matches[0];
  }
  const development = identities.filter(item => item.name.startsWith('Apple Development:'));
  if (development.length !== 1) throw new Error('Need one valid Apple Development identity, or an explicit JERRY_SIGNING_IDENTITY certificate name/fingerprint. No ad-hoc fallback.');
  return development[0];
}

export function resolveIdentity(dataDir) {
  const pinPath = path.join(dataDir, 'development-signing.json');
  const pinned = existsSync(pinPath) ? JSON.parse(readFileSync(pinPath, 'utf8')) : undefined;
  const identities = parseIdentities(execFileSync('/usr/bin/security', ['find-identity', '-v', '-p', 'codesigning'], { encoding: 'utf8' }));
  const identity = chooseIdentity(identities, pinned, process.env.JERRY_SIGNING_IDENTITY);
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  if (!pinned || pinned.sha1 !== identity.sha1) {
    writeFileSync(pinPath, JSON.stringify(identity, null, 2) + '\n', { mode: 0o600 });
  }
  return identity;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    if (!process.env.CONTOP_DATA_DIR || !path.isAbsolute(process.env.CONTOP_DATA_DIR)) throw new Error('CONTOP_DATA_DIR must be absolute.');
    process.stdout.write(resolveIdentity(process.env.CONTOP_DATA_DIR).sha1);
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
