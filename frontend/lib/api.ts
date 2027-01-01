// Cliente do navegador → proxy Next (/api/orzuni) → orzuni-api. Sem chave aqui.

export interface ItemCardapio {
  pdv: string | null;
  nome: string;
  categoria: string;
  preco: number;
  promo: { de: number } | null;
  status: 'no_ar' | 'pausado';
  imagem: string | null;
}

export interface Shift {
  inicio: string;
  fim: string;
  dias: string[];
}

export interface ItemDetalhe {
  pdv: string;
  nome: string;
  descricao: string;
  categoria: string;
  tipo: string; // DEFAULT | PIZZA | COMBO_V2
  preco: number;
  promo: { de: number } | null;
  status: 'no_ar' | 'pausado';
  imagem: string;
  complementos: Array<{ grupo: string; obrigatorio: boolean; min: number; max: number; opcoes: Array<{ nome: string; status: string; preco: number; pdv: string; imagem: string }> }>;
  disponibilidade: Shift[];
}

export interface Chave {
  id: string;
  nome: string;
  prefixo: string;
  escopos: string[];
  criadoEm: string;
  ultimoUso: string | null;
  loja: { merchantId: string; nome: string } | null;
}

export interface Loja {
  id?: string; // id da linha (conta_ifood.id) — vem na lista admin; usado para remover
  merchantId: string;
  nome: string;
  soIntegracao?: boolean; // loja de teste de integração (admin): não varrida, invisível ao lojista
}

export interface Alerta {
  pdv: string | null;
  nome: string;
  motivo: 'cascade' | 'manual' | 'stock' | 'unknown';
  grupoAfetado: string | null;
  desde: string; // ISO
  foraHaMs: number;
}

export interface GrupoComplemento {
  id: string;
  nome: string;
  tipo: string;
  min: number;
  max: number;
  opcoes: Array<{ id: string; nome: string; preco: number; status: 'no_ar' | 'pausado'; pdv: string; imagem: string }>;
  itens: Array<{ nome: string; pdv: string | null }>;
}

export interface LojaPainel {
  detalhe: {
    id: string;
    nome: string;
    razaoSocial?: string;
    tipo?: string;
    statusCadastral?: string;
    endereco: { rua?: string; numero?: string; bairro?: string; cidade?: string; uf?: string; cep?: string } | null;
    fuso?: string | null; // o da loja (IANA), pela UF do cadastro: a hora das pausas é a dela
    operacoes: string[];
  } | null;
  status: {
    aberta: boolean;
    estado: string; // OK | WARNING | CLOSED | ERROR
    titulo: string;
    canal?: string;
    operacao?: string;
    validacoes: Array<{ id: string; estado: string; titulo: string; subtitulo: string }>;
  } | null;
}
/** `inicio`/`fim` na hora da loja, com o deslocamento (2026-12-24T18:00:01-03:00). */
export interface Interrupcao { id: string; descricao: string; inicio: string; fim: string }
export interface TurnoHorario { id?: string; dia: string; inicio: string; duracao: number }

export interface EventoTelemetria {
  ts: string;
  nivel: 'error' | 'warn' | 'info';
  origem: string;
  acao: string;
  status?: number;
  mensagem: string;
  campo?: string;
  requestId?: string;
  merchant?: string;
}

/** Loja ativa (multi-loja) — escolhida no seletor do topo, guardada no navegador. */
export function lojaAtiva(): string | null {
  if (typeof localStorage === 'undefined') return null;
  return localStorage.getItem('orz_loja') || null;
}
export function setLojaAtiva(merchantId: string | null) {
  if (typeof localStorage === 'undefined') return;
  if (merchantId) localStorage.setItem('orz_loja', merchantId);
  else localStorage.removeItem('orz_loja');
}

async function req<T>(path: string, init?: RequestInit): Promise<T> {
  const loja = lojaAtiva();
  const url = `/api/orzuni/${path}` + (loja ? (path.includes('?') ? '&' : '?') + 'loja=' + encodeURIComponent(loja) : '');
  const res = await fetch(url, {
    ...init,
    headers: { 'Content-Type': 'application/json', ...(init?.headers ?? {}) },
    cache: 'no-store',
  });
  if (!res.ok) {
    const txt = await res.text().catch(() => '');
    // páginas de erro de gateway vêm em HTML (502/504 durante deploy) — não despejar no log
    const msg = txt.trim().startsWith('<') || txt.trim().startsWith('<!')
      ? (res.status >= 500 ? 'servidor indisponível no momento (tente de novo)' : 'requisição inválida')
      : txt.slice(0, 160);
    // reporta erros HTTP do cliente para a telemetria (fire-and-forget, sem loop)
    if (!path.startsWith('v1/telemetria')) {
      fetch('/api/orzuni/v1/telemetria', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ acao: path, mensagem: `${res.status}: ${msg.slice(0, 120)}`, status: res.status }) }).catch(() => {});
    }
    throw new Error(`${res.status}: ${msg}`);
  }
  return res.json();
}

export interface ResumoImportacao {
  criados: number;
  jaExistiam: number;
  semCodigo: number;
  semPrecoIfoodOuNoIfood: number;
  falhas: Array<{ codigo: string; erro?: string }>;
  nadaMudou?: boolean;
}

/** Uma loja do Regem que o presidente ligou a esta conta pelo clique. */
export interface LojaDoRegem {
  id: string;
  nome: string;
}

/** A conexão com o Regem: `clique` = o botão "Conectar pelo Regem" está disponível; `origem` = como ela nasceu. */
export interface StatusImportarRegem {
  conectado: boolean;
  clique?: boolean;
  origem?: 'chave' | 'clique';
  loja?: LojaDoRegem | null;
  lojas?: LojaDoRegem[];
  ultimaImportacao?: string;
  ultimoResumo?: ResumoImportacao | null;
  /** Os avisos de item fora do ar ao Mister, do Regem. Só vem com eles ligados no servidor e a conexão pelo clique. */
  avisosAoMister?: 'ligados' | 'sem_permissao' | 'parados' | 'sem_loja_do_ifood';
}

export const api = {
  cardapio: () => req<{ itens: ItemCardapio[] }>('v1/cardapio'),
  alertas: () => req<{ alertas: Alerta[] }>('v1/vigia/alertas'),
  // força uma varredura AGORA (não espera o poll de 2 min) e devolve os alertas frescos
  varrerVigia: () => req<{ alertas: Alerta[] }>('v1/vigia/varrer', { method: 'POST' }),
  reprecos: (itens: Array<{ pdv: string; preco: number; manterPromo?: boolean }>, contexto?: string) =>
    req<{ batchId: string | null; ignorados: string[] }>(`v1/precos${contexto ? `?contexto=${encodeURIComponent(contexto)}` : ''}`, {
      method: 'PATCH',
      body: JSON.stringify({ itens }),
    }),
  status: (pdv: string, status: 'no_ar' | 'pausado') =>
    req<{ ok: boolean; erro?: string }>(`v1/itens/${encodeURIComponent(pdv)}/status`, {
      method: 'PATCH',
      body: JSON.stringify({ status }),
    }),
  // preço de UM item via PATCH /items/price (por itemId, no backend)
  precoItem: (pdv: string, preco: number) =>
    req<{ ok: boolean; erro?: string }>(`v1/itens/${encodeURIComponent(pdv)}/preco`, { method: 'PATCH', body: JSON.stringify({ preco }) }),
  statusMassa: (itens: Array<{ pdv: string; status: 'no_ar' | 'pausado' }>) =>
    req<{ batchId: string | null }>('v1/status', { method: 'PATCH', body: JSON.stringify({ itens }) }),
  categorias: () => req<{ categorias: Array<{ nome: string; template: string; itens: number }> }>('v1/categorias'),
  criarCategoria: (nome: string) => req<{ ok: boolean; categoryId?: string; erro?: string }>('v1/categorias', { method: 'POST', body: JSON.stringify({ nome }) }),
  removerCategoria: (nome: string) => req<{ ok: boolean; erro?: string }>(`v1/categorias?nome=${encodeURIComponent(nome)}`, { method: 'DELETE' }),
  criarItem: (dados: {
    nome: string;
    descricao?: string;
    preco: number;
    categoria: string;
    pdv?: string;
    imagem?: string;
    complementos?: Array<{ grupo: string; min: number; max: number; refId?: string; opcoes: Array<{ nome: string; preco?: number; pdv?: string; imagem?: string }> }>;
    shifts?: Shift[];
  }) => req<{ ok: boolean; pdv?: string; erro?: string }>('v1/itens', { method: 'POST', body: JSON.stringify(dados) }),
  duplicar: (pdv: string) => req<{ ok: boolean; pdv?: string; erro?: string }>(`v1/itens/${encodeURIComponent(pdv)}/duplicar`, { method: 'POST' }),
  remover: (pdv: string) => req<{ ok: boolean; erro?: string }>(`v1/itens/${encodeURIComponent(pdv)}`, { method: 'DELETE' }),
  complementos: () => req<{ grupos: GrupoComplemento[] }>('v1/complementos'),
  statusGrupo: (grupoId: string, status: 'no_ar' | 'pausado') =>
    req<{ ok: boolean; erro?: string }>(`v1/complementos/${encodeURIComponent(grupoId)}/status`, { method: 'PATCH', body: JSON.stringify({ status }) }),
  statusOpcao: (optionId: string, status: 'no_ar' | 'pausado') =>
    req<{ ok: boolean; erro?: string }>(`v1/complementos/opcao/${encodeURIComponent(optionId)}/status`, { method: 'PATCH', body: JSON.stringify({ status }) }),
  // preço de UMA opção via PATCH /options/price
  precoOpcao: (optionId: string, preco: number) =>
    req<{ ok: boolean; erro?: string }>(`v1/complementos/opcao/${encodeURIComponent(optionId)}/preco`, { method: 'PATCH', body: JSON.stringify({ preco }) }),
  editarGrupo: (grupoId: string, dados: { nome: string; min: number; max: number; opcoes: Array<{ nome: string; preco?: number; pdv?: string; imagem?: string }> }) =>
    req<{ ok: boolean; erro?: string }>(`v1/complementos/${encodeURIComponent(grupoId)}`, { method: 'PATCH', body: JSON.stringify(dados) }),
  removerGrupo: (grupoId: string) => req<{ ok: boolean; erro?: string }>(`v1/complementos/${encodeURIComponent(grupoId)}`, { method: 'DELETE' }),
  criarPizza: (dados: {
    nome: string;
    categoria: string;
    pdv?: string;
    tamanhos: Array<{ nome: string; preco: number; pedacos?: number; maxSabores?: number }>;
    massas: Array<{ nome: string; preco?: number }>;
    bordas?: Array<{ nome: string; preco?: number }>;
    sabores: Array<{ nome: string; preco?: number }>;
    shifts?: Shift[];
  }) => req<{ ok: boolean; pdv?: string; erro?: string }>('v1/pizzas', { method: 'POST', body: JSON.stringify(dados) }),
  criarCombo: (dados: {
    nome: string;
    descricao?: string;
    imagem?: string;
    categoria: string;
    pdv?: string;
    modoPreco?: 'produtos' | 'combo';
    precoTotal?: number;
    descontoPct?: number;
    grupos: Array<{
      nome: string;
      principal?: boolean;
      min: number;
      max: number;
      opcoes: Array<{
        nome?: string;
        preco?: number;
        refPdv?: string; // PDV de um item já cadastrado (referencia o produto existente)
        customizacoes?: Array<{ nome: string; tipo: 'ingredientes' | 'especificacao'; min: number; max: number; opcoes: Array<{ nome: string; preco?: number; pdv?: string }> }>;
      }>;
    }>;
    shifts?: Shift[];
  }) => req<{ ok: boolean; pdv?: string; erro?: string }>('v1/combos', { method: 'POST', body: JSON.stringify(dados) }),
  contextos: () => req<{ contextos: string[] }>('v1/contextos'),
  telemetria: {
    listar: () => req<{ resumo: { total: number; erros: number; ultimo: string | null }; eventos: EventoTelemetria[] }>('v1/telemetria'),
    limpar: () => req<{ ok: boolean; apagados: number }>('v1/telemetria', { method: 'DELETE' }),
  },
  loja: {
    painel: () => req<LojaPainel>('v1/loja'),
    lojas: (page?: number, size?: number) =>
      req<{ lojas: Array<{ id: string; nome: string; razaoSocial: string }> }>(`v1/loja/lojas${page || size ? `?page=${page ?? 1}&size=${size ?? 100}` : ''}`),
    interrupcoes: () => req<{ interrupcoes: Interrupcao[] }>('v1/loja/interrupcoes'),
    criarInterrupcao: (d: { descricao: string; inicio: string; fim: string }) =>
      req<{ ok: boolean; id?: string; erro?: string; codigo?: string }>('v1/loja/interrupcoes', { method: 'POST', body: JSON.stringify(d) }),
    cancelarInterrupcao: (id: string) =>
      req<{ ok: boolean; erro?: string; codigo?: string }>(`v1/loja/interrupcoes/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    horarios: () => req<{ shifts: TurnoHorario[] }>('v1/loja/horarios'),
    salvarHorarios: (shifts: Array<{ dia: string; inicio: string; duracao: number }>) =>
      req<{ ok: boolean; erro?: string; codigo?: string }>('v1/loja/horarios', { method: 'PUT', body: JSON.stringify({ shifts }) }),
  },
  detalhe: (pdv: string) => req<ItemDetalhe>(`v1/itens/${encodeURIComponent(pdv)}`),
  chaves: {
    listar: () => req<{ chaves: Chave[] }>('v1/chaves'),
    criar: (nome: string, escopos: string[], loja?: string) =>
      req<{ chave: string; prefixo: string }>('v1/chaves', { method: 'POST', body: JSON.stringify({ nome, escopos, loja }) }),
    atualizarEscopos: (id: string, escopos: string[]) =>
      req<{ ok: boolean }>(`v1/chaves/${id}`, { method: 'PATCH', body: JSON.stringify({ escopos }) }),
    revogar: (id: string) => req<{ ok: boolean }>(`v1/chaves/${id}`, { method: 'DELETE' }),
  },
  lojas: {
    listar: () => req<{ lojas: Loja[] }>('v1/lojas'),
    disponiveis: () => req<{ lojas: Loja[] }>('v1/lojas/disponiveis'),
    adicionar: (merchantId: string, nome: string, soIntegracao = false, email?: string) =>
      req<{ ok: boolean; erro?: string }>('v1/lojas', { method: 'POST', body: JSON.stringify({ merchantId, nome, soIntegracao, ...(email ? { email } : {}) }) }),
    // remove pelo id da linha (conta_ifood.id), não pelo merchant
    remover: (id: string) => req<{ ok: boolean }>(`v1/lojas/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  },
  // As lojas do iFood DA CONTA do usuário logado (sessão). Isolado por tenant no backend.
  minhasLojas: {
    listar: () => req<{ lojas: Loja[] }>('v1/minhas-lojas'),
    disponiveis: () => req<{ lojas: Loja[] }>('v1/minhas-lojas/disponiveis'),
    conectar: (merchantId: string, nome: string) =>
      req<{ ok: boolean; erro?: string }>('v1/minhas-lojas', { method: 'POST', body: JSON.stringify({ merchantId, nome }) }),
  },
  // Importar o cardápio do Regem para o iFood (Fase 1). Isolado por tenant (sessão).
  // A base do Regem é fixa no servidor. A conexão nasce pelo clique ("Conectar pelo Regem": o servidor devolve a página
  // do Regem para o navegador abrir, e a volta conclui) ou pela chave de integração colada.
  importarRegem: {
    status: () => req<StatusImportarRegem>('v1/importar-regem'),
    conectar: (token: string) =>
      req<{ ok: boolean; produtos?: number; erro?: string }>('v1/importar-regem/conectar', { method: 'POST', body: JSON.stringify({ token }) }),
    cliqueIniciar: () => req<{ ok: boolean; url?: string; erro?: string }>('v1/importar-regem/clique/iniciar', { method: 'POST' }),
    cliqueConcluir: (volta: { code?: string; state?: string; iss?: string; error?: string }) =>
      req<{ ok: boolean; situacao?: 'conectado' | 'recusado'; lojas?: LojaDoRegem[]; emUso?: LojaDoRegem; erro?: string }>('v1/importar-regem/clique/concluir', {
        method: 'POST',
        body: JSON.stringify(volta),
      }),
    escolherLoja: (loja: string) =>
      req<{ ok: boolean; loja?: LojaDoRegem; erro?: string }>('v1/importar-regem/loja', { method: 'POST', body: JSON.stringify({ loja }) }),
    executar: () => req<{ ok: boolean; resumo?: ResumoImportacao; erro?: string }>('v1/importar-regem/executar', { method: 'POST' }),
  },
  editar: (pdv: string, campos: { nome?: string; descricao?: string; preco?: number; status?: 'no_ar' | 'pausado'; shifts?: Shift[]; imagem?: string; pdv?: string; complementos?: Array<{ grupo: string; min: number; max: number; refId?: string; opcoes: Array<{ nome: string; preco?: number; pdv?: string; imagem?: string }> }> }) =>
    req<{ ok: boolean; erros: string[]; pdv?: string }>(`v1/itens/${encodeURIComponent(pdv)}`, {
      method: 'PATCH',
      body: JSON.stringify(campos),
    }),
};
