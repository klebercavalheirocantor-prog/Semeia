// Áudio de voz que o iPhone consegue baixar/tocar.
// O WhatsApp do iPhone recusa áudio Opus em que cada pacote tem 1 quadro só ("código 0"), que é o que o navegador e o
// ffmpeg gravam: aparece "não foi possível baixar" (sobretudo em áudios com mais de ~10 s). Os áudios gravados no
// próprio WhatsApp juntam 3 quadros por pacote ("código 3"). Aqui reagrupamos os pacotes do arquivo OGG desse jeito,
// sem recodificar (o som não muda). Se algo no arquivo for diferente do esperado, devolve o original.

const CRC = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let r = i << 24;
  for (let k = 0; k < 8; k++) r = r & 0x80000000 ? (r << 1) ^ 0x04c11db7 : r << 1;
  CRC[i] = r >>> 0;
}
function crc32(buf) {
  let c = 0;
  for (const b of buf) c = ((c << 8) ^ CRC[((c >>> 24) ^ b) & 0xff]) >>> 0;
  return c;
}

// Lê as páginas e os pacotes de um OGG de uma faixa só.
function lerOgg(buf) {
  const pacotes = [];
  let serial = null, i = 0, atual = [], ultimoGranulo = 0n;
  while (i < buf.length) {
    if (buf.toString('latin1', i, i + 4) !== 'OggS') throw new Error('não é OGG');
    const nseg = buf[i + 26];
    serial ??= buf.readUInt32LE(i + 14);
    ultimoGranulo = buf.readBigInt64LE(i + 6);
    let p = i + 27 + nseg;
    for (let s = 0; s < nseg; s++) {
      const len = buf[i + 27 + s];
      atual.push(buf.subarray(p, p + len));
      p += len;
      if (len < 255) { pacotes.push(Buffer.concat(atual)); atual = []; }
    }
    i = p;
  }
  return { serial, pacotes, ultimoGranulo };
}

// Duração de um quadro (em amostras de 48 kHz) pela configuração do TOC.
function amostrasQuadro(config) {
  if (config < 12) return [480, 960, 1920, 2880][config % 4]; // SILK 10/20/40/60 ms
  if (config < 16) return [480, 960][config % 2]; // híbrido 10/20 ms
  return [120, 240, 480, 960][config % 4]; // CELT 2,5/5/10/20 ms
}

function pagina(serial, seq, granulo, flags, pacotes) {
  const segs = [];
  for (const p of pacotes) {
    let n = p.length;
    while (n >= 255) { segs.push(255); n -= 255; }
    segs.push(n);
  }
  const h = Buffer.alloc(27 + segs.length);
  h.write('OggS', 0, 'latin1');
  h[5] = flags;
  h.writeBigInt64LE(BigInt(granulo), 6);
  h.writeUInt32LE(serial, 14);
  h.writeUInt32LE(seq, 18);
  h[26] = segs.length;
  Buffer.from(segs).copy(h, 27);
  const page = Buffer.concat([h, ...pacotes]);
  page.writeUInt32LE(crc32(page), 22);
  return page;
}

// Junta até `por` quadros (máx. 120 ms) num pacote código 3.
function juntar(grupo) {
  const toc = (grupo[0][0] & 0xfc) | 3;
  const quadros = grupo.map((p) => p.subarray(1));
  const vbr = quadros.some((q) => q.length !== quadros[0].length);
  const partes = [Buffer.from([toc, (vbr ? 0x80 : 0) | quadros.length])];
  if (vbr) {
    for (const q of quadros.slice(0, -1)) {
      const n = q.length;
      if (n < 252) partes.push(Buffer.from([n]));
      else { const a = 252 + (n & 3); partes.push(Buffer.from([a, (n - a) >> 2])); }
    }
  }
  return Buffer.concat([...partes, ...quadros]);
}

export function audioParaIphone(buf, por = 3) {
  try {
    const { serial, pacotes, ultimoGranulo } = lerOgg(buf);
    if (pacotes.length < 3 || pacotes[0].toString('latin1', 0, 8) !== 'OpusHead') return buf;
    const [head, tags, ...audio] = pacotes;
    const novos = [];
    let grupo = [];
    const fecha = () => { if (grupo.length) novos.push(grupo.length === 1 ? grupo[0] : juntar(grupo)); grupo = []; };
    for (const p of audio) {
      const simples = p.length > 1 && (p[0] & 3) === 0;
      const mesmo = grupo.length && (grupo[0][0] & 0xfc) === (p[0] & 0xfc);
      if (!simples) { fecha(); novos.push(p); continue; }
      if (!mesmo || grupo.length >= por || (grupo.length + 1) * amostrasQuadro(p[0] >> 3) > 5760) fecha();
      grupo.push(p);
    }
    fecha();
    if (novos.length === audio.length) return buf; // nada para juntar
    // Uma página por pacote de áudio (como o WhatsApp), com o tempo acumulado; a última mantém o corte final original.
    const out = [pagina(serial, 0, 0, 2, [head]), pagina(serial, 1, 0, 0, [tags])];
    let t = 0;
    novos.forEach((p, k) => {
      const config = p[0] >> 3, code = p[0] & 3;
      const n = code === 0 ? 1 : code === 3 ? p[1] & 0x3f : 2;
      t += n * amostrasQuadro(config);
      const ultimo = k === novos.length - 1;
      const g = ultimo && ultimoGranulo > 0n && ultimoGranulo < BigInt(t) ? ultimoGranulo : BigInt(t);
      out.push(pagina(serial, k + 2, g, ultimo ? 4 : 0, [p]));
    });
    return Buffer.concat(out);
  } catch {
    return buf;
  }
}
