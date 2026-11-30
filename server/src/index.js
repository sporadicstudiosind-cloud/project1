import http from 'node:http';
import { Server } from 'socket.io';
import { createApp } from './app.js';
import { attachSocket } from './socket.js';
import { setModerationIo } from './moderation.js';
import { startVoiceRetentionSweeper } from './voice-retention.js'; // ---- media ----
import { startScheduleSweeper } from './schedule.js'; // ---- schedule ----
import { startAccountPurgeSweeper } from './account-purge.js'; // ---- account purge ----
import { startDeletedRetentionSweeper } from './deleted-messages.js'; // ---- deleted retention ----

const PORT = Number(process.env.PORT || 3001);
const app = createApp();
// Express must be the server's request listener BEFORE Socket.IO attaches, so Socket.IO can
// intercept /socket.io/* and keep Express from also answering those requests (double response).
const server = http.createServer(app);
const io = new Server(server, {
  cors: process.env.NODE_ENV === 'production' ? undefined : { origin: process.env.CLIENT_ORIGIN || 'http://localhost:5173', credentials: true },
});
app.set('io', io);
attachSocket(io);
setModerationIo(io);
startScheduleSweeper(io); // ---- schedule ----
startVoiceRetentionSweeper(io); // ---- media ----
startAccountPurgeSweeper(); // ---- account purge ---- deleted accounts' files + the one-time retroactive sweep
startDeletedRetentionSweeper(); // ---- deleted retention ---- hourly purge of expired kept deletes

const shutdown = () => { io.close(); server.close(() => process.exit(0)); setTimeout(() => process.exit(0), 5000).unref(); };
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
server.listen(PORT, () => console.log(`SillyChat listening on http://localhost:${PORT}`));
