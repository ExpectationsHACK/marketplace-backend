// A local PostgreSQL run straight from the binaries in the @embedded-postgres
// platform package (initdb, pg_ctl): nothing to install, nothing left behind.
// Used by `npm run db:start` (scripts/db.mjs) and the e2e suite (test/global-setup.ts).
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

async function binaries() {
  const platform = process.platform === 'win32' ? 'windows' : process.platform;
  return import(`@embedded-postgres/${platform}-${process.arch}`);
}

/**
 * Starts a server for `dataDir` on localhost:`port`, creating the cluster (owner `user`,
 * password auth) the first time. Returns false when it was already running.
 */
export async function pgStart({ dataDir, port, user, password }) {
  const { initdb, pg_ctl } = await binaries();
  const dir = resolve(dataDir);
  if (!existsSync(join(dir, 'PG_VERSION'))) {
    const tmp = mkdtempSync(join(tmpdir(), 'pg-'));
    const pwfile = join(tmp, 'pw');
    writeFileSync(pwfile, password);
    try {
      execFileSync(initdb, ['-D', dir, '-U', user, `--pwfile=${pwfile}`, '-A', 'scram-sha-256', '-E', 'UTF8', '--locale=C'], { stdio: 'ignore' });
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  }
  if (isRunning(pg_ctl, dir)) return false;
  execFileSync(pg_ctl, ['start', '-D', dir, '-w', '-t', '60', '-l', join(dir, 'server.log'), '-o', `-p ${port} -c listen_addresses=localhost`], {
    stdio: 'ignore',
  });
  return true;
}

/** A "fast" shutdown: ends sessions, flushes, exits. */
export async function pgStop(dataDir) {
  const { pg_ctl } = await binaries();
  const dir = resolve(dataDir);
  if (isRunning(pg_ctl, dir)) execFileSync(pg_ctl, ['stop', '-D', dir, '-m', 'fast', '-w', '-t', '30'], { stdio: 'ignore' });
}

function isRunning(pg_ctl, dir) {
  try {
    execFileSync(pg_ctl, ['status', '-D', dir], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}
