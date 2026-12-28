import fs from 'node:fs';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import cors from 'cors';
import dotenv from 'dotenv';
import express from 'express';
import helmet from 'helmet';
import mongoose from 'mongoose';
import { connectDB } from './config/db.js';
import { errorHandler, notFoundHandler } from './middleware/errorHandler.js';
import authRoutes from './routes/authRoutes.js';
import roomRoutes from './routes/roomRoutes.js';
import AppError from './utils/AppError.js';
import { getAllowedOrigins, normalizeOrigin } from './utils/cors.js';
import {
  attachCollabServer,
  closeAllWsConnections,
  flushAllDocs,
  getActiveRoomStats,
} from './ws/collabServer.js';

const envPath = fileURLToPath(new URL('../.env', import.meta.url));
if (fs.existsSync(envPath)) {
  dotenv.config({ path: envPath, quiet: true });
}

if (!process.env.JWT_SECRET?.trim()) {
  console.error('[server] Missing JWT_SECRET environment variable.');
  process.exit(1);
}

const app = express();

// Trust the first reverse proxy hop (e.g., Cloudflare Tunnel) so rate limiting inspects client IPs safely.
app.set('trust proxy', 1);

app.use(
  helmet({
    crossOriginResourcePolicy: { policy: 'cross-origin' },
  })
);

app.use(
  cors({
    origin(origin, callback) {
      if (!origin) {
        return callback(null, true);
      }

      const allowedOrigins = getAllowedOrigins();
      if (allowedOrigins.includes(normalizeOrigin(origin))) {
        return callback(null, true);
      }

      return callback(new AppError('Origin not allowed by CORS', 403));
    },
    allowedHeaders: ['Authorization', 'Content-Type'],
    methods: ['GET', 'POST', 'PATCH', 'DELETE', 'OPTIONS'],
    credentials: false,
  })
);

app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: false }));

app.get('/api/health', (_req, res) => {
  res.status(200).json({
    ok: true,
    timestamp: new Date().toISOString(),
    ...getActiveRoomStats(),
  });
});

app.use('/api/auth', authRoutes);
app.use('/api/rooms', roomRoutes);

app.use(notFoundHandler);
app.use(errorHandler);

const server = http.createServer(app);
const wss = attachCollabServer(server);
const PORT = Number(process.env.PORT) || 5000;

async function startServer() {
  await connectDB();

  server.listen(PORT, () => {
    console.log(`[server] CodeSync Live REST & WS API listening on port ${PORT}`);
  });
}

let isShuttingDown = false;
async function shutdown(signal) {
  if (isShuttingDown) return;
  isShuttingDown = true;
  console.log(`[server] Received ${signal}, shutting down gracefully...`);

  try {
    await flushAllDocs();
    closeAllWsConnections();
    await new Promise((resolve) => {
      server.close(resolve);
      server.closeIdleConnections?.();
    });
    await flushAllDocs();
    await mongoose.connection.close();
    process.exit(0);
  } catch (err) {
    console.error('[server] Error during graceful shutdown:', err);
    process.exit(1);
  }
}

process.on('SIGINT', () => {
  void shutdown('SIGINT');
});
process.on('SIGTERM', () => {
  void shutdown('SIGTERM');
});

startServer().catch((err) => {
  console.error('[server] Fatal startup error:', err);
  process.exit(1);
});

export { app, server, wss };
