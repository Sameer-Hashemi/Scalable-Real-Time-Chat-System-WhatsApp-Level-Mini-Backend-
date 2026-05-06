import { Pool } from 'pg';
import Redis from 'ioredis';
import { v4 as uuidv4 } from 'uuid';

// ==========================================
// 1. Interfaces (Ports)
// ==========================================

export type MessageStatus = 'sent' | 'delivered' | 'read';

export interface ChatMessage {
  id: string;
  senderId: string;
  receiverId: string;
  content: string;
  status: MessageStatus;
  timestamp: string;
}

export interface IMessageStore {
  // Upsert pattern handles concurrent retries cleanly
  saveMessage(msg: ChatMessage): Promise<void>;
  updateStatus(id: string, status: MessageStatus): Promise<void>;
  getConversationHistory(userId1: string, userId2: string, limit?: number): Promise<ChatMessage[]>;
  getPendingMessages(userId: string): Promise<ChatMessage[]>;
}

export interface IPresenceStore {
  markOnline(userId: string, socketId: string): Promise<void>;
  markOffline(userId: string, socketId: string): Promise<void>;
  isOnline(userId: string): Promise<boolean>;
  getOnlineUsers(): Promise<string[]>;
  heartbeat(userId: string): Promise<void>;
}

// ==========================================
// 2. Production Implementations (Adapters)
// ==========================================

class PostgresMessageStore implements IMessageStore {
  private pool: Pool;

  constructor(pool: Pool) {
    this.pool = pool;
    
    // Catch pool errors so they don't crash the node process
    this.pool.on('error', (err) => {
      console.error('[Postgres Pool Error]:', err.message);
    });

    this.initSchema();
  }

  private async initSchema() {
    // Robust schema initialization using IF NOT EXISTS with foreign keys & optimal indexing
    const query = `
      -- Users Table
      CREATE TABLE IF NOT EXISTS users (
        id VARCHAR(128) PRIMARY KEY,
        created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
      );

      -- Messages Table
      CREATE TABLE IF NOT EXISTS chat_messages (
        id UUID PRIMARY KEY,
        sender_id VARCHAR(128) REFERENCES users(id) ON DELETE CASCADE,
        receiver_id VARCHAR(128) REFERENCES users(id) ON DELETE CASCADE,
        content TEXT NOT NULL,
        status VARCHAR(20) NOT NULL,
        timestamp TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
      );

      -- Advanced Indexing Strategy for Scale
      CREATE INDEX IF NOT EXISTS idx_chat_history ON chat_messages(sender_id, receiver_id, timestamp DESC);
      
      -- Partial Index for Hyper-Fast Offline Queue Hydration
      CREATE INDEX IF NOT EXISTS idx_chat_pending ON chat_messages(receiver_id, status) WHERE status = 'sent';
    `;
    try {
      await this.pool.query(query);
      console.log('✅ PostgreSQL Schema initialized');
    } catch (error) {
      console.error('Failed to init PostgreSQL schema:', error);
    }
  }

  async saveMessage(msg: ChatMessage): Promise<void> {
    // 1. Emulate Identity Hydration: Upsert users to respect Relational Integrity (Foreign Keys)
    // In a full production app, users would already exist via an explicit Identity API.
    await this.pool.query(
      `INSERT INTO users (id) VALUES ($1), ($2) ON CONFLICT (id) DO NOTHING;`,
      [msg.senderId, msg.receiverId]
    );

    // 2. Persist Message Data (Idempotent insertion guarantees duplicate saftey on retry)
    const q = `
      INSERT INTO chat_messages (id, sender_id, receiver_id, content, status, timestamp)
      VALUES ($1, $2, $3, $4, $5, $6)
      ON CONFLICT (id) DO NOTHING;
    `;
    await this.pool.query(q, [msg.id, msg.senderId, msg.receiverId, msg.content, msg.status, msg.timestamp]);
  }

  async updateStatus(id: string, status: MessageStatus): Promise<void> {
    await this.pool.query('UPDATE chat_messages SET status = $1 WHERE id = $2', [status, id]);
  }

  async getConversationHistory(userA: string, userB: string, limit = 50): Promise<ChatMessage[]> {
    const res = await this.pool.query(`
      SELECT * FROM chat_messages 
      WHERE (sender_id = $1 AND receiver_id = $2) 
         OR (sender_id = $2 AND receiver_id = $1)
      ORDER BY timestamp ASC LIMIT $3
    `, [userA, userB, limit]);
    
    return res.rows.map(r => ({
      id: r.id, senderId: r.sender_id, receiverId: r.receiver_id,
      content: r.content, status: r.status, timestamp: r.timestamp.toISOString()
    }));
  }

  async getPendingMessages(userId: string): Promise<ChatMessage[]> {
    const res = await this.pool.query(
      `SELECT * FROM chat_messages WHERE receiver_id = $1 AND status = 'sent' ORDER BY timestamp ASC`,
      [userId]
    );
    return res.rows.map(r => ({
      id: r.id, senderId: r.sender_id, receiverId: r.receiver_id,
      content: r.content, status: r.status, timestamp: r.timestamp.toISOString()
    }));
  }
}

class RedisPresenceStore implements IPresenceStore {
  private redis: Redis;

  constructor(redisClient: Redis) {
    this.redis = redisClient;
  }

  async markOnline(userId: string, socketId: string): Promise<void> {
    // We add socketId to a set named 'presence:{userId}'
    await this.redis.sadd(`presence:${userId}`, socketId);
    // Expiry handles ghost sockets (Timeout set to 60s instead of 3600 for tighter presence)
    await this.redis.expire(`presence:${userId}`, 60); 
    await this.redis.sadd('online_users', userId);
  }

  async heartbeat(userId: string): Promise<void> {
    // Keep the presence keys alive for another 60 seconds
    const exists = await this.redis.exists(`presence:${userId}`);
    if (exists) {
      await this.redis.expire(`presence:${userId}`, 60);
    }
  }

  async markOffline(userId: string, socketId: string): Promise<void> {
    await this.redis.srem(`presence:${userId}`, socketId);
    const count = await this.redis.scard(`presence:${userId}`);
    if (count === 0) {
      await this.redis.srem('online_users', userId);
    }
  }

  async isOnline(userId: string): Promise<boolean> {
    return (await this.redis.scard(`presence:${userId}`)) > 0;
  }

  async getOnlineUsers(): Promise<string[]> {
    return this.redis.smembers('online_users');
  }
}

// ==========================================
// 3. Graceful Fallback Defaults (In-Memory)
// ==========================================
// Mocks for local dev environments where Postgres/Redis aren't explicitly provisioned.
// Maintains exact same contract requirements to demonstrate system boundaries perfectly.

class InMemoryMessageStore implements IMessageStore {
  private messages: Map<string, ChatMessage> = new Map();

  async saveMessage(msg: ChatMessage) {
    if (!this.messages.has(msg.id)) {
      this.messages.set(msg.id, msg);
    }
  }
  async updateStatus(id: string, status: MessageStatus) {
    if (this.messages.has(id)) {
      this.messages.get(id)!.status = status;
    }
  }
  async getConversationHistory(u1: string, u2: string) {
    return Array.from(this.messages.values())
      .filter(m => (m.senderId === u1 && m.receiverId === u2) || (m.senderId === u2 && m.receiverId === u1))
      .sort((a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime());
  }
  async getPendingMessages(userId: string) {
    return Array.from(this.messages.values())
      .filter(m => m.receiverId === userId && m.status === 'sent')
      .sort((a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime());
  }
}

class InMemoryPresenceStore implements IPresenceStore {
  // Map of userId -> Set of socket Ids
  private presence: Map<string, Set<string>> = new Map();

  async markOnline(user: string, socket: string) {
    if (!this.presence.has(user)) this.presence.set(user, new Set());
    this.presence.get(user)!.add(socket);
  }
  async markOffline(user: string, socket: string) {
    if (this.presence.has(user)) {
      const p = this.presence.get(user)!;
      p.delete(socket);
      if (p.size === 0) this.presence.delete(user);
    }
  }
  async isOnline(user: string) {
    return this.presence.has(user) && this.presence.get(user)!.size > 0;
  }
  async getOnlineUsers() {
    return Array.from(this.presence.keys());
  }
  async heartbeat(user: string) {
    // Memory store doesn't need heartbeat TTL, but implements interface
    return Promise.resolve();
  }
}

// ==========================================
// 4. Factory Initiator
// ==========================================

export async function createStores() {
  const isProd = process.env.NODE_ENV === 'production';
  let messageStore: IMessageStore;
  let presenceStore: IPresenceStore;
  let pubClient: Redis | undefined;
  let subClient: Redis | undefined;

  const dbUrl = process.env.DATABASE_URL;
  let redisUrl = process.env.REDIS_URL;

  // Clean up REDIS_URL if it contains CLI flags by mistake (e.g., from Upstash copy-paste)
  if (redisUrl) {
    const match = redisUrl.match(/(rediss?:\/\/[^\s]+)/);
    if (match) {
      redisUrl = match[1];
    }
  }

  if (dbUrl) {
    try {
      const tempPool = new Pool({ connectionString: dbUrl });
      tempPool.on('error', () => {}); // silence connection errors during test
      await tempPool.query('SELECT 1'); // Test the connection actively
      
      messageStore = new PostgresMessageStore(tempPool);
      console.log('✅ Connected to PostgreSQL');
    } catch (err: any) {
      console.error('❌ Postgres Connection Failed (e.g. wrong credentials). Falling back to InMemory:', err.message);
      messageStore = new InMemoryMessageStore();
    }
  } else {
    console.warn('⚠️ No DATABASE_URL found. Using Ephemeral In-Memory Store for Messages (Graceful Mock).');
    messageStore = new InMemoryMessageStore();
  }

  if (redisUrl) {
    // If the user accidentally pasted a redis-cli command, extract just the URL
    if (redisUrl.includes('redis://')) {
      const match = redisUrl.match(/(rediss?:\/\/[^\s"'`]+)/);
      if (match) {
        redisUrl = match[1];
      }
    }
    const isUpstash = redisUrl.includes('upstash.io');
    const redisOptions: any = {
      maxRetriesPerRequest: null, // needed for socket.io-redis
      lazyConnect: true, // We will connect manually to catch auth errors
      retryStrategy(times: number) {
        if (times > 3) return null; // stop retrying after 3 attempts
        const delay = Math.min(times * 50, 2000);
        return delay;
      },
    };

    if (redisUrl.startsWith('rediss://') || isUpstash) {
      redisOptions.tls = { rejectUnauthorized: false };
    }

    try {
      pubClient = new Redis(redisUrl, redisOptions);
      
      pubClient.on('error', (err) => {
        console.error('[Redis Pub Error]:', err.message);
      });

      // Try connecting
      await pubClient.connect();
      
      // If we are here, auth succeeded
      subClient = pubClient.duplicate();
      subClient.on('error', (err) => {
        console.error('[Redis Sub Error]:', err.message);
      });

      presenceStore = new RedisPresenceStore(pubClient);
      console.log('✅ Scalable Redis presence & pub-sub enabled');
    } catch (err: any) {
      console.error('❌ Redis Connection Failed (e.g. WRONGPASS). Falling back to InMemory:', err.message);
      
      if (pubClient) {
        pubClient.disconnect();
        pubClient = undefined;
      }
      subClient = undefined;
      
      console.warn('⚠️ Using In-Memory Presence (Single-node).');
      presenceStore = new InMemoryPresenceStore();
    }
  } else {
    console.warn('⚠️ No REDIS_URL found. Using In-Memory Presence (Single-node).');
    presenceStore = new InMemoryPresenceStore();
  }

  return { messageStore, presenceStore, pubClient, subClient };
}
