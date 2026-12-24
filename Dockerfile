FROM node:24-slim AS build
WORKDIR /app
COPY package.json package-lock.json .npmrc ./
RUN npm ci
COPY . .
RUN npm run build

FROM node:24-slim
WORKDIR /app
COPY --from=build /app/package.json ./
COPY --from=build /app/engine engine
COPY --from=build /app/verify verify
COPY --from=build /app/mcp mcp
COPY --from=build /app/cli cli
COPY --from=build /app/web/dist web/dist
USER node
EXPOSE 8501
HEALTHCHECK --interval=30s --timeout=5s --retries=3 \
    CMD node -e "fetch('http://127.0.0.1:8501/healthz').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"
CMD ["node", "cli/tablebeam.ts", "serve", "--host", "0.0.0.0"]
