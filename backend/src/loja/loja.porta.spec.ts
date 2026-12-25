/**
 * Pausa da LOJA inteira no iFood, pela porta MCP (F5 do Regem) e pela tela. O que o build não cobre: a hora que SAI (o
 * relógio da loja, sem fuso), a hora que VOLTA (com o deslocamento), a conferência do que ficou gravado, o início que já
 * passou (400), a regra de duração, a pausa sobreposta no 409 e o remover idempotente.
 *
 * O iFood daqui é de mentira, sem rede: guarda o que RECEBE e devolve o que GRAVARIA (o relógio do texto, sem o fuso,
 * que ele descarta). Nunca o eco: era o eco de um texto com "Z" que fazia a pausa três horas atrasada parecer certa.
 */
import { Logger } from '@nestjs/common';
import { LojaService } from './loja.service';

type Pausa = { description: string; start: string; end: string };

class IfoodFalso {
  /** O que chegou no POST, como chegou. */
  readonly recebidas: Pausa[] = [];
  /** O que ficou gravado: só o relógio. */
  readonly gravadas: Array<Pausa & { id: string }> = [];
  /** As próximas respostas de recusa do POST; vazia, ele aceita. */
  recusas: Array<{ status: number; data: unknown }> = [];
  /** Segundos que este iFood soma ao gravar. */
  soma = 0;
  /** O que ele escreve depois da hora ao devolver (o exemplo da documentação traz um "Z"). */
  sufixo = '';
  /** O 201 traz a pausa inteira, como a documentação mostra, ou só o id. */
  respostaCompleta = true;

  constructor(private readonly uf: string) {}

  private gravar(texto: string): string {
    const semFuso = texto.replace(/(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?$/i, '');
    return new Date(Date.parse(`${semFuso}Z`) + this.soma * 1000).toISOString().slice(0, 19) + this.sufixo;
  }

  detalhe = jest.fn(async (_m: string): Promise<any> => ({ id: 'm1', name: 'Loja de Teste', address: { state: this.uf } }));
  status = jest.fn(async (_m: string): Promise<any[]> => []);
  interrupcoes = jest.fn(async (_m: string): Promise<any[]> => [...this.gravadas]);
  removerInterrupcao = jest.fn(async (_m: string, _id: string): Promise<{ status: number; data: any }> => ({ status: 204, data: null }));
  criarInterrupcao = jest.fn(async (_m: string, b: Pausa): Promise<{ status: number; data: any }> => {
    this.recebidas.push(b);
    const recusa = this.recusas.shift();
    if (recusa) return recusa;
    const pausa = { id: `int-${9 + this.gravadas.length}`, description: b.description, start: this.gravar(b.start), end: this.gravar(b.end) };
    this.gravadas.push(pausa);
    return { status: 201, data: this.respostaCompleta ? pausa : { id: pausa.id } };
  });
}

function montar(uf = 'SP') {
  const ifood = new IfoodFalso(uf);
  return { ifood, loja: new LojaService(ifood as never) };
}

const nuncaResponde = () => new Promise<never>(() => undefined);

/** O iFood lento: responde isto depois de `ms`. */
async function depoisDe<T>(ms: number, resposta: T): Promise<T> {
  await new Promise((ok) => setTimeout(ok, ms));
  return resposta;
}

/** Espera a chamada com o relógio de mentira andando, e diz quanto ela levou. */
async function andando<T>(chamada: Promise<T>): Promise<{ r: T; levou: number }> {
  const comeco = Date.now();
  let levou = -1;
  const r = chamada.finally(() => (levou = Date.now() - comeco));
  for (let i = 0; levou < 0 && i < 600; i++) await jest.advanceTimersByTimeAsync(100);
  if (levou < 0) throw new Error('a chamada não terminou em 60 s');
  return { r: await r, levou };
}

// A pausa do Regem: das 18:00:01 de 24/12 às 00:30 de 25/12 em São Paulo, mandada em UTC (Date.toISOString()).
const INICIO = '2026-12-24T21:00:01.000Z';
const FIM = '2026-12-25T03:30:00.000Z';

let avisos: jest.SpyInstance;

beforeEach(() => {
  jest.useFakeTimers({ now: Date.parse('2026-12-24T21:00:03.400Z') }); // dois segundos depois do início pedido
  avisos = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
});

afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

describe('LojaService.pausarLojaPorta — o que sai para o iFood', () => {
  it('o instante em UTC vira a hora da loja, sem fuso; volta com o deslocamento e confere', async () => {
    const { ifood, loja } = montar('SP');
    const r = await loja.pausarLojaPorta('m1', { inicio: INICIO, fim: FIM, descricao: 'Pico' });
    expect(ifood.recebidas).toEqual([{ description: 'Pico', start: '2026-12-24T18:00:01', end: '2026-12-25T00:30:00' }]);
    expect(r).toEqual({
      situacao: 'aplicado',
      dados: { interrupcao_id: 'int-9', inicio: '2026-12-24T18:00:01-03:00', fim: '2026-12-25T00:30:00-03:00', confere: true, descricao: 'Pico' },
    });
    expect(avisos).not.toHaveBeenCalled();
  });

  it('loja do Amazonas: uma hora a menos, e o fim cai no dia anterior', async () => {
    const { ifood, loja } = montar('AM');
    const r = await loja.pausarLojaPorta('m1', { inicio: INICIO, fim: FIM });
    expect(ifood.recebidas).toEqual([{ description: 'Pausa', start: '2026-12-24T17:00:01', end: '2026-12-24T23:30:00' }]);
    expect(r.dados).toMatchObject({ inicio: '2026-12-24T17:00:01-04:00', fim: '2026-12-24T23:30:00-04:00' });
  });

  it.each(['SP', 'AM', 'AC'])('o que volta é o mesmo instante que foi pedido, sem depender do fuso de quem lê (%s)', async (uf) => {
    const { loja } = montar(uf);
    const { dados } = await loja.pausarLojaPorta('m1', { inicio: INICIO, fim: FIM });
    const [naLista] = await loja.interrupcoes('m1');
    for (const p of [dados as { inicio: string; fim: string }, naLista]) {
      // sem o deslocamento escrito, o Date.parse leria a hora no fuso da máquina: em UTC, a pausa errada parecia certa
      expect([p.inicio, p.fim]).toEqual([expect.stringMatching(/-0[345]:00$/), expect.stringMatching(/-0[345]:00$/)]);
      expect([Date.parse(p.inicio), Date.parse(p.fim)]).toEqual([Date.parse(INICIO), Date.parse(FIM)]);
    }
  });

  it('texto sem fuso já é a hora da loja e passa igual', async () => {
    const { ifood, loja } = montar('AM');
    const r = await loja.pausarLojaPorta('m1', { inicio: '2026-12-24T18:00:01', fim: '2026-12-25T00:30:00' });
    expect(ifood.recebidas[0]).toMatchObject({ start: '2026-12-24T18:00:01', end: '2026-12-25T00:30:00' });
    expect(r.dados).toMatchObject({ inicio: '2026-12-24T18:00:01-04:00', fim: '2026-12-25T00:30:00-04:00' });
  });

  it('descrição vazia vira "Pausa"', async () => {
    const { ifood, loja } = montar();
    await loja.pausarLojaPorta('m1', { inicio: INICIO, fim: FIM, descricao: '  ' });
    expect(ifood.recebidas[0].description).toBe('Pausa');
  });
});

describe('LojaService — o fuso da loja, pela UF do cadastro', () => {
  it('é lido uma vez: a segunda pausa e a lista não voltam ao cadastro', async () => {
    const { ifood, loja } = montar('AM');
    await loja.pausarLojaPorta('m1', { inicio: INICIO, fim: FIM });
    await loja.pausarLojaPorta('m1', { inicio: INICIO, fim: FIM });
    await loja.interrupcoes('m1');
    expect(ifood.detalhe).toHaveBeenCalledTimes(1);
    expect(ifood.recebidas).toHaveLength(2);
  });

  it('cada loja tem o seu', async () => {
    const { ifood, loja } = montar();
    ifood.detalhe.mockImplementation(async (m: string) => ({ address: { state: m === 'm2' ? 'AC' : 'SP' } }));
    await loja.pausarLojaPorta('m1', { inicio: INICIO, fim: FIM });
    await loja.pausarLojaPorta('m2', { inicio: INICIO, fim: FIM });
    expect(ifood.recebidas.map((p) => p.start)).toEqual(['2026-12-24T18:00:01', '2026-12-24T16:00:01']);
  });

  it('o painel já lê o cadastro: devolve o fuso e deixa guardado para a pausa', async () => {
    const { ifood, loja } = montar('AM');
    expect((await loja.painel('m1')).detalhe).toMatchObject({ nome: 'Loja de Teste', fuso: 'America/Manaus' });
    await loja.pausarLojaPorta('m1', { inicio: INICIO, fim: FIM });
    expect(ifood.recebidas[0].start).toBe('2026-12-24T17:00:01');
    expect(ifood.detalhe).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['sem endereço', undefined],
    ['com a UF vazia', { state: '' }],
    ['com uma UF que não existe', { state: 'XX' }],
  ])('o cadastro %s: vale o horário de Brasília, só suposto (confere=null), e o log diz', async (_, address) => {
    const { ifood, loja } = montar();
    ifood.detalhe.mockResolvedValue({ address });
    const r = await loja.pausarLojaPorta('m1', { inicio: INICIO, fim: FIM });
    expect(ifood.recebidas[0].start).toBe('2026-12-24T18:00:01');
    expect(r).toMatchObject({ situacao: 'aplicado', dados: { interrupcao_id: 'int-9', inicio: '2026-12-24T18:00:01-03:00', confere: null } });
    expect(avisos).toHaveBeenCalledWith(expect.stringContaining('sem UF conhecida'));
  });

  it.each([
    ['dá erro', () => Promise.reject(new Error('sem rede'))],
    ['não vem (o iFood não respondeu 200)', () => Promise.resolve(null)],
    ['não responde', nuncaResponde],
  ])('o cadastro que %s não derruba a pausa: vale o horário de Brasília, e a próxima lê de novo', async (_, falha) => {
    const { ifood, loja } = montar('AM');
    ifood.detalhe.mockImplementationOnce(falha);
    const { r, levou } = await andando(loja.pausarLojaPorta('m1', { inicio: INICIO, fim: FIM }));
    // o iFood gravou o que foi enviado, mas às 18:00:01 do Amazonas a pausa começa uma hora depois da pedida: não confere
    expect(r).toMatchObject({ situacao: 'aplicado', dados: { inicio: '2026-12-24T18:00:01-03:00', confere: null } });
    expect(levou).toBeLessThanOrEqual(3_000);
    expect(avisos).toHaveBeenCalledWith(expect.stringContaining('não li o cadastro'));
    const { dados } = await loja.pausarLojaPorta('m1', { inicio: INICIO, fim: FIM });
    expect(dados).toMatchObject({ inicio: '2026-12-24T17:00:01-04:00' });
  });

  it('com o fuso só suposto, o iFood gravar outro horário continua sendo confere=false', async () => {
    const { ifood, loja } = montar('SP');
    ifood.detalhe.mockResolvedValue(null);
    ifood.soma = 3 * 3600;
    const { dados } = await loja.pausarLojaPorta('m1', { inicio: INICIO, fim: FIM });
    expect(dados).toMatchObject({ inicio: '2026-12-24T21:00:01-03:00', confere: false });
  });

  describe.each([
    ['fora do ar', () => Promise.reject(new Error('sem rede'))],
    ['sem a UF', () => Promise.resolve({ address: {} })],
  ])('vencida a validade com o cadastro %s', (_, leitura) => {
    it.each([
      ['a hora continua a do Amazonas', 'AM', '2026-12-26T17:00:00-04:00', null],
      ['e a da Bahia continua dando para conferir', 'BA', '2026-12-26T18:00:00-03:00', true],
    ])('segue o último fuso lido: %s', async (_nome, uf, inicio, confere) => {
      const { ifood, loja } = montar(uf);
      await loja.interrupcoes('m1');
      jest.setSystemTime(Date.parse('2026-12-26T21:00:00Z'));
      ifood.detalhe.mockImplementation(leitura);
      const { dados } = await loja.pausarLojaPorta('m1', { inicio: '2026-12-26T21:00:00Z', fim: '2026-12-26T22:00:00Z' });
      expect(ifood.detalhe).toHaveBeenCalledTimes(2);
      expect(ifood.recebidas[0].start).toBe(inicio.slice(0, 19));
      expect(dados).toMatchObject({ inicio, confere });
    });
  });
});

describe('LojaService.interrupcoes — o que volta da lista', () => {
  it.each([
    ['SP', '-03:00'],
    ['AM', '-04:00'],
    ['AC', '-05:00'],
  ])('a hora crua do iFood volta com o deslocamento da loja (%s: %s)', async (uf, deslocamento) => {
    const { ifood, loja } = montar(uf);
    ifood.gravadas.push({ id: 'int-5', description: 'Feriado', start: '2026-12-24T18:00:01', end: '2026-12-25T00:30:00' });
    expect(await loja.interrupcoes('m1')).toEqual([
      { id: 'int-5', descricao: 'Feriado', inicio: `2026-12-24T18:00:01${deslocamento}`, fim: `2026-12-25T00:30:00${deslocamento}` },
    ]);
  });

  it('com um "Z" no fim, o relógio continua sendo o da loja; hora ilegível segue como veio', async () => {
    const { ifood, loja } = montar('SP');
    ifood.gravadas.push({ id: 'int-5', description: '', start: '2026-12-24T18:00:01Z', end: 'sem fim' });
    expect(await loja.interrupcoes('m1')).toEqual([{ id: 'int-5', descricao: '', inicio: '2026-12-24T18:00:01-03:00', fim: 'sem fim' }]);
  });
});

describe('LojaService.pausarLojaPorta — a conferência do que ficou gravado', () => {
  it('o iFood gravou três horas depois: confere=false com o horário gravado, aviso no log, e nada é desfeito', async () => {
    const { ifood, loja } = montar('SP');
    ifood.soma = 3 * 3600;
    const r = await loja.pausarLojaPorta('m1', { inicio: INICIO, fim: FIM, descricao: 'Pico' });
    expect(r).toEqual({
      situacao: 'aplicado',
      dados: { interrupcao_id: 'int-9', inicio: '2026-12-24T21:00:01-03:00', fim: '2026-12-25T03:30:00-03:00', confere: false, descricao: 'Pico' },
    });
    expect(avisos).toHaveBeenCalledWith(expect.stringMatching(/gravou a pausa int-9 de 2026-12-24T21:00:01 .* enviado foi de 2026-12-24T18:00:01/));
    expect(ifood.criarInterrupcao).toHaveBeenCalledTimes(1);
    expect(ifood.removerInterrupcao).not.toHaveBeenCalled();
  });

  // O fuso sai da UF, e o iFood não informa o que a loja tem lá. A do Norte cadastrada nele no relógio de Brasília grava
  // igualzinho o que foi enviado, com a pausa começando uma hora antes ou depois: só onde os dois relógios são um dá para dizer true.
  it.each([
    [null, 'AC AM RR RO MT MS'],
    [true, 'AL AP BA CE DF ES GO MA MG PA PB PE PI PR RJ RN RS SC SE SP TO'],
  ])('gravado igual ao enviado: confere=%s em %s', async (confere, ufs) => {
    for (const uf of ufs.split(' ')) {
      const { dados } = await montar(uf).loja.pausarLojaPorta('m1', { inicio: INICIO, fim: FIM });
      expect([uf, dados!.confere]).toEqual([uf, confere]);
    }
  });

  it('fora do relógio de Brasília, o iFood gravar outro horário continua sendo confere=false', async () => {
    const { ifood, loja } = montar('AM');
    ifood.soma = 3600;
    const { dados } = await loja.pausarLojaPorta('m1', { inicio: INICIO, fim: FIM });
    expect(dados).toMatchObject({ inicio: '2026-12-24T18:00:01-04:00', confere: false });
  });

  it.each([
    ['o início', '2026-12-24T21:00:01', '2026-12-25T00:30:00'],
    ['o fim', '2026-12-24T18:00:01', '2026-12-25T03:30:00'],
  ])('só %s em outro horário também é confere=false', async (_, start, end) => {
    const { ifood, loja } = montar('SP');
    ifood.criarInterrupcao.mockResolvedValue({ status: 201, data: { id: 'int-9', start, end } });
    const r = await loja.pausarLojaPorta('m1', { inicio: INICIO, fim: FIM });
    expect(r.dados).toMatchObject({ inicio: `${start}-03:00`, fim: `${end}-03:00`, confere: false });
  });

  it('a folga é de um minuto: 60 s a mais conferem, 61 s não', async () => {
    for (const [soma, confere] of [[60, true], [-60, true], [61, false], [-61, false]] as const) {
      const { ifood, loja } = montar('SP');
      ifood.soma = soma;
      const r = await loja.pausarLojaPorta('m1', { inicio: INICIO, fim: FIM });
      expect([soma, r.dados!.confere]).toEqual([soma, confere]);
    }
  });

  it('a resposta com um "Z" no fim, como no exemplo da documentação, continua sendo a hora da loja', async () => {
    const { ifood, loja } = montar('SP');
    ifood.sufixo = 'Z';
    const r = await loja.pausarLojaPorta('m1', { inicio: INICIO, fim: FIM });
    expect(r.dados).toMatchObject({ inicio: '2026-12-24T18:00:01-03:00', fim: '2026-12-25T00:30:00-03:00', confere: true });
  });

  it('com as horas no próprio 201, a lista não é lida', async () => {
    const { ifood, loja } = montar('SP');
    await loja.pausarLojaPorta('m1', { inicio: INICIO, fim: FIM });
    expect(ifood.interrupcoes).not.toHaveBeenCalled();
  });

  it.each([
    [0, '2026-12-24T18:00:01-03:00', true],
    [3 * 3600, '2026-12-24T21:00:01-03:00', false],
  ])('o 201 só com o id: confere pela lista (o iFood somando %i s: %s, %s)', async (soma, inicio, confere) => {
    const { ifood, loja } = montar('SP');
    ifood.respostaCompleta = false;
    ifood.soma = soma;
    const r = await loja.pausarLojaPorta('m1', { inicio: INICIO, fim: FIM });
    expect(r.dados).toMatchObject({ interrupcao_id: 'int-9', inicio, confere });
    expect(ifood.interrupcoes).toHaveBeenCalledTimes(1);
  });

  it('a pausa que ainda não apareceu na lista: uma segunda leitura, logo depois', async () => {
    const { ifood, loja } = montar('SP');
    ifood.respostaCompleta = false;
    ifood.interrupcoes.mockResolvedValueOnce([{ id: 'int-5', description: 'Outra', start: '2026-12-28T10:00:00', end: '2026-12-28T11:00:00' }]);
    const { r, levou } = await andando(loja.pausarLojaPorta('m1', { inicio: INICIO, fim: FIM }));
    expect(r.dados).toMatchObject({ inicio: '2026-12-24T18:00:01-03:00', confere: true });
    expect(ifood.interrupcoes).toHaveBeenCalledTimes(2);
    expect(levou).toBeLessThanOrEqual(2_000);
  });

  it.each([
    ['falha', () => Promise.reject(new Error('sem rede'))],
    ['não traz a pausa', () => Promise.resolve([])],
    ['traz a pausa sem hora que se leia', () => Promise.resolve([{ id: 'int-9', description: 'Pausa', start: null, end: null }])],
  ])('a lista que %s: confere=null, nunca false, com o horário enviado; a pausa segue criada', async (_, leitura) => {
    const { ifood, loja } = montar('SP');
    ifood.respostaCompleta = false;
    ifood.interrupcoes.mockImplementation(leitura);
    const { r } = await andando(loja.pausarLojaPorta('m1', { inicio: INICIO, fim: FIM }));
    expect(r).toMatchObject({
      situacao: 'aplicado',
      dados: { interrupcao_id: 'int-9', inicio: '2026-12-24T18:00:01-03:00', fim: '2026-12-25T00:30:00-03:00', confere: null },
    });
    expect(avisos).toHaveBeenCalledWith(expect.stringContaining('não li no iFood o horário'));
    expect(ifood.interrupcoes.mock.calls.length).toBeLessThanOrEqual(2);
    expect(ifood.criarInterrupcao).toHaveBeenCalledTimes(1);
  });

  it('o iFood travado no cadastro e na lista: responde em até 10 s (o Regem espera 15)', async () => {
    const { ifood, loja } = montar('SP');
    ifood.respostaCompleta = false;
    ifood.detalhe.mockImplementation(nuncaResponde);
    ifood.interrupcoes.mockImplementation(nuncaResponde);
    const { r, levou } = await andando(loja.pausarLojaPorta('m1', { inicio: INICIO, fim: FIM }));
    expect(r).toMatchObject({ situacao: 'aplicado', dados: { interrupcao_id: 'int-9', confere: null } });
    expect(levou).toBeLessThanOrEqual(10_000);
    expect(ifood.interrupcoes).toHaveBeenCalledTimes(2);
  });

  it('a criação que demorou não ganha espera a mais: passado o prazo, confere=null sem ler a lista', async () => {
    const { ifood, loja } = montar('SP');
    ifood.criarInterrupcao.mockImplementation(() => depoisDe(11_000, { status: 201, data: { id: 'int-9' } }));
    const { r, levou } = await andando(loja.pausarLojaPorta('m1', { inicio: INICIO, fim: FIM }));
    expect(r.dados).toMatchObject({ interrupcao_id: 'int-9', confere: null });
    expect(levou).toBe(11_000);
    expect(ifood.interrupcoes).not.toHaveBeenCalled();
  });
});

describe('LojaService.pausarLojaPorta — o início que já passou', () => {
  const RECUSA_400 = { status: 400, data: { error: { code: 'BadRequest', message: 'start inválido' } } };

  it('o 400 com o início no passado repete UMA vez, com o início um minuto à frente', async () => {
    const { ifood, loja } = montar('SP');
    ifood.recusas = [RECUSA_400];
    const r = await loja.pausarLojaPorta('m1', { inicio: INICIO, fim: FIM, descricao: 'Pico' });
    expect(ifood.recebidas).toEqual([
      { description: 'Pico', start: '2026-12-24T18:00:01', end: '2026-12-25T00:30:00' },
      { description: 'Pico', start: '2026-12-24T18:01:03', end: '2026-12-25T00:30:00' },
    ]);
    // a conferência é contra o que foi enviado: o início adiado não vira "gravou outro horário"
    expect(r.dados).toMatchObject({ interrupcao_id: 'int-9', inicio: '2026-12-24T18:01:03-03:00', fim: '2026-12-25T00:30:00-03:00', confere: true });
  });

  it('com o fuso só suposto, o início adiado também não dá para conferir', async () => {
    const { ifood, loja } = montar('SP');
    ifood.detalhe.mockResolvedValue(null);
    ifood.recusas = [RECUSA_400];
    const { dados } = await loja.pausarLojaPorta('m1', { inicio: INICIO, fim: FIM });
    expect(dados).toMatchObject({ inicio: '2026-12-24T18:01:03-03:00', confere: null });
  });

  it('o relógio de quem pede uns segundos à frente do nosso ainda é "agora"', async () => {
    const { ifood, loja } = montar('SP');
    ifood.recusas = [RECUSA_400];
    await loja.pausarLojaPorta('m1', { inicio: '2026-12-24T21:00:07.000Z', fim: FIM });
    expect(ifood.recebidas.map((p) => p.start)).toEqual(['2026-12-24T18:00:07', '2026-12-24T18:01:03']);
  });

  it('a segunda recusa encerra: não há terceira tentativa', async () => {
    const { ifood, loja } = montar('SP');
    ifood.recusas = [RECUSA_400, RECUSA_400, RECUSA_400];
    const r = await loja.pausarLojaPorta('m1', { inicio: INICIO, fim: FIM });
    expect(ifood.recebidas).toHaveLength(2);
    expect(r).toEqual({ situacao: 'recusado', codigo: 'erro_ifood', pode_repetir: true, erro: 'start inválido' });
  });

  it('o 400 de uma pausa futura não repete: o motivo é outro', async () => {
    const { ifood, loja } = montar('SP');
    ifood.recusas = [RECUSA_400];
    const r = await loja.pausarLojaPorta('m1', { inicio: '2026-12-24T22:00:00Z', fim: FIM });
    expect(ifood.recebidas).toHaveLength(1);
    expect(r).toMatchObject({ situacao: 'recusado', codigo: 'erro_ifood' });
  });

  it.each([
    ['59 s, não repete', '2026-12-24T21:02:02Z', 1],
    ['60 s, repete', '2026-12-24T21:02:03Z', 2],
  ])('adiado, o início seria 18:01:03; sobrando %s', async (_, fim, vezes) => {
    const { ifood, loja } = montar('SP');
    ifood.recusas = [RECUSA_400];
    await loja.pausarLojaPorta('m1', { inicio: INICIO, fim });
    expect(ifood.recebidas).toHaveLength(vezes);
  });

  it.each([
    [403, { error: { code: 'Forbidden' } }],
    [409, { error: { code: 'InterruptionOverlap' } }],
    [422, null],
    [500, { error: { code: 'InternalError' } }],
  ])('outro erro (%i) não repete', async (status, data) => {
    const { ifood, loja } = montar('SP');
    ifood.recusas = [{ status, data }];
    const r = await loja.pausarLojaPorta('m1', { inicio: INICIO, fim: FIM });
    expect(ifood.recebidas).toHaveLength(1);
    expect(r.situacao).toBe('recusado');
  });
});

describe('LojaService.pausarLojaPorta — as recusas', () => {
  const SOBREPOSTA = { status: 409, data: { error: { code: 'InterruptionOverlap' } } };
  const DE_MANHA = { id: 'int-4', description: 'De manhã', start: '2026-12-24T09:00:00', end: '2026-12-24T10:00:00' };
  const FERIADO = { id: 'int-5', description: 'Feriado', start: '2026-12-24T20:00:00', end: '2026-12-24T23:00:00' };

  it('no 409 devolve a pausa que já vale: achada na lista sem fuso, com o deslocamento escrito', async () => {
    const { ifood, loja } = montar('SP');
    ifood.gravadas.push(DE_MANHA, FERIADO);
    ifood.recusas = [SOBREPOSTA];
    const r = await loja.pausarLojaPorta('m1', { inicio: INICIO, fim: FIM, descricao: 'Pico' });
    expect(r).toEqual({
      situacao: 'recusado',
      codigo: 'interrupcao_sobreposta',
      pode_repetir: false,
      erro: 'Já existe uma pausa que cobre parte desse período no iFood.',
      dados: { interrupcao: { id: 'int-5', descricao: 'Feriado', inicio: '2026-12-24T20:00:00-03:00', fim: '2026-12-24T23:00:00-03:00' } },
    });
  });

  it('compara por instante: a pausa das 21:00 da loja não é a que cruza com a das 18:00 (21:00 em UTC)', async () => {
    const { ifood, loja } = montar('SP');
    ifood.gravadas.push(
      { id: 'int-5', description: 'Mais tarde', start: '2026-12-24T21:00:00', end: '2026-12-24T21:30:00' },
      { id: 'int-6', description: 'Agora', start: '2026-12-24T18:15:00', end: '2026-12-24T19:00:00' },
    );
    ifood.recusas = [SOBREPOSTA];
    const r = await loja.pausarLojaPorta('m1', { inicio: '2026-12-24T21:00:00Z', fim: '2026-12-24T21:30:00Z' });
    expect(r).toMatchObject({ codigo: 'interrupcao_sobreposta', dados: { interrupcao: { id: 'int-6' } } });
  });

  it('fora do relógio de Brasília também: a pausa é achada e volta na hora da loja', async () => {
    const { ifood, loja } = montar('AM');
    ifood.gravadas.push({ id: 'int-5', description: 'Pico', start: '2026-12-24T17:00:00', end: '2026-12-24T17:30:00' });
    ifood.recusas = [SOBREPOSTA];
    const r = await loja.pausarLojaPorta('m1', { inicio: '2026-12-24T21:00:00Z', fim: '2026-12-24T21:30:00Z' });
    expect(r).toMatchObject({
      codigo: 'interrupcao_sobreposta',
      dados: { interrupcao: { id: 'int-5', inicio: '2026-12-24T17:00:00-04:00', fim: '2026-12-24T17:30:00-04:00' } },
    });
  });

  // O POST que cria a pausa e perde a resposta volta em 409 na nova tentativa: a pausa que já vale é a de quem pediu, e sem
  // o id dela ele dá a pausa por recusada, com a loja fechada no iFood.
  it.each([
    ['o 409 que levou 11 s', 11_000, 300],
    ['o 409 que levou 13,5 s, já sem prazo', 13_500, 300],
    ['a lista que leva 11 s', 0, 11_000],
    ['o 409 que levou 8 s, com a lista que leva 4 s', 8_000, 4_000],
  ])('%s: a pausa que já vale vem mesmo assim, antes dos 15 s do Regem', async (_, criar, listar) => {
    const { ifood, loja } = montar('SP');
    ifood.criarInterrupcao.mockImplementation(() => depoisDe(criar, SOBREPOSTA));
    ifood.interrupcoes.mockImplementation(() => depoisDe(listar, [FERIADO]));
    const { r, levou } = await andando(loja.pausarLojaPorta('m1', { inicio: INICIO, fim: FIM }));
    expect(r).toMatchObject({ codigo: 'interrupcao_sobreposta', pode_repetir: false, dados: { interrupcao: { id: 'int-5' } } });
    expect(levou).toBeLessThan(15_000);
  });

  it.each([
    ['falha', 0, () => Promise.reject(new Error('sem rede')), 1_000],
    ['não responde', 0, nuncaResponde, 13_000],
    ['não responde, depois de um 409 que levou 11 s', 11_000, nuncaResponde, 14_000],
    ['vem vazia', 0, () => Promise.resolve([]), 1_000],
    ['só traz uma pausa de outra hora', 0, () => Promise.resolve([DE_MANHA]), 1_000],
  ])('o 409 com a lista que %s: sem saber qual é a pausa, não é recusa final; o log diz, e pode repetir', async (_, criar, leitura, prazo) => {
    const { ifood, loja } = montar('SP');
    ifood.criarInterrupcao.mockImplementation(() => depoisDe(criar, SOBREPOSTA));
    ifood.interrupcoes.mockImplementation(leitura);
    const { r, levou } = await andando(loja.pausarLojaPorta('m1', { inicio: INICIO, fim: FIM }));
    expect(r).toEqual({ situacao: 'recusado', codigo: 'erro_ifood', pode_repetir: true, erro: expect.stringMatching(/já existe uma pausa nesse período, mas não consegui ver qual/) });
    expect(avisos).toHaveBeenCalledWith(expect.stringMatching(/m1.*409.*2026-12-24T18:00:01/));
    expect(levou).toBeLessThanOrEqual(prazo);
  });

  it.each([
    ['59 s', '2026-12-24T21:00:00Z', '2026-12-24T21:00:59Z', false],
    ['1 minuto', '2026-12-24T21:00:00Z', '2026-12-24T21:01:00Z', true],
    ['30 s, com cada ponta num fuso', '2026-12-24T18:00:00-03:00', '2026-12-24T21:00:30Z', false],
    ['30 s, da hora da loja a um instante', '2026-12-24T18:00:00', '2026-12-24T21:00:30Z', false],
    ['30 min, de um instante à hora da loja', '2026-12-24T21:30:00Z', '2026-12-24T19:00:00', true],
    ['7 dias', '2026-12-24T21:00:00Z', '2026-12-31T21:00:00Z', true],
    ['7 dias e 1 s', '2026-12-24T21:00:00Z', '2026-12-31T21:00:01Z', false],
    ['o fim antes do início', '2026-12-24T21:00:00Z', '2026-12-24T20:00:00Z', false],
  ])('a duração é a dos instantes: %s', async (_, inicio, fim, vale) => {
    const { ifood, loja } = montar('SP');
    const r = await loja.pausarLojaPorta('m1', { inicio, fim });
    expect(r).toMatchObject(vale ? { situacao: 'aplicado' } : { situacao: 'recusado', codigo: 'interrupcao_duracao_invalida', pode_repetir: false });
    expect(ifood.recebidas).toHaveLength(vale ? 1 : 0);
  });

  it.each([
    ['um texto qualquer', 'não é data', FIM],
    ['30 de fevereiro', INICIO, '2026-02-30T10:00:00Z'],
    ['a data brasileira', '24/12/2026 18:00', FIM],
    ['o vazio', INICIO, ''],
  ])('data que não existe (%s) é recusada sem ir ao iFood, e a frase ensina o formato', async (_, inicio, fim) => {
    const { ifood, loja } = montar('SP');
    const r = await loja.pausarLojaPorta('m1', { inicio, fim });
    expect(r).toMatchObject({ situacao: 'recusado', codigo: 'interrupcao_datas_invalidas', pode_repetir: false });
    expect(r.erro).toMatch(/Sem fuso, vale a hora da loja .*com fuso também serve/);
    expect(ifood.criarInterrupcao).not.toHaveBeenCalled();
  });
});

describe('LojaService.criarInterrupcao — a pausa pela tela', () => {
  it('o que a pessoa digitou já é a hora da loja', async () => {
    const { ifood, loja } = montar('AM');
    const r = await loja.criarInterrupcao('m1', { descricao: 'Pausa manual', inicio: '2026-12-24T18:00', fim: '2026-12-25T00:30' });
    expect(ifood.recebidas).toEqual([{ description: 'Pausa manual', start: '2026-12-24T18:00:00', end: '2026-12-25T00:30:00' }]);
    expect(r).toEqual({ ok: true, id: 'int-9' });
  });

  it('com fuso (a tela antiga manda em UTC), sai a hora da loja', async () => {
    const { ifood, loja } = montar('SP');
    await loja.criarInterrupcao('m1', { descricao: '', inicio: INICIO, fim: FIM });
    expect(ifood.recebidas).toEqual([{ description: 'Pausa', start: '2026-12-24T18:00:01', end: '2026-12-25T00:30:00' }]);
  });

  it('o 400 com o início que já passou repete uma vez', async () => {
    const { ifood, loja } = montar('SP');
    ifood.recusas = [{ status: 400, data: { message: 'start inválido' } }];
    const r = await loja.criarInterrupcao('m1', { descricao: 'Pausa', inicio: '2026-12-24T18:00', fim: '2026-12-24T19:00' });
    expect(ifood.recebidas.map((p) => p.start)).toEqual(['2026-12-24T18:00:00', '2026-12-24T18:01:03']);
    expect(r).toEqual({ ok: true, id: 'int-9' });
  });

  it.each([
    ['sem data', '', '2026-12-24T19:00', /informe início e fim/],
    ['data que não existe', '2026-02-30T18:00', '2026-12-24T19:00', /hora da loja/],
    ['fim antes do início', '2026-12-24T19:00', '2026-12-24T18:00', /o fim deve ser depois do início/],
    ['fim igual ao início', '2026-12-24T18:00', '2026-12-24T18:00', /o fim deve ser depois do início/],
    ['mais de 7 dias', '2026-12-24T18:00', '2027-01-10T18:00', /1 minuto a 7 dias/],
  ])('recusa sem ir ao iFood: %s', async (_, inicio, fim, erro) => {
    const { ifood, loja } = montar('SP');
    const r = await loja.criarInterrupcao('m1', { descricao: '', inicio, fim });
    expect(r).toEqual({ ok: false, erro: expect.stringMatching(erro) });
    expect(ifood.criarInterrupcao).not.toHaveBeenCalled();
  });

  it('a sobreposição do iFood vira frase clara', async () => {
    const { ifood, loja } = montar('SP');
    ifood.recusas = [{ status: 409, data: { error: { code: 'InterruptionOverlap' } } }];
    const r = await loja.criarInterrupcao('m1', { descricao: '', inicio: '2026-12-24T18:00', fim: '2026-12-24T19:00' });
    expect(r).toEqual({ ok: false, erro: 'Já existe uma pausa que se sobrepõe a esse período.', codigo: 'InterruptionOverlap' });
  });
});

describe('LojaService.interrupcoes — não li × nenhuma', () => {
  it('a lista que o iFood não entregou é erro, nunca "nenhuma pausa"', async () => {
    const { ifood, loja } = montar();
    ifood.interrupcoes.mockRejectedValueOnce(new Error('o iFood não respondeu'));
    await expect(loja.interrupcoes('m1')).rejects.toThrow('o iFood não respondeu');
    expect(await loja.interrupcoes('m1')).toEqual([]);
  });

  describe('o cadastro nunca lido', () => {
    const PAUSA = { id: 'int-5', description: 'Pico', start: '2026-12-24T18:00:00', end: '2026-12-24T18:30:00' };

    it.each([
      ['dá erro', () => Promise.reject(new Error('sem rede'))],
      ['não vem', () => Promise.resolve(null)],
      ['não responde', nuncaResponde],
    ])('%s: a pausa não sai com a hora suposta, e a próxima leitura traz a certa', async (_, falha) => {
      const { ifood, loja } = montar('AM');
      ifood.gravadas.push(PAUSA);
      ifood.detalhe.mockImplementationOnce(falha);
      const { r } = await andando(loja.interrupcoes('m1').catch((e: Error) => e.message));
      expect(r).toMatch(/Não consegui ler o cadastro da loja no iFood agora/);
      expect(await loja.interrupcoes('m1')).toMatchObject([{ id: 'int-5', inicio: '2026-12-24T18:00:00-04:00' }]);
    });

    it('sem nenhuma pausa, a resposta não depende da hora: lista vazia', async () => {
      const { ifood, loja } = montar('AM');
      ifood.detalhe.mockRejectedValue(new Error('sem rede'));
      expect(await loja.interrupcoes('m1')).toEqual([]);
    });

    it('o cadastro que veio sem a UF não prende a lista: vale o horário de Brasília', async () => {
      const { ifood, loja } = montar();
      ifood.gravadas.push(PAUSA);
      ifood.detalhe.mockResolvedValue({ address: {} });
      expect(await loja.interrupcoes('m1')).toMatchObject([{ id: 'int-5', inicio: '2026-12-24T18:00:00-03:00' }]);
    });
  });

  it('a conta ainda sem loja não tem pausa e não vai ao iFood', async () => {
    const { ifood, loja } = montar();
    expect(await loja.interrupcoes('')).toEqual([]);
    expect(ifood.interrupcoes).not.toHaveBeenCalled();
  });
});

describe('LojaService.removerPausaPorta — remover pausa (idempotente)', () => {
  it('remove com sucesso (2xx)', async () => {
    const { ifood, loja } = montar();
    const r = await loja.removerPausaPorta('m1', 'int-9');
    expect(ifood.removerInterrupcao).toHaveBeenCalledWith('m1', 'int-9');
    expect(r).toEqual({ situacao: 'aplicado', dados: { interrupcao_id: 'int-9', removida: true } });
  });

  it('já removida / inexistente (404) = sucesso idempotente', async () => {
    const { ifood, loja } = montar();
    ifood.removerInterrupcao.mockResolvedValue({ status: 404, data: { error: { code: 'NotFound' } } });
    const r = await loja.removerPausaPorta('m1', 'sumida');
    expect(r).toEqual({ situacao: 'aplicado', dados: { interrupcao_id: 'sumida', removida: true, ja_estava_removida: true } });
  });

  it('recém-criada (409) recusa e pode repetir', async () => {
    const { ifood, loja } = montar();
    ifood.removerInterrupcao.mockResolvedValue({ status: 409, data: { error: { code: 'RecentlyCreatedInterruption' } } });
    const r = await loja.removerPausaPorta('m1', 'int-9');
    expect(r).toMatchObject({ situacao: 'recusado', codigo: 'interrupcao_recem_criada', pode_repetir: true });
  });
});
