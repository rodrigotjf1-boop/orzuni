/**
 * A trava por conta das senhas com o banco de verdade (Postgres): a migration 012, a entrada (o login e o login logo
 * depois do cadastro), a confirmação dentro da sessão, a vez reservada na mesma instrução que confere o teto (20 ao mesmo
 * tempo numa conta no limite = UMA conferência) e a contraprova do contador ingênuo (ler, conferir, gravar), que deixa
 * passar as 20.
 *
 * Roda só com ORZUNI_TEST_PG_URL apontando um banco DESCARTÁVEL: o teste aplica as migrations de `database/` nele.
 */
import { randomBytes } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Pool } from 'pg';

import { StoreService } from '../store/store.service';
import { AuthController } from './auth.controller';
import * as senhaDoModulo from './senha';
import { REGUA_DA_ENTRADA, reservarTentativa } from './trava-da-senha';
import { UsuarioService } from './usuario.service';

const URL_PG = process.env.ORZUNI_TEST_PG_URL;
const descrever = URL_PG ? describe : describe.skip;
const SENHA = 'senha-certa-123';
const RECUSA = { ok: false, erro: 'e-mail ou senha inválidos' };
const pasta = join(__dirname, '..', '..', 'database');

type Linha = { erros: number; travada: boolean; faltam_min: number | null };

descrever('a trava por conta das senhas (Postgres)', () => {
  let pool: Pool;
  let store: StoreService;
  let usuarios: UsuarioService;
  let auth: AuthController;

  const sufixo = () => randomBytes(4).toString('hex');
  async function novaConta(): Promise<{ id: string; email: string }> {
    const email = `pessoa-${sufixo()}@exemplo.com.br`;
    const r = await usuarios.cadastrar(email, SENHA);
    if (!r.ok || !r.userId) throw new Error(`o cadastro de teste falhou: ${r.erro}`);
    return { id: r.userId, email };
  }
  async function linha(porta: 'entrada' | 'confirmacao', id: string): Promise<Linha | null> {
    const { rows } = await pool.query(
      `select erros, coalesce(travada_ate > now(), false) as travada,
              extract(epoch from (travada_ate - now())) / 60 as faltam_min
         from senha_tentativa where porta = $1 and usuario_id = $2`,
      [porta, id],
    );
    return rows[0] ? { erros: rows[0].erros, travada: rows[0].travada, faltam_min: rows[0].faltam_min === null ? null : Number(rows[0].faltam_min) } : null;
  }
  const travadaPor15 = (l: Linha | null) => !!l && l.travada && l.faltam_min !== null && l.faltam_min > 14 && l.faltam_min <= 15;
  async function semear(porta: 'entrada' | 'confirmacao', id: string, erros: number, o: { travadaEmMin?: number; ultimoErroHaMin?: number } = {}) {
    await pool.query(
      `insert into senha_tentativa (porta, usuario_id, erros, ultimo_erro_em, travada_ate)
       values ($1, $2, $3, now() - make_interval(mins => $4::int),
               case when $5::int is null then null else now() + make_interval(mins => $5::int) end)
       on conflict (porta, usuario_id) do update
          set erros = excluded.erros, ultimo_erro_em = excluded.ultimo_erro_em, travada_ate = excluded.travada_ate`,
      [porta, id, erros, o.ultimoErroHaMin ?? 0, o.travadaEmMin ?? null],
    );
  }
  /** Espera `n` sessões deste teste presas na trava da linha (nunca "qualquer espera do banco"). */
  async function naTrava(app: string, n: number) {
    for (let i = 0; i < 1000; i++) {
      const { rows } = await pool.query(`select count(*)::int as n from pg_stat_activity where application_name = $1 and wait_event_type = 'Lock'`, [app]);
      if (rows[0].n >= n) return;
      await new Promise((r) => setTimeout(r, 10));
    }
    throw new Error(`as ${n} sessões não chegaram à trava da linha`);
  }

  beforeAll(async () => {
    pool = new Pool({ connectionString: URL_PG });
    for (const f of readdirSync(pasta).filter((n) => /^\d{3}_.*\.sql$/.test(n)).sort()) await pool.query(readFileSync(join(pasta, f), 'utf8'));
    process.env.DATABASE_URL = URL_PG;
    store = new StoreService();
    store.onModuleInit();
    usuarios = new UsuarioService(store);
    auth = new AuthController(usuarios);
  });

  afterAll(async () => {
    await (store as unknown as { pool?: Pool }).pool?.end();
    await pool.end();
  });

  afterEach(() => jest.restoreAllMocks());

  it('a migration 012 roda de novo, a conferência vem toda ok, e o banco recusa porta e erros fora da regra', async () => {
    const r = (await pool.query(readFileSync(join(pasta, '012_trava_da_senha.sql'), 'utf8'))) as unknown as Array<{ rows: Array<{ objeto: string; ok: boolean }> }>;
    expect(r[r.length - 1]?.rows).toEqual([
      { objeto: 'senha_tentativa: as cinco colunas', ok: true },
      { objeto: 'senha_tentativa: a chave, a conta e as duas regras', ok: true },
    ]);
    const c = await novaConta();
    await expect(pool.query(`insert into senha_tentativa (porta, usuario_id) values ('outra', $1)`, [c.id])).rejects.toMatchObject({ code: '23514' });
    await expect(pool.query(`insert into senha_tentativa (porta, usuario_id, erros) values ('entrada', $1, -1)`, [c.id])).rejects.toMatchObject({ code: '23514' });
    await pool.query(`insert into senha_tentativa (porta, usuario_id, erros) values ('entrada', $1, 2), ('confirmacao', $1, 1)`, [c.id]);
    await expect(pool.query(`insert into senha_tentativa (porta, usuario_id) values ('entrada', $1)`, [c.id])).rejects.toMatchObject({ code: '23505' });
    // a conta apagada leva as linhas dela
    await pool.query(`delete from usuario where id = $1`, [c.id]);
    expect((await pool.query(`select count(*)::int as n from senha_tentativa where usuario_id = $1`, [c.id])).rows[0].n).toBe(0);
  });

  it('a entrada: 10 erradas seguidas travam 15 minutos; travada, nem a senha certa é conferida, e a recusa é a de sempre', async () => {
    const c = await novaConta();
    for (let i = 1; i <= 9; i++) expect(await usuarios.autenticar(c.email, `errada-${i}`)).toBeNull();
    expect(await linha('entrada', c.id)).toMatchObject({ erros: 9, travada: false });
    expect(await usuarios.autenticar(c.email, 'errada-10')).toBeNull();
    const l = await linha('entrada', c.id);
    expect(l?.erros).toBe(10);
    expect(travadaPor15(l)).toBe(true);

    // Travada: a senha certa não entra, não conta, e o resumo guardado nem é lido — só o tempo de uma conferência
    const conferidas = jest.spyOn(senhaDoModulo, 'conferirSenha');
    expect(await usuarios.autenticar(c.email, SENHA)).toBeNull();
    expect(conferidas).toHaveBeenCalledTimes(1);
    expect(conferidas.mock.calls[0]?.[1]).toMatch(/^0{32}:0{128}$/);
    conferidas.mockRestore();
    expect((await linha('entrada', c.id))?.erros).toBe(10);

    // Por fora, a mesma resposta: travada com a senha certa, senha errada e conta que não existe
    expect(await auth.login({ email: c.email, senha: SENHA })).toEqual(RECUSA);
    expect(await auth.login({ email: c.email, senha: 'outra-errada' })).toEqual(RECUSA);
    expect(await auth.login({ email: `ninguem-${sufixo()}@exemplo.com.br`, senha: SENHA })).toEqual(RECUSA);
    expect((await linha('entrada', c.id))?.erros).toBe(10);
  });

  it('a conta que não existe gasta o tempo de uma conferência', async () => {
    const conferidas = jest.spyOn(senhaDoModulo, 'conferirSenha');
    expect(await usuarios.autenticar(`ninguem-${sufixo()}@exemplo.com.br`, SENHA)).toBeNull();
    expect(conferidas).toHaveBeenCalledTimes(1);
    expect(conferidas.mock.calls[0]?.[1]).toMatch(/^0{32}:0{128}$/);
  });

  it('a entrada: passado o prazo, a errada trava de novo na hora (sem janela) e a certa entra e zera', async () => {
    const c = await novaConta();
    await semear('entrada', c.id, 10, { travadaEmMin: -1 });
    expect(await usuarios.autenticar(c.email, 'errada')).toBeNull();
    const l = await linha('entrada', c.id);
    expect(l?.erros).toBe(11);
    expect(travadaPor15(l)).toBe(true);
    await semear('entrada', c.id, 11, { travadaEmMin: -1 });
    expect(await usuarios.autenticar(c.email, SENHA)).toEqual({ id: c.id, tenant: expect.any(String), email: c.email });
    expect(await linha('entrada', c.id)).toBeNull();
  });

  it('a entrada: o acerto antes do teto zera, e a próxima errada volta a ser a primeira', async () => {
    const c = await novaConta();
    for (let i = 0; i < 9; i++) await usuarios.autenticar(c.email, 'errada');
    expect((await linha('entrada', c.id))?.erros).toBe(9);
    expect(await usuarios.autenticar(c.email, SENHA)).not.toBeNull();
    expect(await linha('entrada', c.id)).toBeNull();
    await usuarios.autenticar(c.email, 'errada');
    expect(await linha('entrada', c.id)).toMatchObject({ erros: 1, travada: false });
  });

  it('o cadastro entra logo depois sem deixar errada contada', async () => {
    const email = `nova-${sufixo()}@exemplo.com.br`;
    const r = (await auth.cadastro({ email, senha: SENHA })) as { ok: boolean; token?: string };
    expect(r.ok).toBe(true);
    expect(typeof r.token).toBe('string');
    const { rows } = await pool.query(`select id from usuario where email = $1`, [email]);
    expect(await linha('entrada', rows[0].id)).toBeNull();
  });

  it('a confirmação: 5 erradas em 15 minutos travam 15 minutos; a janela recomeça a conta; separada da entrada', async () => {
    const c = await novaConta();
    for (let i = 1; i <= 4; i++) expect(await usuarios.confirmarSenha(c.id, 'errada')).toEqual({ ok: false, travada: false, erros: i, travou: false });
    // 16 minutos sem errar: a próxima volta a ser a primeira
    await pool.query(`update senha_tentativa set ultimo_erro_em = now() - interval '16 minutes' where porta = 'confirmacao' and usuario_id = $1`, [c.id]);
    expect(await usuarios.confirmarSenha(c.id, 'errada')).toEqual({ ok: false, travada: false, erros: 1, travou: false });
    for (let i = 2; i <= 4; i++) await usuarios.confirmarSenha(c.id, 'errada');
    expect(await usuarios.confirmarSenha(c.id, 'errada')).toEqual({ ok: false, travada: false, erros: 5, travou: true });
    expect(travadaPor15(await linha('confirmacao', c.id))).toBe(true);

    // Travada: a certa é recusada sem conferir, com o prazo
    const conferidas = jest.spyOn(senhaDoModulo, 'conferirSenha');
    const travada = await usuarios.confirmarSenha(c.id, SENHA);
    expect(travada).toMatchObject({ ok: false, travada: true, travadaAte: expect.any(Date) });
    expect(conferidas.mock.calls.map((chamada) => chamada[1])).toEqual([expect.stringMatching(/^0{32}:0{128}$/)]);
    conferidas.mockRestore();
    const faltam = ((travada as { travadaAte: Date }).travadaAte.getTime() - Date.now()) / 60_000;
    expect(faltam).toBeGreaterThan(14);
    expect(faltam).toBeLessThanOrEqual(15);
    expect((await linha('confirmacao', c.id))?.erros).toBe(5);

    // A entrada não foi tocada: o login continua normal
    expect(await linha('entrada', c.id)).toBeNull();
    expect(await usuarios.autenticar(c.email, SENHA)).not.toBeNull();

    // Passados o prazo e a janela, a certa confere e zera
    await semear('confirmacao', c.id, 5, { travadaEmMin: -1, ultimoErroHaMin: 16 });
    expect(await usuarios.confirmarSenha(c.id, SENHA)).toEqual({ ok: true });
    expect(await linha('confirmacao', c.id)).toBeNull();

    // E a entrada travada não trava a confirmação de quem já está na sessão
    await semear('entrada', c.id, 10, { travadaEmMin: 15 });
    expect(await usuarios.autenticar(c.email, SENHA)).toBeNull();
    expect(await usuarios.confirmarSenha(c.id, SENHA)).toEqual({ ok: true });
  });

  it('a corrida: 20 tentativas ao mesmo tempo numa conta com 9 erradas reservam UMA vez, e a conta fica travada', async () => {
    const c = await novaConta();
    await semear('entrada', c.id, 9);
    const app = `orzuni-trava-${sufixo()}`;
    const corrida = new Pool({ connectionString: URL_PG, application_name: app, max: 25 });
    const segura = await pool.connect();
    try {
      await segura.query('begin');
      await segura.query(`select 1 from senha_tentativa where porta = 'entrada' and usuario_id = $1 for update`, [c.id]);
      const banco = { query: async (sql: string, p?: any[]) => (await corrida.query(sql, p)).rows };
      const vezes = Array.from({ length: 20 }, () => reservarTentativa(banco, 'entrada', c.id, REGUA_DA_ENTRADA));
      await naTrava(app, 20);
      await segura.query('commit');
      const r = await Promise.all(vezes);
      expect(r.filter((v) => v.reservou)).toEqual([{ reservou: true, erros: 10, travou: true }]);
      expect(r.filter((v) => !v.reservou)).toHaveLength(19);
      const l = await linha('entrada', c.id);
      expect(l?.erros).toBe(10);
      expect(travadaPor15(l)).toBe(true);
    } finally {
      segura.release();
      await corrida.end();
    }
    expect(await usuarios.autenticar(c.email, SENHA)).toBeNull();
  });

  it('a contraprova: o contador ingênuo (ler, conferir, gravar) deixa as 20 conferirem numa conta com 9 erradas', async () => {
    const c = await novaConta();
    await semear('entrada', c.id, 9);
    const app = `orzuni-ingenuo-${sufixo()}`;
    const corrida = new Pool({ connectionString: URL_PG, application_name: app, max: 25 });
    const segura = await pool.connect();
    let conferiram = 0;
    async function contadorIngenuo(): Promise<void> {
      const { rows } = await corrida.query(`select erros, travada_ate from senha_tentativa where porta = 'entrada' and usuario_id = $1`, [c.id]);
      const travada = rows[0]?.travada_ate && new Date(rows[0].travada_ate).getTime() > Date.now();
      if (travada || (rows[0]?.erros ?? 0) >= REGUA_DA_ENTRADA.erros) return;
      conferiram++; // aqui a senha seria conferida
      await corrida.query(`update senha_tentativa set erros = erros + 1 where porta = 'entrada' and usuario_id = $1`, [c.id]);
    }
    try {
      await segura.query('begin');
      await segura.query(`select 1 from senha_tentativa where porta = 'entrada' and usuario_id = $1 for update`, [c.id]);
      const todas = Array.from({ length: 20 }, () => contadorIngenuo());
      await naTrava(app, 20);
      await segura.query('commit');
      await Promise.all(todas);
    } finally {
      segura.release();
      await corrida.end();
    }
    expect(conferiram).toBe(20);
  });
});
