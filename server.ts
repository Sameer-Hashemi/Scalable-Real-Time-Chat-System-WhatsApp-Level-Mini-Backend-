import express from 'express';
import { createServer } from 'http';
import path from 'path';
import cors from 'cors';
import { Server } from 'socket.io';
import { createServer as createViteServer } from 'vite';
import { setupChatSocket } from './src/server/socket';
import { loadEnv } from 'vite';
import dotenv from 'dotenv';

// Load variables from .env
dotenv.config();

async function startServer() {
  const app = express();
  const PORT = 3000;

  app.use(cors());
  app.use(express.json());

  // API Health route
  app.get('/api/health', (req, res) => {
    res.json({ status: 'ok', time: new Date().toISOString() });
  });

  const httpServer = createServer(app);

  // Initialize WebSockets
  const io = new Server(httpServer, {
    cors: { origin: '*' },
    // Adjust ping settings for robust connections
    pingTimeout: 30000,
    pingInterval: 10000,
  });

  // Attach scalable socket logic (with Redis pub/sub if available)
  await setupChatSocket(io);

  // Vite middleware for development or fallback static delivery for production
  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*', (req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  httpServer.listen(PORT, "0.0.0.0", () => {
    console.log(`\n\n\u001b[32m🚀 Production-Grade Chat Server running on http://localhost:${PORT}\u001b[0m\n`);
  });
}

startServer().catch(console.error);
