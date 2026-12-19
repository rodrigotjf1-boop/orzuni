# Orzuni API (NestJS) — build a partir da subpasta backend/.
# Contexto de build = raiz do repo; este Dockerfile cuida de entrar em backend/.

# 1) build: instala tudo (inclui devDeps) e compila o TypeScript
# O backend/.npmrc vem junto com o package.json (AG0, A45): a política das peças (script de instalação só o revisado
# no "allowScripts", nada de git nem de endereço solto) vale aqui com o npm 11.21.3 do Node 24.24.0 (A40).
# A imagem é a mesma, presa pela impressão digital, que o hub, o GoGeM e o Liame já usam (A29).
FROM node:24.24.0-bookworm-slim@sha256:115c0283a4266dd3efe6c0cd3841738842d8fd66fb8b4fd2eebbaee2ff7d27b8 AS build
WORKDIR /app
COPY backend/package*.json backend/.npmrc ./
RUN npm ci
COPY backend/ ./
RUN npm run build

# 2) runtime: só dependências de produção + o dist compilado
FROM node:24.24.0-bookworm-slim@sha256:115c0283a4266dd3efe6c0cd3841738842d8fd66fb8b4fd2eebbaee2ff7d27b8 AS run
WORKDIR /app
ENV NODE_ENV=production
COPY backend/package*.json backend/.npmrc ./
RUN npm ci --omit=dev
COPY --from=build /app/dist ./dist
EXPOSE 3100
CMD ["node", "dist/main.js"]
