import { podarBackups, livre, tamanho, KEEP_BACKUPS } from './disco.js'; // primeiro: libera disco antes de abrir os bancos
import { limpezaDiaria, suspeitosAnuncio } from './limpeza-campanha.js';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execSync } from 'node:child_process';
import { one, run, currentDb, accountDir, inAccount, eachAccount, accountIds, createAccount } from './db.js';
import { hashPassword } from './auth.js';
import { app, accountOfEmail } from './app.js';
import { tickCampaigns } from './campaigns.js';
import { tickFlows, initFlows } from './flows.js';
import { bootWeb, stopAllWeb } from './waweb.js';
import { tickMailboxes } from './mailbox.js';
import { tickCapi } from './capi.js';
import { tickResumo } from './resumo.js';
import { becomeOwner, releaseOwner } from './owner.js';

// Recuperar acesso: node server/index.js senha email@exemplo.com NovaSenha123
if (process.argv[2] === 'senha') {
  const [email, pw] = process.argv.slice(3);
  if (!email || !pw || pw.length < 8) { console.log('Uso: npm run senha -- email NovaSenha (mín. 8 caracteres)'); process.exit(1); }
  const acc = accountOfEmail(email);
  const r = acc ? inAccount(acc, () => run('update users set pass_hash = ?, is_active = 1 where email = ?', hashPassword(pw), email)) : { changes: 0 };
  console.log(r.changes ? `Senha de ${email} trocada (empresa ${acc}).` : `Nenhum usuário com email ${email}.`);
  process.exit(0);
}

// Empresa cliente nova (piloto, criada por nós): node server/index.js nova-empresa "Nome da Empresa" "Nome do Admin" email senha
if (process.argv[2] === 'nova-empresa') {
  const [name, admin, email, pw] = process.argv.slice(3);
  if (!name || !admin || !email || !pw || pw.length < 8) { console.log('Uso: node server/index.js nova-empresa "Empresa" "Nome do admin" email senha (mín. 8)'); process.exit(1); }
  if (accountOfEmail(email)) { console.log(`O email ${email} já está em uma empresa.`); process.exit(1); }
  const acc = createAccount(name);
  inAccount(acc, () => {
    run("insert into users(name, email, pass_hash, role_id, is_admin, created_at) values(?, ?, ?, (select id from roles where name = 'Gerente'), 1, ?)", admin, email, hashPassword(pw), Date.now());
  });
  console.log(`Empresa ${acc} criada: ${name}. Login: ${email}`);
  process.exit(0);
}

// Um erro solto em segundo plano (ex.: WhatsApp Web) fica no log em vez de derrubar o CRM inteiro.
process.on('unhandledRejection', (e) => console.error('erro em segundo plano:', e?.stack || e));
// Mesma coisa para erro solto fora de promessa (ex.: conexão de rede que cai): registra e o CRM continua no ar.
process.on('uncaughtException', (e) => {
  console.error('erro inesperado:', e?.stack || e);
  // CRM já aberto em outra janela: esta cópia sai, para não disparar campanha em dobro.
  if (e?.code === 'EADDRINUSE') { console.error('O CRM já está aberto em outra janela.'); process.exit(1); }
});

// Pedido para desligar (reinício do servidor, Ctrl+C, fechar a janela no Windows): fecha o WhatsApp com calma antes de sair.
let closing = false;
for (const sig of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(sig, async () => {
  if (closing) return;
  closing = true;
  console.log('Desligando: fechando o WhatsApp com calma...');
  setTimeout(() => process.exit(0), 12000).unref();
  await stopAllWeb().catch(() => {});
  // Garante que o login do WhatsApp chegou ao disco antes de o servidor sumir (na nuvem o disco é desligado logo depois).
  if (process.platform !== 'win32') { try { execSync('sync', { timeout: 5000 }); } catch {} }
  releaseOwner(); // o servidor novo (se houver) já pode abrir o WhatsApp
  console.log('WhatsApp fechado, sessão gravada.');
  process.exit(0);
});

// Cópia diária do banco de cada empresa (guarda as últimas KEEP_BACKUPS, padrão 3), na pasta da própria empresa.
// Com pouco espaço livre (menos que 2x o banco) pula a cópia do dia: melhor sem cópia nova do que com o disco cheio.
function backup() {
  const dir = path.join(accountDir(), 'backups');
  fs.mkdirSync(dir, { recursive: true });
  podarBackups(accountDir());
  const day = new Date().toISOString().slice(0, 10);
  const file = path.join(dir, `crm-${day}.db`);
  if (fs.existsSync(file)) return;
  const free = livre(dir), banco = tamanho(path.join(accountDir(), 'crm.db'));
  if (free !== null && free < banco * 2) return console.warn(`backup pulado: pouco espaço livre (${Math.round(free / 1e6)} MB)`);
  currentDb().exec(`vacuum into '${file.replace(/'/g, "''")}'`);
  podarBackups(accountDir(), KEEP_BACKUPS);
  console.log('backup salvo:', file);
}
// Disco quase cheio (menos de 500 MB livres): avisa o administrador por e-mail, no máximo a cada 12 h.
// Com o disco cheio o CRM para de gravar mensagens e campanhas.
let ultimoAvisoDisco = 0;
async function avisoDisco() {
  const free = livre(accountDir());
  if (free === null || free > 500e6 || Date.now() - ultimoAvisoDisco < 12 * 3600e3) return;
  ultimoAvisoDisco = Date.now();
  const to = one('select email from users where is_admin = 1 and is_active = 1 order by id limit 1')?.email;
  if (!to) return;
  const { sendEmail } = await import('./outbound.js');
  await sendEmail({ to, subject: 'Fechaê: o disco do servidor está quase cheio', unsubscribe: false,
    text: `Sobram só ${Math.round(free / 1e6)} MB no disco. Quando encher, o CRM para de gravar mensagens e campanhas. Peça a limpeza de fotos e vídeos antigos.` }).catch((e) => console.error('aviso de disco:', e.message));
}
// Trabalho de fundo (WhatsApp, campanhas, fluxos, e-mail, backup): só depois de ser o único Semeia ligado nesta pasta.
// Cada tarefa roda em todas as empresas, uma de cada vez.
function startJobs() {
  eachAccount(backup, 'backup');
  setInterval(() => eachAccount(backup, 'backup'), 60 * 60e3);
  setInterval(() => eachAccount(avisoDisco, 'aviso de disco'), 60 * 60e3);
  setInterval(() => eachAccount(limpezaDiaria, 'limpeza das campanhas'), 20 * 60e3); // roda só às 21h de Brasília
  setInterval(() => eachAccount(() => suspeitosAnuncio(), 'suspeitos do anúncio'), 20 * 60e3); // marca "Suspeito" ao longo do dia
  setInterval(() => eachAccount(() => run('delete from sessions where expires_at < ?', Date.now()), 'sessões'), 6 * 60 * 60e3);
  // Campanhas: confere a cada 2 s se alguma tem mensagem para sair (o ritmo de cada uma é respeitado lá dentro).
  setInterval(() => eachAccount(tickCampaigns, 'campanhas'), 2000);
  // Fluxos: acorda quem estava esperando (follow-up, "sem resposta").
  eachAccount(initFlows, 'fluxos');
  setInterval(() => eachAccount(tickFlows, 'fluxos'), 15000);
  // Caixa de e-mail: confere as respostas a cada minuto.
  setInterval(() => eachAccount(tickMailboxes, 'e-mail'), 60e3);
  // Resumo do dia no WhatsApp do dono, na hora escolhida.
  setInterval(() => eachAccount(tickResumo, 'resumo do dia'), 60e3);
  // Vendas fechadas vão para o Facebook (API de Conversões) a cada 15 min, nas empresas que configuraram.
  setTimeout(() => eachAccount(tickCapi, 'vendas para o Facebook'), 60e3);
  setInterval(() => eachAccount(tickCapi, 'vendas para o Facebook'), 15 * 60e3);
  // Reconecta o WhatsApp Web que já leu o QR code. Espera o servidor antigo sair (na atualização os dois ficam no ar
  // por alguns segundos, e dois servidores com o mesmo login fazem o WhatsApp derrubar o aparelho).
  setTimeout(() => eachAccount(bootWeb, 'whatsapp web'), Number(process.env.WA_BOOT_DELAY_MS ?? 25e3));
}

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '127.0.0.1';
app.listen(PORT, HOST, () => {
  console.log(`\nSemeia rodando em http://localhost:${PORT}`);
  if (HOST === '0.0.0.0') {
    const ips = Object.values(os.networkInterfaces()).flat().filter((i) => i?.family === 'IPv4' && !i.internal).map((i) => i.address);
    for (const ip of ips) console.log(`Na rede da empresa: http://${ip}:${PORT}`);
  } else console.log('Só este computador acessa. Para a equipe na mesma rede, use HOST=0.0.0.0 no arquivo .env');
  if (!inAccount(1, () => one('select 1 from users limit 1'))) console.log('Primeiro acesso: abra o endereço acima e crie o administrador.');
  console.log(`Empresas neste servidor: ${accountIds().length}`);
  becomeOwner().then(startJobs).catch((e) => console.error('não consegui assumir o trabalho de fundo', e));
});
