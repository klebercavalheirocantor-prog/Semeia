// Motor do WhatsApp sem navegador (Baileys, @whiskeysockets/baileys): conversa direto com o WhatsApp como um
// "aparelho conectado". O login fica em arquivos (data/whatsapp-web/baileys-canalN) e volta sozinho ao reiniciar,
// sem pedir QR de novo. É bem mais leve que abrir um Chrome, então cabe mais de um número.
// Este arquivo imita só o pedaço do whatsapp-web.js que o waweb.js usa, para o resto do CRM não mudar.
import fs from 'node:fs';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { audioParaIphone } from './opus-ptt.js';

// Registro do Baileys: só avisos e erros, numa linha curta e no máximo 1 igual por minuto (o padrão despejava centenas por segundo).
// Mensagem de voz sem o desenho da onda: o iPhone mostra "não foi possível baixar". O Baileys só calcula a onda com um pacote extra
// (audio-decode) que não temos; uma onda fixa basta para o WhatsApp tratar como áudio gravado.
const ONDA = Uint8Array.from({ length: 64 }, (_, i) => Math.round(35 + 30 * Math.abs(Math.sin(i / 3)) + 15 * Math.abs(Math.sin(i * 1.7))));

const lastLog = new Map();
function short(args) {
  const parts = [];
  for (const a of args) {
    if (typeof a === 'string') parts.push(a);
    else if (a && typeof a === 'object') {
      const e = a.err || a.error || (a instanceof Error ? a : null);
      if (e?.message) parts.push(e.message);
      if (a.key?.remoteJid) parts.push(String(a.key.remoteJid).replace(/^\d+(?=\d{4}@)/, '…'));
    }
  }
  return parts.join(' | ').slice(0, 300);
}
function say(level, args) {
  const text = short(args);
  if (!text) return;
  const t = Date.now();
  if (t - (lastLog.get(text) || 0) < 60e3) return;
  lastLog.set(text, t);
  if (lastLog.size > 500) lastLog.clear();
  console.warn(`whatsapp (motor) ${level}: ${text}`);
}
const silent = { level: 'warn', child() { return silent; }, trace() {}, debug() {}, info() {},
  warn(...a) { say('aviso', a); }, error(...a) { say('erro', a); }, fatal(...a) { say('erro grave', a); } };

// A biblioteca de criptografia (libsignal) escreve no console a sessão inteira, com chaves, a cada mensagem nova.
// Isso enchia o registro do servidor (limite de 500 linhas/s) e não pode ir para o registro: corta essas linhas.
const SIGNAL_NOISE = /^(Closing session|Closing open session|Removing old closed session|Decrypted message with closed session|Migrating session to|Session already|Opening session)/;
for (const fn of ['log', 'info', 'warn', 'error']) {
  const orig = console[fn].bind(console);
  console[fn] = (...a) => { if (typeof a[0] === 'string' && SIGNAL_NOISE.test(a[0])) return; orig(...a); };
}
const toC = (jid) => String(jid || '').replace(/@s\.whatsapp\.net$/, '@c.us'); // formato que o resto do CRM usa
const toS = (jid) => String(jid || '').replace(/@c\.us$/, '@s.whatsapp.net'); // formato do Baileys
const userOf = (jid) => String(jid || '').split('@')[0].split(':')[0];
const secs = (t) => (t && typeof t === 'object' && typeof t.toNumber === 'function' ? t.toNumber() : Number(t) || Math.floor(Date.now() / 1000));

// Número "surdo" (11/12/2026): depois de uma queda (500 "Stream Errored (ack)", 503...) o WhatsApp às vezes reconecta o
// CRM e não manda mais mensagem nenhuma; o número fica "conectado" horas sem receber. Reconectar com o mesmo login
// não resolve, só QR novo. Regra: número movimentado (5+ mensagens na hora antes da queda) que, de dia (7h–22h de
// Brasília), passa DEAF_MIN minutos depois da queda sem receber nada = login estragado: apaga, QR novo e aviso por e-mail.
// Número quieto (ex.: o do Paraguai) não entra: lá ficar sem mensagem é normal.
const DEAF_MS = Number(process.env.WA_DEAF_MIN || 45) * 60e3;
const hourBR = (t) => Number(new Intl.DateTimeFormat('en-US', { hour: 'numeric', hourCycle: 'h23', timeZone: 'America/Sao_Paulo' }).format(t));

let B = null;
export function setBaileys(fake) { B = fake; } // testes
async function load() {
  if (B) return B;
  const m = await import('@whiskeysockets/baileys');
  const d = m.default && typeof m.default === 'object' ? m.default : {};
  B = { ...d, ...m };
  B.makeWASocket = [m.makeWASocket, d.makeWASocket, d.default, m.default].find((f) => typeof f === 'function');
  return B;
}

// O Baileys regrava o creds.json (o login) a toda hora, apagando e escrevendo de novo. Se o servidor é desligado nesse
// instante (atualização do CRM), o arquivo fica vazio e o WhatsApp pede QR. Por isso guardamos uma cópia boa
// (gravada inteira e só depois trocada) e, ao abrir, voltamos para ela se o creds.json estiver estragado.
const goodCreds = (f) => { try { return !!JSON.parse(fs.readFileSync(f, 'utf8')).me; } catch { return false; } };
export function checkCreds(dir) {
  const file = path.join(dir, 'creds.json'), bak = path.join(dir, 'creds.bak.json');
  if (goodCreds(file)) return 'ok';
  if (goodCreds(bak)) { fs.copyFileSync(bak, file); console.warn(`whatsapp (motor): login estragado em ${dir}, voltei para a cópia`); return 'restaurado da cópia'; }
  return fs.existsSync(file) ? 'estragado' : 'não existia';
}
export function backupCreds(dir) {
  const file = path.join(dir, 'creds.json'), tmp = path.join(dir, 'creds.bak.tmp');
  if (!goodCreds(file)) return; // ainda sem login (esperando QR) ou no meio de gravar: mantém a cópia anterior
  fs.copyFileSync(file, tmp);
  fs.renameSync(tmp, path.join(dir, 'creds.bak.json'));
}

export class LocalAuth {
  constructor({ clientId, dataPath }) { this.dir = path.join(dataPath, `baileys-${clientId}`); }
}

export class MessageMedia {
  constructor(mimetype, data, filename) { Object.assign(this, { mimetype, data, filename }); }
}

// Mensagem do WhatsApp pode vir "embrulhada" (temporária, visualização única, documento com legenda).
function unwrap(m) {
  let x = m || {};
  for (let i = 0; i < 4; i++) {
    const inner = x.ephemeralMessage?.message || x.viewOnceMessage?.message || x.viewOnceMessageV2?.message
      || x.viewOnceMessageV2Extension?.message || x.documentWithCaptionMessage?.message || x.editedMessage?.message;
    if (!inner) break;
    x = inner;
  }
  return x;
}
const TYPES = [['conversation', 'chat'], ['extendedTextMessage', 'chat'], ['imageMessage', 'image'], ['videoMessage', 'video'],
  ['audioMessage', 'audio'], ['documentMessage', 'document'], ['stickerMessage', 'sticker'], ['locationMessage', 'location'],
  ['liveLocationMessage', 'location'], ['buttonsResponseMessage', 'chat'], ['listResponseMessage', 'chat'], ['templateButtonReplyMessage', 'chat'],
  ['contactMessage', 'chat'], ['contactsArrayMessage', 'chat']]; // cartão de contato vira texto com nome e telefone
const cartao = (c) => `📇 Contato: ${c.displayName || ''} ${(c.vcard?.match(/waid=(\d+)/) || c.vcard?.match(/TEL[^:]*:([+\d ()-]+)/) || [])[1] || ''}`.trim();
const MEDIA = { imageMessage: 1, videoMessage: 1, audioMessage: 1, documentMessage: 1, stickerMessage: 1 };

export function describe(wm) {
  const m = unwrap(wm.message);
  const key = (TYPES.find(([k]) => m[k]) || [])[0];
  let type = key ? Object.fromEntries(TYPES)[key] : 'protocol'; // só aviso/reação/criptografia: não é o cliente falando
  if (key === 'audioMessage' && m.audioMessage.ptt) type = 'ptt';
  const body = m.conversation || m.extendedTextMessage?.text || m.imageMessage?.caption || m.videoMessage?.caption
    || m.documentMessage?.caption || m.buttonsResponseMessage?.selectedDisplayText || m.listResponseMessage?.title
    || m.templateButtonReplyMessage?.selectedDisplayText
    || (m.contactMessage && cartao(m.contactMessage)) || (m.contactsArrayMessage?.contacts || []).map(cartao).join('\n') || '';
  const ctx = (key && m[key]?.contextInfo) || {};
  const ad = ctx.externalAdReply; // veio de anúncio "clique para WhatsApp"
  const ctwa = ad ? { sourceId: ad.sourceId || '', sourceUrl: ad.sourceUrl || '', title: ad.title || '', description: ad.body || '' } : null;
  return { m, key, type, body, ctwa, media: key && MEDIA[key] ? m[key] : null };
}

export class Client extends EventEmitter {
  constructor({ authStrategy } = {}) {
    super();
    this.auth = authStrategy;
    this.lids = new Map(); // id interno (xxx@lid) -> telefone (5567...@c.us), quando o WhatsApp informa
    this.closed = false;
    this.retries = 0;
    this.info = null;
    this.recent = new Map(); // id -> mensagem enviada (o WhatsApp pode pedir para reenviar se o celular do cliente não conseguiu abrir)
    this.lastIn = new Map(); // conversa -> última mensagem recebida (para marcar como lida quando o CRM responde)
    this.inKeys = new Map(); // id -> chave da mensagem recebida (para marcar como lida no celular quando lida no CRM)
    this.heard = []; // horas das últimas mensagens recebidas (vigia do número surdo)
    this.dropAt = null; // queda depois da qual ainda não chegou mensagem (número movimentado)
    this.deafTimer = setInterval(() => this.checkDeaf(), 5 * 60e3);
    this.deafTimer.unref?.();
  }

  noteDrop(code, t = Date.now()) {
    if (code === B?.DisconnectReason?.restartRequired || code === 515) return;
    const busy = this.heard.filter((h) => h > t - 60 * 60e3 && h <= t).length >= 5;
    if (busy && !this.dropAt) this.dropAt = t;
  }

  checkDeaf(t = Date.now()) {
    if (this.closed || !this.dropAt) return false;
    if (this.heard.some((h) => h > this.dropAt)) { this.dropAt = null; return false; } // voltou a receber
    const h = hourBR(t);
    if (h < 7 || h >= 22 || t - this.dropAt < DEAF_MS) return false;
    console.log(`whatsapp (motor ${path.basename(this.auth.dir)}): ${Math.round((t - this.dropAt) / 60e3)} min sem receber nada depois da queda: login estragado, pede QR novo`);
    this.dropAt = null;
    const old = this.sock;
    this.sock = null; // a queda do socket velho não pode disparar outra reconexão
    try { old?.end?.(undefined); } catch {}
    try { fs.rmSync(this.auth.dir, { recursive: true, force: true }); } catch {}
    this.login = undefined;
    this.emit('disconnected', 'LOGOUT');
    setTimeout(() => this.connect().catch((e) => this.emit('disconnected', e.message)), 1000).unref?.();
    return true;
  }

  async initialize() { await load(); await this.connect(); }

  async connect() {
    if (this.closed) return;
    fs.mkdirSync(this.auth.dir, { recursive: true });
    this.login ??= checkCreds(this.auth.dir); // só na 1ª vez: como estava o login guardado ao abrir
    const { state, saveCreds: save } = await B.useMultiFileAuthState(this.auth.dir);
    const saveCreds = () => (this.saving = Promise.resolve(this.saving).then(save).then(() => backupCreds(this.auth.dir)).catch(() => {}));
    let version;
    // Busca a versão do WhatsApp na internet; sem resposta em 10 s segue com a da biblioteca (antes podia travar em "conectando").
    try { ({ version } = await Promise.race([B.fetchLatestBaileysVersion(), new Promise((_, no) => setTimeout(no, 10e3).unref?.())])); } catch {}
    const sock = B.makeWASocket({
      auth: state, logger: silent, printQRInTerminal: false, markOnlineOnConnect: false, syncFullHistory: false,
      // Canais (newsletter): o CRM não usa. Status (stories) NÃO podem ser ignorados aqui: o WhatsApp só segue entregando
      // as mensagens depois que o status é confirmado (corrigido na biblioteca 7.0.2; ver Dockerfile).
      shouldIgnoreJid: (jid) => /@newsletter$/.test(String(jid || '')),
      getMessage: async (key) => this.recent.get(key.id),
      ...(B.Browsers?.ubuntu && { browser: B.Browsers.ubuntu('Chrome') }), ...(version && { version }),
    });
    this.sock = sock;
    sock.ev.on('creds.update', saveCreds);
    sock.ev.on('connection.update', (u) => this.onConnection(sock, u));
    sock.ev.on('messages.upsert', (u) => this.onUpsert(sock, u));
    // Ao ler o QR de novo, o WhatsApp manda o histórico recente: o que chegou enquanto o número estava desconectado
    // (últimas 24 h) entra no CRM como se tivesse acabado de chegar. O que já está no CRM é ignorado (mesmo id).
    sock.ev.on('messaging-history.set', ({ messages = [] } = {}) => {
      const ts = (m) => Number(m.messageTimestamp?.low ?? m.messageTimestamp ?? 0);
      const recent = messages.filter((m) => Date.now() / 1000 - ts(m) < 24 * 3600).sort((a, b) => ts(a) - ts(b));
      if (recent.length) this.onUpsert(sock, { messages: recent, type: 'append' });
    });
    sock.ev.on('messages.update', (ups) => {
      const read = new Set();
      for (const x of ups || []) {
        const st = x.update?.status;
        if (st == null || !x.key?.id) continue;
        // Mensagem do cliente marcada como lida (por você no celular): a conversa fica lida no CRM também.
        if (x.key.fromMe === false && st >= 4 && x.key.remoteJid) { read.add(toC(x.key.remoteJid)); continue; }
        const ack = st === 0 ? -1 : st - 1; // ERRO / no servidor / entregue / lida / ouvida -> mesmo número do whatsapp-web.js
        if (ack === -1 || ack >= 1) this.emit('message_ack', { id: { _serialized: x.key.id } }, ack);
      }
      for (const j of read) this.emit('chat_read', j);
    });
    // Conversa lida no celular (o WhatsApp avisa os aparelhos conectados que não há mais mensagens novas).
    sock.ev.on('chats.update', (ups) => {
      for (const u of ups || []) if (u?.id && u.unreadCount === 0) this.emit('chat_read', toC(u.id));
    });
  }

  onConnection(sock, u) {
    if (sock !== this.sock || this.closed) return;
    if (u.qr) this.emit('qr', u.qr);
    if (u.connection === 'open') {
      this.retries = 0;
      this.info = { wid: { user: userOf(sock.user?.id) } };
      this.emit('ready');
    }
    if (u.connection !== 'close') return;
    const code = u.lastDisconnect?.error?.output?.statusCode;
    const R = B.DisconnectReason || {};
    console.log(`whatsapp (motor): conexão fechou (código ${code ?? '?'}: ${String(u.lastDisconnect?.error?.message || '').slice(0, 120)})`);
    this.emit('closed', code ?? null, String(u.lastDisconnect?.error?.message || '').slice(0, 120));
    this.noteDrop(code);
    // 500 ("sessão ruim") vem do próprio WhatsApp, às vezes de hora em hora: só reconecta com o MESMO login, sem pedir QR.
    // (Antes, 3 vezes em 4 h apagava o login: isso derrubava o número a cada ~2h30. Quem tira o aparelho é só o 401.)
    if (code === R.badSession) {
      this.bad500 = [...(this.bad500 || []).filter((t) => Date.now() - t < 4 * 3600e3), Date.now()];
      const wait500 = Math.min(120e3, 15e3 * this.bad500.length);
      setTimeout(() => { if (!this.closed) this.connect().catch((e) => this.emit('disconnected', e.message)); }, wait500).unref?.();
      return;
    }
    if (code === R.loggedOut) {
      // O celular desconectou o aparelho (ou o login guardado não vale mais): apaga e mostra QR novo.
      try { fs.rmSync(this.auth.dir, { recursive: true, force: true }); } catch {}
      this.emit('disconnected', 'LOGOUT');
      setTimeout(() => this.connect().catch((e) => this.emit('disconnected', e.message)), 1000);
      return;
    }
    // Qualquer outra queda (reinício pedido depois do QR, internet, QR vencido): reconecta sozinho com o mesmo login.
    // connectionReplaced: outro aparelho com o mesmo login assumiu (ex.: o servidor antigo ainda ligado na atualização): espera mais.
    const wait = code === R.restartRequired ? 0 : code === R.connectionReplaced ? 30e3 : Math.min(60e3, 2000 * 2 ** this.retries++);
    setTimeout(() => this.connect().catch((e) => this.emit('disconnected', e.message)), wait);
  }

  wrap(sock, wm, me) {
    const d = describe(wm);
    const jid = toC(wm.key.remoteJid);
    const ts = secs(wm.messageTimestamp);
    return {
      id: { _serialized: wm.key.id },
      from: wm.key.fromMe ? me : jid, to: wm.key.fromMe ? jid : me, fromMe: !!wm.key.fromMe,
      body: d.body, type: d.type, timestamp: ts, hasMedia: !!d.media, isStatus: wm.key.remoteJid === 'status@broadcast',
      _data: { notifyName: wm.pushName || '', ctwaContext: d.ctwa },
      getContact: async () => ({ number: jid.endsWith('@c.us') ? userOf(jid) : null, pushname: wm.pushName || '' }),
      downloadMedia: async () => {
        const buf = await B.downloadMediaMessage(wm, 'buffer', {}, { logger: silent, reuploadRequest: sock.updateMediaMessage });
        return { data: Buffer.from(buf).toString('base64'), mimetype: d.media?.mimetype || 'application/octet-stream', filename: d.media?.fileName || null };
      },
    };
  }

  onUpsert(sock, { messages = [], type } = {}) {
    if (sock !== this.sock) return;
    const me = sock.user?.id ? `${userOf(sock.user.id)}@c.us` : '';
    // Chegou junto (ex.: mensagens de quando estava desconectado) uma resposta sua depois da do cliente: o robô não entra.
    const lastOwn = {};
    for (const wm of messages) if (wm.key?.fromMe) lastOwn[wm.key.remoteJid] = Math.max(lastOwn[wm.key.remoteJid] || 0, secs(wm.messageTimestamp));
    for (const wm of messages) {
      try { this.onOne(sock, wm, me, type, lastOwn); } catch (e) { say('erro', [`mensagem recebida não processada (${type})`, e]); }
    }
  }

  onOne(sock, wm, me, type, lastOwn) {
    const jid = wm.key?.remoteJid || '';
    if (!wm.key?.fromMe && !/@(g\.us|broadcast|newsletter)$/.test(jid)) {
      // Diagnóstico: uma linha por mensagem recebida (sem número nem texto).
      const d = wm.message ? describe(wm) : null;
      console.log(`whatsapp (motor ${path.basename(this.auth.dir)}): chegou mensagem ${type} de ${jid.split('@')[1] || '?'}: ${d ? d.type : `SEM CONTEÚDO (aviso ${wm.messageStubType ?? '?'}${wm.messageStubParameters?.length ? `: ${String(wm.messageStubParameters[0]).slice(0, 120)}` : ''})`}`);
      // "Message absent from node": o texto não veio para este aparelho; pede ao celular principal para reenviar o conteúdo.
      if (!wm.message && /absent from node/i.test(String(wm.messageStubParameters?.[0] || '')) && typeof sock.requestPlaceholderResend === 'function') {
        Promise.resolve().then(() => sock.requestPlaceholderResend(wm.key)).catch((e) => say('aviso', ['pedido de reenvio ao celular falhou', e]));
      }
    }
    if (!wm.message || !jid) return;
    const alt = wm.key.remoteJidAlt || wm.key.senderPn || wm.key.participantAlt;
    if (jid.endsWith('@lid') && /@s\.whatsapp\.net$/.test(alt || '')) this.lids.set(jid, toC(alt));
    const msg = this.wrap(sock, wm, me);
    const age = Date.now() / 1000 - msg.timestamp;
    if (age > 24 * 3600) return; // histórico antigo não entra
    if (msg.fromMe) { this.emit('message_create', msg); return; }
    if (type !== 'notify' && type !== 'append') return;
    this.heard.push(Date.now()); if (this.heard.length > 50) this.heard.shift(); // vigia do número surdo
    for (const j of [toC(jid), alt && toC(alt)].filter(Boolean)) this.lastIn.set(j, wm.key);
    if (this.lastIn.size > 5000) this.lastIn.delete(this.lastIn.keys().next().value);
    this.inKeys.set(wm.key.id, wm.key);
    if (this.inKeys.size > 20000) this.inKeys.delete(this.inKeys.keys().next().value);
    msg._noFlow = msg.timestamp <= (lastOwn[jid] || 0);
    this.emit('message', msg);
  }

  async getNumberId(digits) {
    const [r] = (await this.sock.onWhatsApp(String(digits))) || [];
    return r?.exists && r.jid ? { _serialized: toC(r.jid) } : null;
  }

  async getContactLidAndPhone(ids) {
    const out = [];
    for (const lid of ids) {
      let pn = this.lids.get(lid);
      if (!pn) {
        try { const r = await this.sock.signalRepository?.lidMapping?.getPNForLID?.(lid); if (r) pn = toC(String(r).replace(/:\d+@/, '@')); } catch {}
      }
      out.push({ lid, pn });
    }
    return out;
  }

  async sendMessage(chatId, content, opts = {}) {
    const jid = toS(chatId);
    let payload;
    if (content && typeof content === 'object' && content.data && content.mimetype) {
      const mime = content.mimetype;
      let buf = Buffer.from(content.data, 'base64');
      if (mime.startsWith('audio/ogg')) buf = audioParaIphone(buf); // iPhone não baixava áudio enviado pelo CRM (28/12)
      const caption = opts.caption || undefined;
      payload = mime.startsWith('image/') ? { image: buf, caption, mimetype: mime }
        : mime.startsWith('video/') ? { video: buf, caption, mimetype: mime }
          : mime.startsWith('audio/') ? (opts.sendAudioAsVoice ? { audio: buf, mimetype: 'audio/ogg; codecs=opus', ptt: true, waveform: ONDA } : { audio: buf, mimetype: mime })
            : { document: buf, mimetype: mime, fileName: content.filename || 'arquivo', caption };
    } else payload = { text: String(content ?? '') };
    const m = await this.sock.sendMessage(jid, payload);
    // Como o WhatsApp Web fazia: respondeu pelo CRM = conversa lida no celular (não fica "não lida" acumulando).
    const seen = this.lastIn.get(chatId);
    if (seen) {
      for (const [k, v] of this.lastIn) if (v === seen) this.lastIn.delete(k);
      try { await this.sock.readMessages?.([seen]); } catch {}
    }
    if (m?.key?.id && m.message) {
      this.recent.set(m.key.id, m.message);
      if (this.recent.size > 5000) this.recent.delete(this.recent.keys().next().value);
    }
    return { id: { _serialized: m?.key?.id || null } };
  }

  // Lida no CRM -> lida no celular (e os dois risquinhos azuis para o cliente, como no WhatsApp Web).
  async markRead(chatId, ids) {
    // Depois de reiniciar, a chave original da mensagem se perde; hoje o WhatsApp endereça a maioria das conversas pelo id interno (@lid):
    // marca pelos dois (telefone e @lid), senão o celular continua mostrando como não lida.
    const jids = chatId ? [toS(chatId)] : [];
    if (jids[0]?.endsWith('@s.whatsapp.net')) {
      try { const l = await this.sock.signalRepository?.lidMapping?.getLIDForPN?.(jids[0]); if (l) jids.push(String(l).replace(/:\d+@/, '@')); } catch {}
    }
    const keys = ids.flatMap((id) => (this.inKeys.has(id) ? [this.inKeys.get(id)] : jids.map((remoteJid) => ({ remoteJid, id, fromMe: false }))));
    if (keys.length) await this.sock.readMessages(keys);
    for (const k of keys) for (const [j, v] of this.lastIn) if (v.id === k.id) this.lastIn.delete(j);
  }

  // Apagar para todos / editar uma mensagem que nós enviamos (o WhatsApp só deixa editar texto, até 15 min).
  async deleteMessage(chatId, id) {
    const jid = toS(chatId);
    await this.sock.sendMessage(jid, { delete: { remoteJid: jid, fromMe: true, id } });
  }
  async editMessage(chatId, id, text) {
    const jid = toS(chatId);
    await this.sock.sendMessage(jid, { text: String(text), edit: { remoteJid: jid, fromMe: true, id } });
  }

  async typing(chatId) {
    await this.sock?.sendPresenceUpdate?.('composing', toS(chatId));
  }

  async saveOrEditAddressbookContact(phone, first, last) {
    if (typeof this.sock?.addOrEditContact !== 'function') return; // versão sem agenda: só não salva
    await this.sock.addOrEditContact(`${phone}@s.whatsapp.net`, { fullName: `${first} ${last}`.trim(), firstName: first, saveOnPrimaryAddressbook: true });
  }

  async removeAddressbookContact(phone) {
    if (typeof this.sock?.removeContact !== 'function') return;
    await this.sock.removeContact(`${phone}@s.whatsapp.net`);
  }

  async logout() {
    this.closed = true;
    clearInterval(this.deafTimer);
    try { await this.sock?.logout(); } catch {}
    try { fs.rmSync(this.auth.dir, { recursive: true, force: true }); } catch {}
  }

  async destroy() {
    this.closed = true;
    clearInterval(this.deafTimer);
    try { this.sock?.end?.(undefined); } catch {}
    try { this.sock?.ws?.close?.(); } catch {}
    await this.saving; // desligando: espera o login terminar de gravar antes de o servidor sumir
  }
}
