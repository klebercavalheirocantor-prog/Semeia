// Pergunta com áudio gravado pelo dono: vai como áudio (voz), não como texto.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'crm-flowaudio-'));
const db = await import('../server/db.js');
const { simulate } = await import('../server/flows.js');

test('pergunta com áudio manda o arquivo e espera resposta', () => db.inAccount(1, async () => {
  const graph = { nodes: [{ id: 's', type: 'start', data: {} }, { id: 'a', type: 'question', data: { text: 'Áudio: ficou alguma dúvida?', audio_file_id: 77, timeout_hours: 24 } }],
    edges: [{ from: 's', port: 'next', to: 'a' }] };
  const r = await simulate(graph, null, { type: 'start' });
  const bot = (r.out || r.messages || r).filter?.((m) => m.type === 'bot') || [];
  assert.equal(bot.length, 1);
  assert.equal(bot[0].image, 77);
  assert.equal(bot[0].text, '');
}));
