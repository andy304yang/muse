import { spawn, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, unlinkSync, writeFileSync, chmodSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveIdentity } from './mac-signing.mjs';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const desktop = path.join(repo, 'contop-desktop');
const native = path.join(desktop, 'src-tauri');
const target = path.join(native, 'target');
const bundle = path.join(target, 'debug', 'jerry助手 开发版.app');
const dataDir = process.env.CONTOP_DATA_DIR;
const config = JSON.parse(readFileSync(path.join(native, 'tauri.conf.dev.json'), 'utf8'));
const env = { ...process.env, CARGO_TARGET_DIR: target, TAURI_CONFIG: JSON.stringify(config) };
let vite;
let opened;
let activeCommand;
let sessionFile;
let closing = false;

function run(command, args, cwd = native) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd, env, stdio: 'inherit' });
    activeCommand = child;
    child.once('error', reject);
    child.once('exit', (code, signal) => {
      if (activeCommand === child) activeCommand = undefined;
      code === 0 ? resolve() : reject(new Error(`${command} failed (${signal || code})`));
    });
  });
}

async function shutdown() {
  if (closing) return;
  closing = true;
  // The debug shell watches this session file and exits through Tauri's normal
  // cleanup path, so its Python reload supervisor and children are not orphaned.
  if (sessionFile && existsSync(sessionFile)) unlinkSync(sessionFile);
  if (activeCommand) activeCommand.kill('SIGTERM');
  if (opened && opened.exitCode === null) {
    await Promise.race([
      new Promise(resolve => opened.once('exit', resolve)),
      new Promise(resolve => setTimeout(resolve, 8000)),
    ]);
  }
  if (vite?.pid) {
    try { process.kill(-vite.pid, 'SIGTERM'); } catch (error) { if (error.code !== 'ESRCH') console.error(error.message); }
  }
  // Only the LaunchServices waiter belongs to this launcher; never kill other apps.
  if (opened && opened.exitCode === null) opened.kill('SIGTERM');
}

for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, async () => {
  await shutdown();
  process.exit(0);
});

async function main() {
  if (process.platform !== 'darwin') throw new Error('This launcher requires macOS.');
  const identity = resolveIdentity(dataDir);
  console.log(`Development identity: ${identity.name}`);
  console.log('Checking incremental native build (frontend changes do not rebuild it)…');
  await run('cargo', ['build', '--locked', '--bin', 'contop-desktop']);

  const executable = path.join(target, 'debug', 'contop-desktop');
  const plist = path.join(repo, 'scripts', 'macos-dev-Info.plist');
  const icon = path.join(native, 'icons', 'icon.icns');
  const digest = createHash('sha256').update(identity.sha1);
  for (const file of [executable, plist, icon]) digest.update(readFileSync(file));
  const hash = digest.digest('hex');
  const stamp = path.join(target, 'debug', '.jerry-dev-signature');
  let reusable = existsSync(stamp) && readFileSync(stamp, 'utf8') === hash && existsSync(bundle);
  if (reusable) {
    try { execFileSync('/usr/bin/codesign', ['--verify', '--strict', bundle], { stdio: 'pipe' }); }
    catch { reusable = false; }
  }
  if (!reusable) {
    mkdirSync(path.join(bundle, 'Contents', 'MacOS'), { recursive: true });
    mkdirSync(path.join(bundle, 'Contents', 'Resources'), { recursive: true });
    copyFileSync(executable, path.join(bundle, 'Contents', 'MacOS', 'contop-desktop'));
    chmodSync(path.join(bundle, 'Contents', 'MacOS', 'contop-desktop'), 0o700);
    copyFileSync(plist, path.join(bundle, 'Contents', 'Info.plist'));
    copyFileSync(icon, path.join(bundle, 'Contents', 'Resources', 'icon.icns'));
    copyFileSync(path.join(repo, 'LICENSE'), path.join(bundle, 'Contents', 'Resources', 'LICENSE'));
    await run('/usr/bin/codesign', ['--force', '--sign', identity.sha1, '--timestamp=none', bundle]);
    await run('/usr/bin/codesign', ['--verify', '--strict', '--verbose=2', bundle]);
    writeFileSync(stamp, hash);
    console.log('Signed development shell prepared. No frontend bundle/installer/DMG was built.');
  } else console.log('Reusing unchanged signed development shell.');

  if (process.argv.includes('--prepare-only')) {
    console.log('Signed jerry助手 development app prepared without starting services.');
    return;
  }

  vite = spawn(process.execPath, [path.join(desktop, 'node_modules', 'vite', 'bin', 'vite.js'), '--host', '127.0.0.1'], {
    cwd: desktop, env, stdio: 'inherit', detached: true,
  });
  let viteError;
  vite.on('error', error => { viteError = error; });
  let ready = false;
  for (let attempt = 0; attempt < 100; attempt++) {
    if (viteError || vite.exitCode !== null) throw viteError || new Error('Vite exited before startup.');
    try {
      const response = await fetch('http://127.0.0.1:1420/@vite/client', { signal: AbortSignal.timeout(500) });
      if (response.ok) { ready = true; break; }
    } catch { /* bounded startup wait */ }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  if (!ready) throw new Error('Vite did not start within 10 seconds.');
  const sessionDir = mkdtempSync(path.join(target, 'debug', '.jerry-dev-session-'));
  sessionFile = path.join(sessionDir, 'active');
  writeFileSync(sessionFile, String(process.pid), { mode: 0o600 });
  const launchEnv = {
    CONTOP_DATA_DIR: dataDir,
    CONTOP_PORT: env.CONTOP_PORT,
    CONTOP_HOST: env.CONTOP_HOST,
    CONTOP_SKIP_BOOTSTRAP: env.CONTOP_SKIP_BOOTSTRAP,
    UV_PROJECT_ENVIRONMENT: env.UV_PROJECT_ENVIRONMENT,
    JERRY_DEV_RELOAD: '1',
    JERRY_DEV_SESSION_FILE: sessionFile,
    JERRY_DEV_LAUNCHER_PID: String(process.pid),
    OTEL_SDK_DISABLED: 'true',
    // A new GUI launch must not inherit stale relay configuration from another app.
    CONTOP_RELAY_CONFIG: env.CONTOP_RELAY_CONFIG || '',
  };
  // Do not override relay TURN configuration with [] on every GUI launch.
  if (!launchEnv.CONTOP_RELAY_CONFIG) launchEnv.CONTOP_ICE_SERVERS = '[]';
  const args = ['-n', '-W'];
  for (const [key, value] of Object.entries(launchEnv)) args.push('--env', `${key}=${value}`);
  args.push(bundle);
  opened = spawn('/usr/bin/open', args, { env, stdio: 'inherit' });
  console.log('jerry助手 开发版: frontend hot reload + Python automatic restart. Server starts automatically.');
  console.log('Python changes interrupt active Agent tasks. After Rust changes, quit and rerun this command.');
  console.log('Quit the app or press Ctrl+C to stop this development session.');
  await Promise.race([
    new Promise((resolve, reject) => { opened.once('error', reject); opened.once('exit', code => code === 0 ? resolve() : reject(new Error(`LaunchServices exited: ${code}`))); }),
    new Promise((_, reject) => { vite.once('error', reject); vite.once('exit', () => { if (!closing) reject(new Error('Vite stopped unexpectedly.')); }); }),
  ]);
}

try { await main(); }
catch (error) { console.error(error.message); process.exitCode = 1; }
finally { await shutdown(); }
