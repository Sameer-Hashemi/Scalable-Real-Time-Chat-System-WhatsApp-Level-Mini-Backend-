# Distributed Chat Architecture with Redis

## Overview

This chat system is designed to be horizontally scalable, meaning you can spin up multiple instances of the Node.js backend (e.g., behind a load balancer) to handle a massive amount of concurrent WebSocket connections. 

To make this work, the architecture heavily relies on **Redis Pub/Sub** and **PostgreSQL**.

### High-Level System Diagram

```text
                                +-------------------+
                                |   Load Balancer   |
                                +---------+---------+
                                          |
          +-------------------------------+-------------------------------+
          |                               |                               |
+---------v---------+           +---------v---------+           +---------v---------+
|   Node Server 1   |           |   Node Server 2   |           |   Node Server 3   |
|  (WebSocket API)  |           |  (WebSocket API)  |           |  (WebSocket API)  |
+---------+---------+           +---------+---------+           +---------+---------+
          |                               |                               |
          +-------------------------------+-------------------------------+
                                          |
                               +==========v==========+
                               |    REDIS CACHE      |
                               | (Pub/Sub & Adapter) |
                               +==========+==========+
                                          |
                               +----------v----------+
                               | PostgreSQL Cluster  |
                               |   (Source of Truth) |
                               +---------------------+
```

## Data Flow for Sending a Message

When User A (connected to Node 1) sends a message to User B (connected to Node 3):

1. **Client -> Server:** User A's WebSocket client emits a `send_message` event to **Node 1**.
2. **Persistence:** **Node 1** immediately saves the message to PostgreSQL with a `pending` status. This guarantees no data loss (Idempotent upsert via UUID).
3. **ACK:** Node 1 sends a delivery receipt (`status: 'sent'`) back to User A.
4. **Publish:** Node 1 checks the target user (User B). Through the `socket.io-redis` adapter, Node 1 **publishes** the message payload to a specific Redis channel tied to User B's room (`user:User_B_ID`).
5. **Subscribe/Broadcast:** **Node 3** (and all other nodes) are subscribed to Redis. Node 3 receives the pub/sub event, realizes User B is connected to its local memory, and pushes the message to User B via WebSocket. (Other nodes safely ignore it to prevent duplicates).
6. **Delivery ACK:** User B's device receives it and fires a `message_delivered` event. This flows back through the system, updates the DB to `delivered`, and routes the status update back to User A.

---

## Role of the Components

### **WebSocket Server (Stateless)**
The Node.js/Express servers are completely **stateless**. They do not hold the single source of truth for who is online or what messages were sent. They only maintain the literal TCP/WebSocket socket connections to the clients presently routed to them by the Load Balancer.

### **Redis (Pub/Sub & Presence)**
Redis acts as the **central nervous system** for the cluster.
- **Why it enables scaling:** WebSockets are persistent TCP connections. If User A connects to Server 1 and User B connects to Server 2, Server 1 cannot talk to User B directly. Redis bridges this gap.
- **Pub/Sub (via socket.io-redis adapter):** When Server 1 wants to emit an event to User B, it publishes the event to Redis. Server 2 is subscribed to Redis, picks up the event, and routes it to User B.
- **Presence Storage:** We use Redis Sets/Keys to track exactly which instances currently hold active connections for a user, allowing fast O(1) online/offline checks globally across the cluster.
- **Deduplication:** The Redis Adapter ensures that if 5 servers are listening, the message is routed *only* to the sockets subscribed to the target room, preventing duplicate message payloads.

### **PostgreSQL**
PostgreSQL acts as the **permanent source of truth**. WebSockets drop, mobile networks disconnect, and servers crash. Postgres ensures durability. Messages are stored via idempotent `UPSERT` queries (`ON CONFLICT DO NOTHING`), so if a client reconnects and retries sending a message, the database won't create a duplicate row.

---

## Resilience & Edge Cases

### What happens when one server crashes?
If **Node 1** crashes, the Load Balancer will detect the failure and reroute surviving clients to **Node 2** and **Node 3**. 
Because the socket servers are stateless:
1. The client reconnects.
2. The JWT auth middleware verifies them on the new server.
3. The new server updates the Redis presence store.
4. The new server queries PostgreSQL for any messages they missed while their connection dropped, delivering them instantly.

### How are messages NOT lost in transit?
Messages are protected by **Optimistic UI with Explicit State ACKs**.
- The physical delivery to the other user is *never* assumed. 
- The sender guarantees safety by waiting for a server confirmation before marking a message as `sent`. 
- Deliveries are only marked as `delivered` when the target device physically receives the payload and issues a callback.
- If the target user is offline, the message rests safely in Postgres. When the target user comes alive on ANY server, their socket queries Postgres for `pending` messages and flushes the queue down to the device.
