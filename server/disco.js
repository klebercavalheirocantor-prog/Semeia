// Disco cheio trava o CRM inteiro (nada grava: mensagem, campanha, login do WhatsApp).
// Este arquivo é importado primeiro no index.js: apaga as cópias diárias antigas do banco antes de abrir qualquer banco.
import fs from 'node:fs';
import path from 'node:path';

export const KEEP_BACKUPS = Number(process.env.BACKUPS_KEEP) || 3;
const root = path.resolve(process.env.DATA_DIR || 'data');

export function podarBackups(dir, keep = KEEP_BACKUPS) {
  const b = path.join(dir, 'backups');
  if (!fs.existsSync(b)) return 0;
  const velhas = fs.readdirSync(b).filter((f) => f.startsWith('crm-')).sort().slice(0, -keep);
  for (const f of velhas) fs.rmSync(path.join(b, f), { force: true });
  return velhas.length;
}

const pastasDasEmpresas = () => {
  const c = path.join(root, 'contas');
  return [root, ...(fs.existsSync(c) ? fs.readdirSync(c).map((d) => path.join(c, d)) : [])];
};

// Tamanho de um arquivo ou pasta, em bytes.
export function tamanho(p) {
  let st;
  try { st = fs.lstatSync(p); } catch { return 0; }
  if (!st.isDirectory()) return st.size;
  return fs.readdirSync(p).reduce((s, f) => s + tamanho(path.join(p, f)), 0);
}

// Espaço livre no disco onde ficam os dados (bytes); null se o sistema não informar.
export function livre(p = root) {
  try { const s = fs.statfsSync(p); return s.bavail * s.bsize; } catch { return null; }
}

try {
  const n = pastasDasEmpresas().reduce((a, d) => a + podarBackups(d), 0);
  if (n) console.log(`disco: ${n} cópias antigas do banco apagadas (ficam as ${KEEP_BACKUPS} mais novas)`);
} catch (e) { console.error('disco: limpar cópias do banco', e.message); }
