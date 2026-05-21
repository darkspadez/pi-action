# bridge/Dockerfile
FROM oven/bun:1
WORKDIR /app
COPY bridge/handler.ts bridge/server.ts bridge/package.json ./bridge/
EXPOSE 8080
ENV PORT=8080
CMD ["bun", "run", "bridge/server.ts"]
