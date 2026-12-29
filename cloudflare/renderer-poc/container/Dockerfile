FROM node:22-alpine
RUN apk add --no-cache ffmpeg tini
WORKDIR /app
COPY compiler ./compiler-src
RUN npx --yes esbuild@0.25.12 ./compiler-src/media-compiler.ts --bundle --platform=node --format=esm --target=node22 --outfile=./compiler/media-compiler.mjs \
 && mkdir -p /app/public/assets/images \
 && ffmpeg -hide_banner -loglevel error -f lavfi -i "color=c=0x17202b:s=1280x720" -frames:v 1 /app/public/assets/images/scene_cyberpunk_laboratory_1796698003884.jpg
COPY server.mjs ./server.mjs
ENV NODE_ENV=production PORT=8080
EXPOSE 8080
ENTRYPOINT ["/sbin/tini", "--"]
CMD ["node", "server.mjs"]
