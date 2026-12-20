import { Injectable, Logger } from '@nestjs/common';
import { StoreService } from '../store/store.service';
import { hashSenha, conferirSenha } from './senha';
import {
  faltaATabela,
  gastarTempoDeSenha,
  REGUA_DA_CONFIRMACAO,
  REGUA_DA_ENTRADA,
  reservarTentativa,
  type VezDaSenha,
  zerarTentativas,
} from './trava-da-senha';

const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
/** O maior endereço de e-mail que existe (RFC 5321, com a errata 1690). O tamanho se confere antes do formato. */
const MAX_DO_EMAIL = 254;
const emailValido = (e: string) => e.length <= MAX_DO_EMAIL && EMAIL_RE.test(e);

/** A senha conferida dentro da sessão: certa, errada (com quantas erradas e se travou agora) ou recusada pela trava. */
export type ConfirmacaoDaSenha =
  | { ok: true }
  | { ok: false; travada: false; erros: number; travou: boolean }
  | { ok: false; travada: true; travadaAte: Date | null };

@Injectable()
export class UsuarioService {
  private readonly logger = new Logger('usuario');
  private avisouSemTabela = false;
  constructor(private readonly store: StoreService) {}

  /** Cria uma conta (e-mail + senha). Sem confirmação por e-mail nesta fase. */
  async cadastrar(email: string, senha: string): Promise<{ ok: boolean; erro?: string; userId?: string }> {
    const e = (email ?? '').trim().toLowerCase();
    if (!emailValido(e)) return { ok: false, erro: 'e-mail inválido' };
    if ((senha ?? '').length < 8) return { ok: false, erro: 'a senha precisa de ao menos 8 caracteres' };
    if (!this.store.temBanco) return { ok: false, erro: 'banco indisponível' };
    try {
      const rows = await this.store.query(
        `insert into usuario (email, senha_hash) values ($1, $2) returning id`,
        [e, hashSenha(senha)],
      );
      return { ok: true, userId: rows[0].id };
    } catch (err: any) {
      const msg = err?.message ?? '';
      if (/duplicate|unique|23505/i.test(msg)) return { ok: false, erro: 'já existe uma conta com esse e-mail' };
      this.logger.warn(`cadastrar falhou: ${msg}`);
      return { ok: false, erro: 'não foi possível criar a conta' };
    }
  }

  /**
   * Confere e-mail + senha na ENTRADA. Retorna a conta (id, tenant, email) ou null.
   *
   * Com a trava por conta (`trava-da-senha.ts`): a vez é reservada antes de conferir; 10 erradas seguidas travam a conta
   * por 15 minutos, e a travada recusa sem conferir a senha. Por fora, a recusa é sempre a mesma (null): não diz se a conta
   * existe nem se está travada, e a conta que não existe e a travada gastam o tempo de uma conferência.
   */
  async autenticar(email: string, senha: string): Promise<{ id: string; tenant: string; email: string } | null> {
    const e = (email ?? '').trim().toLowerCase();
    if (!emailValido(e) || !senha || !this.store.temBanco) return null;
    try {
      const rows = await this.store.query(
        `select id, tenant_id, email, senha_hash from usuario where lower(email) = $1 limit 1`,
        [e],
      );
      const u = rows[0];
      if (!u) {
        gastarTempoDeSenha(senha);
        return null;
      }
      const vez = await this.reservarNaEntrada(u.id);
      if (!vez) {
        // Sem a tabela da trava (o deploy chegou antes da migration 012): a entrada segue como era, sem a trava.
        if (!conferirSenha(senha, u.senha_hash)) return null;
      } else if (!vez.reservou) {
        gastarTempoDeSenha(senha);
        this.logger.warn(`entrada travada: conta ${u.id}`);
        return null;
      } else if (!conferirSenha(senha, u.senha_hash)) {
        if (vez.travou) this.logger.warn(`entrada travou: conta ${u.id} com ${vez.erros} senhas erradas seguidas (${REGUA_DA_ENTRADA.minutos} minutos)`);
        return null;
      } else {
        await zerarTentativas(this.store, 'entrada', u.id).catch((err: any) => this.logger.warn(`zerar a trava da entrada falhou: ${err?.message ?? err}`));
      }
      this.store.query(`update usuario set ultimo_login = now() where id = $1`, [u.id]).catch(() => {});
      return { id: u.id, tenant: u.tenant_id, email: u.email };
    } catch (err: any) {
      this.logger.warn(`autenticar falhou: ${err?.message ?? err}`);
      return null;
    }
  }

  /** A vez na entrada; nula só quando a tabela da trava ainda não existe (avisa no log uma vez). */
  private async reservarNaEntrada(usuarioId: string): Promise<VezDaSenha | null> {
    try {
      return await reservarTentativa(this.store, 'entrada', usuarioId, REGUA_DA_ENTRADA);
    } catch (err) {
      if (!faltaATabela(err)) throw err;
      if (!this.avisouSemTabela) {
        this.avisouSemTabela = true;
        this.logger.error('a trava por conta das senhas está SEM a tabela senha_tentativa (migration 012): a entrada segue sem a trava até a migration');
      }
      return null;
    }
  }

  /**
   * Confere a senha de quem JÁ está na sessão (a página de autorização por clique), contada na conta dele, na porta da
   * confirmação: 5 erradas em 15 minutos travam 15 minutos. Separada da entrada: o login continua normal. Sem a tabela da
   * trava, lança — a confirmação não segue sem a trava.
   */
  async confirmarSenha(usuarioId: string, senha: string): Promise<ConfirmacaoDaSenha> {
    const vez = await reservarTentativa(this.store, 'confirmacao', usuarioId, REGUA_DA_CONFIRMACAO);
    if (!vez.reservou) {
      gastarTempoDeSenha(senha);
      return { ok: false, travada: true, travadaAte: vez.travadaAte };
    }
    const [u] = await this.store.query(`select senha_hash from usuario where id = $1`, [usuarioId]);
    if (!u) gastarTempoDeSenha(senha);
    if (!u || !conferirSenha(senha, u.senha_hash)) {
      if (vez.travou) this.logger.warn(`confirmação com senha travou: conta ${usuarioId} com ${vez.erros} senhas erradas (${REGUA_DA_CONFIRMACAO.minutos} minutos)`);
      return { ok: false, travada: false, erros: vez.erros, travou: vez.travou };
    }
    await zerarTentativas(this.store, 'confirmacao', usuarioId);
    return { ok: true };
  }
}
