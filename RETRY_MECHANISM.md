# Delivery Retry Mechanism (Offline Hydration)

In a distributed chat system, handling disconnected or poorly networked clients is the hardest challenge. If we relied solely on an in-memory queue or Redis memory, a server crash during a deploy would permanently destroy undelivered messages.

Our solution leverages **PostgreSQL as the durable queue**, paired with partial indexing for performance equivalent to Redis.

## Queue Design: The "Partial Index" Strategy

Instead of managing a separate "message queue" (like RabbitMQ) which introduces the problem of dual-writes (keeping DB and Queue in sync), we use PostgreSQL as the sole source of truth.

When a message is bound for a user, it is saved:
```sql
INSERT INTO chat_messages (id, ..., status) VALUES ('msg-1', ..., 'sent');
```

We maintain a **Partial Index**:
```sql
CREATE INDEX idx_chat_pending ON chat_messages(receiver_id, status) WHERE status = 'sent';
```

**Why this matters:**
This index only contains rows where `status = 'sent'`. In a database of 1 billion messages, if only 5,000 messages are pending delivery globally, this index only has 5,000 entries. 
Fetching missed messages for a user returning from an offline state is an O(1) instantaneous operation, identical in performance to popping from Redis.

## Reconnection & Resend Logic

When a user's device loses connection and then regains it:

1. **Authentication:** The client reconnects via WebSocket.
2. **Hydration Phase:** During the connection establishment, the server automatically queries the `IMessageStore` for pending deliveries:
   ```typescript
   const pending = await messageStore.getPendingMessages(userId);
   ```
3. **Queue Flush:** The server flushes every pending message down to the client device.
4. **Targeted Acknowledgment:** The client device receives the payloads, stores them in its local memory/SQLite, and fires the `message_delivered` ACK back to the server.
5. **State Terminality:** The server updates the DB status to `delivered`. The message instantly drops out of the `idx_chat_pending` partial index, effectively removing it from the "queue".

## No Duplication Guarantee

If the target user receives the payload but drops connection precisely before sending the ACK, the message remains `status = 'sent'`. 
Upon their next connection, the server will **resend** it. 

**Client-Side Idempotency:** Web/mobile clients maintain local message IDs. If they receive a message payload matching an ID they already hold locally, they silently discard the payload visually but **re-issue the ACK** to inform the server to satisfy the queue requirements. This prevents message loss without causing UI duplication.
