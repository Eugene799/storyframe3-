FROM node:22-alpine
RUN apk add --no-cache ffmpeg tini
WORKDIR /app
COPY server.mjs ./server.mjs
ENV NODE_ENV=production PORT=8080
EXPOSE 8080
ENTRYPOINT ["/sbin/tini", "--"]
CMD ["node", "server.mjs"]
