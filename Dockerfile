FROM node:22-bookworm-slim

WORKDIR /app

RUN apt-get update \
    && apt-get install -y openssl ca-certificates \
    && rm -rf /var/lib/apt/lists/*

COPY . .

RUN npm ci

RUN cd /app/services/application \
    && npm exec -- prisma generate

RUN cd /app/services/logistics \
    && npm exec -- prisma generate

RUN cd /app/services/evaluation \
    && npm exec -- prisma generate

WORKDIR /app