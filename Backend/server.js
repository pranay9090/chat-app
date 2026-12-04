// ============================================================================
// Main Server Entry Point
// Express 5 app wrapped in Node HTTP server with Socket.io real-time support
// ============================================================================

import 'dotenv/config';
import fs from 'fs';
import http from 'http';
import path from 'path';
import { fileURLToPath } from 'url';
import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import { Server } from 'socket.io';
import connectDB from './config/db.js';
import authRoutes from './routes/authRoutes.js';
import userRoutes from './routes/userRoutes.js';
import conversationRoutes from './routes/conversationRoutes.js';
import messageRoutes from './routes/messageRoutes.js';
import uploadRoutes from './routes/uploadRoutes.js';
import keyRoutes from './routes/keyRoutes.js';
import pushRoutes from './routes/pushRoutes.js';
import initSocket from './socket/socketHandler.js';

// Connect to MongoDB database
connectDB();

// Resolve allowed frontend origins from env or local Vite dev ports
const allowedOrigins = process.env.CLIENT_URL
  ? process.env.CLIENT_URL.split(',').map((origin) => origin.trim()).filter(Boolean)
  : ['http://localhost:5173', 'http://localhost:5174'];

// Initialize Express application
const app = express();
app.set('trust proxy', 1);

// Wrap Express app in a Node HTTP server
const server = http.createServer(app);

// Create Socket.io server with CORS configuration
const io = new Server(server, {
  cors: {
    origin: allowedOrigins,
    credentials: true,
  },
});

// Make io accessible across all Express route controllers via req.app.get('io')
app.set('io', io);

// Initialize Socket.io events and logic
initSocket(io);

// Security headers and CORS for Express REST routes
app.use(
  helmet({
    crossOriginResourcePolicy: { policy: 'cross-origin' },
    contentSecurityPolicy: {
      directives: {
        ...helmet.contentSecurityPolicy.getDefaultDirectives(),
        'img-src': ["'self'", 'data:', 'blob:', 'https://res.cloudinary.com'],
        'media-src': ["'self'", 'data:', 'blob:', 'https://res.cloudinary.com'],
      },
    },
  })
);
app.use(
  cors({
    origin: allowedOrigins,
    credentials: true,
  })
);

// Middleware to parse incoming JSON request bodies
app.use(express.json({ limit: '200kb' }));

// Health check endpoint (keeps wake-up check unauthenticated)
app.get('/api/health', (req, res) => res.json({ status: 'ok', time: new Date() }));

// Mount REST API routes
app.use('/api/auth', authRoutes);
app.use('/api/users', userRoutes);
app.use('/api/conversations', conversationRoutes);
app.use('/api/messages', messageRoutes);
app.use('/api/upload', uploadRoutes);
app.use('/api/keys', keyRoutes);
app.use('/api/push', pushRoutes);

// Return JSON 404 for unknown API endpoints instead of SPA HTML
app.use('/api', (req, res) => {
  res.status(404).json({ message: 'API route not found' });
});

// Serve built frontend bundle when present
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const dist = path.join(__dirname, '../Frontend/chat-app/dist');
const indexHtml = path.join(dist, 'index.html');

if (fs.existsSync(indexHtml)) {
  app.use(express.static(dist));
  app.get('/{*any}', (req, res) => res.sendFile(indexHtml));
}


const PORT = process.env.PORT || 5000;
server.listen(PORT, () => {
  console.log(`Server running on port ${PORT}`);
});
