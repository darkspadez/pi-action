# bridge/Dockerfile
FROM oven/bun:1
WORKDIR /app
COPY bridge/handler.ts bridge/server.ts bridge/package.json ./bridge/
RUN cd bridge && bun install --production
# Run as the unprivileged `bun` user shipped by the base image, not root.
RUN chown -R bun:bun /app
USER bun
EXPOSE 8080
ENV PORT=8080
CMD ["bun", "run", "bridge/server.ts"]
