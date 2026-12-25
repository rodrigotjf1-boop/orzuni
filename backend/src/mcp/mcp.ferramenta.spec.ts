/**
 * O que fica guardado na `chaveIdempotencia` (Padrão §6). O que foi feito e a recusa de vez ficam: a repetição não grava
 * de novo. O que voltou com `pode_repetir: true` não fica: o Regem tira a pausa com UMA chave por pausa, e a recusa do
 * primeiro minuto ("criada há pouco"), guardada, voltaria para sempre, sem o iFood ser chamado outra vez.
 */
import { Logger } from '@nestjs/common';
import type { ResultadoEscrita } from '../catalogo/catalogo.service';
import { escrita } from './mcp.ferramenta';

const RECEM_CRIADA: ResultadoEscrita = { situacao: 'recusado', codigo: 'interrupcao_recem_criada', pode_repetir: true, erro: 'A pausa foi criada há pouco.' };
const REMOVIDA: ResultadoEscrita = { situacao: 'aplicado', dados: { interrupcao_id: 'int-9', removida: true } };

let ligacoes = 0;

/** Uma ligação só deste teste (as chaves são guardadas por ligação) e a ferramenta que responde, em ordem, o que se pediu. */
function montar(...respostas: Array<ResultadoEscrita | Error>) {
  const quem = { ligacaoId: `lig-${++ligacoes}`, merchantId: 'm1' } as never;
  const fn = jest.fn(async (): Promise<ResultadoEscrita> => {
    const r = respostas.length > 1 ? respostas.shift()! : respostas[0];
    if (r instanceof Error) throw r;
    return r;
  });
  const chamar = async (argumentos: unknown = { interrupcao_id: 'int-9' }) => {
    const r = await escrita(quem, 'interrupcao_remover', 'chave-fixa-da-pausa', argumentos, fn);
    return 'structuredContent' in r ? r.structuredContent : undefined;
  };
  return { fn, chamar };
}

describe('escrita — o que fica guardado na chaveIdempotencia', () => {
  it('a recusa que pode repetir não fica: a mesma chave volta ao iFood até dar certo, e aí guarda', async () => {
    const { fn, chamar } = montar(RECEM_CRIADA, RECEM_CRIADA, REMOVIDA);
    const vistas = [await chamar(), await chamar(), await chamar(), await chamar()];
    expect(vistas).toEqual([
      { situacao: 'recusado', codigo: 'interrupcao_recem_criada', pode_repetir: true, repetido: false },
      { situacao: 'recusado', codigo: 'interrupcao_recem_criada', pode_repetir: true, repetido: false },
      { situacao: 'aplicado', interrupcao_id: 'int-9', removida: true, repetido: false },
      { situacao: 'aplicado', interrupcao_id: 'int-9', removida: true, repetido: true },
    ]);
    expect(fn).toHaveBeenCalledTimes(3);
  });

  it.each<[string, ResultadoEscrita | Error]>([
    ['o preço com o iFood fora do ar', { situacao: 'recusado', codigo: 'ifood_indisponivel', pode_repetir: true, erro: 'fora do ar' }],
    ['o complemento feito só em parte', { situacao: 'parcial', codigo: 'erro_ifood', pode_repetir: true, opcoes: [{ grupo: 'Adicionais', optionId: 'o1', situacao: 'recusado' }] }],
    ['a falha inesperada', new Error('sem rede')],
  ])('%s também tenta de novo com a mesma chave', async (_, tropeco) => {
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const { fn, chamar } = montar(tropeco, { situacao: 'aplicado' });
    expect(await chamar()).toMatchObject({ pode_repetir: true, repetido: false });
    expect(await chamar()).toEqual({ situacao: 'aplicado', repetido: false });
    expect(fn).toHaveBeenCalledTimes(2);
    jest.restoreAllMocks();
  });

  it.each<[string, ResultadoEscrita]>([
    ['o que foi feito', REMOVIDA],
    ['o que já estava assim', { situacao: 'sem_mudanca' }],
    ['a recusa de vez', { situacao: 'recusado', codigo: 'interrupcao_duracao_invalida', pode_repetir: false, erro: 'A pausa precisa durar de 1 minuto a 7 dias.' }],
  ])('%s fica: a repetição devolve a mesma resposta sem chamar de novo, e outro pedido na mesma chave é recusado', async (_, r) => {
    const { fn, chamar } = montar(r);
    const primeira = await chamar();
    expect(await chamar()).toEqual({ ...primeira, repetido: true });
    expect(await chamar({ interrupcao_id: 'int-10' })).toEqual({ situacao: 'recusado', codigo: 'chave_reutilizada', repetido: false });
    expect(fn).toHaveBeenCalledTimes(1);
  });
});
