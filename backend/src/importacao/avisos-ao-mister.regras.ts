import { cabecalhosAviso, semEscondidos, type CabecalhosAviso, type Proposta } from '../dms/integracao-dms';
import type { ItemDoVigia } from '../store/store.service';

/**
 * OS AVISOS AO MISTER — as peças sem rede nem banco (Padrão DMS §15.6). O Orzuni conta ao Regem, só em fatos, que um item
 * saiu do ar no iFood; quem escreve a frase, escolhe a hora e pergunta ao dono é o Regem. Nasce desligado
 * (`AVISOS_AO_MISTER=1` na API) e só vale para a loja cujo presidente deixou ligada a permissão
 * `mister.propostas.enviar`, opcional, no "Conectar pelo Regem".
 */

/** A permissão opcional do clique. Sem ela na resposta, nada sai. */
export const PERMISSAO_DO_MISTER = 'mister.propostas.enviar';

/** A chave do produto, lida só aqui. Desligada, o clique é o de sempre e a rotina não lê nada. */
export function avisosAoMisterLigados(env: Record<string, string | undefined> = process.env): boolean {
  return ['1', 'true', 'sim'].includes((env.AVISOS_AO_MISTER ?? '').trim().toLowerCase());
}

const MIN = 60_000;
const HORA = 60 * MIN;
const DIA = 24 * HORA;

/** Fora do ar por mais que isto: vira aviso. */
const FOLGA_MS = 10 * MIN;
/** Enquanto dura, o mesmo aviso vai de novo a cada hora: só diz que ainda é assim. */
const REPETIR_MS = HORA;
/** Fora do ar há mais que isto foi guardado: não é mais uma queda. */
const GUARDADO_MS = 7 * DIA;
/** Sem leitura nova nesse tempo, o aviso deixa de valer no Regem. */
const VALE_MS = DIA;
/** O vigia lê a cada 2 minutos. Leitura mais velha que isto não diz como o item está agora. */
const LEITURA_VALE_MS = 10 * MIN;
/** Os tetos do Regem: situações abertas por loja, e envios por hora em cada ligação. */
const ABERTAS_POR_LOJA = 20;
const ENVIOS_POR_HORA = 60;

// ───────────────────────────── o que fica guardado ─────────────────────────────

export type MotivoDaParada = 'permissao-retirada' | 'ligacao-invalida' | 'ligacao-suspensa';

export interface LojaDoMister {
  /** O código da empresa no Regem (`GET /integracao/loja`). */
  empresa?: string;
  /** O envio parou até um clique novo. */
  parado?: { motivo: MotivoDaParada; em: string };
  /** O Regem pediu para esperar, ou ainda não abriu a porta. */
  esperarAte?: string;
  /** Os avisos mandados na hora que começou em `desde`. */
  hora?: { desde: string; envios: number };
}

export interface Aberta {
  /** A loja do Regem em que o aviso foi aberto. */
  loja: string;
  desde: string;
  /** `null` = gravado ANTES de mandar: a resposta que se perde não esconde o que falta encerrar. */
  enviadaEm: string | null;
  /** O Regem recusou este aviso: o mesmo não vai de novo. */
  recusada?: true;
}

/** A chave `mister` da coluna `conexao_regem.ultimo_resumo`. Só a rotina escreve nela, e ela não escreve em mais nada. */
export interface EstadoDoMister {
  lojas: Record<string, LojaDoMister>;
  abertas: Record<string, Aberta>;
}

const objeto = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const instante = (v: unknown): string | undefined => (typeof v === 'string' && Number.isFinite(Date.parse(v)) ? v : undefined);

/** O estado guardado na coluna, conferido. Torto ou ausente = vazio. */
export function lerEstadoDoMister(coluna: unknown): EstadoDoMister {
  const m = objeto(objeto(coluna).mister);
  const estado: EstadoDoMister = { lojas: {}, abertas: {} };
  for (const [id, bruto] of Object.entries(objeto(m.lojas))) {
    const l = objeto(bruto);
    const p = objeto(l.parado);
    const h = objeto(l.hora);
    const esperarAte = instante(l.esperarAte);
    const desde = instante(h.desde);
    const loja: LojaDoMister = {};
    if (typeof l.empresa === 'string') loja.empresa = l.empresa;
    if (typeof p.motivo === 'string') loja.parado = { motivo: p.motivo as MotivoDaParada, em: instante(p.em) ?? '' };
    if (esperarAte) loja.esperarAte = esperarAte;
    if (desde && typeof h.envios === 'number') loja.hora = { desde, envios: h.envios };
    estado.lojas[id] = loja;
  }
  for (const [chave, bruto] of Object.entries(objeto(m.abertas))) {
    const a = objeto(bruto);
    const desde = instante(a.desde);
    if (typeof a.loja !== 'string' || !desde) continue;
    estado.abertas[chave] = {
      loja: a.loja,
      desde,
      enviadaEm: instante(a.enviadaEm) ?? null,
      ...(a.recusada === true ? { recusada: true as const } : {}),
    };
  }
  return estado;
}

/**
 * Em SQL: a coluna só com a chave `mister`, ou nulo quando ela não existe. É o que fica quando o resumo da importação
 * recomeça: o aviso já aberto no Regem ainda precisa ser encerrado.
 */
export const misterGuardado = (tabela: 'c' | 'conexao_regem'): string =>
  `case when ${tabela}.ultimo_resumo ? 'mister' then jsonb_build_object('mister', ${tabela}.ultimo_resumo->'mister') end`;

const horaEmCurso = (l: LojaDoMister | undefined, agora: Date) =>
  l?.hora && agora.getTime() - Date.parse(l.hora.desde) < HORA ? l.hora : undefined;

/** Conta mais um aviso na hora desta loja. Encerrar não conta. */
export function contarEnvio(l: LojaDoMister, agora: Date): void {
  const h = horaEmCurso(l, agora);
  l.hora = { desde: h?.desde ?? agora.toISOString(), envios: (h?.envios ?? 0) + 1 };
}

// ───────────────────────────── de quem é cada loja do iFood ─────────────────────────────

export interface LojaDoIfood {
  merchantId: string;
  /** A loja do Regem que se ligou a esta loja do iFood pelo outro clique (o do Regem), quando houve. */
  lojaNoRegem: string | null;
}

export type Par = { merchantId: string; loja: string };

/**
 * De qual loja do Regem é cada loja do iFood da conta: a que se ligou a ela pelo clique do Regem; sem essa ligação, e com
 * uma loja só do iFood na conta, a loja do Regem em uso (é dela que o cardápio é importado). Nos outros casos não dá para
 * saber, e a loja fica de fora.
 */
export function paresDeLojas(doIfood: readonly LojaDoIfood[], emUso: string | null): Par[] {
  return doIfood.flatMap((l) => {
    const loja = l.lojaNoRegem ?? (doIfood.length === 1 ? emUso : null);
    return loja ? [{ merchantId: l.merchantId, loja }] : [];
  });
}

interface LojaDoClique {
  lojaId: string;
  permissoes?: readonly string[];
}

/** O presidente deixou o Orzuni mandar avisos ao Mister por esta loja? */
export const podeAvisarOMister = (loja: LojaDoClique | undefined): boolean =>
  Array.isArray(loja?.permissoes) && loja.permissoes.includes(PERMISSAO_DO_MISTER);

export type SituacaoDosAvisosAoMister = 'ligados' | 'sem_permissao' | 'parados' | 'sem_loja_do_ifood';

/** A linha da tela: a loja deu a permissão, e o envio está andando? */
export function situacaoDosAvisosAoMister(lojas: readonly LojaDoClique[], pares: readonly Par[], estado: EstadoDoMister): SituacaoDosAvisosAoMister {
  const comPermissao = lojas.filter(podeAvisarOMister);
  if (!comPermissao.length) return 'sem_permissao';
  const mandam = comPermissao.filter((l) => pares.some((p) => p.loja === l.lojaId));
  if (!mandam.length) return 'sem_loja_do_ifood';
  const paradas = mandam.map((l) => estado.lojas[l.lojaId]?.parado?.motivo);
  if (paradas.includes(undefined)) return 'ligados';
  return paradas.every((m) => m === 'permissao-retirada') ? 'sem_permissao' : 'parados';
}

// ───────────────────────────── o que fazer nesta volta ─────────────────────────────

/** A última leitura do vigia numa loja do iFood, com a loja do Regem dela. */
export interface LeituraDaLoja {
  loja: string;
  lidoEm: Date | null;
  itens: readonly ItemDoVigia[];
}

export type MotivoDoItem = 'pausado' | 'grupo_sem_opcao';

/** O motivo do vigia nas palavras do Regem. `stock` e `unknown` vão sem motivo. */
export function motivoParaORegem(motivo: string | null): MotivoDoItem | undefined {
  if (motivo === 'manual') return 'pausado';
  return motivo === 'cascade' ? 'grupo_sem_opcao' : undefined;
}

export interface ItemParaMandar {
  chave: string;
  loja: string;
  codigo: string;
  nome: string;
  desde: string;
  motivo?: MotivoDoItem;
  lidoEm: string;
}

export type Passo =
  | ({ faz: 'mandar' } & ItemParaMandar)
  | { faz: 'encerrar'; chave: string; loja: string; motivo: 'resolvido' | 'cancelado' }
  | { faz: 'esquecer'; chave: string; loja: string };

/**
 * A situação de um item numa loja do Regem. A loja vai na chave porque a conta pode ligar mais de uma, e a mesma chave não
 * serve para duas. O código PDV que não cabe na forma da chave dá lugar ao id do item no iFood.
 */
export const chaveDoItem = (loja: string, codigo: string, itemId: string): string =>
  `orzuni/item/${loja}/${/^[A-Za-z0-9_.:-]{1,64}$/.test(codigo) ? codigo : itemId}`;

/** Dá para falar com o Regem por esta loja agora? `nunca` = sem a ligação ou sem a permissão. */
export type ComoFalar = 'sim' | 'espere' | 'nunca';

/** O item agora: no ar (ou fora há menos que a folga), fora do ar, guardado (mais de 7 dias fora) ou fora da conta. */
export function situacaoDoItem(i: ItemDoVigia | undefined, agora: Date): 'no_ar' | 'fora' | 'guardado' | 'nao_conta' {
  if (!i) return 'nao_conta';
  const fora = agora.getTime() - i.desde;
  if (i.noAr || fora <= FOLGA_MS) return 'no_ar';
  return fora > GUARDADO_MS ? 'guardado' : 'fora';
}

/** Os itens com código PDV, pela chave. O código repetido vale uma vez só: o que está fora do ar há mais tempo. */
function itensPelaChave(leituras: readonly LeituraDaLoja[]): Map<string, { item: ItemDoVigia; codigo: string; leitura: LeituraDaLoja }> {
  const saida = new Map<string, { item: ItemDoVigia; codigo: string; leitura: LeituraDaLoja }>();
  for (const leitura of leituras) {
    for (const item of leitura.itens) {
      const codigo = (item.externalCode ?? '').trim();
      if (!codigo) continue;
      const chave = chaveDoItem(leitura.loja, codigo, item.itemId);
      const outro = saida.get(chave)?.item;
      if (outro && (item.noAr || (!outro.noAr && outro.desde <= item.desde))) continue;
      saida.set(chave, { item, codigo, leitura });
    }
  }
  return saida;
}

/**
 * Os passos da volta: primeiro encerra o que acabou (o que o Regem aceitou na frente), depois manda o que passou da folga e
 * o que completou uma hora, do mais antigo ao mais novo, até o teto de abertas de cada loja e o de envios por hora.
 *
 * A loja com a última leitura velha fica como está: sem leitura, não se sabe se o item voltou.
 */
export function passosDaVolta(d: {
  estado: EstadoDoMister;
  leituras: readonly LeituraDaLoja[];
  falar: (loja: string) => ComoFalar;
  agora: Date;
}): Passo[] {
  const { estado, leituras, falar, agora } = d;
  const itens = itensPelaChave(leituras);
  const lidas = new Map<string, boolean>();
  for (const l of leituras) {
    const nova = !!l.lidoEm && agora.getTime() - l.lidoEm.getTime() <= LEITURA_VALE_MS;
    lidas.set(l.loja, nova && lidas.get(l.loja) !== false);
  }

  const passos: Passo[] = [];
  const abertas = Object.entries(estado.abertas).sort(([, a], [, b]) => Number(!!a.recusada) - Number(!!b.recusada));
  for (const [chave, a] of abertas) {
    const como = falar(a.loja);
    if (como === 'nunca') {
      passos.push({ faz: 'esquecer', chave, loja: a.loja });
      continue;
    }
    if (como === 'espere' || lidas.get(a.loja) === false) continue;
    const situacao = situacaoDoItem(itens.get(chave)?.item, agora);
    if (situacao === 'fora') continue;
    passos.push({ faz: 'encerrar', chave, loja: a.loja, motivo: situacao === 'no_ar' ? 'resolvido' : 'cancelado' });
  }

  const quantas = new Map<string, number>();
  for (const [, a] of abertas) if (!a.recusada) quantas.set(a.loja, (quantas.get(a.loja) ?? 0) + 1);
  const cota = new Map<string, number>();
  const fora = [...itens].filter(([, x]) => situacaoDoItem(x.item, agora) === 'fora').sort(([ca, a], [cb, b]) => a.item.desde - b.item.desde || (ca < cb ? -1 : 1));
  for (const [chave, { item, codigo, leitura }] of fora) {
    const { loja, lidoEm } = leitura;
    if (!lidoEm || !lidas.get(loja) || falar(loja) !== 'sim') continue;
    const desde = new Date(item.desde).toISOString();
    const a = estado.abertas[chave];
    if (a?.desde === desde) {
      const passou = a.enviadaEm ? agora.getTime() - Date.parse(a.enviadaEm) : Infinity;
      if (a.recusada || passou < REPETIR_MS) continue;
    }
    const naHora = cota.get(loja) ?? horaEmCurso(estado.lojas[loja], agora)?.envios ?? 0;
    if (naHora >= ENVIOS_POR_HORA) continue;
    if (!a || a.recusada) {
      const ja = quantas.get(loja) ?? 0;
      if (ja >= ABERTAS_POR_LOJA) continue;
      quantas.set(loja, ja + 1);
    }
    cota.set(loja, naHora + 1);
    passos.push({ faz: 'mandar', chave, loja, codigo, nome: item.nome, desde, motivo: motivoParaORegem(item.motivo), lidoEm: lidoEm.toISOString() });
  }
  return passos;
}

// ───────────────────────────── o corpo e a assinatura ─────────────────────────────

const LINK = /(?:https?:\/\/|www\.)\S+|\b[\w-]+(?:\.[\w-]+)*\.(?:com|net|org|br|co|io|app|me|ly|link|site|shop|online|xyz|info)(?:\/\S*)?\b/giu;
const EMAIL = /\S+@\S+/gu;
/** Oito algarismos ou mais, mesmo separados: telefone ou documento, nunca nome de item. */
const NUMERO_COMPRIDO = /[+(]{0,2}\d(?:[\s().-]{0,2}\d){7,}/gu;
const LETRAS_DO_NOME = 60;

/** O nome que a loja deu ao item, sem o que o Regem não recebe (link, telefone, e-mail, aspas). */
export function nomeDoItem(nome: string): string {
  const limpo = semEscondidos(nome)
    .replace(EMAIL, ' ')
    .replace(LINK, ' ')
    .replace(NUMERO_COMPRIDO, ' ')
    .replace(/["“”«»<>{}[\]|\\*_~`]/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim();
  return [...limpo].slice(0, LETRAS_DO_NOME).join('').trim() || 'Item';
}

/** O item fora do ar, só em fatos. Quem manda confere com `problemaDaProposta` antes. */
export function propostaDoItemForaDoAr(d: ItemParaMandar & { numero: string; empresa: string; agora: Date }): Proposta {
  const lido_em = d.lidoEm;
  const fonte = 'cardapio_do_ifood';
  return {
    numero: d.numero,
    chave: d.chave,
    tipo: 'cardapio.item_fora_do_ar',
    versao_do_tipo: 1,
    origem: { produto: 'orzuni', regra: 'item_fora_do_ar_ha_10_minutos' },
    empresa: d.empresa,
    loja: d.loja,
    fatos: [
      { fato: 'produto_codigo', valor: d.codigo, lido_em, fonte },
      { fato: 'produto_nome', valor: nomeDoItem(d.nome), lido_em, fonte },
      { fato: 'desde', valor: d.desde, lido_em, fonte },
      ...(d.motivo ? [{ fato: 'motivo', valor: d.motivo, lido_em, fonte }] : []),
    ],
    opcoes: [
      { id: 'religar', recomendada: true, efeito: 'religar_no_ifood', nivel: 'toque' },
      { id: 'deixar', efeito: 'nenhum', nivel: 'propor' },
    ],
    se_ninguem_decidir: 'continua_fora_do_ar',
    urgencia_sugerida: 'hoje',
    vence_em: new Date(d.agora.getTime() + VALE_MS).toISOString(),
  };
}

const FORMA_DA_LIGACAO = /^dms_lg_regem_([A-Za-z0-9_-]{43})_[A-Za-z0-9_-]{6}$/;

/** Os cabeçalhos da assinatura (§9), com o segredo da própria ligação, sobre o texto que vai. */
export function assinarEnvio(ligacao: string, numero: string, corpo: string, agora: Date): CabecalhosAviso {
  const m = FORMA_DA_LIGACAO.exec(ligacao);
  if (!m?.[1]) throw new TypeError('A ligação não tem a forma da do Regem.');
  return cabecalhosAviso(`whsec_${Buffer.from(m[1], 'base64url').toString('base64')}`, numero, corpo, agora);
}

// ───────────────────────────── a resposta do Regem ─────────────────────────────

export type Desfecho =
  | { tipo: 'ok'; corpo: Record<string, unknown> }
  /** O token não serviu: outro token e outra assinatura, uma vez. */
  | { tipo: 'token'; detalhe: string }
  /** Para até um clique novo. */
  | { tipo: 'parar'; motivo: MotivoDaParada; detalhe: string }
  /** `reler`: os códigos guardados não são os desta ligação. */
  | { tipo: 'esperar'; ate: string; detalhe: string; reler?: boolean }
  /** O mesmo corpo não vai de novo. */
  | { tipo: 'nao_repetir'; detalhe: string }
  /** Não se sabe se entrou: a próxima volta repete, com a mesma chave. */
  | { tipo: 'sem_resposta'; detalhe: string };

const PARADAS: Readonly<Record<string, MotivoDaParada>> = {
  '401 ligacao-invalida': 'ligacao-invalida',
  '403 permissao-retirada': 'permissao-retirada',
  '403 ligacao-suspensa': 'ligacao-suspensa',
};

/** O `Retry-After` (segundos ou data), entre 1 segundo e 1 dia; sem ele, 1 minuto. */
function esperaPedida(retryAfter: string | null, agora: Date): number {
  const v = (retryAfter ?? '').trim();
  const ms = /^\d+$/.test(v) ? Number(v) * 1000 : Date.parse(v) - agora.getTime();
  return Number.isFinite(ms) ? Math.min(Math.max(ms, 1000), DIA) : MIN;
}

/** O que fazer com cada resposta da porta. Só o `detail` do problema segue para o log. */
export function lerResposta(r: { status: number; corpo: unknown; retryAfter: string | null }, agora: Date): Desfecho {
  const c = objeto(r.corpo);
  if (r.status >= 200 && r.status < 300) return { tipo: 'ok', corpo: c };
  const nome = typeof c.type === 'string' ? (c.type.split('/').pop() ?? '') : '';
  const frase = typeof c.detail === 'string' ? c.detail.slice(0, 300) : '';
  const detalhe = [`${r.status} ${nome}`.trim(), frase].filter(Boolean).join(': ');
  const esperar = (ms: number, reler = false): Desfecho => ({
    tipo: 'esperar',
    ate: new Date(agora.getTime() + ms).toISOString(),
    detalhe,
    reler,
  });

  const motivo = PARADAS[`${r.status} ${nome}`];
  if (motivo) return { tipo: 'parar', motivo, detalhe };
  if (r.status === 401) return { tipo: 'token', detalhe };
  // Sem o nome do problema, a porta ainda não abriu; com ele, os códigos é que não são os de lá.
  if (r.status === 404) return esperar(DIA, nome === 'nao-encontrado');
  if (r.status === 429 || r.status === 503) return esperar(esperaPedida(r.retryAfter, agora));
  // 403 sem o nome do problema foi barrado no caminho, e não pelo Regem: mais tarde.
  if (r.status === 403 && !nome) return esperar(HORA);
  if (r.status >= 400 && r.status < 500) return { tipo: 'nao_repetir', detalhe };
  return { tipo: 'sem_resposta', detalhe };
}
