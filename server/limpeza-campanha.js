// Limpeza diária das campanhas de WhatsApp (pedido do dono, 16/12/2026).
// Todo dia às 21h (Brasília), olha quem respondeu às campanhas de WhatsApp nas últimas 48 h:
//  - respondeu que não quer / não trabalha com isso / número errado (NAO) ou não sabe do que se trata (NAO_ENTENDEU):
//    sai do CRM (contato, conversa e lead do começo do funil) e da agenda do celular;
//  - pediu SAIR/PARAR: sai da agenda do celular, mas fica no CRM como bloqueio (senão uma importação futura mandaria de novo);
//  - número do Brasil respondendo em inglês, golpe, ou áudio/texto sem nada a ver (LIXO): sai igual ao NAO (pedido de 17/12);
//  - quem mostrou interesse, mensagem automática de empresa ou outra coisa: fica.
// Fica de fora quem você já respondeu na conversa ou cujo lead já passou do "Primeiro contato".
// A lista do que foi feito vai por e-mail ao administrador (a cópia fora do CRM).
import { all, one, run, tx, now, getSetting, setSetting } from './db.js';
import { claude } from './ai.js';
import { removeAgendaWeb } from './waweb.js';
import { normPhone, setTags } from './crm.js';

const SYSTEM = `Você classifica a resposta de um contato a uma mensagem de venda da AgroVox (sinal de GPS, piloto automático e reparo para máquinas agrícolas).
Responda só com UMA palavra:
INTERESSE = quer saber mais, pergunta preço, diz que tem máquina/antena/monitor, manda modelo ou foto, pede para falar depois;
NAO = não quer, não tem interesse, não trabalha com agro, número errado, reclamou da mensagem, "não obrigado";
NAO_ENTENDEU = pergunta quem é, do que se trata ou diz que não sabe o que é, sem mostrar interesse;
AUTOMATICA = mensagem automática de empresa (boas-vindas, horário de atendimento, "logo retornaremos");
LIXO = número do Brasil (+55) respondendo em inglês ou outra língua estrangeira (quase sempre golpe ou robô), golpe, propaganda, corrente, ou áudio/texto que não tem nada a ver com a mensagem;
OUTRO = qualquer outra coisa.`;

export async function classificar(textos, brandId = 1, fone = '') {
  const content = `Número do contato: +${fone}\nResposta:\n${textos.join('\n')}`.slice(0, 1500);
  return lerClasse(await claude({ system: SYSTEM, messages: [{ role: 'user', content }], maxTokens: 20, brandId }));
}

// A IA às vezes responde "NÃO_ENTENDEU", "Não entendeu" ou "INTERESSE." com explicação: vale a primeira classe que aparecer.
export function lerClasse(txt) {
  const t = String(txt || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase();
  const m = t.match(/NAO[_ ]ENTENDEU|INTERESSE|AUTOMATICA|LIXO|NAO|OUTRO/);
  return m ? m[0].replace(' ', '_') : 'OUTRO';
}

// Apaga o contato do CRM: conversas, leads do começo do funil, telefones e e-mails (o contato fica marcado como apagado).
// Telefone fica guardado: se a pessoa escrever de novo, o contato novo nasce com "Só humano" (a IA não responde).
export function bloquearIa(phones) {
  const lista = new Set(getSetting('ia_bloqueados', []));
  for (const p of phones) if (p) lista.add(normPhone(p));
  setSetting('ia_bloqueados', [...lista].slice(-20000));
}

function apagarDoCrm(contactId) {
  bloquearIa(all("select value_norm v from contact_points where contact_id = ? and kind = 'phone'", contactId).map((r) => r.v));
  tx(() => {
    for (const l of all('select l.id, l.stage_id from leads l join lead_contacts lc on lc.lead_id = l.id where lc.contact_id = ? and l.deleted_at is null', contactId)) {
      const primeiras = all('select id from stages where pipeline_id = (select pipeline_id from stages where id = ?) order by sort limit 2', l.stage_id).map((s) => s.id);
      if (primeiras.includes(l.stage_id)) run('update leads set deleted_at = ? where id = ?', now(), l.id);
    }
    run('delete from conversations where contact_id = ?', contactId);
    run('update contacts set deleted_at = ? where id = ?', now(), contactId);
    run('delete from contact_points where contact_id = ?', contactId);
  });
}

// simular: só diz o que faria (não apaga, não tira da agenda e não marca como visto).
// dias: até quantos dias atrás olhar (padrão 2). rever: olha de novo quem já foi visto (para aplicar uma regra nova ao passado).
export async function limpezaCampanhas({ agora = now(), classificador = classificar, simular = false, dias = 2, rever = false } = {}) {
  const feitos = new Set(getSetting('limpeza_campanha_feitos', []));
  const rows = all(`select cr.id, cr.contact_id, cr.address, cr.status, cr.sent_at, c.wa_channel_id, c.brand_id, ct.name
    from campaign_recipients cr join campaigns c on c.id = cr.campaign_id join contacts ct on ct.id = cr.contact_id
    where c.channel = 'whatsapp' and cr.status in ('replied', 'optout') and coalesce(cr.replied_at, cr.sent_at) > ? and ct.deleted_at is null`,
  agora - dias * 24 * 3600e3).filter((r) => rever || !feitos.has(r.id));
  const relatorio = [];
  for (const r of rows) {
    feitos.add(r.id);
    const conv = one('select id from conversations where contact_id = ? order by last_message_at desc limit 1', r.contact_id);
    // você já respondeu (mensagem que não é do robô, depois da campanha): quem cuida é você
    if (conv && one('select 1 from messages where conversation_id = ? and direction = \'out\' and bot = 0 and created_at > ?', conv.id, (r.sent_at || 0) + 10e3)) continue;
    const lead = one('select l.stage_id from leads l join lead_contacts lc on lc.lead_id = l.id where lc.contact_id = ? and l.deleted_at is null order by l.id desc limit 1', r.contact_id);
    if (lead) {
      const primeiras = all('select id from stages where pipeline_id = (select pipeline_id from stages where id = ?) order by sort limit 2', lead.stage_id).map((s) => s.id);
      if (!primeiras.includes(lead.stage_id)) continue;
    }
    const channel = one('select * from channels where id = ?', r.wa_channel_id);
    const textos = conv ? all("select coalesce(transcript, body) t from messages where conversation_id = ? and direction = 'in' and created_at > ? order by id", conv.id, r.sent_at || 0).map((m) => m.t).filter(Boolean) : [];
    if (r.status === 'optout') {
      if (channel && !simular) await removeAgendaWeb(channel, r.address).catch(() => false);
      if (!simular) { // pediu para sair: fica no CRM, mas a IA não responde mais
        const tags = all("select t.name from entity_tags et join tags t on t.id = et.tag_id where et.entity = 'contact' and et.entity_id = ?", r.contact_id).map((t) => t.name);
        setTags('contact', r.contact_id, [...new Set([...tags, 'Só humano'])]);
      }
      relatorio.push({ nome: r.name, fone: r.address, disse: textos.join(' / '), acao: 'pediu para sair: tirado da agenda (fica bloqueado no CRM)' });
      continue;
    }
    if (!textos.length) continue;
    const tipo = await classificador(textos, r.brand_id || 1, r.address).catch(() => 'OUTRO');
    if (!['NAO', 'NAO_ENTENDEU', 'LIXO'].includes(tipo)) { if (simular) relatorio.push({ nome: r.name, fone: r.address, disse: textos.join(' / '), acao: `fica (${tipo})` }); continue; }
    if (!simular) {
      if (channel) await removeAgendaWeb(channel, r.address).catch(() => false);
      apagarDoCrm(r.contact_id);
    }
    relatorio.push({ nome: r.name, fone: r.address, disse: textos.join(' / '), acao: { NAO: 'disse que não', NAO_ENTENDEU: 'não entendeu do que se trata', LIXO: 'inglês/golpe/nada a ver' }[tipo] + ': apagado do CRM e da agenda' });
  }
  if (!simular) setSetting('limpeza_campanha_feitos', [...feitos].slice(-5000));
  return relatorio;
}

// Chamado de hora em hora: roda uma vez por dia, às 21h de Brasília, e manda o relatório por e-mail.
export async function limpezaDiaria() {
  const br = new Date(Date.now() - 3 * 3600e3);
  const dia = br.toISOString().slice(0, 10);
  if (br.getUTCHours() !== 21 || getSetting('limpeza_campanha_dia', '') === dia) return;
  setSetting('limpeza_campanha_dia', dia);
  const rel = await limpezaCampanhas();
  const to = one('select email from users where is_admin = 1 and is_active = 1 order by id limit 1')?.email;
  if (!to || !rel.length) return;
  const { sendEmail } = await import('./outbound.js');
  const linhas = rel.map((x) => `• ${x.nome} (${x.fone}) — ${x.acao}\n  respondeu: "${(x.disse || '').slice(0, 200)}"`).join('\n');
  await sendEmail({ to, subject: `Fechaê: limpeza das campanhas de WhatsApp (${rel.length} contatos)`, unsubscribe: false,
    text: `Limpeza de hoje (${dia}) das respostas às campanhas de WhatsApp:\n\n${linhas}\n\nQuem mostrou interesse, mandou mensagem automática ou já foi respondido por você continua no CRM.` });
}
