import { Server } from 'socket.io';
import { createAdapter } from '@socket.io/redis-adapter';
import { createStores } from './store';
import { wsAuthMiddleware, AuthenticatedSocket } from './middleware/wsAuth';
import { registerMessageHandlers } from './handlers/message';
import { registerPresenceHandlers } from './handlers/presence';
import { registerTypingHandlers } from './handlers/typing';

/**
 * Sets up a scalable WebSocket server using Redis adapter and modular handlers.
 */
export async function setupChatSocket(io: Server) {
  const { messageStore, presenceStore, pubClient, subClient } = await createStores();

  // 1. Attach robust pub/sub adapter for multi-instance scaling
  // REDIS PUB/SUB ROLE:
  // This adapter automatically handles subscribing and publishing across multiple Node.js server instances.
  // When an event is emitted to a specific room (e.g., io.to(`user:${receiverId}`).emit(...)),
  // the adapter publishes this payload to a Redis channel. Any other stateless server instance 
  // hosting that user's socket will receive the event via Redis Sub pattern and push it strictly 
  // to that local client, eliminating cross-server duplication.
  if (pubClient && subClient) {
    io.adapter(createAdapter(pubClient, subClient));
  }

  // 2. Attach JWT Authentication Middleware
  io.use(wsAuthMiddleware);

  io.on('connection', async (socket: AuthenticatedSocket) => {
    // Authentication is guaranteed by the middleware. userId is available.
    const userId = socket.user?.id;
    if (!userId) {
      return socket.disconnect();
    }

    console.log(`🔌 [Connected]: ${userId} (Socket: ${socket.id})`);

    // 3. Setup core user routing logic (Mapping socket to user room)
    await socket.join(`user:${userId}`);
    await presenceStore.markOnline(userId, socket.id);
    io.emit('presence_change', { userId, status: 'online' });

    // 4. Hydrate offline messages
    const pending = await messageStore.getPendingMessages(userId);
    pending.forEach((msg) => {
      socket.emit('receive_message', msg);
    });

    // 5. Register Modular Handlers
    registerMessageHandlers(io, socket, messageStore, presenceStore);
    registerPresenceHandlers(io, socket, presenceStore);
    registerTypingHandlers(io, socket);

    // 6. Handle Disconnection cleanly
    socket.on('disconnect', async () => {
      await presenceStore.markOffline(userId, socket.id);
      const stillOnline = await presenceStore.isOnline(userId);
      
      if (!stillOnline) {
        io.emit('presence_change', { userId, status: 'offline' });
      }
      console.log(`🚫 [Disconnected]: ${userId} (Socket: ${socket.id})`);
    });
  });
}

