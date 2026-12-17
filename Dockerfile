# Orzuni API (NestJS) — build a partir da subpasta backend/.
# Contexto de build = raiz do repo; este Dockerfile cuida de entrar em backend/.

# 1) build: instala tudo (inclui devDeps) e compila o TypeScript
# O backend/.npmrc vem junto com o package.json (AG0, A45): a política das peças (script de instalação só o revisado
# no "allowScripts", nada de git nem de endereço solto) passa a valer aqui na troca para o Node 24 (A40); o npm 10 do
# Node 22 ignora as chaves.
FROM node:22.24.0-slim AS build
WORKDIR /app
COPY backend/package*.json backend/.npmrc ./
RUN npm ci
COPY backend/ ./
RUN npm run build

# 2) runtime: só dependências de produção + o dist compilado
FROM node:22.24.0-slim AS run
WORKDIR /app
ENV NODE_ENV=production
COPY backend/package*.json backend/.npmrc ./
RUN npm ci --omit=dev
COPY --from=build /app/dist ./dist
EXPOSE 3100
CMD ["node", "dist/main.js"]
