import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { audioParaIphone } from '../server/opus-ptt.js';

// Conta os pacotes de áudio e o "código" do TOC de cada um (0 = 1 quadro; 3 = vários quadros).
function codigos(buf) {
  const pk = []; let i = 0, cur = [];
  while (i < buf.length) {
    assert.equal(buf.toString('latin1', i, i + 4), 'OggS');
    const n = buf[i + 26]; let p = i + 27 + n;
    for (let s = 0; s < n; s++) { const l = buf[i + 27 + s]; cur.push(buf.subarray(p, p + l)); p += l; if (l < 255) { pk.push(Buffer.concat(cur)); cur = []; } }
    i = p;
  }
  return pk.slice(2).map((p) => p[0] & 3);
}

test('áudio de voz: junta 3 quadros por pacote (como o WhatsApp grava) para o iPhone baixar', () => {
  const orig = fs.readFileSync(new URL('../public/audios/duvidas.ogg', import.meta.url));
  assert.ok(codigos(orig).every((c) => c === 0));
  const novo = audioParaIphone(orig);
  const c = codigos(novo);
  assert.ok(c.every((x) => x === 3), 'todos os pacotes em código 3');
  assert.ok(c.length * 3 >= codigos(orig).length && c.length * 3 - codigos(orig).length < 3);
  assert.equal(audioParaIphone(novo), novo, 'já agrupado: não mexe');
  const lixo = Buffer.from('não é ogg');
  assert.equal(audioParaIphone(lixo), lixo, 'arquivo estranho: devolve o original');
});
