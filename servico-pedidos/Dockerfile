FROM node:24-alpine
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev
COPY . .
RUN mkdir -p dados && chown node:node dados
USER node
CMD ["node", "index.js"]
