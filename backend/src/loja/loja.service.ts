import { Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import { IfoodMerchantService } from '../ifood/ifood-merchant.service';
import type { ResultadoEscrita } from '../catalogo/catalogo.service';
import { daHoraDaLoja, FUSO_PADRAO, fusoDaUf, instanteDaHoraDaLoja, noRelogioDeBrasilia, paraHoraDaLoja, siglaDaUf } from './hora-da-loja';

/** Uma pausa da loja. `inicio` e `fim` na hora dela, com o deslocamento escrito (2026-12-24T18:00:01-03:00). */
export interface PausaDaLoja {
  id: string;
  descricao: string;
  inicio: string;
  fim: string;
}

/** O fuso da loja. `lido: false` = só suposto: o cadastro não veio ou veio sem UF, e vale o horário de Brasília. */
interface FusoDaLoja {
  fuso: string;
  lido: boolean;
}

const FUSO_SUPOSTO: FusoDaLoja = { fuso: FUSO_PADRAO, lido: false };

/** O período de uma pausa: `start`/`end` como vão ao iFood (o relógio da loja, sem fuso) e os instantes, para as contas. */
interface Periodo extends FusoDaLoja {
  start: string;
  end: string;
  inicioMs: number;
  fimMs: number;
}

/** Os instantes de uma pausa como o iFood a guarda. `null` quando não dá para ler. */
function instantes(i: any, fuso: string): { inicioMs: number; fimMs: number } | null {
  const inicioMs = instanteDaHoraDaLoja(i?.start, fuso);
  const fimMs = instanteDaHoraDaLoja(i?.end, fuso);
  return inicioMs === null || fimMs === null ? null : { inicioMs, fimMs };
}

/** O período pedido, na hora da loja. `null` quando uma das datas não existe. */
function periodoPedido(inicio: unknown, fim: unknown, { fuso, lido }: FusoDaLoja): Periodo | null {
  const start = paraHoraDaLoja(inicio, fuso);
  const end = paraHoraDaLoja(fim, fuso);
  const t = instantes({ start, end }, fuso);
  return start && end && t ? { fuso, lido, start, end, ...t } : null;
}

/** O início e o fim para quem lê de fora: a hora gravada com o deslocamento da loja. Hora ilegível segue como veio. */
function horario(i: any, fuso: string): { inicio: string; fim: string } {
  return { inicio: daHoraDaLoja(i.start, fuso) ?? i.start, fim: daHoraDaLoja(i.end, fuso) ?? i.end };
}

const pausaDaLoja = (i: any, fuso: string): PausaDaLoja => ({ id: i.id, descricao: i.description ?? '', ...horario(i, fuso) });

/** A resposta de `p`, ou `null` se passar do prazo (a leitura segue sozinha; quem espera não fica preso a ela). */
async function noPrazo<T>(p: Promise<T>, ms: number): Promise<T | null> {
  let relogio: NodeJS.Timeout | undefined;
  const estourou = new Promise<null>((ok) => {
    relogio = setTimeout(() => ok(null), ms);
  });
  try {
    return await Promise.race([p, estourou]);
  } finally {
    clearTimeout(relogio);
  }
}

/**
 * Módulo Loja (Merchant) — modelo canônico do Orzuni sobre a Merchant API do iFood.
 * Cobre os critérios de homologação do módulo Merchant: detalhe, status, interrupções
 * (pausa) e horário de funcionamento. Traduz os erros do iFood (409 overlap / recently
 * created, 400 turnos sobrepostos) em mensagens claras; o código cru vai para a telemetria.
 */
@Injectable()
export class LojaService {
  private readonly logger = new Logger('loja');
  /** O fuso de cada loja, pela UF do cadastro no iFood. */
  private readonly fusos = new Map<string, FusoDaLoja & { ate: number }>();

  constructor(private readonly ifood: IfoodMerchantService) {}

  // extrai code/message do corpo de erro do iFood
  private erroIfood(data: any): { codigo?: string; mensagem: string } {
    const e = data?.error ?? data;
    const codigo = e?.code;
    const mensagem = e?.message || (codigo ? `erro ${codigo}` : 'não foi possível concluir a operação');
    return { codigo, mensagem };
  }

  /** Lojas autorizadas ao app (com paginação opcional). */
  async lojas(page?: number, size?: number) {
    const m = await this.ifood.merchants(page, size);
    return m.map((x) => ({ id: x.id, nome: x.name, razaoSocial: (x as any).corporateName ?? x.name }));
  }

  /** Painel da loja: detalhe + status operacional normalizados. */
  async painel(merchantId: string) {
    const [d, statusArr] = await Promise.all([this.ifood.detalhe(merchantId), this.ifood.status(merchantId)]);
    const detalhe = d
      ? {
          id: d.id,
          nome: d.name,
          razaoSocial: d.corporateName,
          tipo: d.type,
          statusCadastral: d.status, // ex.: DISABLED/ENABLED (cadastro)
          endereco: d.address
            ? {
                rua: d.address.street,
                numero: d.address.number,
                bairro: d.address.district,
                cidade: d.address.city,
                uf: d.address.state,
                cep: d.address.postalCode,
              }
            : null,
          fuso: this.guardarFuso(merchantId, d)?.fuso ?? null, // a hora das pausas é a da loja: a tela abre o formulário nela
          operacoes: (d.operations ?? []).map((o: any) => o.name),
        }
      : null;

    // status: pega o primeiro canal/operação (ex.: ifood-app/delivery)
    const s = statusArr[0];
    const status = s
      ? {
          aberta: !!s.available,
          estado: s.state, // OK | WARNING | CLOSED | ERROR
          titulo: s.message?.title ?? '',
          canal: s.salesChannel,
          operacao: s.operation,
          validacoes: (s.validations ?? []).map((v: any) => ({
            id: v.id,
            estado: v.state,
            titulo: v.message?.title ?? '',
            subtitulo: v.message?.subtitle ?? '',
          })),
        }
      : null;

    return { detalhe, status };
  }

  /**
   * O fuso da loja, pela UF do cadastro no iFood; vale por horas. Leitura que falha ou demora não derruba a pausa: segue
   * o último fuso lido desta loja ou, sem nenhum, o suposto, sem guardar, e a próxima chamada lê de novo.
   */
  private async fusoDaLoja(merchantId: string): Promise<FusoDaLoja> {
    const guardado = this.fusos.get(merchantId);
    if (guardado && guardado.ate > Date.now()) return guardado;
    const leitura = async () => this.guardarFuso(merchantId, await this.ifood.detalhe(merchantId));
    const daLoja = await noPrazo(leitura(), LojaService.PRAZO_DA_LEITURA_MS).catch(() => null);
    if (daLoja) return daLoja;
    const usado = guardado ?? FUSO_SUPOSTO;
    this.logger.warn(`loja ${merchantId}: não li o cadastro no iFood; a hora das pausas segue em ${usado.fuso}`);
    return usado;
  }

  /** Guarda o fuso pela UF do detalhe já lido; sem UF, segue o que já se sabia da loja. `null` quando o detalhe não veio. */
  private guardarFuso(merchantId: string, detalhe: any): FusoDaLoja | null {
    if (!detalhe) return null;
    const antes = this.fusos.get(merchantId);
    const uf = siglaDaUf(detalhe.address?.state);
    if (!uf && !antes) this.logger.warn(`loja ${merchantId}: sem UF conhecida no cadastro do iFood; a hora das pausas segue em ${FUSO_PADRAO}`);
    const { fuso, lido } = uf ? { fuso: fusoDaUf(uf), lido: true } : (antes ?? FUSO_SUPOSTO);
    this.fusos.set(merchantId, { fuso, lido, ate: Date.now() + LojaService.VALIDADE_DO_FUSO_MS });
    return { fuso, lido };
  }

  /** Interrupções (pausas) vigentes e futuras, na hora da loja. A leitura que falha é erro, nunca "nenhuma pausa". */
  async interrupcoes(merchantId: string): Promise<PausaDaLoja[]> {
    if (!merchantId) return []; // conta ainda sem loja
    const [lista, { fuso }] = await Promise.all([this.ifood.interrupcoes(merchantId), this.fusoDaLoja(merchantId)]);
    // Sem ter lido o cadastro nenhuma vez, a hora sairia no fuso suposto sem nada que o dissesse: fora do horário de
    // Brasília, quem confere por aqui daria por acabada uma pausa que ainda vale.
    if (lista.length && !this.fusos.has(merchantId))
      throw new ServiceUnavailableException('Não consegui ler o cadastro da loja no iFood agora, e é ele que diz a hora das pausas. Tente de novo em instantes.');
    return lista.map((i) => pausaDaLoja(i, fuso));
  }

  /** Cria uma pausa (interrupção). `inicio`/`fim` em ISO 8601: sem fuso é a hora da loja; com fuso, um instante. */
  async criarInterrupcao(merchantId: string, dados: { descricao: string; inicio: string; fim: string }): Promise<{ ok: boolean; id?: string; erro?: string; codigo?: string }> {
    if (!dados.inicio || !dados.fim) return { ok: false, erro: 'informe início e fim da pausa' };
    const p = periodoPedido(dados.inicio, dados.fim, await this.fusoDaLoja(merchantId));
    if (!p) return { ok: false, erro: LojaService.DATAS_INVALIDAS };
    if (p.fimMs <= p.inicioMs) return { ok: false, erro: 'o fim deve ser depois do início' };
    if (!LojaService.duracaoValida(p)) return { ok: false, erro: LojaService.DURACAO_INVALIDA };
    const { r } = await this.enviarPausa(merchantId, dados.descricao?.trim() || 'Pausa', p);
    if (r.status === 201) return { ok: true, id: r.data?.id };
    const e = this.erroIfood(r.data);
    // mensagens amigáveis para os códigos que a homologação testa
    const amigavel =
      e.codigo === 'InterruptionOverlap' ? 'Já existe uma pausa que se sobrepõe a esse período.' : e.mensagem;
    return { ok: false, erro: amigavel, codigo: e.codigo };
  }

  /** Cancela uma pausa. iFood recusa (409) logo após criar (RecentlyCreatedInterruption). */
  async cancelarInterrupcao(merchantId: string, id: string): Promise<{ ok: boolean; erro?: string; codigo?: string }> {
    const r = await this.ifood.removerInterrupcao(merchantId, id);
    if (r.status >= 200 && r.status < 300) return { ok: true };
    const e = this.erroIfood(r.data);
    const amigavel =
      e.codigo === 'RecentlyCreatedInterruption' ? 'A pausa foi criada há pouco — aguarde alguns instantes para cancelar.' : e.mensagem;
    return { ok: false, erro: amigavel, codigo: e.codigo };
  }

  // ───────── porta MCP (ResultadoEscrita): pausar a loja inteira no iFood ─────────
  // Métodos próprios da porta, que devolvem o envelope `ResultadoEscrita` (como o
  // catálogo). Os `{ ok, ... }` acima continuam para o REST/front. Pedido do Regem
  // (F5 da "pausa por canal"): o criar devolve o id, a descrição e o início e o fim que
  // ficaram GRAVADOS no iFood (com `confere`); o 409 devolve a pausa que já vale; o
  // remover é idempotente (já removida = sucesso).

  private static readonly MIN_PAUSA_MS = 60_000; // 1 minuto
  private static readonly MAX_PAUSA_MS = 7 * 24 * 60 * 60_000; // 7 dias
  private static readonly DURACAO_INVALIDA = 'A pausa precisa durar de 1 minuto a 7 dias.';
  private static readonly DATAS_INVALIDAS =
    'Início e fim precisam estar em ISO 8601. Sem fuso, vale a hora da loja (ex.: 2026-11-10T14:00:00); com fuso também serve (ex.: 2026-11-10T14:00:00-03:00).';

  /** A UF da loja quase nunca muda: uma leitura do cadastro vale meio dia. */
  private static readonly VALIDADE_DO_FUSO_MS = 12 * 60 * 60_000;
  /** Cada leitura de apoio (o cadastro, a lista de pausas) tem prazo curto: tem gente esperando a pausa. */
  private static readonly PRAZO_DA_LEITURA_MS = 3_000;
  /** O Regem espera 15 s pela resposta: a conferência depois do 201 não passa de 10 s contados do pedido. */
  private static readonly PRAZO_DA_CONFERENCIA_MS = 10_000;
  /** No 409 a lista É a resposta (qual pausa já vale): espera até 13 s contados do pedido. */
  private static readonly PRAZO_DA_SOBREPOSTA_MS = 13_000;
  private static readonly ESPERA_ENTRE_LEITURAS_MS = 1_500;
  /** O iFood pode arredondar os segundos: até um minuto de diferença é o mesmo horário. */
  private static readonly FOLGA_DA_CONFERENCIA_MS = 60_000;
  /** "Agora" não é o mesmo segundo no relógio de quem pede e no nosso. */
  private static readonly FOLGA_ENTRE_RELOGIOS_MS = 5_000;

  private static duracaoValida(p: Periodo): boolean {
    const duracao = p.fimMs - p.inicioMs;
    return duracao >= LojaService.MIN_PAUSA_MS && duracao <= LojaService.MAX_PAUSA_MS;
  }

  /** Pausa a LOJA inteira no iFood (interrupção). Valida a duração (1 min a 7 dias) e confere o que ficou gravado. */
  async pausarLojaPorta(merchantId: string, dados: { inicio: string; fim: string; descricao?: string }): Promise<ResultadoEscrita> {
    const comeco = Date.now();
    const p = periodoPedido(dados.inicio, dados.fim, await this.fusoDaLoja(merchantId));
    if (!p) return { situacao: 'recusado', codigo: 'interrupcao_datas_invalidas', pode_repetir: false, erro: LojaService.DATAS_INVALIDAS };
    if (!LojaService.duracaoValida(p)) return { situacao: 'recusado', codigo: 'interrupcao_duracao_invalida', pode_repetir: false, erro: LojaService.DURACAO_INVALIDA };
    const descricao = (dados.descricao ?? '').trim().slice(0, 200) || 'Pausa';
    const { r, enviado } = await this.enviarPausa(merchantId, descricao, p);
    if (r.status === 201) {
      const conferida = await this.conferirPausa(merchantId, r.data, enviado, comeco + LojaService.PRAZO_DA_CONFERENCIA_MS);
      return { situacao: 'aplicado', dados: { interrupcao_id: r.data?.id, ...conferida, descricao } };
    }
    const e = this.erroIfood(r.data);
    if (e.codigo === 'InterruptionOverlap' || r.status === 409)
      return this.recusaPorSobreposicao(merchantId, enviado, comeco + LojaService.PRAZO_DA_SOBREPOSTA_MS);
    return { situacao: 'recusado', codigo: 'erro_ifood', pode_repetir: true, erro: e.mensagem };
  }

  /**
   * O POST da pausa. "Agora" chega ao iFood alguns segundos no passado, e ele pode recusar o início (400). O 400 quer
   * dizer que nada foi criado, então repetir UMA vez, com o início um minuto à frente, não duplica a pausa. Outro erro
   * não se repete. `enviado` é o período da última tentativa.
   */
  private async enviarPausa(merchantId: string, descricao: string, pedido: Periodo) {
    const enviar = (p: Periodo) => this.ifood.criarInterrupcao(merchantId, { description: descricao, start: p.start, end: p.end });
    const r = await enviar(pedido);
    const agora = Date.now();
    if (r.status !== 400 || pedido.inicioMs > agora + LojaService.FOLGA_ENTRE_RELOGIOS_MS) return { r, enviado: pedido };
    const adiado = periodoPedido(new Date(agora + 60_000).toISOString(), pedido.end, pedido);
    if (!adiado || !LojaService.duracaoValida(adiado)) return { r, enviado: pedido };
    this.logger.log(`loja ${merchantId}: o iFood recusou a pausa com início em ${pedido.start}; repito com ${adiado.start}`);
    return { r: await enviar(adiado), enviado: adiado };
  }

  /**
   * O que ficou GRAVADO no iFood, contra o que foi enviado. O 201 sozinho não prova o horário: era ele que dizia
   * "aplicado" com a pausa valendo três horas depois. Vale a resposta da criação e, sem as horas nela, a lista.
   * `confere`: null = não deu para conferir (nunca false); com false, só registra — quem pediu decide o que fazer.
   */
  private async conferirPausa(merchantId: string, criada: any, enviado: Periodo, limite: number): Promise<{ inicio: string; fim: string; confere: boolean | null }> {
    const gravada = instantes(criada, enviado.fuso) ? criada : await this.acharNaLista(merchantId, criada?.id, limite);
    const t = instantes(gravada, enviado.fuso);
    if (!t) {
      this.logger.warn(`loja ${merchantId}: pausa ${criada?.id} criada, mas não li no iFood o horário que ficou gravado`);
      return { ...horario(enviado, enviado.fuso), confere: null };
    }
    const bate = (a: number, b: number) => Math.abs(a - b) <= LojaService.FOLGA_DA_CONFERENCIA_MS;
    const bateu = bate(t.inicioMs, enviado.inicioMs) && bate(t.fimMs, enviado.fimMs);
    if (!bateu)
      this.logger.warn(`loja ${merchantId}: o iFood gravou a pausa ${criada?.id} de ${gravada.start} a ${gravada.end}, e o enviado foi de ${enviado.start} a ${enviado.end} (${enviado.fuso})`);
    // Bater com o enviado só prova a hora pedida com o fuso certo, e o iFood não informa o que a loja tem lá: o daqui sai da
    // UF. Sem a UF, ou fora do relógio de Brasília (AC, AM, RR, RO, MT e MS, enquanto nenhuma loja real de lá for conferida
    // no Portal do iFood), fica null: a loja cadastrada lá em outro relógio gravaria o mesmo, com a pausa em outra hora.
    const prova = enviado.lido && [enviado.inicioMs, enviado.fimMs].every((ms) => noRelogioDeBrasilia(ms, enviado.fuso));
    return { ...horario(gravada, enviado.fuso), confere: bateu && !prova ? null : bateu };
  }

  /** A pausa recém-criada, pela lista do iFood: no máximo duas leituras curtas, dentro do prazo da conferência. */
  private async acharNaLista(merchantId: string, id: unknown, limite: number): Promise<any | null> {
    if (!id) return null;
    for (const espera of [0, LojaService.ESPERA_ENTRE_LEITURAS_MS]) {
      const resta = limite - Date.now() - espera;
      if (resta <= 0) break;
      if (espera) await new Promise((ok) => setTimeout(ok, espera));
      try {
        const lista = await noPrazo(this.ifood.interrupcoes(merchantId), Math.min(LojaService.PRAZO_DA_LEITURA_MS, resta));
        const achada = lista?.find((i) => i?.id === id);
        if (achada) return achada;
      } catch {
        /* a pausa já existe: a leitura que falha só deixa o `confere` em null */
      }
    }
    return null;
  }

  /**
   * O 409: já existe uma pausa nesse período, e a resposta leva qual é. Muitas vezes é a de quem pediu (o POST que cria a
   * pausa e perde a resposta volta em 409 na nova tentativa), e é pelo id que ele a reconhece e a tira. Por isso o iFood
   * lento sempre ganha ao menos uma leitura, e a lista que não veio, ou veio sem a pausa, nunca vira recusa final: quem
   * pediu daria a pausa por não feita, com a loja fechada no iFood.
   */
  private async recusaPorSobreposicao(merchantId: string, p: Periodo, limite: number): Promise<ResultadoEscrita> {
    const prazo = Math.max(limite - Date.now(), LojaService.PRAZO_DA_LEITURA_MS);
    const lista = await noPrazo(this.ifood.interrupcoes(merchantId), prazo).catch(() => null);
    const cruza = lista?.find((i) => {
      const t = instantes(i, p.fuso);
      return t !== null && t.inicioMs < p.fimMs && t.fimMs > p.inicioMs;
    });
    if (cruza)
      return {
        situacao: 'recusado',
        codigo: 'interrupcao_sobreposta',
        pode_repetir: false,
        erro: 'Já existe uma pausa que cobre parte desse período no iFood.',
        dados: { interrupcao: pausaDaLoja(cruza, p.fuso) },
      };
    this.logger.warn(`loja ${merchantId}: 409 na pausa de ${p.start} a ${p.end}, e ${lista ? 'a lista do iFood não traz a que já vale' : 'não li a lista do iFood'}`);
    return {
      situacao: 'recusado',
      codigo: 'erro_ifood',
      pode_repetir: true,
      erro: 'O iFood diz que já existe uma pausa nesse período, mas não consegui ver qual. Tente de novo em instantes.',
    };
  }

  /** Remove uma pausa pelo id. Já removida / inexistente (404) = sucesso idempotente. */
  async removerPausaPorta(merchantId: string, interrupcaoId: string): Promise<ResultadoEscrita> {
    const r = await this.ifood.removerInterrupcao(merchantId, interrupcaoId);
    if (r.status >= 200 && r.status < 300) return { situacao: 'aplicado', dados: { interrupcao_id: interrupcaoId, removida: true } };
    if (r.status === 404) return { situacao: 'aplicado', dados: { interrupcao_id: interrupcaoId, removida: true, ja_estava_removida: true } };
    const e = this.erroIfood(r.data);
    if (e.codigo === 'RecentlyCreatedInterruption' || r.status === 409)
      return { situacao: 'recusado', codigo: 'interrupcao_recem_criada', pode_repetir: true, erro: 'A pausa foi criada há pouco — aguarde alguns instantes para removê-la.' };
    return { situacao: 'recusado', codigo: 'erro_ifood', pode_repetir: true, erro: e.mensagem };
  }

  /** Horário de funcionamento (turnos por dia). */
  async horarios(merchantId: string) {
    const oh = await this.ifood.openingHours(merchantId);
    const shifts = (oh?.shifts ?? []).map((s: any) => ({ id: s.id, dia: s.dayOfWeek, inicio: s.start, duracao: s.duration }));
    return { shifts };
  }

  /** Salva o horário (PUT substitui todos os turnos). Trata 400 (turnos sobrepostos). */
  async salvarHorarios(merchantId: string, shifts: Array<{ dia: string; inicio: string; duracao: number }>): Promise<{ ok: boolean; erro?: string; codigo?: string }> {
    const payload = shifts.map((s) => ({ dayOfWeek: s.dia, start: s.inicio.length === 5 ? `${s.inicio}:00` : s.inicio, duration: Math.round(s.duracao) }));
    const r = await this.ifood.salvarOpeningHours(merchantId, payload);
    if (r.status === 201 || (r.status >= 200 && r.status < 300)) return { ok: true };
    const e = this.erroIfood(r.data);
    // 400 (InvalidOpeningHours / bad request) = turnos sobrepostos ou inválidos no mesmo dia
    const amigavel =
      e.codigo === 'InvalidOpeningHours' || r.status === 400
        ? 'Turnos sobrepostos ou inválidos: no mesmo dia, um turno não pode cruzar com outro. Ajuste os horários.'
        : e.mensagem;
    return { ok: false, erro: amigavel, codigo: e.codigo || (r.status === 400 ? 'InvalidOpeningHours' : undefined) };
  }
}
