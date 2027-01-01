import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import { conferirAviso, problemaDaProposta } from '../src/dms/integracao-dms';

/**
 * A porta do Mister no Regem, de mentira, num servidor HTTP de verdade: confere a assinatura e o corpo como o Regem
 * confere, e responde o que o teste mandar.
 */
export const LETRAS = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQ';
export const LIGACAO = `dms_lg_regem_${LETRAS}_r5T6u7`;
export const SEGREDO = `whsec_${Buffer.from(LETRAS, 'base64url').toString('base64')}`;
export const EMPRESA = '00000000-0000-4000-8000-00000000e001';

export type Chegou = { rota: 'loja' | 'propostas' | 'encerrar'; corpo: any; token: string; ligacao: string };
export type Resposta = { status: number; corpo?: unknown; cabecalhos?: Record<string, string> };

type ComoResponder = Resposta | 'cai' | undefined;

const ROTAS: Readonly<Record<string, Chegou['rota']>> = { loja: 'loja', 'mister/propostas': 'propostas', 'mister/propostas/encerrar': 'encerrar' };

export class RegemDoMister {
  /** Tudo o que chegou, na ordem. */
  chegou: Chegou[] = [];
  /** O que o Regem recusaria: o teste exige que fique vazio. */
  tortos: string[] = [];
  /** A resposta da próxima chamada a cada rota: `'cai'` derruba a conexão. */
  responder: Partial<Record<Chegou['rota'], (c: Chegou) => ComoResponder | Promise<ComoResponder>>> = {};
  agora: () => Date = () => new Date();
  /** A loja de cada ligação; a que não está aqui responde por `lojaId`. */
  lojaDaLigacao: Record<string, string> = {};
  lojaId = '';
  private servidor?: Server;

  async subir(): Promise<void> {
    this.servidor = createServer((req, res) => {
      const partes: Buffer[] = [];
      req.on('data', (b: Buffer) => partes.push(b));
      req.on('end', () => {
        const texto = Buffer.concat(partes).toString('utf8');
        const rota = ROTAS[(req.url ?? '').replace('/api/v1/integracao/', '')];
        if (!rota) {
          this.tortos.push(`rota ${req.method} ${req.url}`);
          res.writeHead(404).end('{}');
          return;
        }
        const c: Chegou = { rota, corpo: texto ? JSON.parse(texto) : null, token: String(req.headers.authorization), ligacao: String(req.headers['dms-ligacao']) };
        if (rota !== 'loja') this.conferir(c, req.headers, texto);
        this.chegou.push(c);
        void Promise.resolve(this.responder[rota]?.(c)).then((dita) => {
          const r = dita ?? this.certa(c);
          if (r === 'cai') {
            req.socket.destroy();
            return;
          }
          res.writeHead(r.status, { 'content-type': 'application/json', ...r.cabecalhos });
          res.end(JSON.stringify(r.corpo ?? {}));
        });
      });
    });
    await new Promise<void>((ok) => this.servidor!.listen(0, '127.0.0.1', () => ok()));
  }

  async descer(): Promise<void> {
    this.servidor?.closeAllConnections();
    await new Promise<void>((ok) => this.servidor?.close(() => ok()));
  }

  /** A origem da API, sem caminho. */
  get api(): string {
    return `http://127.0.0.1:${(this.servidor!.address() as AddressInfo).port}`;
  }

  /** Só os envios (avisos e encerramentos), na forma curta que os testes leem. */
  envios(): string[] {
    return this.chegou.filter((c) => c.rota !== 'loja').map((c) => (c.rota === 'encerrar' ? `encerrar ${c.corpo.motivo}` : 'aviso'));
  }

  private conferir(c: Chegou, cabecalhos: NodeJS.Dict<string | string[]>, texto: string): void {
    const segredo = `whsec_${Buffer.from(c.ligacao.slice('dms_lg_regem_'.length, -7), 'base64url').toString('base64')}`;
    const cab = {
      'webhook-id': String(cabecalhos['webhook-id']),
      'webhook-timestamp': String(cabecalhos['webhook-timestamp']),
      'webhook-signature': String(cabecalhos['webhook-signature']),
    };
    if (!conferirAviso(segredo, cab, texto, this.agora())) this.tortos.push('a assinatura não confere');
    if (c.rota !== 'propostas') return;
    const problema = problemaDaProposta(c.corpo);
    if (problema) this.tortos.push(problema);
    if (c.corpo.numero !== cab['webhook-id']) this.tortos.push('o webhook-id não é o numero');
  }

  private certa(c: Chegou): Resposta {
    if (c.rota === 'loja') return { status: 200, corpo: { empresa_id: EMPRESA, loja_id: this.lojaDaLigacao[c.ligacao] ?? this.lojaId } };
    return { status: 200, corpo: c.rota === 'encerrar' ? { encerrada: true } : { id: 'p1', situacao: 'aberta' } };
  }
}

/** Um problema como o Regem manda (`application/problem+json`). */
export const problema = (status: number, nome: string, cabecalhos?: Record<string, string>): Resposta => ({
  status,
  corpo: { type: `https://dmstecnologias.com/problemas/${nome}`, detail: `recusado: ${nome}` },
  cabecalhos,
});
