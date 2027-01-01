/**
 * OS AVISOS AO MISTER de ponta a ponta: o banco de verdade (Postgres), o vigia de verdade com o cardápio do iFood de
 * mentira, a rotina com o relógio na mão e a porta do Regem de mentira num servidor HTTP de verdade.
 *
 * Roda só com ORZUNI_TEST_PG_URL apontando um banco DESCARTÁVEL: o teste aplica as migrations de `database/` nele.
 */
import { randomBytes, randomUUID } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Pool } from 'pg';

import { EMPRESA, LIGACAO, problema, RegemDoMister } from '../../test/regem-do-mister';
import { cifrar } from '../common/cifra';
import { StoreService } from '../store/store.service';
import { VigiaService } from '../vigia/vigia.service';
import { PERMISSAO_DO_MISTER } from './avisos-ao-mister.regras';
import { AvisosAoMisterService } from './avisos-ao-mister.service';
import { ImportacaoRegemService } from './importacao-regem.service';
import { RegemCliqueService } from './regem-clique.service';

const URL_PG = process.env.ORZUNI_TEST_PG_URL;
const descrever = URL_PG ? describe : describe.skip;

const DMS_ID = 'https://id.exemplo/oidc';
const LEITURAS = ['catalogo.ler', 'catalogo.ifood.ler'];
const LOJA = '00000000-0000-4000-8000-0000000000a1';
const OUTRA = '00000000-0000-4000-8000-0000000000a2';
const MIN = 60_000;
const INICIO = Date.parse('2027-03-05T22:00:00.000Z');

type Prato = { pdv: string | null; pausado?: boolean; id?: string; nome?: string };

descrever('avisos ao Mister (Postgres)', () => {
  const ENV = ['AVISOS_AO_MISTER', 'ORZUNI_REGEM_CLIQUE', 'ORZUNI_REGEM_BASE', 'DMS_ID_EMISSOR', 'HUB_APLICATIVO', 'HUB_SEGREDO', 'ORZUNI_CIFRA_SEGREDO', 'DATABASE_URL'] as const;
  const antes = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));
  const regem = new RegemDoMister();
  const stores: StoreService[] = [];
  const contas: string[] = [];
  let pool: Pool;
  let agora: number;
  let tokens: string[];
  let api: ReturnType<typeof copiaDaApi>;

  /** Uma cópia da API, com o DMS ID de mentira (`t1`, `t2`…). O resto da rede vai de verdade ao Regem local. */
  function copiaDaApi() {
    const store = new StoreService();
    store.onModuleInit();
    stores.push(store);
    const clique = new RegemCliqueService(store, { ativasDoTenant: async () => [{ merchantId: 'm', nome: 'Loja' }] } as never);
    clique.buscar = (async (url: string, init: RequestInit) => {
      if (url !== `${DMS_ID}/token`) return fetch(url, init);
      tokens.push(new URLSearchParams(String(init.body)).get('scope') ?? '');
      return new Response(JSON.stringify({ access_token: `t${tokens.length}`, expires_in: 3600 }));
    }) as typeof fetch;
    const avisos = new AvisosAoMisterService(store, clique);
    avisos.agora = () => new Date(agora);
    return { store, clique, avisos };
  }

  /** O vigia de verdade lê o cardápio dado, na hora da prova. */
  async function varrer(merchant: string, pratos: Prato[]) {
    const items = pratos.map((p) => ({ id: p.id ?? `i-${p.pdv}`, name: p.nome ?? `Item ${p.pdv}`, externalCode: p.pdv, status: p.pausado ? 'UNAVAILABLE' : 'AVAILABLE' }));
    const ifood = { catalogs: async () => [{ catalogId: 'c' }], categories: async () => [{ items }], unsellable: async () => ({ categories: [] }) };
    const { alertas, estado } = await new VigiaService(ifood as never).varrer(merchant, await api.store.getEstado(merchant), agora);
    await api.store.setEstado(merchant, estado);
    await api.store.reconciliarAlertas(merchant, alertas.map((a) => ({ ...a, caiuEm: a.desde })));
    // a hora da leitura é a do banco: a prova põe a do relógio dela
    await pool.query(`update item_estado e set atualizado_em = $2 from conta_ifood c where c.id = e.conta_id and c.merchant_id = $1 and e.item_id = any($3::text[])`, [
      merchant,
      new Date(agora),
      items.map((i) => i.id),
    ]);
  }

  /** Uma conta com uma loja do iFood, ligada ao Regem pelo clique. */
  async function conta(o: { permissoes?: string[]; lojas?: Array<{ id: string; ligacao?: string }>; origem?: 'clique' | 'chave' } = {}) {
    const tenant = randomUUID();
    contas.push(tenant);
    const merchant = await lojaDoIfood(tenant);
    const lojas = o.lojas ?? [{ id: LOJA }];
    for (const l of lojas) {
      await pool.query(`insert into conexao_regem_ligacao (tenant_id, loja_regem_id, loja_regem_nome, ligacao_cifrada, permissoes) values ($1, $2, 'Loja', $3, $4)`, [
        tenant,
        l.id,
        cifrar(l.ligacao ?? LIGACAO),
        o.permissoes ?? [...LEITURAS, PERMISSAO_DO_MISTER],
      ]);
    }
    await pool.query(
      `insert into conexao_regem (tenant_id, base_url, token_cifrado, origem, loja_regem_id, ultimo_resumo) values ($1, $2, 'v1:x', $3, $4, '{"criados":3,"versao":"v1"}')`,
      [tenant, regem.api, o.origem ?? 'clique', o.origem === 'chave' ? null : lojas[0]!.id],
    );
    return { tenant, merchant };
  }

  async function lojaDoIfood(tenant: string, lojaNoRegem?: string): Promise<string> {
    const merchant = `m-${randomBytes(6).toString('hex')}`;
    const { rows } = await pool.query(`insert into conta_ifood (tenant_id, merchant_id, nome) values ($1, $2, 'Loja') returning id`, [tenant, merchant]);
    if (lojaNoRegem) {
      await pool.query(`insert into ligacao_dms (tenant_id, conta_id, aplicativo, produto, classe, segredo_hash, prefixo, conta_pede) values ($1, $2, 'app-regem', 'regem', 'dms', $3, 'dms_lg_orzuni_x', $4)`, [
        tenant,
        rows[0].id,
        randomUUID(),
        JSON.stringify({ loja_id: lojaNoRegem }),
      ]);
    }
    return merchant;
  }

  const resumo = async (tenant: string) => (await pool.query(`select ultimo_resumo from conexao_regem where tenant_id = $1`, [tenant])).rows[0].ultimo_resumo;
  const passa = (min: number) => {
    agora += min * MIN;
  };
  /** O tempo passa, o vigia lê e a rotina roda. */
  async function depoisDe(min: number, merchant: string, pratos: Prato[]) {
    passa(min);
    await varrer(merchant, pratos);
    await api.avisos.volta();
  }

  beforeAll(async () => {
    await regem.subir();
    Object.assign(process.env, {
      ORZUNI_REGEM_CLIQUE: 'true',
      ORZUNI_REGEM_BASE: regem.api,
      DMS_ID_EMISSOR: DMS_ID,
      HUB_APLICATIVO: 'app-orzuni-de-teste',
      HUB_SEGREDO: 'segredo-do-aplicativo-de-teste',
      ORZUNI_CIFRA_SEGREDO: 'segredo-de-teste-para-cifra-123456',
      DATABASE_URL: URL_PG,
    });
    pool = new Pool({ connectionString: URL_PG });
    const pasta = join(__dirname, '..', '..', 'database');
    for (const f of readdirSync(pasta).filter((n) => /^\d{3}_.*\.sql$/.test(n)).sort()) await pool.query(readFileSync(join(pasta, f), 'utf8'));
  });
  afterAll(async () => {
    for (const t of ['conexao_regem', 'conexao_regem_ligacao', 'conta_ifood']) await pool.query(`delete from ${t} where tenant_id = any($1::uuid[])`, [contas]);
    for (const s of stores) await (s as unknown as { pool?: Pool }).pool?.end();
    await pool.end();
    await regem.descer();
    for (const [k, v] of Object.entries(antes)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });
  beforeEach(async () => {
    process.env.AVISOS_AO_MISTER = '1';
    // a rotina olha todas as contas: cada prova começa sem a conexão da anterior
    await pool.query(`delete from conexao_regem where tenant_id = any($1::uuid[])`, [contas]);
    agora = INICIO;
    tokens = [];
    regem.chegou = [];
    regem.tortos = [];
    regem.responder = {};
    regem.agora = () => new Date(agora);
    regem.lojaId = LOJA;
    regem.lojaDaLigacao = {};
    api = copiaDaApi();
  });
  afterEach(() => expect(regem.tortos).toEqual([]));

  it('começa depois de 10 minutos, repete de hora em hora com o mesmo `desde` e encerra quando volta ao ar', async () => {
    const c = await conta();
    await varrer(c.merchant, [{ pdv: '1042', pausado: true, nome: 'X-Burger' }, { pdv: '7' }]);
    const fora: Prato[] = [{ pdv: '1042', pausado: true, nome: 'X-Burger' }, { pdv: '7' }];
    await depoisDe(10, c.merchant, fora);
    expect(regem.chegou).toEqual([]);

    await depoisDe(1, c.merchant, fora);
    expect(regem.chegou.map((x) => x.rota)).toEqual(['loja', 'propostas']);
    const primeiro = regem.chegou[1]!;
    expect(primeiro).toMatchObject({ ligacao: LIGACAO, token: 'Bearer t1' });
    expect(tokens).toEqual([PERMISSAO_DO_MISTER]);
    expect(primeiro.corpo).toMatchObject({ chave: `orzuni/item/${LOJA}/1042`, tipo: 'cardapio.item_fora_do_ar', empresa: EMPRESA, loja: LOJA });
    expect(primeiro.corpo.fatos.map((f: { valor: unknown }) => f.valor)).toEqual(['1042', 'X-Burger', new Date(INICIO).toISOString(), 'pausado']);

    for (let i = 0; i < 29; i++) await depoisDe(2, c.merchant, fora);
    expect(regem.envios()).toEqual(['aviso']);
    // a API reinicia no meio: o "desde quando" está no banco, e não anda
    api = copiaDaApi();
    await depoisDe(2, c.merchant, fora);
    expect(regem.envios()).toEqual(['aviso', 'aviso']);
    const segundo = regem.chegou[2]!.corpo;
    expect(segundo.chave).toBe(primeiro.corpo.chave);
    expect(segundo.fatos[2]).toMatchObject({ valor: new Date(INICIO).toISOString(), lido_em: new Date(agora).toISOString() });
    expect(segundo.numero).not.toBe(primeiro.corpo.numero);

    await depoisDe(2, c.merchant, [{ pdv: '1042' }, { pdv: '7' }]);
    await api.avisos.volta();
    expect(regem.envios()).toEqual(['aviso', 'aviso', 'encerrar resolvido']);
    expect(regem.chegou[3]!.corpo.chave).toBe(primeiro.corpo.chave);
    // o resumo da importação, na mesma coluna, não foi tocado
    const r = await resumo(c.tenant);
    expect(r).toMatchObject({ criados: 3, versao: 'v1' });
    expect(r.mister).toMatchObject({ lojas: { [LOJA]: { empresa: EMPRESA } }, abertas: {} });
    expect(r.mister.vez).toBeUndefined();

    // caiu de novo: a mesma chave, com o `desde` novo
    await depoisDe(2, c.merchant, fora);
    const caiu = new Date(agora).toISOString();
    await depoisDe(11, c.merchant, fora);
    expect(regem.chegou[4]!.corpo).toMatchObject({ chave: primeiro.corpo.chave, fatos: [{}, {}, { valor: caiu }, {}] });
  });

  it('o banco falhou na leitura do vigia e o estado recomeçou: o `desde` continua sendo a hora da queda', async () => {
    const c = await conta();
    await varrer(c.merchant, [{ pdv: '1', pausado: true }]);
    passa(20);
    const getEstado = api.store.getEstado.bind(api.store);
    api.store.getEstado = async () => new Map();
    await varrer(c.merchant, [{ pdv: '1', pausado: true }]);
    api.store.getEstado = getEstado;
    await api.avisos.volta();
    expect(regem.chegou[1]!.corpo.fatos[2].valor).toBe(new Date(INICIO).toISOString());
  });

  it('a rede cai no encerrar: a volta seguinte encerra, mesmo com a API reiniciada', async () => {
    const c = await conta();
    await varrer(c.merchant, [{ pdv: '1', pausado: true }]);
    await depoisDe(11, c.merchant, [{ pdv: '1', pausado: true }]);
    regem.responder.encerrar = () => 'cai';
    await depoisDe(2, c.merchant, [{ pdv: '1' }]);
    expect(regem.envios()).toEqual(['aviso', 'encerrar resolvido']);

    regem.responder = {};
    api = copiaDaApi();
    await depoisDe(2, c.merchant, [{ pdv: '1' }]);
    await depoisDe(2, c.merchant, [{ pdv: '1' }]);
    expect(regem.envios()).toEqual(['aviso', 'encerrar resolvido', 'encerrar resolvido']);
  });

  it('a resposta do primeiro aviso se perde: repete com a mesma chave, e encerra o que talvez entrou', async () => {
    const c = await conta();
    await varrer(c.merchant, [{ pdv: '1', pausado: true }]);
    let durante: unknown;
    regem.responder.propostas = async () => {
      durante ??= (await resumo(c.tenant)).mister.abertas;
      return 'cai' as const;
    };
    await depoisDe(11, c.merchant, [{ pdv: '1', pausado: true }]);
    // anotado antes de mandar: a API que cai no meio do envio ainda sabe o que encerrar
    expect(durante).toEqual({ [`orzuni/item/${LOJA}/1`]: { loja: LOJA, desde: new Date(INICIO).toISOString(), enviadaEm: null } });
    await depoisDe(2, c.merchant, [{ pdv: '1', pausado: true }]);
    await depoisDe(2, c.merchant, []); // cardápio vazio não é leitura: nada muda
    await depoisDe(2, c.merchant, [{ pdv: '2' }]); // saiu do cardápio
    expect(regem.envios()).toEqual(['aviso', 'aviso', 'aviso', 'encerrar cancelado']);
  });

  it('com a leitura do vigia parada, não manda nem encerra', async () => {
    const c = await conta();
    await varrer(c.merchant, [{ pdv: '1', pausado: true }]);
    await depoisDe(11, c.merchant, [{ pdv: '1', pausado: true }]);
    passa(61);
    await api.avisos.volta();
    expect(regem.envios()).toEqual(['aviso']);
  });

  it('403 permissão retirada: para na hora e apaga a fila, até um clique novo', async () => {
    const c = await conta();
    const fora: Prato[] = [{ pdv: '1', pausado: true }, { pdv: '2', pausado: true }];
    await varrer(c.merchant, fora);
    await depoisDe(11, c.merchant, fora);
    expect(regem.envios()).toEqual(['aviso', 'aviso']);
    regem.responder.propostas = () => problema(403, 'permissao-retirada');
    await depoisDe(61, c.merchant, fora);
    expect(regem.envios()).toHaveLength(3);
    expect((await resumo(c.tenant)).mister).toEqual({ lojas: { [LOJA]: { parado: { motivo: 'permissao-retirada', em: new Date(agora).toISOString() } } }, abertas: {} });
    expect(await api.avisos.situacao(c.tenant)).toBe('sem_permissao');

    regem.responder = {};
    for (let i = 0; i < 5; i++) await depoisDe(60, c.merchant, fora);
    expect(regem.envios()).toHaveLength(3);
  });

  it('a ligação que não vale mais, ou que não abre com a chave de agora, para e aparece na tela', async () => {
    const c = await conta();
    const torta = await conta();
    await pool.query(`update conexao_regem_ligacao set ligacao_cifrada = 'v1:nao:abre:mais' where tenant_id = $1`, [torta.tenant]);
    regem.responder.propostas = () => problema(401, 'ligacao-invalida');
    for (const min of [0, 11, 120]) {
      passa(min);
      for (const m of [c.merchant, torta.merchant]) await varrer(m, [{ pdv: '1', pausado: true }]);
      await api.avisos.volta();
    }
    expect(regem.envios()).toEqual(['aviso']);
    for (const { tenant } of [c, torta]) expect(await api.avisos.situacao(tenant)).toBe('parados');
  });

  it('404 sem o nome do problema: só no dia seguinte; com o nome, lê a loja de novo antes', async () => {
    const c = await conta();
    const fora: Prato[] = [{ pdv: '1', pausado: true }];
    await varrer(c.merchant, fora);
    regem.responder.propostas = () => ({ status: 404, corpo: {} });
    await depoisDe(11, c.merchant, fora);
    for (let i = 0; i < 23; i++) await depoisDe(60, c.merchant, fora);
    expect(regem.envios()).toEqual(['aviso']);
    regem.responder.propostas = () => problema(404, 'nao-encontrado');
    await depoisDe(61, c.merchant, fora);
    await depoisDe(24 * 60 + 1, c.merchant, fora);
    expect(regem.chegou.map((x) => x.rota)).toEqual(['loja', 'propostas', 'propostas', 'loja', 'propostas']);
  });

  it('429: espera o que o Regem pediu, também para encerrar', async () => {
    const c = await conta();
    await varrer(c.merchant, [{ pdv: '1', pausado: true }]);
    regem.responder.propostas = () => problema(429, 'limite-de-chamadas', { 'retry-after': '900' });
    await depoisDe(11, c.merchant, [{ pdv: '1', pausado: true }]);
    await depoisDe(8, c.merchant, [{ pdv: '1' }]);
    expect(regem.envios()).toEqual(['aviso']);
    await depoisDe(8, c.merchant, [{ pdv: '1' }]);
    expect(regem.envios()).toEqual(['aviso', 'encerrar resolvido']);
  });

  it('o corpo recusado não vai de novo, e os outros itens seguem', async () => {
    const c = await conta();
    const fora: Prato[] = [{ pdv: '1', pausado: true }, { pdv: '2', pausado: true }];
    await varrer(c.merchant, fora);
    regem.responder.propostas = (x) => (x.corpo.chave.endsWith('/1') ? problema(422, 'regra-invalida') : undefined);
    await depoisDe(11, c.merchant, fora);
    await depoisDe(61, c.merchant, fora);
    expect(regem.chegou.slice(1).map((x) => x.corpo.chave.split('/').pop())).toEqual(['1', '2', '2']);
  });

  it('o token recusado é trocado uma vez, com assinatura nova', async () => {
    const c = await conta();
    await varrer(c.merchant, [{ pdv: '1', pausado: true }]);
    regem.responder.propostas = (x) => (x.token === 'Bearer t1' ? problema(401, 'token-invalido') : undefined);
    await depoisDe(11, c.merchant, [{ pdv: '1', pausado: true }]);
    expect(regem.chegou.slice(1).map((x) => x.token)).toEqual(['Bearer t1', 'Bearer t2']);
    expect(Object.values<any>((await resumo(c.tenant)).mister.abertas)[0].enviadaEm).toBe(new Date(agora).toISOString());
  });

  it('sem a permissão, ou pela chave colada, nada sai; a ligação continua valendo', async () => {
    const sem = await conta({ permissoes: LEITURAS });
    const pelaChave = await conta({ origem: 'chave' });
    for (const min of [0, 11]) {
      passa(min);
      for (const m of [sem.merchant, pelaChave.merchant]) await varrer(m, [{ pdv: '1', pausado: true }]);
      await api.avisos.volta();
    }
    expect(regem.chegou).toEqual([]);
    expect(tokens).toEqual([]);
    expect(await api.avisos.situacao(sem.tenant)).toBe('sem_permissao');
    expect(await api.avisos.situacao(pelaChave.tenant)).toBeUndefined();
  });

  it('duas lojas na conta: cada uma com a loja do Regem dela e a própria chave; a que não diz qual é fica de fora', async () => {
    const ligacaoDaOutra = `dms_lg_regem_${randomBytes(32).toString('base64url')}_abcdef`;
    regem.lojaDaLigacao = { [LIGACAO]: LOJA, [ligacaoDaOutra]: OUTRA };
    const c = await conta({ lojas: [{ id: LOJA }, { id: OUTRA, ligacao: ligacaoDaOutra }] });
    const daLoja = await lojaDoIfood(c.tenant, LOJA);
    const daOutra = await lojaDoIfood(c.tenant, OUTRA);
    for (const min of [0, 11]) {
      passa(min);
      for (const m of [c.merchant, daLoja, daOutra]) await varrer(m, [{ pdv: '1', pausado: true }]);
      await api.avisos.volta();
    }
    expect(regem.chegou.filter((x) => x.rota === 'propostas').map((x) => [x.corpo.chave, x.corpo.loja, x.ligacao])).toEqual([
      [`orzuni/item/${LOJA}/1`, LOJA, LIGACAO],
      [`orzuni/item/${OUTRA}/1`, OUTRA, ligacaoDaOutra],
    ]);
  });

  it('a loja do iFood saiu da conta, ou a conexão passou a ser pela chave: encerra o que estava aberto', async () => {
    const c = await conta();
    const outra = await conta();
    for (const min of [0, 11]) {
      passa(min);
      for (const m of [c.merchant, outra.merchant]) await varrer(m, [{ pdv: '1', pausado: true }]);
      await api.avisos.volta();
    }
    expect(regem.envios()).toEqual(['aviso', 'aviso']);
    await pool.query(`update conta_ifood set status = 'revoked' where tenant_id = $1`, [c.tenant]);
    const importacao = new ImportacaoRegemService(api.store, {} as never, {} as never, api.clique);
    Object.assign(importacao, { buscar: async () => ({ produtos: [] }) });
    await importacao.conectar(outra.tenant, 'rgm_it_chave-colada-de-teste');
    await api.avisos.volta();
    await api.avisos.volta();
    expect(regem.envios().slice(2)).toEqual(['encerrar cancelado', 'encerrar cancelado']);
  });

  it('a importação e a troca de loja conservam o que foi mandado, e nada disso vai para a tela', async () => {
    const c = await conta({ lojas: [{ id: LOJA }, { id: OUTRA }] });
    await varrer(c.merchant, [{ pdv: '1', pausado: true }]);
    await depoisDe(11, c.merchant, [{ pdv: '1', pausado: true }]);
    const { abertas } = (await resumo(c.tenant)).mister;
    expect(Object.keys(abertas)).toEqual([`orzuni/item/${LOJA}/1`]);

    const lojas = { ativasDoTenant: async () => [{ merchantId: c.merchant, nome: 'Loja' }] };
    const importacao = new ImportacaoRegemService(api.store, lojas as never, { cardapio: async () => [] } as never, api.clique);
    await pool.query(`update conexao_regem set token_cifrado = $2 where tenant_id = $1`, [c.tenant, cifrar(LIGACAO)]);
    Object.assign(importacao, { buscar: async () => ({ versao: 'v2', produtos: [] }) });
    await importacao.importar(c.tenant);
    expect(await resumo(c.tenant)).toMatchObject({ criados: 0, versao: 'v2', mister: { abertas } });
    expect((await importacao.status(c.tenant)).ultimoResumo).toEqual({ criados: 0, jaExistiam: 0, semCodigo: 0, semPrecoIfoodOuNoIfood: 0, falhas: [] });

    await api.clique.escolher(c.tenant, OUTRA);
    expect(Object.keys(await resumo(c.tenant))).toEqual(['mister']);
    expect((await importacao.status(c.tenant)).ultimoResumo).toBeUndefined();
    // a loja em uso é outra: o aviso da de antes é encerrado, e o da nova nasce com a chave dela
    regem.responder.loja = () => ({ status: 200, corpo: { empresa_id: EMPRESA, loja_id: OUTRA } });
    await depoisDe(2, c.merchant, [{ pdv: '1', pausado: true }]);
    expect(regem.chegou.filter((x) => x.rota !== 'loja').map((x) => `${x.rota} ${x.corpo.chave}`)).toEqual([
      `propostas orzuni/item/${LOJA}/1`,
      `encerrar orzuni/item/${LOJA}/1`,
      `propostas orzuni/item/${OUTRA}/1`,
    ]);
  });

  it('o clique novo tira a parada e a espera, e conserva só o que falta encerrar', async () => {
    const c = await conta();
    const abertas = { [`orzuni/item/${LOJA}/1`]: { loja: LOJA, desde: new Date(INICIO).toISOString(), enviadaEm: null } };
    const ligar = () =>
      (api.clique as unknown as { guardar: (t: string, a: string, l: unknown[]) => Promise<unknown> }).guardar(c.tenant, regem.api, [{ lojaId: LOJA, nome: 'Loja', ligacao: LIGACAO, prefixo: null, permissoes: [...LEITURAS, PERMISSAO_DO_MISTER] }]);
    const mister = { lojas: { [LOJA]: { parado: { motivo: 'ligacao-suspensa', em: new Date(agora).toISOString() } } }, abertas, vez: 'x', vezAte: '2099' };
    await pool.query(`update conexao_regem set ultimo_resumo = ultimo_resumo || $2::jsonb where tenant_id = $1`, [c.tenant, JSON.stringify({ mister })]);
    expect(await api.avisos.situacao(c.tenant)).toBe('parados');
    await ligar();
    expect(await resumo(c.tenant)).toEqual({ criados: 3, versao: 'v1', mister: { abertas } });
    expect(await api.avisos.situacao(c.tenant)).toBe('ligados');
    await varrer(c.merchant, [{ pdv: '1' }]);
    await api.avisos.volta();
    expect(regem.envios()).toEqual(['encerrar resolvido']);
    await ligar();
    expect(await resumo(c.tenant)).toEqual({ criados: 3, versao: 'v1' });
  });

  it('clique novo no meio do envio: a volta velha não grava a parada nem apaga o que talvez entrou', async () => {
    const c = await conta();
    await varrer(c.merchant, [{ pdv: '1', pausado: true }]);
    regem.responder.propostas = async () => {
      await (api.clique as unknown as { guardar: (t: string, a: string, l: unknown[]) => Promise<unknown> }).guardar(c.tenant, regem.api, [{ lojaId: LOJA, nome: 'Loja', ligacao: LIGACAO, prefixo: null, permissoes: [...LEITURAS, PERMISSAO_DO_MISTER] }]);
      return problema(401, 'ligacao-invalida');
    };
    await depoisDe(11, c.merchant, [{ pdv: '1', pausado: true }]);
    expect(await api.avisos.situacao(c.tenant)).toBe('ligados');
    regem.responder = {};
    await depoisDe(2, c.merchant, [{ pdv: '1' }]);
    expect(regem.envios()).toEqual(['aviso', 'encerrar resolvido']);
  });

  it('duas cópias da API ao mesmo tempo: um aviso só', async () => {
    const c = await conta();
    await varrer(c.merchant, [{ pdv: '1', pausado: true }]);
    passa(11);
    await varrer(c.merchant, [{ pdv: '1', pausado: true }]);
    await Promise.all([api.avisos.volta(), copiaDaApi().avisos.volta()]);
    expect(regem.envios()).toEqual(['aviso']);

    // na repetição, a outra cópia roda inteira enquanto o Regem ainda não respondeu à primeira
    let cruzou = 0;
    regem.responder.propostas = async () => {
      if (++cruzou === 1) await copiaDaApi().avisos.volta();
      return undefined;
    };
    await depoisDe(60, c.merchant, [{ pdv: '1', pausado: true }]);
    expect(cruzou).toBe(1);
    expect(regem.envios()).toEqual(['aviso', 'aviso']);
  });

  it('a falha de uma conta não para as outras', async () => {
    const ruim = await conta();
    const boa = await conta();
    for (const m of [ruim.merchant, boa.merchant]) await varrer(m, [{ pdv: '1', pausado: true }]);
    passa(11);
    for (const m of [ruim.merchant, boa.merchant]) await varrer(m, [{ pdv: '1', pausado: true }]);
    const ler = api.store.itensDoVigia.bind(api.store);
    api.store.itensDoVigia = async (m) => {
      if (m === ruim.merchant) throw new Error('o banco caiu');
      return ler(m);
    };
    await api.avisos.volta();
    expect(regem.envios()).toEqual(['aviso']);
  });

  it('com a chave do produto desligada: nada sai, nada é lido, e o clique pede só as duas leituras', async () => {
    const c = await conta();
    await varrer(c.merchant, [{ pdv: '1', pausado: true }]);
    passa(11);
    await varrer(c.merchant, [{ pdv: '1', pausado: true }]);
    const pedidos: string[] = [];
    const rede = api.clique.buscar;
    api.clique.buscar = (async (url: string, init: RequestInit) => {
      if (!url.endsWith('/autorizacao/pedido')) return rede(url, init);
      pedidos.push(JSON.parse(String(init.body)).scope);
      return new Response(JSON.stringify({ request_uri: `urn:ietf:params:oauth:request_uri:rgm_${'B'.repeat(43)}` }), { status: 201 });
    }) as typeof fetch;
    const dono = { id: randomUUID(), tenant: c.tenant, email: 'dono@exemplo.com.br' };
    const consultas = jest.spyOn(api.store, 'query');

    delete process.env.AVISOS_AO_MISTER;
    await api.avisos.agendada();
    await api.avisos.volta();
    expect(await api.avisos.situacao(c.tenant)).toBeUndefined();
    expect(consultas).not.toHaveBeenCalled();
    expect(regem.chegou).toEqual([]);

    // sem o usuário no banco, o pedido não é guardado: aqui só importa o que foi ao Regem
    consultas.mockResolvedValue([]);
    await api.clique.iniciar(dono);
    process.env.AVISOS_AO_MISTER = '1';
    await api.clique.iniciar(dono);
    expect(pedidos).toEqual(['catalogo.ler catalogo.ifood.ler', `catalogo.ler catalogo.ifood.ler ${PERMISSAO_DO_MISTER}`]);
  });
});
