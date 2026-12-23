# Node 22 slim base; resvg-js ships prebuilt native binaries for debian glibc.
FROM node:22-bookworm-slim

# Chinese fonts for server-side SVG rendering; resvg-js loads system fonts via
# fontconfig on Linux, and the alias below maps the generic/Arial families that
# widget SVGs use (font-family="sans-serif") to Noto Sans CJK SC.
RUN apt-get update \
    && apt-get install -y --no-install-recommends fonts-noto-cjk fontconfig \
    && rm -rf /var/lib/apt/lists/* \
    && mkdir -p /etc/fonts \
    && printf '%s\n' \
        '<?xml version="1.0"?>' \
        '<!DOCTYPE fontconfig SYSTEM "fonts.dtd">' \
        '<fontconfig>' \
        '  <alias binding="strong">' \
        '    <family>Arial</family>' \
        '    <accept><family>Noto Sans CJK SC</family></accept>' \
        '  </alias>' \
        '  <alias binding="strong">' \
        '    <family>sans-serif</family>' \
        '    <accept><family>Noto Sans CJK SC</family></accept>' \
        '  </alias>' \
        '</fontconfig>' \
        > /etc/fonts/local.conf

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3000 \
    DATA_DIR=/data

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY protocol ./protocol
COPY server ./server
COPY web ./web

RUN mkdir -p /data && chown node:node /data /app

USER node

EXPOSE 3000

# Single Node.js process; SIGTERM is handled by server/index.mjs.
CMD ["node", "server/index.mjs"]
