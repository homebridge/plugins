FROM node:lts

RUN apt-get update && apt-get install -y build-essential git python3 && rm -rf /var/lib/apt/lists/*

# The plugin runs as the `node` user, which cannot write in the first folder and cannot open the second
RUN mkdir -p /workspace /results && chmod 700 /results

WORKDIR /workspace

COPY workspace /workspace

RUN npm ci

CMD ["npx", "tsx", "index.ts"]
