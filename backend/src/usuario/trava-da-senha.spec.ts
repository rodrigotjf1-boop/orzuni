/**
 * A trava por conta das senhas sem banco: a régua (a mesma da família de produtos DMS), o prazo que a tela mostra, a vez
 * reservada × recusada pela resposta do banco, e o deploy que chega antes da migration 012 (a entrada segue como era; a
 * confirmação dentro da sessão não segue sem a trava). O comportamento no Postgres de verdade: `trava-da-senha.pg.spec.ts`.
 */
import type { StoreService } from '../store/store.service';
import { hashSenha } from './senha';
import {
  type BancoDaTrava,
  faltaATabela,
  gastarTempoDeSenha,
  minutosQueFaltam,
  REGUA_DA_CONFIRMACAO,
  REGUA_DA_ENTRADA,
  reservarTentativa,
} from './trava-da-senha';
import { UsuarioService } from './usuario.service';

const SENHA = 'senha-certa-123';
const ID = '00000000-0000-4000-8000-000000000001';

/** Um banco falso que responde na ordem dada e anota o que recebeu. */
function bancoFalso(respostas: Array<any[] | Error>): BancoDaTrava & { chamadas: Array<{ sql: string; params: any[] }> } {
  const chamadas: Array<{ sql: string; params: any[] }> = [];
  return {
    chamadas,
    async query(sql: string, params: any[] = []) {
      chamadas.push({ sql, params });
      const r = respostas.shift();
      if (r instanceof Error) throw r;
      return r ?? [];
    },
  };
}
const semTabela = () => Object.assign(new Error('relation "senha_tentativa" does not exist'), { code: '42P01' });

describe('a trava por conta das senhas (sem banco)', () => {
  it('a régua: a entrada trava com 10 erradas seguidas, a confirmação com 5 em 15 minutos; as duas por 15 minutos', () => {
    expect(REGUA_DA_ENTRADA).toEqual({ erros: 10, minutos: 15, janelaMin: null });
    expect(REGUA_DA_CONFIRMACAO).toEqual({ erros: 5, minutos: 15, janelaMin: 15 });
    expect(Object.isFrozen(REGUA_DA_ENTRADA) && Object.isFrozen(REGUA_DA_CONFIRMACAO)).toBe(true);
  });

  it('os minutos que faltam: no mínimo 1, e a régua inteira quando não se sabe a hora', () => {
    const agora = Date.parse('2026-12-16T12:00:00Z');
    expect(minutosQueFaltam(null, REGUA_DA_CONFIRMACAO, agora)).toBe(15);
    expect(minutosQueFaltam(new Date(agora + 14.2 * 60_000), REGUA_DA_CONFIRMACAO, agora)).toBe(15);
    expect(minutosQueFaltam(new Date(agora + 6 * 60_000), REGUA_DA_CONFIRMACAO, agora)).toBe(6);
    expect(minutosQueFaltam(new Date(agora + 5_000), REGUA_DA_CONFIRMACAO, agora)).toBe(1);
    expect(minutosQueFaltam(new Date(agora - 60_000), REGUA_DA_CONFIRMACAO, agora)).toBe(1);
  });

  it('a falta da tabela é só o 42P01', () => {
    expect(faltaATabela(semTabela())).toBe(true);
    expect(faltaATabela(Object.assign(new Error('x'), { code: '23505' }))).toBe(false);
    expect(faltaATabela(null)).toBe(false);
  });

  it('gastar o tempo de uma conferência não confere nada', () => {
    expect(() => gastarTempoDeSenha(SENHA)).not.toThrow();
    expect(() => gastarTempoDeSenha('')).not.toThrow();
  });

  it('a vez reservada vem da própria instrução que confere o teto, com a régua nos parâmetros', async () => {
    const db = bancoFalso([[{ erros: 10 }]]);
    expect(await reservarTentativa(db, 'entrada', ID, REGUA_DA_ENTRADA)).toEqual({ reservou: true, erros: 10, travou: true });
    expect(db.chamadas).toHaveLength(1);
    expect(db.chamadas[0]?.sql).toMatch(/where t\.travada_ate is null or t\.travada_ate <= now\(\)\s+returning erros/);
    expect(db.chamadas[0]?.params).toEqual(['entrada', ID, 10, 15, null]);
    const confirmacao = bancoFalso([[{ erros: 2 }]]);
    expect(await reservarTentativa(confirmacao, 'confirmacao', ID, REGUA_DA_CONFIRMACAO)).toEqual({ reservou: true, erros: 2, travou: false });
    expect(confirmacao.chamadas[0]?.params).toEqual(['confirmacao', ID, 5, 15, 15]);
  });

  it('sem linha de volta, está travada: lê até quando, só para o prazo', async () => {
    const ate = new Date('2026-12-16T12:15:00Z');
    const db = bancoFalso([[], [{ travada_ate: ate.toISOString() }]]);
    expect(await reservarTentativa(db, 'confirmacao', ID, REGUA_DA_CONFIRMACAO)).toEqual({ reservou: false, travadaAte: ate });
  });

  it('a linha que sumiu entre as duas instruções (um acerto no meio) reserva de novo', async () => {
    const db = bancoFalso([[], [], [{ erros: 1 }]]);
    expect(await reservarTentativa(db, 'entrada', ID, REGUA_DA_ENTRADA)).toEqual({ reservou: true, erros: 1, travou: false });
    expect(db.chamadas).toHaveLength(3);
  });

  describe('o deploy antes da migration 012', () => {
    const conta = { id: ID, tenant_id: '00000000-0000-4000-8000-000000000002', email: 'pessoa@exemplo.com.br', senha_hash: hashSenha(SENHA) };
    function servico(respostas: Array<any[] | Error>) {
      const db = bancoFalso(respostas);
      const store = { temBanco: true, query: db.query.bind(db) } as unknown as StoreService;
      return { usuarios: new UsuarioService(store), db };
    }

    it('a entrada segue como era, sem a trava: a certa entra e a errada não', async () => {
      const certa = servico([[conta], semTabela(), []]);
      expect(await certa.usuarios.autenticar(conta.email, SENHA)).toEqual({ id: ID, tenant: conta.tenant_id, email: conta.email });
      const errada = servico([[conta], semTabela()]);
      expect(await errada.usuarios.autenticar(conta.email, 'errada')).toBeNull();
    });

    it('a confirmação dentro da sessão não segue sem a trava', async () => {
      const { usuarios } = servico([semTabela()]);
      await expect(usuarios.confirmarSenha(ID, SENHA)).rejects.toMatchObject({ code: '42P01' });
    });
  });
});
