# Scalable Real-Time Chat Infrastructure

A high-performance, horizontally scalable real-time chat backend engineered for durability, low latency, and fault tolerance. Designed to handle unreliable network conditions, this system guarantees message delivery via custom acknowledgment protocols and scales seamlessly across multiple stateless nodes.

## System Overview

This project implements a robust WebSocket-based messaging system backed by a Node.js/TypeScript architecture. It shifts away from basic "fire-and-forget" socket implementations by introducing enterprise-grade patterns such as client-server ACKs, distributed presence tracking, offline message hydration, and Redis-backed Pub/Sub scaling. 

The architecture is built to support scenarios where users frequently disconnect, switch networks, or experience high latency without dropping a single message payload.

## Architecture

At its core, the system relies on **stateless Node.js instances**. Connections are managed via WebSockets, but the application layer relies on external state stores:

1.  **Transport & Routing**: `Socket.io` with the `@socket.io/redis-adapter`. When a message is sent to a user connected to a different node, the adapter seamlessly routes the payload across the Redis Pub/Sub backplane.
2.  **State Management**: PostgreSQL serves as the durable source of truth. It functions as a highly optimized persistent queue using partial indexes to guarantee zero data loss.
3.  **Presence & Heartbeats**: A centralized Redis instance tracks user presence globally, utilizing TTL-bound keys refreshed via WebSocket ping/pong frames to detect dead or "zombie" connections instantly.

## Tech Stack

*   **Runtime Engine**: Node.js (TypeScript) + Express
*   **Real-time Protocol**: Socket.io (Engine.IO / WebSockets)
*   **Datastore**: PostgreSQL (with `pg` driver)
*   **In-Memory Store / Pub-Sub**: Redis (Upstash / remote instances supported)
*   **Client SDK**: React (Vite) + TailwindCSS

## Core Features

### 1. Delivery Guarantees (ACK System)
Messages are not considered delivered until the target client device replies with an explicit cryptographic `message_delivered` ACK. 
*   **Pending State**: Dispatched messages remain in a `pending` state within the PostgreSQL datastore.
*   **Durable Deduplication**: Clients maintain local temporal idempotency keys to ensure that duplicated payloads (caused by network jitter before ACK resolution) do not result in duplicate UI rendering.

### 2. Zero-Loss Offline Hydration (Retry System)
When a disconnected user reconnects, the server immediately triggers an offline hydration phase.
*   **Partial Index Optimization**: PostgreSQL utilizes a query-optimized partial index (`WHERE status = 'pending'`), achieving O(1) fetch speeds similar to an ephemeral Redis queue, but with disk-backed durability.
*   **Auto-Flush**: All pending messages are flushed to the newly connected device automatically.

### 3. Distributed Presence Tracking
Handling presence across a distributed cluster requires global coordination.
*   **Centralized Sets**: User connections map to Redis Sets (`presence:{userId}`).
*   **Heartbeat Mechanism**: Intercepts underlying Engine.IO pings to refresh Redis TTLs. This strictly prevents "ghost" online statuses when mobile devices drop connections without terminating edge TCP sockets gracefully.

### 4. Horizontal Scalability (Redis Adapter)
The application tier is entirely stateless. 
*   **Load Balancing**: Nodes can be spun up or down dynamically behind a round-robin or least-connections load balancer.
*   **Cross-Node Messaging**: The Redis adapter natively handles publishing messages to the exact Node instance maintaining the active TCP pipe to the receiving user.

## Running Locally

### Prerequisites
*   Node.js (v18+)
*   Docker (Optional, for spinning up local Redis/Postgres)
*   PostgreSQL & Redis

### Setup

1.  **Clone & Install Dependencies**
    ```sh
    npm install
    ```

2.  **Environment Configuration**
    Copy `.env.example` to `.env` and provide the connection strings:
    ```sh
    # .env
    DATABASE_URL="postgresql://user:password@localhost:5432/chat_db"
    REDIS_URL="redis://localhost:6379"
    ```

3.  **Start Development Server**
    ```sh
    npm run dev
    ```
    *The system features an automated graceful fallback to bounded in-memory stores if the Postgres/Redis connections are unreachable during testing.*

### Load Testing
The project includes a custom throughput tester that scales artificial client connections, simulates network congestion, and evaluates latency (ACK RTT) and packet drops.
```sh
npm run test:load
```

## Scalability Profiling

This architecture is tailored to avoid the classic O(N) memory expansion problem found in stateful chat servers. By offloading routing out of app memory and onto a Redis Backplane, Node.js simply handles local I/O. The Postgres queue acts strictly as a persistent Write-Ahead Log that rapidly flushes out `sent` operations, keeping table indexes narrow and ensuring the database is optimized for constant-time lookups rather than heavy subqueries.
