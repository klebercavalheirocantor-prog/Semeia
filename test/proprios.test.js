// Conversa entre dois números do próprio CRM (ex.: o pessoal mandando algo para o do Paraguai) não vira lead.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'crm-prop-'));
const db = await import('../server/db.js');
const { handleMessage } = await import('../server/inbound.js');

const canal = (ext, me) => Number(db.run("insert into channels(kind, name, external_id, config, created_at, brand_id) values('whatsapp', ?, ?, ?, ?, 1)",
  ext, ext, JSON.stringify({ mode: 'web', me }), Date.now()).lastInsertRowid);
const msg = (ch, from, id) => ({ type: 'message', kind: 'whatsapp', channelExternalId: ch, userId: from, userName: '', direction: 'in', noFlow: true,
  msg: { kind: 'text', body: 'oi', external_id: id } });

test('mensagem do próprio número entra sem lead; cliente continua virando lead', () => db.inAccount(1, () => {
  canal('web-1', '556799746861');
  canal('web-4', '595976786454');
  const own = handleMessage(msg('web-1', '595976786454', 'a1'));
  assert.ok(own.conversationId);
  assert.equal(own.leadId, null);
  assert.equal(handleMessage(msg('web-1', '595976786454', 'a2')).leadId, null, 'segunda mensagem também não cria lead');
  assert.ok(handleMessage(msg('web-1', '5567999990001', 'b1')).leadId, 'cliente de verdade vira lead');
}));
