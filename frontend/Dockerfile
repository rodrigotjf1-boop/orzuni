# Orzuni web (Next.js) — a imagem da tela (AG0, A35).
# Contexto de build = raiz do repo: docker build -f frontend/Dockerfile .
#
# Nenhuma variavel entra na montagem: o endereco da API, a chave e o segredo da sessao sao lidos pelo servidor do Next
# quando ele roda. A imagem e a mesma em qualquer ambiente, e nenhum segredo fica gravado nela.
# O Node e a mesma imagem da API, na versao exata e presa pela impressao digital (A29, A40).

# 1) build: instala pela lista travada, com a politica das pecas do frontend/.npmrc (A45), e monta
FROM node:24.24.0-bookworm-slim@sha256:115c0283a4266dd3efe6c0cd3841738842d8fd66fb8b4fd2eebbaee2ff7d27b8 AS build
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1
COPY frontend/package*.json frontend/.npmrc ./
RUN npm ci
COPY frontend/ ./
# A saida "standalone" so e ligada aqui (ver next.config.mjs): quem monta de outro jeito continua com o "next start".
# O mkdir garante a pasta dos arquivos soltos, que hoje nao existe no repositorio: copiar pasta ausente quebra a etapa 2.
RUN mkdir -p public && IMAGEM_PROPRIA=1 npm run build

# 2) runtime: so o que o servidor do Next precisa, com um usuario comum
FROM node:24.24.0-bookworm-slim@sha256:115c0283a4266dd3efe6c0cd3841738842d8fd66fb8b4fd2eebbaee2ff7d27b8 AS run
WORKDIR /app
# Sem o HOSTNAME, o servidor escuta so dentro do conteiner e recusa quem vem de fora, sem log nenhum.
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 PORT=3000 HOSTNAME=0.0.0.0
COPY --from=build --chown=node:node /app/.next/standalone ./
COPY --from=build --chown=node:node /app/.next/static ./.next/static
COPY --from=build --chown=node:node /app/public ./public
# O npm que vem na base só serve para montar: na imagem que vai para o ar ele é peça a mais, sem uso.
RUN rm -rf /usr/local/lib/node_modules /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack /usr/local/bin/yarn /usr/local/bin/yarnpkg /opt/yarn-*
USER node
EXPOSE 3000
# Saude pela pagina de entrada, que e publica e nao chama a API.
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/login').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
CMD ["node", "server.js"]
