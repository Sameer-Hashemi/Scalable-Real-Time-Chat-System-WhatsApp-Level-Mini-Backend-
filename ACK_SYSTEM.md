# Message Acknowledgment (ACK) System

## Why Application-Layer ACKs are Required (The WhatsApp Standard)

In real-world distributed systems, sending a WebSocket frame or TCP packet does not guarantee physical application delivery. TCP/IP ensures packets reach the destination's OS network stack, but it *cannot* guarantee:
1. The app wasn't suddenly backgrounded/suspended by iOS/Android before processing.
2. The UI successfully rendered the payload.
3. The local client database successfully saved the message for offline availability.

Without explicit **application-layer ACKs**, you risk "Ghost Messages" — the server thinks the message arrived, but the client application never processed it. This creates conversation mismatches.

## State Machine
- **PENDING**: Local client state. Waiting for network transmission. 
- **SENT**: Message reached the backend safely, was validated, and durably persisted in PostgreSQL. *(Single Grey Check)*
- **DELIVERED**: Target device physically received the payload, verified structural integrity, and rendered/stored it. *(Double Grey Checks)*
- **READ**: Target user explicitly brought the conversation view into focus. *(Double Blue Checks)*

## Real-World Retry Handling
If a sender transmits a message but loses cellular connectivity before receiving the `SENT` ACK, its local queue holds the message in `PENDING` state. Upon reconnecting to WiFi, the client transparently retransmits the payload utilizing the exact same UUID. 

**Server-Side Safety**: Since PostgreSQL enforces a Primary Key constraint on the UUID, the duplicate retry triggers `ON CONFLICT (id) DO NOTHING`. The duplication is safely discarded, but the ACK response logic still re-runs, fulfilling the client's network promise without data drift.

```text
       [Sender]                  [Server/Postgres]                  [Receiver]
          |                              |                              |
          |--- (1)  send_message ------->|                              |
          |                              |--- (2)  INSERT / UPSERT      |
          |<-- (3) ACK: sent ('sent') ---|                              |
          |                              |--- (4) Redis Publish ------->|
          |                              |                              |
          |                              |<-- (5) message_delivered ----|
          |                              |--- (6) UPDATE status         |
          |<-- (7) status: delivered ----|                              |
          |                              |                              |
          |                              |<-- (8) message_read ---------|
          |                              |--- (9) UPDATE status         |
          |<-- (10) status: read --------|                              |
```
