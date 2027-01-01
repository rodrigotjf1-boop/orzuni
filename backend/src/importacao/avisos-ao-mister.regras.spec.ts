import { EMPRESA, LIGACAO, SEGREDO } from '../../test/regem-do-mister';
import { conferirAviso, problemaDaProposta } from '../dms/integracao-dms';
import type { ItemDoVigia } from '../store/store.service';
import {
  assinarEnvio,
  avisosAoMisterLigados,
  chaveDoItem,
  lerEstadoDoMister,
  lerResposta,
  motivoParaORegem,
  nomeDoItem,
  paresDeLojas,
  passosDaVolta,
  propostaDoItemForaDoAr,
  situacaoDoItem,
  situacaoDosAvisosAoMister,
  type Aberta,
  type LeituraDaLoja,
} from './avisos-ao-mister.regras';
import { corpoDoPedido } from './regem-clique.regras';

/** OS AVISOS AO MISTER, sem banco nem rede: o corpo, a assinatura, a conta da volta e as respostas. */
const AGORA = new Date('2027-03-05T22:42:00.000Z');
const LOJA = '00000000-0000-4000-8000-0000000000a1';
const OUTRA = '00000000-0000-4000-8000-0000000000a2';
const DIA_EM_MIN = 24 * 60;
const antes = (min: number) => new Date(AGORA.getTime() - min * 60_000);
const item = (codigo: string | null, min: number, o: Partial<ItemDoVigia> = {}): ItemDoVigia => ({
  itemId: `i-${codigo}`,
  externalCode: codigo,
  nome: `Item ${codigo}`,
  noAr: false,
  desde: antes(min).getTime(),
  motivo: 'manual',
  ...o,
});
const chave = (codigo: string, loja = LOJA) => `orzuni/item/${loja}/${codigo}`;
const proposta = (nome: string, o: { codigo?: string; motivo?: 'pausado' | 'grupo_sem_opcao' } = {}) =>
  propostaDoItemForaDoAr({
    numero: 'orz-1',
    chave: chaveDoItem(LOJA, o.codigo ?? '1042', 'i1'),
    empresa: EMPRESA,
    loja: LOJA,
    codigo: o.codigo ?? '1042',
    nome,
    desde: antes(12).toISOString(),
    motivo: o.motivo,
    lidoEm: antes(1).toISOString(),
    agora: AGORA,
  });

describe('a chave do produto', () => {
  it('nasce desligada e só liga com um valor de ligar', () => {
    for (const v of [undefined, '', '0', 'false', 'nao']) expect(avisosAoMisterLigados({ AVISOS_AO_MISTER: v })).toBe(false);
    expect(avisosAoMisterLigados({ AVISOS_AO_MISTER: ' 1 ' })).toBe(true);
  });

  it('o pedido do clique só leva a permissão a mais quando alguém a põe', () => {
    const d = { volta: 'https://x/v', estado: 'e', desafio: 'd', contaNome: 'Conta', contaEmail: 'a@b.test' };
    expect(corpoDoPedido(d).scope).toBe('catalogo.ler catalogo.ifood.ler');
    expect(corpoDoPedido({ ...d, opcionais: ['mister.propostas.enviar'] }).scope).toBe('catalogo.ler catalogo.ifood.ler mister.propostas.enviar');
  });
});

describe('o corpo', () => {
  it('passa na conferência do pacote comum e leva os fatos do item', () => {
    const p = proposta('X-Burger', { motivo: 'pausado' });
    expect(problemaDaProposta(p)).toBeNull();
    expect(p).toMatchObject({
      tipo: 'cardapio.item_fora_do_ar',
      chave: chave('1042'),
      origem: { produto: 'orzuni', regra: 'item_fora_do_ar_ha_10_minutos' },
      se_ninguem_decidir: 'continua_fora_do_ar',
      vence_em: '2027-03-06T22:42:00.000Z',
    });
    expect(p.fatos.map((f) => [f.fato, f.valor, f.lido_em])).toEqual([
      ['produto_codigo', '1042', '2027-03-05T22:41:00.000Z'],
      ['produto_nome', 'X-Burger', '2027-03-05T22:41:00.000Z'],
      ['desde', '2027-03-05T22:30:00.000Z', '2027-03-05T22:41:00.000Z'],
      ['motivo', 'pausado', '2027-03-05T22:41:00.000Z'],
    ]);
  });

  it('o motivo do vigia nas palavras do Regem; o que não tem palavra certa vai sem motivo', () => {
    expect(['manual', 'cascade', 'stock', 'unknown', null].map(motivoParaORegem)).toEqual(['pausado', 'grupo_sem_opcao', undefined, undefined, undefined]);
    expect(proposta('X-Burger').fatos.map((f) => f.fato)).toEqual(['produto_codigo', 'produto_nome', 'desde']);
  });

  it.each([
    ['Combo www.exemplo.com.br/x', 'Combo'],
    ['Pizza (11) 90000-0000', 'Pizza'],
    ['X-Burger "da casa" <b>', 'X-Burger da casa b'],
    ['contato@exemplo.com', 'Item'],
    ['   ', 'Item'],
    ['Refri\u200b 2L\n', 'Refri 2L'],
    ['Batata 1/2 porção — 300 g', 'Batata 1/2 porção — 300 g'],
  ])('o nome %j vira %j e não quebra o corpo', (nome, limpo) => {
    expect(nomeDoItem(nome)).toBe(limpo);
    expect(problemaDaProposta(proposta(nome))).toBeNull();
  });

  it('o nome comprido é cortado e continua valendo', () => {
    const p = proposta('á'.repeat(300));
    expect(problemaDaProposta(p)).toBeNull();
    expect([...String(p.fatos[1]?.valor)]).toHaveLength(60);
  });

  it('a chave leva a loja do Regem; o código que não cabe nela dá lugar ao id do item', () => {
    expect(chaveDoItem(LOJA, 'X-10.b', 'i1')).toBe(chave('X-10.b'));
    expect(chaveDoItem(OUTRA, 'X-10.b', 'i1')).not.toBe(chave('X-10.b'));
    for (const c of ['x burger', 'maçã', 'a/b']) expect(chaveDoItem(LOJA, c, 'i1')).toBe(chave('i1'));
    expect(problemaDaProposta(proposta('X-Burger', { codigo: 'x burger' }))).toBeNull();
  });

  it('a assinatura confere com o segredo da própria ligação, sobre o texto que vai', () => {
    const texto = JSON.stringify(proposta('X-Burger'));
    const cab = assinarEnvio(LIGACAO, 'orz-1', texto, AGORA);
    expect(cab['webhook-id']).toBe('orz-1');
    expect(conferirAviso(SEGREDO, cab, texto, AGORA)).toBe(true);
    expect(conferirAviso(SEGREDO, cab, `${texto} `, AGORA)).toBe(false);
    expect(() => assinarEnvio('dms_lg_outro_x', 'n', texto, AGORA)).toThrow(TypeError);
  });
});

describe('o item agora', () => {
  it.each([
    [item('1', 500, { noAr: true }), 'no_ar'],
    [item('1', 10), 'no_ar'],
    [item('1', 11), 'fora'],
    [item('1', 7 * DIA_EM_MIN), 'fora'],
    [item('1', 7 * DIA_EM_MIN + 1), 'guardado'],
    [undefined, 'nao_conta'],
  ])('caso %#', (i, esperado) => {
    expect(situacaoDoItem(i, AGORA)).toBe(esperado);
  });
});

describe('de qual loja do Regem é cada loja do iFood', () => {
  it('a que se ligou pelo clique do Regem vence; sozinha na conta, vale a loja em uso; com mais de uma, não se sabe', () => {
    expect(paresDeLojas([{ merchantId: 'm1', lojaNoRegem: OUTRA }], LOJA)).toEqual([{ merchantId: 'm1', loja: OUTRA }]);
    expect(paresDeLojas([{ merchantId: 'm1', lojaNoRegem: null }], LOJA)).toEqual([{ merchantId: 'm1', loja: LOJA }]);
    expect(paresDeLojas([{ merchantId: 'm1', lojaNoRegem: null }], null)).toEqual([]);
    expect(
      paresDeLojas(
        [
          { merchantId: 'm1', lojaNoRegem: null },
          { merchantId: 'm2', lojaNoRegem: OUTRA },
        ],
        LOJA,
      ),
    ).toEqual([{ merchantId: 'm2', loja: OUTRA }]);
  });
});

describe('os passos da volta', () => {
  const aberta = (o: Partial<Aberta> = {}): Aberta => ({ loja: LOJA, desde: antes(90).toISOString(), enviadaEm: antes(61).toISOString(), ...o });
  const leitura = (itens: ItemDoVigia[], o: Partial<LeituraDaLoja> = {}): LeituraDaLoja => ({ loja: LOJA, lidoEm: antes(1), itens, ...o });
  const passos = (leituras: LeituraDaLoja[], o: Partial<Parameters<typeof passosDaVolta>[0]> = {}) =>
    passosDaVolta({ estado: { lojas: {}, abertas: {} }, leituras, falar: () => 'sim', agora: AGORA, ...o });
  const curto = (r: ReturnType<typeof passosDaVolta>) => r.map((p) => `${p.faz}${p.faz === 'encerrar' ? ` ${p.motivo}` : ''} ${p.chave.split('/').pop()}`);

  it('manda o que passou da folga, do mais antigo ao mais novo; sem código PDV não vai', () => {
    const r = passos([leitura([item('novo', 9), item('b', 20), item('a', 40), item(null, 50), item(' ', 50), item('ok', 99, { noAr: true })])]);
    expect(curto(r)).toEqual(['mandar a', 'mandar b']);
    expect(r[0]).toMatchObject({ desde: antes(40).toISOString(), lidoEm: antes(1).toISOString(), motivo: 'pausado', codigo: 'a' });
  });

  it('o código repetido no cardápio vale uma vez: o que está fora há mais tempo', () => {
    const r = passos([leitura([item('a', 20, { itemId: 'i1' }), item('a', 40, { itemId: 'i2' }), item('a', 99, { itemId: 'i3', noAr: true })])]);
    expect(r.map((p) => p.faz === 'mandar' && p.desde)).toEqual([antes(40).toISOString()]);
  });

  it('repete quando completa uma hora, com o mesmo desde; antes disso, não', () => {
    const estado = (min: number) => ({ lojas: {}, abertas: { [chave('a')]: aberta({ enviadaEm: antes(min).toISOString() }) } });
    expect(curto(passos([leitura([item('a', 90)])], { estado: estado(59) }))).toEqual([]);
    expect(passos([leitura([item('a', 90)])], { estado: estado(60) })).toMatchObject([{ faz: 'mandar', desde: antes(90).toISOString() }]);
  });

  it('encerra: voltou ao ar é resolvido; sumiu do cardápio, sem par ou fora há mais de 7 dias é cancelado', () => {
    const estado = { lojas: {}, abertas: { [chave('a')]: aberta() } };
    expect(curto(passos([leitura([item('a', 3, { noAr: true })])], { estado }))).toEqual(['encerrar resolvido a']);
    expect(curto(passos([leitura([item('outro', 3)])], { estado }))).toEqual(['encerrar cancelado a']);
    expect(curto(passos([], { estado }))).toEqual(['encerrar cancelado a']);
    expect(curto(passos([leitura([item('a', 7 * DIA_EM_MIN + 1)])], { estado }))).toEqual(['encerrar cancelado a']);
  });

  it('com a leitura do vigia velha (ou sem leitura), não manda nem encerra', () => {
    const estado = { lojas: {}, abertas: { [chave('a')]: aberta() } };
    for (const lidoEm of [antes(11), null]) {
      expect(passos([leitura([item('b', 30)], { lidoEm })], { estado })).toEqual([]);
      // a outra loja segue
      expect(curto(passos([leitura([item('b', 30)], { lidoEm }), leitura([item('c', 30)], { loja: OUTRA })], { estado }))).toEqual(['mandar c']);
    }
  });

  it('sem permissão esquece o que estava aberto e não manda; no meio de uma espera, não faz nada', () => {
    const estado = { lojas: {}, abertas: { [chave('a')]: aberta() } };
    expect(curto(passos([leitura([item('a', 90), item('b', 30)])], { estado, falar: () => 'nunca' }))).toEqual(['esquecer a']);
    expect(passos([leitura([item('b', 30)])], { estado, falar: () => 'espere' })).toEqual([]);
  });

  it('o aviso recusado não vai de novo nem ocupa vaga; caiu de novo, vai', () => {
    const estado = { lojas: {}, abertas: { [chave('a')]: aberta({ enviadaEm: null, recusada: true }) } };
    expect(passos([leitura([item('a', 90)])], { estado })).toEqual([]);
    expect(curto(passos([leitura([item('a', 30)])], { estado }))).toEqual(['mandar a']);
    const cheio = leitura([item('a', 90), ...Array.from({ length: 25 }, (_, n) => item(`n${n}`, 40))]);
    expect(passos([cheio], { estado })).toHaveLength(20);
  });

  it('no máximo 20 abertas por loja e 60 avisos por hora', () => {
    const fora = (loja: string) => leitura(Array.from({ length: 30 }, (_, n) => item(`n${n}`, 100 - n)), { loja });
    const r = passos([fora(LOJA), fora(OUTRA)]);
    expect(r.filter((p) => p.loja === LOJA)).toHaveLength(20);
    expect(r.filter((p) => p.loja === OUTRA)).toHaveLength(20);
    const hora = (envios: number, min: number) => ({ lojas: { [LOJA]: { hora: { desde: antes(min).toISOString(), envios } } }, abertas: {} });
    expect(passos([fora(LOJA)], { estado: hora(57, 30) })).toHaveLength(3);
    expect(passos([fora(LOJA)], { estado: hora(57, 60) })).toHaveLength(20);
  });
});

describe('o que fica guardado', () => {
  it('lê o que gravou, e o torto vira vazio', () => {
    const estado = {
      lojas: { [LOJA]: { empresa: EMPRESA, hora: { desde: antes(5).toISOString(), envios: 2 } }, [OUTRA]: { parado: { motivo: 'ligacao-invalida', em: antes(5).toISOString() } } },
      abertas: { [chave('a')]: { loja: LOJA, desde: antes(9).toISOString(), enviadaEm: null, recusada: true } },
    };
    expect(lerEstadoDoMister({ criados: 3, mister: { ...estado, vez: 'x', vezAte: 'y' } })).toEqual(estado);
    for (const torto of [null, 'x', [], {}, { mister: 3 }, { mister: { lojas: [], abertas: { a: { loja: 1 }, b: { loja: LOJA, desde: 'ontem' } } } }]) {
      expect(lerEstadoDoMister(torto)).toEqual({ lojas: {}, abertas: {} });
    }
  });

  it('a linha da tela', () => {
    const com = { lojaId: LOJA, permissoes: ['catalogo.ler', 'mister.propostas.enviar'] };
    const sem = { lojaId: OUTRA, permissoes: ['catalogo.ler'] };
    const par = [{ merchantId: 'm1', loja: LOJA }];
    const parado = (motivo: 'permissao-retirada' | 'ligacao-suspensa') => ({ lojas: { [LOJA]: { parado: { motivo, em: '' } } }, abertas: {} });
    const nada = { lojas: {}, abertas: {} };
    expect(situacaoDosAvisosAoMister([com, sem], par, nada)).toBe('ligados');
    expect(situacaoDosAvisosAoMister([sem], [{ merchantId: 'm1', loja: OUTRA }], nada)).toBe('sem_permissao');
    expect(situacaoDosAvisosAoMister([com], [], nada)).toBe('sem_loja_do_ifood');
    expect(situacaoDosAvisosAoMister([com], par, parado('ligacao-suspensa'))).toBe('parados');
    expect(situacaoDosAvisosAoMister([com], par, parado('permissao-retirada'))).toBe('sem_permissao');
  });
});

describe('a resposta do Regem', () => {
  const ler = (status: number, nome?: string, retryAfter: string | null = null) =>
    lerResposta({ status, corpo: nome ? { type: `https://dmstecnologias.com/problemas/${nome}`, detail: 'a frase' } : {}, retryAfter }, AGORA);
  const ate = (min: number) => new Date(AGORA.getTime() + min * 60_000).toISOString();

  it.each([
    [200, undefined, null, { tipo: 'ok' }],
    [401, 'ligacao-invalida', null, { tipo: 'parar', motivo: 'ligacao-invalida' }],
    [401, 'token-invalido', null, { tipo: 'token' }],
    [403, 'permissao-retirada', null, { tipo: 'parar', motivo: 'permissao-retirada' }],
    [403, 'ligacao-suspensa', null, { tipo: 'parar', motivo: 'ligacao-suspensa' }],
    [403, undefined, null, { tipo: 'esperar', ate: ate(60) }],
    [404, undefined, null, { tipo: 'esperar', ate: ate(DIA_EM_MIN), reler: false }],
    [404, 'nao-encontrado', null, { tipo: 'esperar', ate: ate(DIA_EM_MIN), reler: true }],
    [429, 'limite-de-chamadas', '900', { tipo: 'esperar', ate: ate(15) }],
    [503, undefined, 'Fri, 05 Mar 2027 22:52:00 GMT', { tipo: 'esperar', ate: ate(10) }],
    [503, undefined, null, { tipo: 'esperar', ate: ate(1) }],
    [400, 'corpo-invalido', null, { tipo: 'nao_repetir', detalhe: '400 corpo-invalido: a frase' }],
    [422, 'regra-invalida', null, { tipo: 'nao_repetir' }],
    [500, undefined, null, { tipo: 'sem_resposta' }],
    [302, undefined, null, { tipo: 'sem_resposta' }],
  ])('%s %s', (status, nome, retryAfter, esperado) => {
    expect(ler(status, nome, retryAfter)).toMatchObject(esperado);
  });
});
