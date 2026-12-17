-- Conversa marcada à mão como "em negociação" (cliente quente): aba própria na lista de conversas.
alter table conversations add column priority integer not null default 0;
