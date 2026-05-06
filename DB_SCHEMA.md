# Real-Time Chat PostgreSQL Schema Architecture

## Schema Design

To ensure optimal performance, scalability, and historical message retention, the system employs a normalized relational schema.

### 1. Users Table
Manages core client identities and tracks their temporal presence state.
```sql
CREATE TABLE IF NOT EXISTS users (
  id VARCHAR(128) PRIMARY KEY,
  username VARCHAR(255),
  last_seen TIMESTAMP WITH TIME ZONE,
  created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);
```

### 2. Conversations & Participants (Ready for Group Scaling)
While the current system primarily implements one-to-one messaging, these tables allow effortless structural scaling to complex group topologies without migrating message data.
```sql
CREATE TABLE IF NOT EXISTS conversations (
  id UUID PRIMARY KEY,
  type VARCHAR(50) NOT NULL DEFAULT 'direct', -- 'direct' or 'group'
  created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS conversation_participants (
  conversation_id UUID REFERENCES conversations(id) ON DELETE CASCADE,
  user_id VARCHAR(128) REFERENCES users(id) ON DELETE CASCADE,
  last_read_message_id UUID,
  joined_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (conversation_id, user_id)
);
```

### 3. Messages Table
The core transactional ledger for all network payloads. Uses explicit referencing to users and maintains delivery state.
```sql
CREATE TABLE IF NOT EXISTS chat_messages (
  id UUID PRIMARY KEY,
  conversation_id UUID REFERENCES conversations(id) ON DELETE CASCADE,
  sender_id VARCHAR(128) NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  receiver_id VARCHAR(128) NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  content TEXT NOT NULL,
  status VARCHAR(20) NOT NULL CHECK (status IN ('sent', 'delivered', 'read')),
  timestamp TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);
```

## Indexing Strategy

To support high-throughput message ingestion and instantaneous history rendering, the schema utilizes precision indexes:

1. **History Retrieval Index (Composite)**
   ```sql
   CREATE INDEX IF NOT EXISTS idx_chat_messages_history 
   ON chat_messages(sender_id, receiver_id, timestamp DESC);
   ```
   **Why:** Enables sub-millisecond retrieval of paginated one-to-one conversation logs using keyset pagination (`WHERE ... ORDER BY timestamp DESC LIMIT X`).

2. **Offline Hydration Index (Partial)**
   ```sql
   CREATE INDEX IF NOT EXISTS idx_chat_pending_deliveries 
   ON chat_messages(receiver_id, status) 
   WHERE status = 'sent';
   ```
   **Why:** This is a **partial index** that acts as a virtually free O(1) message queue. When a user reconnects to the network, querying for missed messages hits this tiny index containing *only* pending items. Once a message transitions to `delivered`, it is automatically dropped from the index, ensuring zero performance degradation even when the `chat_messages` table scales to billions of rows.

## Scalability & Message History Principles

- **Durable Immutable History:** The messages log functions as an append-only ledger. When WebSockets fail due to unpredictable client-side mobile connectivity or multi-node scale-down events, Postgres protects against data loss.
- **Relational Integrity via Edge Events:** Foreign Key Constraints (`REFERENCES users(id)`) enforce that ghost entries or spurious identities cannot trigger message propagation.
- **Timestamp Tracking:** Leveraging `TIMESTAMP WITH TIME ZONE` prevents localization corruption when messages cross geo-spatial physical server regions (e.g. AWS USE-1 querying data generated in AWS AP-SOUTHEAST-1).
- **Idempotency Guarantee:** The constraint `id UUID PRIMARY KEY` physically enforces idempotency in `UPSERT` operations (`ON CONFLICT DO NOTHING`). If a client network stutters and transmits the same delivery request twice over TCP, the primary key mathematically rejects the duplicate, ensuring perfectly consistent temporal state.
