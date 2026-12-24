// Limpeza diária: quem disse "não" à campanha sai do CRM; quem tem interesse ou já foi atendido por você fica.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'crm-limpeza-'));
const db = await import('../server/db.js');
const { handleMessage } = await import('../server/inbound.js');
const { createContact, setTags } = await import('../server/crm.js');
const { limpezaCampanhas } = await import('../server/limpeza-campanha.js');

const msg = (from, id, body) => ({ type: 'message', kind: 'whatsapp', channelExternalId: 'web-1', userId: from, userName: '', direction: 'in', noFlow: true,
  msg: { kind: 'text', body, external_id: id } });

test('limpeza: "não" sai, interesse e atendido por você ficam, SAIR fica bloqueado', () => db.inAccount(1, async () => {
  db.setSetting('perfil', 'agrovox');
  db.run("insert into channels(kind, name, external_id, config, created_at, brand_id) values('whatsapp', 'web-1', 'web-1', ?, ?, 1)", JSON.stringify({ mode: 'web' }), Date.now());
  const camp = Number(db.run("insert into campaigns(name, channel, status, created_at, updated_at, brand_id, wa_channel_id) values('Apresentação', 'whatsapp', 'running', ?, ?, 1, 1)", Date.now(), Date.now()).lastInsertRowid);
  const enviar = (nome, fone, tags = ['Produtor MT']) => {
    const id = createContact({ name: nome, phones: [fone] });
    setTags('contact', id, tags);
    db.run("insert into campaign_recipients(campaign_id, contact_id, address, status, sent_at) values(?, ?, ?, 'sent', ?)", camp, id, fone, Date.now() - 60e3);
    return id;
  };
  const nao = enviar('Ze Nao', '5566999990001');
  const sim = enviar('Maria Sim', '5566999990002');
  const atendido = enviar('Joao Atendido', '5566999990003');
  const sair = enviar('Pedro Sair', '5566999990004');
  const amigo = enviar('Ana Agenda', '5566999990005', ['Agro']); // contato seu: nunca é apagado
  handleMessage(msg('5566999990005', 'a5', 'não tenho interesse'));
  handleMessage(msg('5566999990001', 'a1', 'não tenho interesse'));
  handleMessage(msg('5566999990002', 'a2', 'quanto custa o sinal?'));
  const r3 = handleMessage(msg('5566999990003', 'a3', 'não sei do que se trata'));
  db.run("insert into messages(conversation_id, direction, kind, body, bot, status, created_at) values(?, 'out', 'text', 'Oi João, sou o Kleber', 0, 'sent', ?)", r3.conversationId, Date.now());
  handleMessage(msg('5566999990004', 'a4', 'SAIR'));

  const fake = async (t) => (/não tenho|não sei/.test(t.join(' ')) ? (/sei/.test(t.join(' ')) ? 'NAO_ENTENDEU' : 'NAO') : 'INTERESSE');
  const rel = await limpezaCampanhas({ classificador: fake });
  const vivo = (id) => !db.one('select deleted_at from contacts where id = ?', id).deleted_at;
  assert.equal(vivo(nao), false, 'quem disse não sai do CRM');
  assert.equal(db.one('select count(*) n from conversations where contact_id = ?', nao).n, 0);
  assert.equal(vivo(sim), true, 'interesse fica');
  assert.equal(vivo(amigo), true, 'contato da agenda Agro nunca é apagado');
  assert.equal(vivo(atendido), true, 'você já respondeu: fica');
  assert.equal(vivo(sair), true, 'SAIR fica no CRM como bloqueio');
  assert.deepEqual(rel.map((x) => x.nome).sort(), ['Agro N Ze Nao', 'Pedro Sair']);
  assert.equal((await limpezaCampanhas({ classificador: fake })).length, 0, 'não repete no dia seguinte');
  const temSoHumano = (id) => !!db.one("select 1 from entity_tags et join tags t on t.id = et.tag_id where et.entity = 'contact' and et.entity_id = ? and t.name = 'Só humano'", id);
  assert.equal(temSoHumano(sair), true, 'quem pediu SAIR: IA não responde mais');
  const volta = handleMessage(msg('5566999990001', 'a9', 'oi de novo'));
  const novo = db.one('select contact_id from conversations where id = ?', volta.conversationId).contact_id;
  assert.notEqual(novo, nao);
  assert.equal(temSoHumano(novo), true, 'apagado que volta a escrever: IA não responde');
}));

test('lerClasse entende acento, minúscula e explicação', async () => {
  const { lerClasse } = await import('../server/limpeza-campanha.js');
  assert.equal(lerClasse('NÃO_ENTENDEU'), 'NAO_ENTENDEU');
  assert.equal(lerClasse('Não entendeu'), 'NAO_ENTENDEU');
  assert.equal(lerClasse('INTERESSE.\n\nO cliente pergunta preço'), 'INTERESSE');
  assert.equal(lerClasse('NÃO'), 'NAO');
  assert.equal(lerClasse('automática'), 'AUTOMATICA');
  assert.equal(lerClasse('LIXO - responde em inglês'), 'LIXO');
  assert.equal(lerClasse('ENCERROU'), 'ENCERROU');
  assert.equal(lerClasse('???'), 'OUTRO');
});

test('anúncio: número ruim ganha "Suspeito" (não é apagado); bom fica sem etiqueta', () => db.inAccount(1, async () => {
  const { suspeitosAnuncio } = await import('../server/limpeza-campanha.js');
  const { setTags } = await import('../server/crm.js');
  const ruim = handleMessage(msg('5585999990010', 'b1', 'Hello, I am a recruiter, earn money online'));
  const bom = handleMessage(msg('5566999990011', 'b2', 'quanto custa o piloto?'));
  const cid = (r) => db.one('select contact_id from conversations where id = ?', r.conversationId).contact_id;
  for (const r of [ruim, bom]) setTags('contact', cid(r), ['Veio do anúncio']);
  const fake = async (t, b, fone) => (/recruiter/.test(t.join(' ')) && fone ? 'LIXO' : 'INTERESSE');
  const lista = await suspeitosAnuncio({ classificador: fake });
  assert.deepEqual(lista.map((x) => x.fone), ['5585999990010']);
  const tem = (id) => !!db.one("select 1 from entity_tags et join tags t on t.id = et.tag_id where et.entity = 'contact' and et.entity_id = ? and t.name = 'Suspeito'", id);
  assert.equal(tem(cid(ruim)), true);
  assert.equal(tem(cid(bom)), false);
  assert.equal(db.one('select deleted_at from contacts where id = ?', cid(ruim)).deleted_at, null, 'suspeito não é apagado sozinho');
  assert.equal((await suspeitosAnuncio({ classificador: fake })).length, 0, 'não repete');
  // só o texto automático do anúncio: ainda não classifica; despedida "ok bjs" depois vira suspeito
  const auto = handleMessage(msg('5582991173720', 'b3', 'Hello! Can I get more info on this?'));
  setTags('contact', cid(auto), ['Veio do anúncio']);
  const fake2 = async (t) => (t.some((x) => /bjs/.test(x)) ? 'ENCERROU' : 'INTERESSE');
  assert.equal((await suspeitosAnuncio({ classificador: fake2 })).length, 0);
  handleMessage(msg('5582991173720', 'b4', 'Ok.bjs'));
  const l2 = await suspeitosAnuncio({ classificador: fake2 });
  assert.deepEqual(l2.map((x) => [x.fone, x.motivo]), [['5582991173720', 'só respondeu ok/tchau']]);
}));
