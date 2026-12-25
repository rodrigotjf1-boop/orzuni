/**
 * A hora da pausa é a da LOJA: o iFood lê o relógio do texto e descarta o fuso. Aqui, as contas puras — ida (sai o
 * relógio da loja, sem fuso), volta (o que ele gravou, com o deslocamento escrito) e as datas que não existem.
 * Nada depende do fuso da máquina: a spec passa igual em UTC e em São Paulo.
 */
import { daHoraDaLoja, FUSO_PADRAO, fusoDaUf, instanteDaHoraDaLoja, noRelogioDeBrasilia, paraHoraDaLoja, siglaDaUf } from './hora-da-loja';

const SP = 'America/Sao_Paulo';
const AM = 'America/Manaus';

describe('fusoDaUf — a UF do cadastro da loja', () => {
  it('os seis estados fora do horário de Brasília têm a zona deles', () => {
    const zonas = Object.fromEntries(['AC', 'AM', 'RR', 'RO', 'MT', 'MS'].map((uf) => [uf, fusoDaUf(uf)]));
    expect(zonas).toEqual({
      AC: 'America/Rio_Branco',
      AM: 'America/Manaus',
      RR: 'America/Boa_Vista',
      RO: 'America/Porto_Velho',
      MT: 'America/Cuiaba',
      MS: 'America/Campo_Grande',
    });
  });

  it.each([
    ['-05:00', 'AC'],
    ['-04:00', 'AM RR RO MT MS'],
    ['-03:00', 'AL AP BA CE DF ES GO MA MG PA PB PE PI PR RJ RN RS SC SE SP TO'],
  ])('a hora de %s: %s', (deslocamento, ufs) => {
    for (const uf of ufs.split(' ')) expect([uf, daHoraDaLoja('2026-12-24T18:00:01', fusoDaUf(uf))]).toEqual([uf, `2026-12-24T18:00:01${deslocamento}`]);
  });

  it('aceita minúscula, espaço e "BR-AM"', () => {
    for (const uf of ['am', ' AM ', 'BR-AM', 'br-am', ' br - am ']) expect([uf, fusoDaUf(uf)]).toEqual([uf, AM]);
  });

  it('vazia ou desconhecida: o horário de Brasília (e a sigla diz que não conhece)', () => {
    for (const uf of ['', '  ', 'XX', 'Amazonas', 'constructor', undefined, null, 7]) {
      expect([uf, fusoDaUf(uf), siglaDaUf(uf)]).toEqual([uf, FUSO_PADRAO, null]);
    }
    expect(FUSO_PADRAO).toBe(SP);
  });
});

describe('paraHoraDaLoja — o que vai ao iFood', () => {
  it('o instante em UTC vira o relógio da loja, sem fuso e sem milissegundos', () => {
    expect(paraHoraDaLoja('2026-12-24T21:00:01.000Z', SP)).toBe('2026-12-24T18:00:01');
    expect(paraHoraDaLoja('2026-12-24T21:00:01.000Z', AM)).toBe('2026-12-24T17:00:01');
  });

  it('a virada do dia, do mês e do ano', () => {
    expect(paraHoraDaLoja('2026-12-25T03:30:00.000Z', SP)).toBe('2026-12-25T00:30:00');
    expect(paraHoraDaLoja('2026-12-25T03:30:00.000Z', AM)).toBe('2026-12-24T23:30:00');
    expect(paraHoraDaLoja('2026-12-25T03:00:00Z', SP)).toBe('2026-12-25T00:00:00');
    expect(paraHoraDaLoja('2027-01-01T02:59:59Z', SP)).toBe('2026-12-31T23:59:59');
  });

  it('o deslocamento escrito também é um instante, em qualquer grafia', () => {
    for (const t of ['2026-12-24T18:00:01-03:00', '2026-12-24T18:00:01-0300', '2026-12-24T18:00:01-03', '2026-12-24T23:00:01+02:00', '2026-12-24t21:00:01z']) {
      expect([t, paraHoraDaLoja(t, SP), paraHoraDaLoja(t, AM)]).toEqual([t, '2026-12-24T18:00:01', '2026-12-24T17:00:01']);
    }
  });

  it('texto sem fuso já é a hora da loja: passa igual, em qualquer loja', () => {
    for (const fuso of [SP, AM]) {
      expect(paraHoraDaLoja('2026-12-24T18:00:01', fuso)).toBe('2026-12-24T18:00:01');
      expect(paraHoraDaLoja('2026-12-24 18:00:01', fuso)).toBe('2026-12-24T18:00:01');
      expect(paraHoraDaLoja('2026-12-24T18:00', fuso)).toBe('2026-12-24T18:00:00'); // o datetime-local da tela
    }
  });

  it('a fração do segundo cai, sem arredondar para cima', () => {
    expect(paraHoraDaLoja('2026-12-24T21:00:01.999Z', SP)).toBe('2026-12-24T18:00:01');
    expect(paraHoraDaLoja('2026-12-24T18:00:01.999', SP)).toBe('2026-12-24T18:00:01');
  });

  it.each([
    ['30 de fevereiro (o Date.parse aceita)', '2026-02-30T10:00:00Z'],
    ['29 de fevereiro fora do ano bissexto', '2026-02-29T10:00:00'],
    ['31 de abril sem fuso', '2026-04-31T10:00'],
    ['mês 13', '2026-13-01T10:00:00Z'],
    ['24:00', '2026-12-24T24:00:00Z'],
    ['minuto 60', '2026-12-24T18:60:00Z'],
    ['deslocamento impossível', '2026-12-24T18:00:00+25:00'],
    ['só a data', '2026-12-24'],
    ['data brasileira', '24/12/2026 18:00'],
    ['texto', 'não é data'],
    ['vazio', ''],
    ['nada', undefined],
    ['número', 1766600000000],
  ])('recusa %s', (_, texto) => {
    expect(paraHoraDaLoja(texto, SP)).toBeNull();
    expect(daHoraDaLoja(texto, SP)).toBeNull();
    expect(instanteDaHoraDaLoja(texto, SP)).toBeNull();
  });

  it('29 de fevereiro do ano bissexto existe', () => {
    expect(paraHoraDaLoja('2028-02-29T10:00:00Z', SP)).toBe('2028-02-29T07:00:00');
  });
});

describe('daHoraDaLoja e instanteDaHoraDaLoja — o que o iFood gravou', () => {
  it('o relógio gravado volta com o deslocamento da loja', () => {
    expect(daHoraDaLoja('2026-12-24T18:00:01', SP)).toBe('2026-12-24T18:00:01-03:00');
    expect(daHoraDaLoja('2026-12-24T18:00:01', AM)).toBe('2026-12-24T18:00:01-04:00');
    expect(daHoraDaLoja('2026-12-24T18:00:01.000', 'America/Rio_Branco')).toBe('2026-12-24T18:00:01-05:00');
  });

  it('com sufixo, o relógio escrito continua sendo o da loja (o iFood descarta o fuso)', () => {
    for (const t of ['2026-12-24T18:00:01Z', '2026-12-24T18:00:01+00:00', '2026-12-24T18:00:01-03:00']) {
      expect([t, daHoraDaLoja(t, SP), daHoraDaLoja(t, AM)]).toEqual([t, '2026-12-24T18:00:01-03:00', '2026-12-24T18:00:01-04:00']);
    }
  });

  it('o instante bate com o do texto devolvido', () => {
    for (const fuso of [SP, AM, 'America/Rio_Branco']) {
      const instante = instanteDaHoraDaLoja('2026-12-24T23:59:59', fuso);
      expect(instante).toBe(Date.parse(daHoraDaLoja('2026-12-24T23:59:59', fuso)!));
    }
    expect(new Date(instanteDaHoraDaLoja('2026-12-24T18:00:01', SP)!).toISOString()).toBe('2026-12-24T21:00:01.000Z');
  });

  it('ida e volta: o que sai e volta é o mesmo instante', () => {
    for (const fuso of [SP, AM]) {
      const ida = paraHoraDaLoja('2026-12-25T03:30:00.000Z', fuso);
      expect(new Date(instanteDaHoraDaLoja(ida, fuso)!).toISOString()).toBe('2026-12-25T03:30:00.000Z');
    }
  });
});

describe('noRelogioDeBrasilia — onde o relógio da loja é o de Brasília', () => {
  it.each([
    [false, 'AC AM RR RO MT MS'],
    [true, 'AL AP BA CE DF ES GO MA MG PA PB PE PI PR RJ RN RS SC SE SP TO'],
  ])('%s: %s', (esperado, ufs) => {
    const natal = Date.parse('2026-12-24T21:00:01Z');
    for (const uf of ufs.split(' ')) expect([uf, noRelogioDeBrasilia(natal, fusoDaUf(uf))]).toEqual([uf, esperado]);
  });

  it('é o relógio do instante: no verão de 2018 a Bahia ficou uma hora atrás, e no inverno não', () => {
    expect(noRelogioDeBrasilia(Date.parse('2018-12-24T20:00:00Z'), fusoDaUf('BA'))).toBe(false);
    expect(noRelogioDeBrasilia(Date.parse('2018-07-24T20:00:00Z'), fusoDaUf('BA'))).toBe(true);
  });
});

describe('horário de verão — a zona vale, não um "-3" fixo (se ele voltar)', () => {
  // O último do Brasil: de 04/11/2018 a 17/02/2019, só no Sul, no Sudeste e no Centro-Oeste.
  it('no verão de 2018 São Paulo estava em -02:00 e a Bahia em -03:00', () => {
    expect(paraHoraDaLoja('2018-12-24T20:00:00Z', SP)).toBe('2018-12-24T18:00:00');
    expect(daHoraDaLoja('2018-12-24T18:00:00', SP)).toBe('2018-12-24T18:00:00-02:00');
    expect(daHoraDaLoja('2018-12-24T18:00:00', fusoDaUf('BA'))).toBe('2018-12-24T18:00:00-03:00');
  });

  it('perto da virada, cada lado com o deslocamento dele', () => {
    // O relógio pulou da meia-noite para a 1h em 04/11/2018.
    expect(daHoraDaLoja('2018-11-03T23:30:00', SP)).toBe('2018-11-03T23:30:00-03:00');
    expect(daHoraDaLoja('2018-11-04T01:30:00', SP)).toBe('2018-11-04T01:30:00-02:00');
    // E voltou da meia-noite para as 23h em 17/02/2019.
    expect(daHoraDaLoja('2019-02-16T22:30:00', SP)).toBe('2019-02-16T22:30:00-02:00');
    expect(daHoraDaLoja('2019-02-17T00:30:00', SP)).toBe('2019-02-17T00:30:00-03:00');
  });
});
