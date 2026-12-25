import { Body, Controller, Delete, Get, Param, Post, Put, Query, Req, UseGuards } from '@nestjs/common';
import { AcessoGuard } from '../auth/sessao.guard';
import { Requer } from '../auth/requer.decorator';
import { ContaService } from '../conta/conta.service';
import { LojaService } from './loja.service';

/**
 * API do módulo LOJA (Merchant) — base /v1. Status, interrupções (pausa) e horário de
 * funcionamento da loja. Multi-loja resolvido por requisição (igual ao Catalog):
 * sessão → só o próprio tenant; chave ligada → a dela; admin → ?loja= ou a 1ª.
 */
@Controller('loja')
@UseGuards(AcessoGuard)
export class LojaController {
  constructor(
    private readonly loja: LojaService,
    private readonly contas: ContaService,
  ) {}

  private async merchant(req: any, loja?: string): Promise<string> {
    if (req?.acesso === 'sessao') {
      const minhas = await this.contas.ativasDoTenant(req.usuario.tenant);
      if (loja) return minhas.find((x) => x.merchantId === loja)?.merchantId ?? '';
      return minhas[0]?.merchantId ?? '';
    }
    if (req?.contaMerchant) return req.contaMerchant;
    const lojas = await this.contas.ativas();
    if (loja) {
      const l = lojas.find((x) => x.merchantId === loja);
      if (l) return l.merchantId;
    }
    return lojas[0]?.merchantId ?? '';
  }

  /** GET /v1/loja — detalhe + status da loja. */
  @Requer('loja:ler')
  @Get()
  async painel(@Req() req: any, @Query('loja') loja?: string) {
    return this.loja.painel(await this.merchant(req, loja));
  }

  /**
   * GET /v1/loja/lojas — as lojas do usuário. Multi-tenant: SESSÃO vê só as do PRÓPRIO
   * tenant (nunca `ifood.merchants()`, que são todas as do app — vazaria a loja de outro);
   * chave ligada vê só a dela; o admin (chave sem loja) vê as do app (contexto de integração).
   */
  @Requer('loja:ler')
  @Get('lojas')
  async lojas(@Req() req: any, @Query('page') page?: string, @Query('size') size?: string) {
    if (req?.acesso === 'sessao') {
      const minhas = await this.contas.ativasDoTenant(req.usuario.tenant);
      return { lojas: minhas.map((m) => ({ id: m.merchantId, nome: m.nome, razaoSocial: m.nome })) };
    }
    if (req?.contaMerchant) {
      const todas = await this.loja.lojas();
      return { lojas: todas.filter((l) => l.id === req.contaMerchant) };
    }
    return { lojas: await this.loja.lojas(page ? +page : undefined, size ? +size : undefined) };
  }

  /** GET /v1/loja/interrupcoes — pausas atuais. */
  @Requer('loja:ler')
  @Get('interrupcoes')
  async interrupcoes(@Req() req: any, @Query('loja') loja?: string) {
    return { interrupcoes: await this.loja.interrupcoes(await this.merchant(req, loja)) };
  }

  /** POST /v1/loja/interrupcoes — cria uma pausa (início/fim ISO 8601: sem fuso é a hora da loja; com fuso, um instante). */
  @Requer('loja:escrever')
  @Post('interrupcoes')
  async criarInterrupcao(
    @Req() req: any,
    @Query('loja') loja: string | undefined,
    @Body() body: { descricao: string; inicio: string; fim: string },
  ) {
    return this.loja.criarInterrupcao(await this.merchant(req, loja), body);
  }

  /** DELETE /v1/loja/interrupcoes/:id — cancela uma pausa. */
  @Requer('loja:escrever')
  @Delete('interrupcoes/:id')
  async cancelarInterrupcao(@Req() req: any, @Param('id') id: string, @Query('loja') loja?: string) {
    return this.loja.cancelarInterrupcao(await this.merchant(req, loja), id);
  }

  /** GET /v1/loja/horarios — horário de funcionamento. */
  @Requer('loja:ler')
  @Get('horarios')
  async horarios(@Req() req: any, @Query('loja') loja?: string) {
    return this.loja.horarios(await this.merchant(req, loja));
  }

  /** PUT /v1/loja/horarios — salva o horário (substitui todos os turnos). */
  @Requer('loja:escrever')
  @Put('horarios')
  async salvarHorarios(
    @Req() req: any,
    @Query('loja') loja: string | undefined,
    @Body() body: { shifts: Array<{ dia: string; inicio: string; duracao: number }> },
  ) {
    return this.loja.salvarHorarios(await this.merchant(req, loja), body.shifts ?? []);
  }
}
