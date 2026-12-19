# Base image
FROM node:20-alpine

# Set working directory
WORKDIR /app

# Copy package descriptors first for layer caching
COPY package.json ./

# Install production dependencies only
RUN npm install --omit=dev

# Copy application source code (filtered by .dockerignore)
COPY src/ ./src/
COPY gameState.json ./

# Ensure persistent runtime directories exist
RUN mkdir -p /app/src/questions /app/src/Themes/Avatars /app/src/Themes/Background /app/src/Themes/Fonts /app/src/public/videos

# Environment configuration
ENV NODE_ENV=production
ENV PORT=3000

# Expose port
EXPOSE 3000

# Container healthcheck
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -qO- http://127.0.0.1:3000/ping || exit 1

# Start server
CMD ["node", "src/server.js"]
