// Apagar o histórico de um lead: só o administrador, e só daquele lead.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'crm-hist-'));
const { app } = await import('../server/app.js');
const db = await import('../server/db.js');

let server, base, cookie;
const call = async (method, p, body) => {
  const r = await fetch(base + p, { method, headers: { 'x-crm': '1', ...(cookie ? { cookie } : {}), ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const c = r.headers.get('set-cookie');
  if (c) cookie = c.split(';')[0];
  return { status: r.status, body: await r.json().catch(() => null) };
};
before(async () => {
  await new Promise((r) => { server = app.listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}`;
  assert.equal((await call('POST', '/api/setup', { name: 'Ana', email: 'ana@x.com', password: 'senha-forte-1' })).status, 200);
});
after(() => server.close());

test('apaga o histórico só do lead escolhido', async () => {
  const a = (await call('POST', '/api/leads', { name: 'Piloto AT2 — Fulano', contact: { name: 'Fulano', phone: '67999990001' } })).body.id;
  const b = (await call('POST', '/api/leads', { name: 'Outro', contact: { name: 'Beltrano', phone: '67999990002' } })).body.id;
  await call('PATCH', `/api/leads/${a}`, { name: 'Consultoria — Cliente 01' });
  const count = (id) => db.inAccount(1, () => db.one("select count(*) n from events where entity = 'lead' and entity_id = ?", id).n);
  assert.ok(count(a) > 0);
  const antesB = count(b);
  const r = await call('DELETE', `/api/leads/${a}/history`);
  assert.equal(r.status, 200);
  assert.equal(count(a), 0);
  assert.equal(count(b), antesB);
  const d = (await call('GET', `/api/leads/${a}`)).body;
  assert.equal(d.name, 'Consultoria — Cliente 01');
  assert.doesNotMatch(JSON.stringify(d.feed), /Fulano|Piloto/);
});
