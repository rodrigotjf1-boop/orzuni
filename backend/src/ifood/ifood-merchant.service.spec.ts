/**
 * A lista de pausas do iFood: vazia quer dizer "nenhuma pausa", e a leitura que falha é erro. As duas saíam iguais (`[]`),
 * e quem confere a pausa pela lista (o Regem) leria "a pausa sumiu do iFood" numa queda passageira dele.
 */
import { Logger, ServiceUnavailableException } from '@nestjs/common';
import { IfoodMerchantService } from './ifood-merchant.service';

const PAUSA = { id: 'int-1', description: 'Pico', start: '2026-12-24T18:00:01', end: '2026-12-25T00:30:00' };

let buscar: jest.SpyInstance;

function montar(respostas: Array<{ status: number; corpo?: unknown } | Error>) {
  buscar.mockImplementation(async () => {
    const r = respostas.length > 1 ? respostas.shift()! : respostas[0];
    if (r instanceof Error) throw r;
    return new Response(r.corpo === undefined ? null : JSON.stringify(r.corpo), { status: r.status });
  });
  const auth = { getToken: jest.fn(async () => 'token-de-teste'), invalidar: jest.fn() };
  return new IfoodMerchantService(auth as never, { registrarIfood: jest.fn() } as never);
}

/** Espera a chamada com o relógio de mentira andando (as novas tentativas esperam 1, 2 e 4 s). */
async function andando<T>(chamada: Promise<T>): Promise<T> {
  let acabou = false;
  const r = chamada.finally(() => (acabou = true));
  r.catch(() => undefined);
  for (let i = 0; !acabou && i < 200; i++) await jest.advanceTimersByTimeAsync(100);
  return r;
}

beforeEach(() => {
  jest.useFakeTimers();
  jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  buscar = jest.spyOn(globalThis, 'fetch');
});

afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

describe('IfoodMerchantService.interrupcoes', () => {
  it('devolve a lista como o iFood mandou', async () => {
    expect(await andando(montar([{ status: 200, corpo: [PAUSA] }]).interrupcoes('m1'))).toEqual([PAUSA]);
    expect(String(buscar.mock.calls[0][0])).toMatch(/\/merchants\/m1\/interruptions$/);
  });

  it.each([
    ['a lista vazia (200)', { status: 200, corpo: [] }],
    ['sem conteúdo (204)', { status: 204 }],
  ])('nenhuma pausa: %s', async (_nome, resposta) => {
    expect(await andando(montar([resposta]).interrupcoes('m1'))).toEqual([]);
  });

  it.each([
    ['o iFood fora do ar (503)', { status: 503, corpo: { message: 'x' } }],
    ['o acesso negado (403)', { status: 403, corpo: { message: 'x' } }],
    ['a loja não encontrada (404)', { status: 404, corpo: { message: 'x' } }],
    ['muitas chamadas (429)', { status: 429, corpo: { message: 'x' } }],
    ['um corpo que não é lista (200)', { status: 200, corpo: { message: 'x' } }],
  ])('leitura que falha é erro, nunca "nenhuma pausa": %s', async (_nome, resposta) => {
    const chamada = andando(montar([resposta]).interrupcoes('m1'));
    await expect(chamada).rejects.toBeInstanceOf(ServiceUnavailableException);
    await expect(chamada).rejects.toThrow('Não consegui ler as pausas no iFood agora');
  });

  it('a queda que passa na nova tentativa não vira erro', async () => {
    const ifood = montar([{ status: 503, corpo: {} }, new Error('conexão caiu'), { status: 200, corpo: [PAUSA] }]);
    expect(await andando(ifood.interrupcoes('m1'))).toEqual([PAUSA]);
    expect(buscar).toHaveBeenCalledTimes(3);
  });
});
