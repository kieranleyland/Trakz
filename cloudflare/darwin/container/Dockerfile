FROM node:22-slim
WORKDIR /app
COPY package.json ./
RUN npm install --omit=dev --no-audit --no-fund
COPY darwin-state.mjs server.mjs ./
EXPOSE 8080
CMD ["node", "server.mjs"]
