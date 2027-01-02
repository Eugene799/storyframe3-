FROM node:22-alpine
RUN apk add --no-cache ffmpeg tini fontconfig ttf-dejavu
WORKDIR /app
RUN npm install --no-save --package-lock=false undici@6.29.2
RUN printf '{"type":"module"}\n' > package.json
COPY compiler ./compiler-src
RUN npx --yes esbuild@0.25.12 ./compiler-src/media-compiler.ts --bundle --external:undici --platform=node --format=esm --target=node22 --outfile=./compiler/media-compiler.mjs \
 && node --input-type=module -e "import('./compiler/media-compiler.mjs').then((m) => { if (typeof m.compileRealMp4MasterFromScenes !== 'function') process.exit(1); console.log('Render master compiler module loaded'); })" \
 && node --input-type=module -e "Promise.all([import('./compiler-src/manifest-schema.js'), import('./compiler-src/master-render-adapter.js')]).then(([s, a]) => { if (typeof s.validateMasterRenderManifest !== 'function' || typeof a.toCompilerMasterParams !== 'function') process.exit(1); console.log('Manifest schema and adapter modules loaded'); })" \
 && ffmpeg -hide_banner -filters 2>&1 | grep -q 'xfade' \
 && ffmpeg -hide_banner -filters 2>&1 | grep -q 'ass' \
 && ffmpeg -hide_banner -filters 2>&1 | grep -q 'sidechaincompress' \
 && mkdir -p /app/public/assets/images \
 && ffmpeg -hide_banner -loglevel error -f lavfi -i "color=c=0x17202b:s=1280x720" -frames:v 1 /app/public/assets/images/scene_cyberpunk_laboratory_1796698003884.jpg
COPY server.mjs ./server.mjs
COPY verify-render.mjs ./verify-render.mjs
RUN node ./verify-render.mjs
ENV NODE_ENV=production PORT=8080
EXPOSE 8080
ENTRYPOINT ["/sbin/tini", "--"]
CMD ["node", "server.mjs"]
