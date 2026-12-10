FROM node:22-bookworm-slim
WORKDIR /app
COPY package*.json ./
RUN npm install --omit=dev
COPY server.js ./
COPY public ./public
COPY admin ./admin
RUN mkdir -p /data && chown -R node:node /app /data
USER node
ENV NODE_ENV=production
EXPOSE 3000
CMD ["npm", "start"]
