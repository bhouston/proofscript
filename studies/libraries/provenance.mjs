// Compare local declarations and licenses with exact npm tarball members, without installing or running packages.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const integrity = {
  'd3-ease@3.0.1': 'wR/XK3D3XcLIZwpbvQwQ5fK+8Ykds1ip7A2Txe0yxncXSdq1L9skcG7blcedkOX+ZcgxGAmLX1FrRGbADwzi0w==',
  'simple-statistics@7.8.8': 'CUtP0+uZbcbsFpqEyvNDYjJCl+612fNgjT8GaVuvMG7tBuJg8gXGpsP5M7X658zy0IcepWOZ6nPBu1Qb9ezA1w==',
  'lodash-es@4.17.21': 'mKnC+QJ9pWVzv+C4/U3rRsHapFfHvQFoFB92e52xeyGMcX6/OlIl78je1u8vePzYZSkkogMPJ2yjxxsb89cxyw==',
};

const dir = mkdtempSync(join(tmpdir(), 'study-origin-'));
try {
  const archives = new Map();
  for (const [pkg, digest] of Object.entries(integrity)) {
    const tarball = execFileSync('npm', ['pack', '--ignore-scripts', '--silent', pkg], {
      cwd: dir,
      encoding: 'utf8',
    }).trim();
    const bytes = readFileSync(join(dir, tarball));
    assert.equal(createHash('sha512').update(bytes).digest('base64'), digest, pkg);
    const member = (path) => execFileSync('tar', ['-xzOf', tarball, 'package/' + path], { cwd: dir, encoding: 'utf8' });
    assert.equal(readFileSync(new URL('./licenses/' + pkg + '.txt', import.meta.url), 'utf8'), member('LICENSE'));
    archives.set(pkg, member);
  }
  const samples = new URL('./samples/', import.meta.url);
  for (const file of readdirSync(samples)) {
    const source = readFileSync(new URL(file, samples), 'utf8');
    const [, pkg, path] = source.match(/^\/\/ (\S+) \/ (\S+) /);
    const declaration = source.slice(
      source.indexOf('*/\n') >= 0 ? source.indexOf('*/\n') + 3 : source.indexOf('\n') + 1,
    );
    assert.ok(declaration.trim() && archives.get(pkg)(path).includes(declaration), file);
    console.log(file, pkg, path);
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}
