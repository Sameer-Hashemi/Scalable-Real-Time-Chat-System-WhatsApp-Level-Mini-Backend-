import { Server } from 'socket.io';
import { AuthenticatedSocket } from '../middleware/wsAuth';
import { IPresenceStore } from '../store';

export const registerPresenceHandlers = (
  io: Server,
  socket: AuthenticatedSocket,
  presenceStore: IPresenceStore
) => {
  const userId = socket.user?.id;
  if (!userId) return;

  // Intercept socket.io's underlying engine 'ping' packet to update our Redis presence TTL.
  // This ensures if a user's mobile connection drops silently (without triggering a clean TCP FIN / 'disconnect'),
  // the Redis key will naturally expire within 60 seconds (since it stops receiving pings).
  socket.conn.on('packet', async (packet) => {
    if (packet.type === 'ping') {
      try {
        await presenceStore.heartbeat(userId);
      } catch (err) {
        console.error('[Presence Heartbeat Error]:', err);
      }
    }
  });

  socket.on('get_online_users', async (ack: (users: string[]) => void) => {
    const users = await presenceStore.getOnlineUsers();
    if (typeof ack === 'function') ack(users);
  });

  // Client manually sets their status
  socket.on('set_status', (status: 'online' | 'away' | 'dnd') => {
    // Broadcast status change
    io.emit('presence_change', { userId, status });
  });
};
