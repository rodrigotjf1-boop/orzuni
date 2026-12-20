import { UsuarioService } from './usuario.service';

// Sem banco: quem passa da conferência do e-mail e da senha recebe 'banco indisponível'.
const servico = new UsuarioService({ temBanco: false } as any);
const comTamanho = (n: number) => `${'a'.repeat(n - '@loja.com'.length)}@loja.com`;

describe('o e-mail da conta', () => {
  it('até 254 letras passa; acima disso é inválido, mesmo com o formato certo', async () => {
    expect((await servico.cadastrar(comTamanho(254), '12345678')).erro).toBe('banco indisponível');
    expect((await servico.cadastrar(comTamanho(255), '12345678')).erro).toBe('e-mail inválido');
    expect((await servico.cadastrar('sem-arroba', '12345678')).erro).toBe('e-mail inválido');
  });
});
