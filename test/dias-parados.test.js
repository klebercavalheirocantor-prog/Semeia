// Campanha de WhatsApp não dispara aos domingos nem nos feriados combinados.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'crm-dias-'));
const db = await import('../server/db.js');
const { diaParado } = await import('../server/campaigns.js');

test('domingo e feriados param; segunda volta', () => db.inAccount(1, () => {
  const t = (s) => Date.parse(s); // horário de Brasília (-03:00)
  assert.equal(diaParado(t('2026-12-20T10:00:00-03:00')), true, 'domingo');
  assert.equal(diaParado(t('2026-12-21T10:00:00-03:00')), false, 'segunda');
  assert.equal(diaParado(t('2026-12-24T10:00:00-03:00')), true, 'véspera de Natal');
  assert.equal(diaParado(t('2027-01-01T09:00:00-03:00')), true, 'ano novo');
  assert.equal(diaParado(t('2027-01-02T09:00:00-03:00')), false, 'sábado normal');
}));
