FROM node:24-alpine AS dependencies

WORKDIR /app

COPY package.json package-lock.json ./
RUN apk add --no-cache --virtual .native-build-deps python3 make g++ \
    && npm ci \
    && apk del .native-build-deps

FROM dependencies AS build

COPY . .
RUN npm run build

FROM node:24-alpine AS runtime

ENV NODE_ENV=production
ENV PORT=3000

WORKDIR /app

COPY package.json package-lock.json ./
RUN apk add --no-cache --virtual .native-build-deps python3 make g++ \
    && npm ci --omit=dev \
    && npm cache clean --force \
    && apk del .native-build-deps

COPY --from=build /app/dist ./dist
COPY --from=build /app/dist-server ./dist-server
COPY --from=build /app/data ./data

RUN mkdir -p /app/runtime-data && chown node:node /app/runtime-data

USER node

EXPOSE 3000

CMD ["sh", "-c", "node dist-server/scripts/migrate-catalog.js && node dist-server/server/index.js"]
