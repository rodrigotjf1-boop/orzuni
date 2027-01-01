import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { randomUUID } from 'node:crypto';

import { decifrar } from '../common/cifra';
import { ErroDmsId, problemaDaProposta } from '../dms/integracao-dms';
import { StoreService } from '../store/store.service';
import {
  assinarEnvio,
  avisosAoMisterLigados,
  contarEnvio,
  lerEstadoDoMister,
  lerResposta,
  paresDeLojas,
  passosDaVolta,
  PERMISSAO_DO_MISTER,
  podeAvisarOMister,
  propostaDoItemForaDoAr,
  situacaoDosAvisosAoMister,
  type ComoFalar,
  type Desfecho,
  type EstadoDoMister,
  type LeituraDaLoja,
  type LojaDoIfood,
  type Par,
  type Passo,
  type SituacaoDosAvisosAoMister,
} from './avisos-ao-mister.regras';
import { RegemCliqueService } from './regem-clique.service';

/** A espera de cada chamada: o Regem parado nunca segura a rotina. */
const PRAZO_MS = 10_000;
/** Quantas contas por vez. */
const EM_PARALELO = 5;
/** O teto de envios de uma conta por volta; o resto vai na próxima. */
const PASSOS_POR_VOLTA = 20;
/** A cópia da API que caiu no meio devolve a vez sozinha. */
const VEZ_MS = 5 * 60_000;
/** O token recusado duas vezes, e o DMS ID que não dá a permissão. */
const ESPERA_DO_TOKEN_MS = 5 * 60_000;
const ESPERA_DO_DMS_ID_MS = 60 * 60_000;

interface LojaGuardada {
  lojaId: string;
  /** Cifrada, como o clique a guardou. */
  ligacao: string;
  permissoes: string[];
}

interface Linha {
  tenant_id: string;
  origem: string;
  loja_regem_id: string | null;
  ultimo_resumo: unknown;
  lojas: LojaGuardada[];
}

type Porta = NonNullable<RegemCliqueService['portaDoMister']>;

/** O que esta volta sabe da conta: a conexão, o que está guardado e a vez dela. */
interface Volta {
  linha: Linha;
  estado: EstadoDoMister;
  vez: string;
}

const motivoDe = (e: unknown): string => (e instanceof Error ? e.message : String(e));

const CONEXAO = `select c.tenant_id, c.origem, c.loja_regem_id, c.ultimo_resumo,
         coalesce((select jsonb_agg(jsonb_build_object('lojaId', l.loja_regem_id, 'ligacao', l.ligacao_cifrada, 'permissoes', to_jsonb(l.permissoes)) order by l.loja_regem_id)
                     from conexao_regem_ligacao l where l.tenant_id = c.tenant_id), '[]'::jsonb) as lojas
    from conexao_regem c`;

/**
 * OS AVISOS AO MISTER (Padrão DMS §15.6, porta `mister.propostas.enviar` do Regem): conta ao Regem que um item saiu do ar
 * no iFood há mais de 10 minutos, repete de hora em hora enquanto dura e encerra quando acaba. As regras estão em
 * `avisos-ao-mister.regras.ts`; aqui ficam o banco e a rede.
 *
 * Lê o que o vigia já gravou (nunca chama o iFood). O que já foi mandado fica na chave `mister` da coluna
 * `conexao_regem.ultimo_resumo`, e só esta rotina escreve nela. Cada gravação confere a VEZ: com duas cópias da API no ar,
 * uma só manda. Nenhuma trava do banco fica presa durante a rede.
 */
@Injectable()
export class AvisosAoMisterService {
  private readonly log = new Logger('avisos-ao-mister');
  private rodando = false;

  /** Trocado nos testes. */
  agora: () => Date = () => new Date();

  constructor(
    private readonly store: StoreService,
    private readonly clique: RegemCliqueService,
  ) {}

  /**
   * A cada 2 minutos, no minuto entre duas varreduras do vigia. A volta é curta porque o relógio recomeça a cada deploy; a
   * hora do último envio de cada aviso está no banco.
   */
  @Cron('30 1-59/2 * * * *')
  async agendada(): Promise<void> {
    if (!avisosAoMisterLigados()) return;
    await this.volta().catch((e: unknown) => this.log.error(`a volta dos avisos ao Mister falhou: ${motivoDe(e)}`));
  }

  /** Uma volta por todas as contas. A falha de uma não para as outras. */
  async volta(): Promise<void> {
    if (!avisosAoMisterLigados() || this.rodando) return;
    const porta = this.clique.portaDoMister;
    if (!porta) return;
    this.rodando = true;
    try {
      // Só quem deu a permissão pelo clique, ou quem ainda tem um aviso aberto.
      const linhas: Linha[] = await this.store.query(
        `${CONEXAO}
          where (c.origem = 'clique' and exists (select 1 from conexao_regem_ligacao l where l.tenant_id = c.tenant_id and l.permissoes @> array[$1::text]))
             or coalesce(c.ultimo_resumo->'mister'->'abertas', '{}'::jsonb) <> '{}'::jsonb
          order by c.tenant_id`,
        [PERMISSAO_DO_MISTER],
      );
      for (let i = 0; i < linhas.length; i += EM_PARALELO) {
        await Promise.all(
          linhas.slice(i, i + EM_PARALELO).map((linha) => this.daConta(linha, porta).catch((e: unknown) => this.log.warn(`avisos ao Mister de uma conta falharam nesta volta: ${motivoDe(e)}`))),
        );
      }
    } finally {
      this.rodando = false;
    }
  }

  /** Para a linha da tela. Com os avisos desligados no servidor, ou sem o clique, não há o que dizer. */
  async situacao(tenant: string): Promise<SituacaoDosAvisosAoMister | undefined> {
    if (!avisosAoMisterLigados() || !this.clique.disponivel) return undefined;
    const [linha]: Linha[] = await this.store.query(`${CONEXAO} where c.tenant_id = $1`, [tenant]);
    if (linha?.origem !== 'clique') return undefined;
    return situacaoDosAvisosAoMister(linha.lojas, await this.pares(linha), lerEstadoDoMister(linha.ultimo_resumo));
  }

  private async daConta(linha: Linha, porta: Porta): Promise<void> {
    const leituras: LeituraDaLoja[] = [];
    for (const { merchantId, loja } of await this.pares(linha)) leituras.push({ loja, ...(await this.store.itensDoVigia(merchantId)) });
    if (!this.passos({ linha, estado: lerEstadoDoMister(linha.ultimo_resumo) }, leituras).length) return;

    // A conta de novo, com o que está guardado AGORA: a outra cópia pode ter mandado há pouco.
    const v = await this.pegarVez(linha);
    if (!v) return;
    const paradas = new Set<string>();
    let feitos = 0;
    for (const passo of this.passos(v, leituras)) {
      if (paradas.has(passo.loja)) continue;
      if (++feitos > PASSOS_POR_VOLTA) break;
      const r = await this.dar(passo, v, porta);
      if (r === 'perdi_a_vez') return;
      if (r === 'parar_a_loja') paradas.add(passo.loja);
    }
    await this.gravar(v, { soltar: true });
  }

  private passos(v: Pick<Volta, 'linha' | 'estado'>, leituras: readonly LeituraDaLoja[]): Passo[] {
    const agora = this.agora();
    const falar = (lojaId: string): ComoFalar => {
      const guardado = v.estado.lojas[lojaId];
      if (!podeAvisarOMister(v.linha.lojas.find((l) => l.lojaId === lojaId)) || guardado?.parado) return 'nunca';
      const ate = guardado?.esperarAte;
      return ate && Date.parse(ate) > agora.getTime() ? 'espere' : 'sim';
    };
    return passosDaVolta({ estado: v.estado, leituras, falar, agora });
  }

  /** As lojas do iFood da conta, cada uma com a loja do Regem dela. A conexão pela chave colada não diz de qual loja é. */
  private async pares(linha: Linha): Promise<Par[]> {
    if (linha.origem !== 'clique') return [];
    const doIfood: LojaDoIfood[] = (
      await this.store.query(
        `select c.merchant_id,
                (select l.conta_pede->>'loja_id' from ligacao_dms l
                  where l.conta_id = c.id and l.produto = 'regem' and l.revogada_em is null and l.conta_pede->>'loja_id' is not null
                  order by l.segredo_em desc limit 1) as loja_no_regem
           from conta_ifood c
          where c.tenant_id = $1 and c.status = 'connected' and c.so_integracao = false
          order by c.criado_em, c.id`,
        [linha.tenant_id],
      )
    ).map((r) => ({ merchantId: r.merchant_id, lojaNoRegem: r.loja_no_regem }));
    return paresDeLojas(doIfood, linha.loja_regem_id);
  }

  // ───────────────────────────── a vez e o que fica guardado ─────────────────────────────

  /** Reserva a conta para esta volta. `null` = outra cópia da API está com ela. */
  private async pegarVez(linha: Linha): Promise<Volta | null> {
    const vez = randomUUID();
    const agora = this.agora();
    const [r] = await this.store.query(
      `update conexao_regem
          set ultimo_resumo = jsonb_set(coalesce(ultimo_resumo, '{}'::jsonb), '{mister}',
                coalesce(ultimo_resumo->'mister', '{}'::jsonb) || jsonb_build_object('vez', $2::text, 'vezAte', $3::text))
        where tenant_id = $1 and coalesce(ultimo_resumo->'mister'->>'vezAte', '') collate "C" <= $4::text
        returning ultimo_resumo`,
      [linha.tenant_id, vez, new Date(agora.getTime() + VEZ_MS).toISOString(), agora.toISOString()],
    );
    return r ? { linha, estado: lerEstadoDoMister(r.ultimo_resumo), vez } : null;
  }

  /** Grava o que esta volta já sabe, se a vez ainda é dela. `false` = houve clique novo no meio. */
  private async gravar(v: Volta, o?: { soltar: boolean }): Promise<boolean> {
    const vezAte = new Date(this.agora().getTime() + VEZ_MS).toISOString();
    const mister = o?.soltar ? v.estado : { ...v.estado, vez: v.vez, vezAte };
    const gravadas = await this.store.query(
      `update conexao_regem set ultimo_resumo = jsonb_set(ultimo_resumo, '{mister}', $3::jsonb)
        where tenant_id = $1 and ultimo_resumo->'mister'->>'vez' = $2::text
        returning tenant_id`,
      [v.linha.tenant_id, v.vez, JSON.stringify(mister)],
    );
    return gravadas.length > 0;
  }

  // ───────────────────────────── um passo ─────────────────────────────

  private async dar(passo: Passo, v: Volta, porta: Porta): Promise<'segue' | 'parar_a_loja' | 'perdi_a_vez'> {
    const { abertas, lojas } = v.estado;
    if (passo.faz === 'esquecer') {
      delete abertas[passo.chave];
      return (await this.gravar(v)) ? 'segue' : 'perdi_a_vez';
    }

    let r: Desfecho;
    if (passo.faz === 'encerrar') {
      r = await this.enviar(v, passo.loja, porta, '/encerrar', () => ({ chave: passo.chave, motivo: passo.motivo }));
    } else {
      const empresa = await this.empresaNoRegem(v, passo.loja, porta);
      if (typeof empresa !== 'string') {
        r = empresa;
      } else {
        // Anota ANTES de mandar: se a resposta se perder, o aviso ainda é encerrado quando acabar.
        if (abertas[passo.chave]?.desde !== passo.desde) abertas[passo.chave] = { loja: passo.loja, desde: passo.desde, enviadaEm: null };
        contarEnvio((lojas[passo.loja] ??= {}), this.agora());
        if (!(await this.gravar(v))) return 'perdi_a_vez';
        r = await this.enviar(v, passo.loja, porta, '', (numero, agora) => {
          const proposta = propostaDoItemForaDoAr({ ...passo, numero, empresa, agora });
          return problemaDaProposta(proposta) ?? proposta;
        });
      }
    }

    const loja = (lojas[passo.loja] ??= {});
    let segue: 'segue' | 'parar_a_loja' = 'segue';
    if (r.tipo === 'ok') {
      delete loja.esperarAte;
      if (passo.faz === 'encerrar') delete abertas[passo.chave];
      else abertas[passo.chave] = { loja: passo.loja, desde: passo.desde, enviadaEm: this.agora().toISOString() };
    } else {
      this.log.warn(`aviso ao Mister (${passo.faz === 'encerrar' ? 'encerrar' : 'item fora do ar'}): ${r.detalhe}`);
      if (r.tipo === 'nao_repetir') {
        const aberta = abertas[passo.chave];
        if (passo.faz === 'encerrar') delete abertas[passo.chave];
        else if (aberta) aberta.recusada = true;
      } else {
        segue = 'parar_a_loja';
      }
      if (r.tipo === 'parar') {
        lojas[passo.loja] = { parado: { motivo: r.motivo, em: this.agora().toISOString() } };
        for (const [k, a] of Object.entries(abertas)) if (a.loja === passo.loja) delete abertas[k];
      }
      if (r.tipo === 'esperar') {
        loja.esperarAte = r.ate;
        if (r.reler) delete loja.empresa;
      }
    }
    return (await this.gravar(v)) ? segue : 'perdi_a_vez';
  }

  // ───────────────────────────── a rede ─────────────────────────────

  /** O código da empresa no Regem, lido uma vez por clique. Só vem para quem tem a permissão. */
  private async empresaNoRegem(v: Volta, lojaId: string, porta: Porta): Promise<string | Exclude<Desfecho, { tipo: 'ok' }>> {
    const guardada = v.estado.lojas[lojaId]?.empresa;
    if (guardada) return guardada;
    const r = await this.comToken(v, lojaId, porta, (cabecalhos) =>
      this.clique.buscar(`${porta.recurso}/loja`, { headers: cabecalhos, redirect: 'manual', signal: AbortSignal.timeout(PRAZO_MS) }),
    );
    if (r.tipo !== 'ok') return r;
    const { empresa_id: empresa, loja_id: loja } = r.corpo;
    if (typeof empresa !== 'string' || !empresa) return { tipo: 'parar', motivo: 'permissao-retirada', detalhe: 'o Regem não trouxe a permissão desta loja' };
    if (loja !== lojaId) return { tipo: 'parar', motivo: 'ligacao-invalida', detalhe: 'a ligação guardada é de outra loja do Regem' };
    (v.estado.lojas[lojaId] ??= {}).empresa = empresa;
    return empresa;
  }

  /**
   * Manda um corpo, assinado sobre o texto que vai, com o número também no `webhook-id`. O corpo que vem como frase é o
   * problema que ele tem: nada sai, e o mesmo não se tenta de novo.
   */
  private async enviar(v: Volta, lojaId: string, porta: Porta, caminho: '' | '/encerrar', montar: (numero: string, agora: Date) => object | string): Promise<Desfecho> {
    const numero = `orz-${randomUUID()}`;
    const corpo = montar(numero, this.agora());
    if (typeof corpo === 'string') return { tipo: 'nao_repetir', detalhe: corpo };
    const texto = JSON.stringify(corpo);
    return this.comToken(v, lojaId, porta, (cabecalhos, ligacao) =>
      this.clique.buscar(`${porta.recurso}/mister/propostas${caminho}`, {
        method: 'POST',
        headers: { ...cabecalhos, ...assinarEnvio(ligacao, numero, texto, this.agora()), 'content-type': 'application/json' },
        body: texto,
        redirect: 'manual',
        signal: AbortSignal.timeout(PRAZO_MS),
      }),
    );
  }

  /** A chamada com o token do DMS ID. O token recusado é trocado uma vez, com assinatura nova. */
  private async comToken(v: Volta, lojaId: string, porta: Porta, chamar: (cabecalhos: Record<string, string>, ligacao: string) => Promise<Response>): Promise<Desfecho> {
    let ligacao: string;
    try {
      ligacao = decifrar(v.linha.lojas.find((l) => l.lojaId === lojaId)?.ligacao ?? '');
    } catch {
      return { tipo: 'parar', motivo: 'ligacao-invalida', detalhe: 'a ligação da loja não abre com a chave atual' };
    }
    const daqui = (ms: number) => new Date(this.agora().getTime() + ms).toISOString();
    for (let tentativa = 1; ; tentativa++) {
      let token: string;
      try {
        token = await porta.token();
      } catch (e) {
        const recusou = e instanceof ErroDmsId && e.status >= 400 && e.status < 500;
        return recusou ? { tipo: 'esperar', ate: daqui(ESPERA_DO_DMS_ID_MS), detalhe: motivoDe(e) } : { tipo: 'sem_resposta', detalhe: motivoDe(e) };
      }
      let r: Desfecho;
      try {
        const res = await chamar({ authorization: `Bearer ${token}`, 'DMS-Ligacao': ligacao, accept: 'application/json' }, ligacao);
        r = lerResposta({ status: res.status, corpo: await res.json().catch((): null => null), retryAfter: res.headers.get('retry-after') }, this.agora());
      } catch {
        return { tipo: 'sem_resposta', detalhe: 'o Regem não respondeu' };
      }
      if (r.tipo !== 'token') return r;
      porta.esquecer();
      if (tentativa === 2) return { tipo: 'esperar', ate: daqui(ESPERA_DO_TOKEN_MS), detalhe: r.detalhe };
    }
  }
}
