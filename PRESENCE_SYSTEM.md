# Presence and Heartbeat System

## Distributed Presence using Redis

In a distributed cluster, users connect to different stateless Node.js instances. Node A does not know who is connected to Node B. To provide a unified "Online Users" list, we use **Redis** as a centralized presence store.

- When a user connects to any node, that node adds the user's Socket ID to a Redis Set (`presence:{userId}`).
- When the user disconnects, the node removes the Socket ID.
- If the Set has more than 0 items, the user is globally **Online**.

## Why Heartbeats are Necessary in Distributed Systems

WebSockets are persistent TCP connections. Typically, the OS sends a `FIN` packet when a connection closes cleanly. However, in mobile environments (eg. entering a tunnel) or severe network disruptions (eg. router power loss, or a Node instance hard-crashing), the OS might drop the connection without sending a `FIN` packet.

This results in a **"Half-Open" or "Zombie" connection**. 
1. The WebSocket server still thinks the connection is alive.
2. The Redis presence key remains active.
3. The UI incorrectly shows the user as "Online".

### The Ping/Pong Protocol
To detect these zombies, we implement a **Heartbeat (Ping/Pong)** mechanism:
1. The server periodically sends a `PING` frame to the client.
2. The client must reply with `PONG` within a timeout window.
3. If no `PONG` is received, the server assumes the client is dead, terminates the socket, and explicitly cleans up the Redis presence store.

Socket.io handles this at the Engine.IO layer (`pingInterval`, `pingTimeout`), continuously validating the TCP pipe. On every ping or application interaction, we can also refresh the Redis TTL (Time-To-Live) for the presence keys. If a Node.js server hard-crashes and fails to fire the `disconnect` event, the Redis TTL will naturally expire, preventing permanent ghost presences globally.
