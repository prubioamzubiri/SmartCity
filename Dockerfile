FROM node:24-slim
WORKDIR /app
# scp para enviar a los profesores los históricos antiguos (ARCHIVE_SCP)
RUN apt-get update && apt-get install -y --no-install-recommends openssh-client && rm -rf /var/lib/apt/lists/*
ENV NODE_ENV=production DB_FILE=/data/smartcity.db CITY_FILE=/app/public/data/city.json PORT=8080
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY src ./src
COPY server ./server
COPY docs ./docs
# El servidor necesita el mapa: ejecuta "npm run fetch-osm" antes de construir la imagen.
COPY public/data/city.json ./public/data/city.json
COPY public/data/municipal.json ./public/data/municipal.json
EXPOSE 8080
CMD ["node", "--disable-warning=ExperimentalWarning", "server/index.js"]
