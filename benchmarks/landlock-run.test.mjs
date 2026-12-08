import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, symlinkSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

test('isolated process reads its capsule but cannot read a sibling case', () => {
  const temp = mkdtempSync(join(tmpdir(), 'pixelclone-isolation-'));
  try {
    const executable = join(temp, 'landlock-run');
    const source = resolve(import.meta.dirname, 'landlock-run.c');
    const build = spawnSync('cc', ['-O2', '-Wall', '-Wextra', '-o', executable, source], { encoding: 'utf8' });
    assert.equal(build.status, 0, build.stderr);
    const allowed = join(temp, 'allowed');
    const forbidden = join(temp, 'forbidden');
    mkdirSync(allowed);
    mkdirSync(forbidden);
    writeFileSync(join(allowed, 'input.txt'), 'visible');
    writeFileSync(join(forbidden, 'other.txt'), 'hidden');
    symlinkSync(join(forbidden, 'other.txt'), join(allowed, 'linked.txt'));
    const script = `const fs = require('fs');
      if (fs.readFileSync(process.argv[1], 'utf8') !== 'visible') process.exit(3);
      try { fs.readFileSync(process.argv[2]); process.exit(4); }
      catch (error) { if (error.code !== 'EACCES') process.exit(5); }
      try { fs.readFileSync(process.argv[3]); process.exit(6); }
      catch (error) { if (error.code !== 'EACCES') process.exit(7); }
      try { fs.writeFileSync(process.argv[4], 'escaped'); process.exit(8); }
      catch (error) { if (error.code !== 'EACCES') process.exit(9); }
      fs.writeFileSync(process.argv[5], 'output');`;
    const result = spawnSync(executable, [
      '--ro', '/usr', '--ro', '/lib', '--ro', '/lib64', '--ro', '/etc', '--rw', allowed,
      '--', process.execPath, '-e', script,
      join(allowed, 'input.txt'), join(forbidden, 'other.txt'), join(allowed, 'linked.txt'),
      join(forbidden, 'escaped.txt'), join(allowed, 'output.txt')
    ], { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(existsSync(join(forbidden, 'escaped.txt')), false);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});
