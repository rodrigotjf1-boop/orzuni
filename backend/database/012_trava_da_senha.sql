-- 012 — A trava por conta das senhas: as senhas erradas contadas por CONTA, em cada porta que confere senha (a mesma
-- régua da família de produtos DMS).
--
--   • senha_tentativa   uma linha por (porta, conta): quantas erradas, a última e até quando a porta está travada.
--       'entrada'      o login (e o login logo depois do cadastro): 10 erradas seguidas travam 15 minutos;
--       'confirmacao'  a senha conferida dentro da sessão — a página de autorização por clique: 5 erradas em
--                      15 minutos travam 15 minutos (separada da entrada: o login continua normal).
--     A vez de conferir é reservada ANTES da conferência, na mesma instrução que confere o teto; o acerto apaga a linha.
--
-- A `autorizacao_senha_erro` (010) deixa de ser escrita pelo código novo; fica para a versão de antes durante o deploy.
-- Idempotente: pode rodar de novo.
-- Aplicar no SQL Editor do Supabase do Orzuni, ANTES do deploy que traz a trava.

create table if not exists senha_tentativa (
  porta           text not null,
  usuario_id      uuid not null references usuario(id) on delete cascade,
  erros           integer not null default 0,
  ultimo_erro_em  timestamptz,
  travada_ate     timestamptz,
  primary key (porta, usuario_id)
);

do $$
begin
  if not exists (
    select 1 from pg_constraint c join pg_namespace n on n.oid = c.connamespace
     where c.conname = 'ck_senha_tentativa_porta' and n.nspname = current_schema()
  ) then
    alter table senha_tentativa add constraint ck_senha_tentativa_porta check (porta in ('entrada', 'confirmacao'));
  end if;
  if not exists (
    select 1 from pg_constraint c join pg_namespace n on n.oid = c.connamespace
     where c.conname = 'ck_senha_tentativa_erros' and n.nspname = current_schema()
  ) then
    alter table senha_tentativa add constraint ck_senha_tentativa_erros check (erros >= 0);
  end if;
end $$;

-- Conferência no MESMO Run: as duas linhas têm de vir com `ok = true`.
select 'senha_tentativa: as cinco colunas' as objeto,
       (select count(*) = 5 from information_schema.columns
         where table_schema = current_schema() and table_name = 'senha_tentativa'
           and column_name in ('porta', 'usuario_id', 'erros', 'ultimo_erro_em', 'travada_ate')) as ok
union all
select 'senha_tentativa: a chave, a conta e as duas regras',
       (select count(*) = 4 from pg_constraint c
          join pg_class t on t.oid = c.conrelid
          join pg_namespace n on n.oid = t.relnamespace
         where n.nspname = current_schema() and t.relname = 'senha_tentativa'
           and c.contype in ('p', 'f', 'c')
           and c.conname in ('senha_tentativa_pkey', 'senha_tentativa_usuario_id_fkey',
                             'ck_senha_tentativa_porta', 'ck_senha_tentativa_erros'));
