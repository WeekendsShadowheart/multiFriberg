FROM node:22-alpine AS production

WORKDIR /app
ENV NODE_ENV=production

COPY package.json package-lock.json ./
RUN npm ci --omit=dev

COPY server.js ./
COPY src ./src
COPY public ./public
COPY data/players.json ./data/players.json

USER node
EXPOSE 3000
CMD ["npm", "start"]
