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

test('arquivo repetido não é gravado duas vezes', async () => {
  const db = await import('../server/db.js');
  const { saveFile } = await import('../server/meta.js');
  db.inAccount(1, () => {
    const a = saveFile(Buffer.from('video-demo'), 'demo.mp4', 'video/mp4');
    const b = saveFile(Buffer.from('video-demo'), 'outro.mp4', 'video/mp4');
    const c = saveFile(Buffer.from('outro-video'), 'demo.mp4', 'video/mp4');
    const p = (id) => db.one('select path from files where id = ?', id).path;
    assert.notEqual(a, b);
    assert.equal(p(a), p(b));
    assert.notEqual(p(a), p(c));
    assert.equal(fs.readdirSync(db.uploadDir()).length, 2);
  });
});
