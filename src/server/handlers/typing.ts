import { Server } from 'socket.io';
import { AuthenticatedSocket } from '../middleware/wsAuth';

export const registerTypingHandlers = (
  io: Server,
  socket: AuthenticatedSocket
) => {
  const userId = socket.user?.id;
  if (!userId) return;

  socket.on('typing_start', (receiverId: string) => {
    // Route typing indicator only to the intended recipient's room
    socket.to(`user:${receiverId}`).emit('user_typing_start', {
      userId,
    });
  });

  socket.on('typing_stop', (receiverId: string) => {
    socket.to(`user:${receiverId}`).emit('user_typing_stop', {
      userId,
    });
  });
};
