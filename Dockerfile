# The app on a virtual screen that can be watched in a browser. See compose.yaml and the README.

FROM node:24-trixie-slim AS build
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates git
WORKDIR /build

# The game client, at its pinned commit. The build asks git for that, so a copy will not do.
COPY game-version.json ./
RUN git init -q vendor/webclient && cd vendor/webclient \
  && git fetch -q --depth 1 https://github.com/LostCityRS/Client-TS.git \
    "$(node -p "require('/build/game-version.json').sources['LostCityRS/Client-TS']")" \
  && git checkout -q FETCH_HEAD

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN npm install -g "$(node -p "require('./package.json').packageManager")" && pnpm fetch
COPY . .
RUN pnpm install --frozen-lockfile --offline && pnpm build \
  && node apps/desktop/node_modules/electron/install.js

FROM debian:trixie-slim
RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates fonts-dejavu-core novnc openbox tigervnc-standalone-server tigervnc-tools \
    websockify \
    libasound2t64 libatk-bridge2.0-0t64 libcups2t64 libdrm2 libgbm1 libgtk-3-0t64 libnss3 \
    libxkbcommon0 libxss1 \
  && rm -rf /var/lib/apt/lists/* \
  && useradd --create-home --uid 1000 harness \
  && install -d -o harness -g harness -m 700 /data
COPY --from=build /build/apps/desktop/node_modules/electron/dist /app/electron
COPY --from=build /build/apps/desktop/package.json /app/desktop/
COPY --from=build /build/apps/desktop/dist /app/desktop/dist
COPY docker/ /app/docker/
RUN ln -s /usr/share/novnc /app/docker/web/novnc
USER harness
VOLUME /data
EXPOSE 6080
CMD ["bash", "/app/docker/start.sh"]
