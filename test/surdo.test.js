// Número "surdo": depois de uma queda, o WhatsApp reconecta o CRM mas não manda mais mensagem nenhuma (11/12/2026).
// Número movimentado + queda + 45 min de dia sem receber nada = login estragado: apaga, QR novo e aviso.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { Client, LocalAuth, setBaileys } from '../server/baileys.js';

const socks = [];
setBaileys({
  DisconnectReason: { loggedOut: 401, badSession: 500, restartRequired: 515 },
  fetchLatestBaileysVersion: async () => ({ version: [2, 3000, 1] }),
  useMultiFileAuthState: async () => ({ state: {}, saveCreds: () => {} }),
  makeWASocket: (cfg) => { const s = { cfg, ev: new EventEmitter(), user: { id: '556799746861:1@s.whatsapp.net' }, end() { s.ended = true; } }; socks.push(s); return s; },
});
const MIN = 60e3;
const T = Date.parse('2026-12-11T15:00:00Z'); // 12h em Brasília (de dia)
const NOITE = Date.parse('2026-12-11T04:00:00Z'); // 1h da manhã

test('número movimentado que fica surdo depois de uma queda pede QR novo; o do Paraguai (quieto) não', async () => {
  const dataPath = fs.mkdtempSync(path.join(os.tmpdir(), 'surdo-'));
  const c = new Client({ authStrategy: new LocalAuth({ clientId: 'canal1', dataPath }) });
  const disc = [];
  c.on('disconnected', (r) => disc.push(r));
  await c.initialize();
  const ign = socks.at(-1).cfg.shouldIgnoreJid;
  assert.ok(ign('120363@newsletter'), 'canais ignorados');
  assert.ok(!ign('status@broadcast'), 'status não: o WhatsApp para de entregar até o status ser confirmado');
  assert.ok(!ign('556799746861@s.whatsapp.net') && !ign('2634756244@lid') && !ign('1203@g.us'), 'conversas normais não');
  socks.at(-1).ev.emit('connection.update', { connection: 'open' });

  // Movimentado: 10 mensagens na hora antes da queda.
  c.heard = Array.from({ length: 10 }, (_, i) => T - 60 * MIN + i * 5 * MIN);
  c.noteDrop(500, T);
  assert.equal(c.checkDeaf(T + 30 * MIN), false, '30 min ainda é cedo');
  assert.equal(c.checkDeaf(NOITE + 50 * MIN), false, 'de madrugada não mexe');
  assert.equal(c.checkDeaf(T + 50 * MIN), true, '50 min de dia sem nada: surdo');
  assert.deepEqual(disc, ['LOGOUT']);
  assert.ok(!fs.existsSync(c.auth.dir), 'login apagado para o QR novo');
  await new Promise((r) => setTimeout(r, 1100));
  assert.ok(socks.at(-2).ended, 'socket surdo foi fechado');

  // Chegou mensagem depois da queda: está ouvindo, não mexe.
  c.heard = Array.from({ length: 10 }, (_, i) => T - 60 * MIN + i * 5 * MIN);
  c.noteDrop(500, T);
  c.heard.push(T + 5 * MIN);
  assert.equal(c.checkDeaf(T + 60 * MIN), false);

  // Número quieto (Paraguai): queda + silêncio é normal, não pede QR.
  c.heard = [T - 300 * MIN];
  c.noteDrop(500, T);
  assert.equal(c.checkDeaf(T + 120 * MIN), false);

  // Reinício normal depois do QR (515) não conta como queda.
  c.heard = Array.from({ length: 10 }, (_, i) => T - 60 * MIN + i * 5 * MIN);
  c.noteDrop(515, T);
  assert.equal(c.checkDeaf(T + 60 * MIN), false);
  await c.destroy();
});
