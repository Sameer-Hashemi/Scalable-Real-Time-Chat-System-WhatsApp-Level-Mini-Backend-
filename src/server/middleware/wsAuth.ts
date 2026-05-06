import { Socket } from 'socket.io';
import jwt from 'jsonwebtoken';

// In a real app, this would be a secure environment variable.
const JWT_SECRET = process.env.JWT_SECRET || 'super-secret-dev-key';

export interface AuthenticatedSocket extends Socket {
  user?: {
    id: string;
  };
}

export const wsAuthMiddleware = (socket: AuthenticatedSocket, next: (err?: Error) => void) => {
  const token = socket.handshake.auth.token || socket.handshake.headers.authorization?.split(' ')[1];

  if (!token) {
    // For development/demo purposes, if no token is provided, we'll auto-generate a guest token if they provide userId in auth
    const userId = socket.handshake.auth.userId;
    if (userId) {
       socket.user = { id: userId };
       return next();
    }
    return next(new Error('Authentication error: Token missing'));
  }

  try {
    const decoded = jwt.verify(token, JWT_SECRET) as { userId: string };
    socket.user = { id: decoded.userId };
    next();
  } catch (error) {
    next(new Error('Authentication error: Invalid token'));
  }
};

// Utility to generate a token (for the client to use in login scenarios)
export const generateToken = (userId: string) => {
  return jwt.sign({ userId }, JWT_SECRET, { expiresIn: '24h' });
};
