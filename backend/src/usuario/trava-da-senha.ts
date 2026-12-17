import { conferirSenha } from './senha';

/**
 * A trava por conta das senhas (a mesma régua da família de produtos DMS): as senhas erradas contadas por CONTA, em cada
 * porta que confere senha, numa tabela (`senha_tentativa`, migration 012).
 *
 * - `entrada` — o login (`POST /v1/auth/login` e o login logo depois do cadastro): 10 erradas seguidas travam 15 minutos.
 * - `confirmacao` — a senha conferida dentro da sessão (a página de autorização por clique), contada em quem está na
 *   sessão: 5 erradas em 15 minutos travam 15 minutos. Separada da entrada: o login continua normal.
 *
 * A vez de conferir é RESERVADA antes da conferência, na mesma instrução que confere o teto: N pedidos ao mesmo tempo
 * numa conta no limite fazem UMA conferência. O acerto zera (apaga a linha). Travada, a porta recusa SEM conferir a senha
 * e gasta o tempo de uma conferência. A trava não se desfaz antes do prazo.
 */
export type PortaDaSenha = 'entrada' | 'confirmacao';

export interface ReguaDaTrava {
  /** Com quantas erradas a porta trava. */
  erros: number;
  /** Por quantos minutos fica travada. */
  minutos: number;
  /** As erradas contam dentro desta janela (minutos); nula: contam seguidas, até o acerto. */
  janelaMin: number | null;
}

export const REGUA_DA_ENTRADA: Readonly<ReguaDaTrava> = Object.freeze({ erros: 10, minutos: 15, janelaMin: null });
export const REGUA_DA_CONFIRMACAO: Readonly<ReguaDaTrava> = Object.freeze({ erros: 5, minutos: 15, janelaMin: 15 });

/** A vez de conferir uma senha: reservada (com quantas erradas a conta terá se esta errar) ou recusada pela trava. */
export type VezDaSenha = { reservou: true; erros: number; travou: boolean } | { reservou: false; travadaAte: Date | null };

/** O que a trava precisa do banco: a consulta do `StoreService` (fora de transação — a errada conta mesmo com a recusa). */
export interface BancoDaTrava {
  query(sql: string, params?: any[]): Promise<any[]>;
}

/**
 * Reserva a vez de conferir uma senha nesta porta e conta. UMA instrução: soma a errada (provisória), confere o teto e,
 * no teto, já fecha a porta — tudo só se ela não estiver travada. Sem linha de volta = travada (nada foi reservado).
 */
export async function reservarTentativa(db: BancoDaTrava, porta: PortaDaSenha, usuarioId: string, regua: Readonly<ReguaDaTrava>): Promise<VezDaSenha> {
  for (let volta = 0; volta < 2; volta++) {
    const [reservada] = await db.query(
      `insert into senha_tentativa as t (porta, usuario_id, erros, ultimo_erro_em, travada_ate)
       values ($1, $2, 1, now(), case when 1 >= $3::int then now() + make_interval(mins => $4::int) end)
       on conflict (porta, usuario_id) do update
          set erros = case when $5::int is not null and t.ultimo_erro_em < now() - make_interval(mins => $5::int)
                           then 1 else t.erros + 1 end,
              ultimo_erro_em = now(),
              travada_ate = case when (case when $5::int is not null and t.ultimo_erro_em < now() - make_interval(mins => $5::int)
                                            then 1 else t.erros + 1 end) >= $3::int
                                 then now() + make_interval(mins => $4::int) end
        where t.travada_ate is null or t.travada_ate <= now()
       returning erros`,
      [porta, usuarioId, regua.erros, regua.minutos, regua.janelaMin],
    );
    if (reservada) {
      const erros = Number(reservada.erros);
      return { reservou: true, erros, travou: erros >= regua.erros };
    }
    // Travada: lê até quando, só para dizer o prazo a quem está na sessão (a decisão já foi tomada na instrução de cima).
    const [t] = await db.query(`select travada_ate from senha_tentativa where porta = $1 and usuario_id = $2`, [porta, usuarioId]);
    if (t) return { reservou: false, travadaAte: t.travada_ate ? new Date(t.travada_ate) : null };
    // A linha sumiu entre as duas instruções: só o ACERTO a apaga, então a conta não está mais travada — reserva de novo.
  }
  // Travada e apagada duas vezes no meio: a conta acertou duas vezes neste instante; esta segue como a primeira da conta.
  return { reservou: true, erros: 1, travou: 1 >= regua.erros };
}

/** O acerto zera a conta nesta porta. */
export async function zerarTentativas(db: BancoDaTrava, porta: PortaDaSenha, usuarioId: string): Promise<void> {
  await db.query(`delete from senha_tentativa where porta = $1 and usuario_id = $2`, [porta, usuarioId]);
}

/** Até quando a conta está travada nesta porta (nula: não está). Só para a tela; quem decide é `reservarTentativa`. */
export async function travadaAteNaPorta(db: BancoDaTrava, porta: PortaDaSenha, usuarioId: string): Promise<Date | null> {
  const [t] = await db.query(`select travada_ate from senha_tentativa where porta = $1 and usuario_id = $2 and travada_ate > now()`, [porta, usuarioId]);
  return t?.travada_ate ? new Date(t.travada_ate) : null;
}

/** A tabela da trava ainda não existe (o deploy chegou antes da migration 012). */
export function faltaATabela(e: unknown): boolean {
  return (e as { code?: string } | null)?.code === '42P01';
}

/** Um resumo no formato do `hashSenha` (sal de 16 bytes, resumo de 64) que nenhuma senha produz. */
const RESUMO_QUE_NUNCA_CONFERE = `${'0'.repeat(32)}:${'0'.repeat(128)}`;

/** Gasta o tempo de uma conferência de senha, sem conferir nada: a conta que não existe e a travada respondem no mesmo tempo. */
export function gastarTempoDeSenha(senha: string): void {
  conferirSenha(senha || '-', RESUMO_QUE_NUNCA_CONFERE);
}

/** Quantos minutos faltam para a trava acabar (no mínimo 1; sem a hora, a régua inteira). */
export function minutosQueFaltam(travadaAte: Date | null, regua: Readonly<ReguaDaTrava>, agora = Date.now()): number {
  if (!travadaAte) return regua.minutos;
  return Math.max(1, Math.ceil((travadaAte.getTime() - agora) / 60_000));
}
