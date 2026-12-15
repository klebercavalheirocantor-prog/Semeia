// Quem responde campanha pelo WhatsApp fica salvo como "Agro N <nome>" (CRM + agenda), igual a quem vem do anúncio.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'crm-camp-agenda-'));
const db = await import('../server/db.js');
const { handleMessage } = await import('../server/inbound.js');
const { createContact } = await import('../server/crm.js');

const msg = (from, id, body = 'quanto custa?') => ({ type: 'message', kind: 'whatsapp', channelExternalId: 'web-1', userId: from, userName: '', direction: 'in', noFlow: true,
  msg: { kind: 'text', body, external_id: id } });

test('respondeu campanha: vira "Agro N <nome>"; nome com prefixo não muda', () => db.inAccount(1, () => {
  db.setSetting('perfil', 'agrovox');
  db.run("insert into channels(kind, name, external_id, config, created_at, brand_id) values('whatsapp', 'web-1', 'web-1', ?, ?, 1)", JSON.stringify({ mode: 'web' }), Date.now());
  const camp = Number(db.run("insert into campaigns(name, channel, status, created_at, updated_at, brand_id) values('Apresentação', 'whatsapp', 'running', ?, ?, 1)", Date.now(), Date.now()).lastInsertRowid);
  const enviar = (nome, fone) => {
    const id = createContact({ name: nome, phones: [fone] });
    db.run("insert into campaign_recipients(campaign_id, contact_id, address, status, sent_at) values(?, ?, ?, 'sent', ?)", camp, id, fone, Date.now() - 60e3);
    return id;
  };
  const joao = enviar('João da Silva', '5566999990001');
  const r = handleMessage(msg('5566999990001', 'x1'));
  assert.deepEqual(r.adParts, { first: 'Agro N', last: 'João da Silva' });
  assert.equal(db.one('select name from contacts where id = ?', joao).name, 'Agro N João da Silva');

  const piloto = enviar('Agro Piloto Maria', '5566999990002');
  const r2 = handleMessage(msg('5566999990002', 'x2'));
  assert.equal(r2.adParts, undefined);
  assert.equal(db.one('select name from contacts where id = ?', piloto).name, 'Agro Piloto Maria');

  const semCampanha = createContact({ name: 'Pedro', phones: ['5566999990003'] });
  assert.equal(handleMessage(msg('5566999990003', 'x3')).adParts, undefined, 'quem não recebeu campanha não muda');
  assert.equal(db.one('select name from contacts where id = ?', semCampanha).name, 'Pedro');
}));
