// Disco: guarda só as cópias mais novas do banco.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'crm-disco-'));
const { podarBackups, tamanho } = await import('../server/disco.js');

test('podarBackups deixa só as 3 cópias mais novas', () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'emp-'));
  fs.mkdirSync(path.join(d, 'backups'));
  for (const dia of ['01', '02', '03', '04', '05']) fs.writeFileSync(path.join(d, 'backups', `crm-2026-12-${dia}.db`), 'x'.repeat(10));
  assert.equal(podarBackups(d, 3), 2);
  assert.deepEqual(fs.readdirSync(path.join(d, 'backups')).sort(), ['crm-2026-12-03.db', 'crm-2026-12-04.db', 'crm-2026-12-05.db']);
  assert.equal(tamanho(d), 30);
  assert.equal(podarBackups(path.join(d, 'nada')), 0);
});
