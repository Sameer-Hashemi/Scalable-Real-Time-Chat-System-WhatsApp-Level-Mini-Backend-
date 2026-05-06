import { Server } from 'socket.io';
import { AuthenticatedSocket } from '../middleware/wsAuth';
import { ChatMessage, IMessageStore, IPresenceStore } from '../store';

export const registerMessageHandlers = (
  io: Server,
  socket: AuthenticatedSocket,
  messageStore: IMessageStore,
  presenceStore: IPresenceStore
) => {
  // ============================================================================
  // FULL END-TO-END MESSAGE DELIVERY FLOW:
  // 1. Client send        -> WebSocket `send_message` triggered.
  // 2. Auth & Validation  -> Server validates user auth and data integrity.
  // 3. PostgreSQL DB      -> Idempotent save/upsert prevents duplicate retries.
  // 4. Server ACK         -> Confirms DB save to sender (status: 'sent').
  // 5. Redis Pub          -> Uses socket.io-redis adapter to publish payload.
  // 6. Target WS Node Sub -> Remote node holding the user receives payload.
  // 7. Client Delivery    -> Emits `receive_message` to remote user device.
  // 8. Client ACK (Reply) -> Receiver sends `message_delivered` back.
  // ============================================================================

  socket.on('send_message', async (messageData: ChatMessage, ack: (response: any) => void) => {
    try {
      const senderId = socket.user?.id;
      if (!senderId) return;

      // STEP 2: Validation & Masquerading Prevention
      if (messageData.senderId !== senderId) {
        if (typeof ack === 'function') ack({ status: 'error', error: 'Unauthorized sender ID' });
        return;
      }
      
      if (!messageData.id || !messageData.receiverId || !messageData.content) {
        if (typeof ack === 'function') ack({ status: 'error', error: 'Invalid message payload' });
        return;
      }

      // STEP 3: Persist the message (Idempotent PostgreSQL upsert allows safe retries without duplicates)
      await messageStore.saveMessage(messageData);

      // STEP 4: Server Acknowledgement to the Sender
      if (typeof ack === 'function') {
        ack({ status: 'sent', id: messageData.id });
      }

      const receiverId = messageData.receiverId;
      const isPeerOnline = await presenceStore.isOnline(receiverId);

      // STEP 5 & 6: Redis Publish/Subscribe & Target Delivery
      if (isPeerOnline) {
        // io.to() with socket.io-redis automatically routes the message through Redis
        // ensuring the exact stateless server that holds the recipient's socket receives and emits it.
        io.to(`user:${receiverId}`).emit('receive_message', messageData);
      } else {
        // Offline Fallback relies on DB querying upon next WS connection
        console.log(`[Message Routing] User ${receiverId} is offline. Message ${messageData.id} queued successfully.`);
      }
    } catch (error) {
      console.error('[send_message Error]:', error);
      if (typeof ack === 'function') ack({ status: 'error', error: 'Internal Server Error' });
    }
  });

  // STEP 7 & 8: Remote Delivery Notification
  // The system explicitly waits for the target device to signify receipt
  // before assuming delivery, protecting against dropped OS connections.
  socket.on('message_delivered', async ({ messageId, senderId }) => {
    try {
      if (!messageId || !senderId) return;

      // Receiver acknowledges payload genuinely reached local device bounds
      await messageStore.updateStatus(messageId, 'delivered');

      // Forward the delivery receipt to the original sender utilizing Redis routing
      io.to(`user:${senderId}`).emit('message_status_update', {
        id: messageId,
        status: 'delivered',
      });
    } catch (error) {
      console.error('[message_delivered Error]:', error);
    }
  });

  // STEP 9: Read Receipt explicit action
  socket.on('message_read', async ({ messageId, senderId }) => {
    try {
      if (!messageId || !senderId) return;

      // Receiver acknowledges payload was explicitly viewed
      await messageStore.updateStatus(messageId, 'read');

      // Forward read receipt
      io.to(`user:${senderId}`).emit('message_status_update', {
        id: messageId,
        status: 'read',
      });
    } catch (error) {
      console.error('[message_read Error]:', error);
    }
  });

  socket.on('get_history', async (peerId: string, ack: (msgs: ChatMessage[]) => void) => {
    try {
      const userId = socket.user?.id;
      if (!userId || !peerId) return;
      
      const history = await messageStore.getConversationHistory(userId, peerId);
      if (typeof ack === 'function') ack(history);
    } catch (error) {
      console.error('[get_history Error]:', error);
      if (typeof ack === 'function') ack([]);
    }
  });
};
