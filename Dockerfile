FROM node:22-slim

WORKDIR /app
ENV NODE_ENV=production

COPY package.json server.js ./
COPY index.html app.js auth.js regions.js manifest.webmanifest manifest.json icon.svg favicon.png apple-touch-icon.png sw.js ./

EXPOSE 8080
CMD ["node", "server.js"]
