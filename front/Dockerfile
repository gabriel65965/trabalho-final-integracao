FROM node:24-alpine
WORKDIR /app
COPY . .
RUN mkdir -p dados && chown node:node dados
USER node
CMD ["node", "server.js"]
