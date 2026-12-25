/**
 * A hora da pausa (interrupção) é a hora da LOJA.
 *
 * O iFood lê `start` e `end` como o relógio da loja e DESCARTA o fuso do texto (guia merchant/workflow). O instante em
 * UTC que a porta repassava cru ("21:00Z", 18:00 em São Paulo) virava 21:00 na loja: a pausa só começava três horas
 * depois, com a resposta dizendo que estava aplicada. Daqui sai sempre o relógio da loja, SEM fuso, e o que o iFood
 * gravou volta com o deslocamento dela escrito ("…-03:00"): um instante sem dúvida para quem lê do outro lado.
 *
 * Funções puras: sem rede, sem Nest e sem depender do fuso da máquina.
 */

/** Sem a UF no cadastro, vale o horário de Brasília. */
export const FUSO_PADRAO = 'America/Sao_Paulo';

/**
 * A zona de cada estado. Quem segue o horário de Brasília também tem a sua: se o horário de verão voltar, pode não valer
 * no país inteiro (em 2018, o Norte e o Nordeste ficaram de fora). Dois casos a UF não separa: o oeste do Amazonas (uma
 * hora a menos que Manaus) e Fernando de Noronha (uma hora a mais que o Recife).
 */
const FUSO_POR_UF: Readonly<Record<string, string>> = {
  AC: 'America/Rio_Branco',
  AL: 'America/Maceio',
  AM: 'America/Manaus',
  AP: 'America/Belem',
  BA: 'America/Bahia',
  CE: 'America/Fortaleza',
  DF: 'America/Sao_Paulo',
  ES: 'America/Sao_Paulo',
  GO: 'America/Sao_Paulo',
  MA: 'America/Fortaleza',
  MG: 'America/Sao_Paulo',
  MS: 'America/Campo_Grande',
  MT: 'America/Cuiaba',
  PA: 'America/Belem',
  PB: 'America/Fortaleza',
  PE: 'America/Recife',
  PI: 'America/Fortaleza',
  PR: 'America/Sao_Paulo',
  RJ: 'America/Sao_Paulo',
  RN: 'America/Fortaleza',
  RO: 'America/Porto_Velho',
  RR: 'America/Boa_Vista',
  RS: 'America/Sao_Paulo',
  SC: 'America/Sao_Paulo',
  SE: 'America/Maceio',
  SP: 'America/Sao_Paulo',
  TO: 'America/Araguaina',
};

/** A sigla do estado, aceitando minúscula, espaço e "BR-AM". `null` quando não é uma das 27. */
export function siglaDaUf(uf: unknown): string | null {
  const s = typeof uf === 'string' ? uf.trim().toUpperCase().replace(/^BR\s*-\s*/, '') : '';
  return s in FUSO_POR_UF ? s : null;
}

/** O fuso (IANA) da loja pela UF do cadastro. Vazia ou desconhecida: o horário de Brasília. */
export function fusoDaUf(uf: unknown): string {
  const sigla = siglaDaUf(uf);
  return sigla ? FUSO_POR_UF[sigla] : FUSO_PADRAO;
}

/** AAAA-MM-DDTHH:mm, com ou sem segundos e fração; com Z, com deslocamento (-03:00, -0300, -03) ou sem fuso nenhum. */
const DATA_HORA = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:[.,]\d+)?)?(?:(Z)|([+-])(\d{2})(?::?(\d{2}))?)?$/i;

const MINUTO = 60_000;

/** O texto separado: o relógio escrito e, quando houver, o deslocamento. */
interface Escrito {
  /** O relógio escrito, contado como se fosse UTC (ms). A fração do segundo cai: arredondar esticaria a pausa. */
  relogio: number;
  /** O deslocamento escrito, em minutos. `null` = o texto não diz o fuso. */
  desloca: number | null;
}

/** Um relógio (contado como UTC) por extenso, sem fuso e sem milissegundos. */
const escrever = (relogio: number): string => new Date(relogio).toISOString().slice(0, 19);

function ler(texto: unknown): Escrito | null {
  const m = typeof texto === 'string' ? DATA_HORA.exec(texto.trim()) : null;
  if (!m) return null;
  const [, ano, mes, dia, hora, minuto, segundo = '00', utc, sinal, dh, dm = '00'] = m;
  const relogio = Date.UTC(+ano, +mes - 1, +dia, +hora, +minuto, +segundo);
  // Ida e volta: 30/02, 24:00 e o segundo 60 viram outro dia ou outra hora, e o Date aceitaria calado.
  if (escrever(relogio) !== `${ano}-${mes}-${dia}T${hora}:${minuto}:${segundo}`) return null;
  if (utc) return { relogio, desloca: 0 };
  if (!sinal) return { relogio, desloca: null };
  if (+dh > 23 || +dm > 59) return null;
  return { relogio, desloca: (sinal === '-' ? -1 : 1) * (+dh * 60 + +dm) };
}

const formatos = new Map<string, Intl.DateTimeFormat>();

/** O relógio da loja num instante, contado como se fosse UTC. */
function relogioEm(instante: number, fuso: string): number {
  let formato = formatos.get(fuso);
  if (!formato) {
    formato = new Intl.DateTimeFormat('en-US', {
      timeZone: fuso,
      hourCycle: 'h23',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
      second: 'numeric',
    });
    formatos.set(fuso, formato);
  }
  const p = Object.fromEntries(formato.formatToParts(instante).map((x) => [x.type, Number(x.value)]));
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
}

/**
 * Se nesse instante o relógio da loja marca o mesmo que o de Brasília. Compara o relógio, não a zona: o da Bahia e o de
 * Pernambuco são o mesmo hoje, e deixam de ser se o horário de verão voltar sem o Nordeste.
 */
export function noRelogioDeBrasilia(instante: number, fuso: string): boolean {
  return relogioEm(instante, fuso) === relogioEm(instante, FUSO_PADRAO);
}

/**
 * O instante em que o relógio da loja marca essa hora. Duas passadas: a primeira estima o deslocamento pela hora de UTC
 * e a segunda o lê já no lugar certo — faz diferença perto de uma virada do horário de verão.
 */
function instanteDoRelogio(relogio: number, fuso: string): number {
  const desloca = (instante: number) => relogioEm(instante, fuso) - instante;
  return relogio - desloca(relogio - desloca(relogio));
}

/**
 * O que vai ao iFood: AAAA-MM-DDTHH:mm:ss no relógio da loja, sem fuso. Texto com Z ou com deslocamento é um instante e
 * vira a hora da loja; texto sem fuso já é a hora da loja. `null` quando não é uma data que existe.
 */
export function paraHoraDaLoja(texto: unknown, fuso: string): string | null {
  const e = ler(texto);
  if (!e) return null;
  return escrever(e.desloca === null ? e.relogio : relogioEm(e.relogio - e.desloca * MINUTO, fuso));
}

/**
 * O instante (ms) de uma hora GRAVADA no iFood. O relógio escrito é sempre o da loja, mesmo que o texto venha com um Z
 * ou um deslocamento no fim: o iFood descarta o fuso, então o sufixo não diz nada.
 */
export function instanteDaHoraDaLoja(texto: unknown, fuso: string): number | null {
  const e = ler(texto);
  return e ? instanteDoRelogio(e.relogio, fuso) : null;
}

/** A hora gravada no iFood com o deslocamento da loja escrito (2026-12-24T18:00:01-03:00). `null` quando não dá para ler. */
export function daHoraDaLoja(texto: unknown, fuso: string): string | null {
  const e = ler(texto);
  if (!e) return null;
  const minutos = (e.relogio - instanteDoRelogio(e.relogio, fuso)) / MINUTO;
  const dois = (n: number) => String(Math.trunc(n)).padStart(2, '0');
  return `${escrever(e.relogio)}${minutos < 0 ? '-' : '+'}${dois(Math.abs(minutos) / 60)}:${dois(Math.abs(minutos) % 60)}`;
}
