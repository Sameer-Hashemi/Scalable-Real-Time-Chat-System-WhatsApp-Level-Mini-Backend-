import { io, Socket } from "socket.io-client";
import { v4 as uuidv4 } from "uuid";

// Configuration
const URL = process.env.URL || "http://localhost:3000";
const NUM_CLIENTS = parseInt(process.env.NUM_CLIENTS || "50", 10);
const MESSAGES_PER_CLIENT = parseInt(process.env.MESSAGES_PER_CLIENT || "20", 10);

console.log(`Starting load test...`);
console.log(`Target: ${URL}`);
console.log(`Clients: ${NUM_CLIENTS}`);
console.log(`Messages per client: ${MESSAGES_PER_CLIENT}\n`);

// Metrics
let connectedCount = 0;
let messagesSent = 0;
let messagesDelivered = 0;
let acksReceived = 0;
let droppedMessages = 0;
const latencies: number[] = [];

// Helper to delay
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function createClient(userId: string): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const socket = io(URL, {
      auth: { userId },
      transports: ["websocket"],
      reconnection: false, // fail fast for test
    });

    socket.on("connect", () => {
      connectedCount++;
      resolve(socket);
    });

    socket.on("connect_error", (err) => {
      reject(err);
    });
  });
}

async function runTest() {
  const startTime = Date.now();
  const clients: Socket[] = [];
  const clientIds: string[] = [];

  // 1. Establish connections in batches to avoid overwhelming OS
  process.stdout.write("Connecting clients...");
  const batchSize = 50;
  for (let i = 0; i < NUM_CLIENTS; i += batchSize) {
    const batchPromises = [];
    const limit = Math.min(i + batchSize, NUM_CLIENTS);
    for (let j = i; j < limit; j++) {
      const id = `user_bot_${j}`;
      clientIds.push(id);
      batchPromises.push(createClient(id));
    }
    const batchResults = await Promise.allSettled(batchPromises);
    batchResults.forEach((res) => {
      if (res.status === "fulfilled") {
        clients.push(res.value);
      }
    });
  }
  console.log(`\nConnected: ${connectedCount}/${NUM_CLIENTS}\n`);

  if (clients.length === 0) {
    console.error("Failed to connect any clients. Aborting.");
    process.exit(1);
  }

  // Set up listeners for message reception (DELIVERY)
  clients.forEach((client, index) => {
    client.on("receive_message", (msg) => {
      messagesDelivered++;
      // Acknowledge delivery
      client.emit("message_delivered", {
        messageId: msg.id,
        senderId: msg.senderId,
      });
    });
  });

  // 2. Send messages
  console.log(`Sending messages...`);
  const allMessagePromises: Promise<void>[] = [];

  for (let c = 0; c < clients.length; c++) {
    const sender = clients[c];
    const senderId = clientIds[c];
    const targetId = clientIds[(c + 1) % clients.length]; // send msg to next client in array

    for (let m = 0; m < MESSAGES_PER_CLIENT; m++) {
      const msgPromise = new Promise<void>((resolve) => {
        const msgId = uuidv4();
        const start = Date.now();
        messagesSent++;

        const timeout = setTimeout(() => {
          droppedMessages++;
          resolve(); // Resolve anyway so promise all completes
        }, 5000); // 5s timeout

        sender.emit(
          "send_message",
          {
            id: msgId,
            senderId,
            receiverId: targetId,
            content: `Load test payload ${m} from ${senderId}`,
            status: "pending",
          },
          (ack: any) => {
            clearTimeout(timeout);
            if (ack && ack.status === "sent") {
              acksReceived++;
              const latency = Date.now() - start;
              latencies.push(latency);
            } else {
              droppedMessages++;
            }
            resolve();
          }
        );
      });
      allMessagePromises.push(msgPromise);
      
      // small stagger to prevent instantaneous network flood buffer overflows
      await sleep(5); 
    }
  }

  // Wait for all sent messages to ACK or timeout
  await Promise.all(allMessagePromises);

  // Allow a small window for the final remote 'receive_message' deliveries to arrive
  console.log("Waiting for final deliveries...");
  await sleep(2000);

  // 3. Disconnect clients
  clients.forEach((c) => c.disconnect());

  // 4. Calculate metrics
  const totalTime = (Date.now() - startTime) / 1000;
  const avgLatency = latencies.length > 0 ? latencies.reduce((a, b) => a + b, 0) / latencies.length : 0;
  const p95Latency = latencies.length > 0 ? [...latencies].sort((a, b) => a - b)[Math.floor(latencies.length * 0.95)] : 0;
  const tps = messagesSent / totalTime;

  console.log("\n=============================");
  console.log("    LOAD TEST RESULTS");
  console.log("=============================\n");
  console.log(`Total Time:         ${totalTime.toFixed(2)} s`);
  console.log(`Throughput:         ${tps.toFixed(2)} msg/s`);
  console.log(`Messages Sent:      ${messagesSent}`);
  console.log(`Server ACKs:        ${acksReceived} (${((acksReceived / messagesSent) * 100).toFixed(1)}%)`);
  console.log(`Remote Deliveries:  ${messagesDelivered} (${((messagesDelivered / messagesSent) * 100).toFixed(1)}%)`);
  console.log(`Dropped/Timeout:    ${droppedMessages} (${((droppedMessages / messagesSent) * 100).toFixed(1)}%)`);
  console.log(`\nLatency Stats (ACK RTT):`);
  console.log(`  Avg latency:      ${avgLatency.toFixed(1)} ms`);
  console.log(`  p95 latency:      ${p95Latency} ms`);
  console.log(`  Min latency:      ${latencies.length ? Math.min(...latencies) : 0} ms`);
  console.log(`  Max latency:      ${latencies.length ? Math.max(...latencies) : 0} ms`);
  console.log("\n=============================\n");

  process.exit(0);
}

runTest().catch((err) => {
  console.error("Test failed:", err);
  process.exit(1);
});
