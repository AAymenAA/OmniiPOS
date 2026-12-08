import type http from 'node:http';
import { WebSocket, WebSocketServer } from 'ws';
import type { RealtimeEventType, RealtimeMessage } from '../src/types/omnipos.ts';
import type { DbContext } from './routes.ts';
import { verifyAuthToken } from './security.ts';

interface ConnectedClient {
  ws: WebSocket;
  userId: number;
  username: string;
  terminalId: string;
  terminalName: string;
  isAlive: boolean;
}

export interface RealtimeHub {
  broadcast: (
    event: RealtimeEventType,
    meta?: { terminalId?: string; actorName?: string; entityId?: number | string }
  ) => void;
  getOnlineTerminalIds: () => Set<string>;
  getClientCount: () => number;
  close: () => Promise<void>;
}

export function createRealtimeHub(httpServer: http.Server, _ctx?: DbContext): RealtimeHub {
  const wss = new WebSocketServer({ noServer: true });
  const clients = new Set<ConnectedClient>();

  const getOnlineTerminalIds = (): Set<string> => {
    const ids = new Set<string>();
    for (const client of clients) {
      if (client.ws.readyState === WebSocket.OPEN && client.terminalId) {
        ids.add(client.terminalId);
      }
    }
    return ids;
  };

  const broadcast: RealtimeHub['broadcast'] = (event, meta) => {
    const payload: RealtimeMessage = {
      event,
      timestamp: new Date().toISOString(),
      terminalId: meta?.terminalId,
      actorName: meta?.actorName,
      entityId: meta?.entityId,
    };
    const encoded = JSON.stringify(payload);
    for (const client of clients) {
      if (client.ws.readyState === WebSocket.OPEN) {
        try {
          client.ws.send(encoded);
        } catch {
          // ignore transient socket error
        }
      }
    }
  };

  const handleUpgrade = (
    req: http.IncomingMessage,
    socket: import('node:stream').Duplex,
    head: Buffer
  ) => {
    try {
      const parsed = new URL(req.url || '/', 'http://localhost');
      if (parsed.pathname !== '/ws') {
        return;
      }

      const token = parsed.searchParams.get('token')?.trim() || '';
      const payload = token ? verifyAuthToken(token) : null;
      if (!payload) {
        socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
        socket.destroy();
        return;
      }

      const terminalId =
        parsed.searchParams
          .get('terminalId')
          ?.trim()
          .replace(/[^a-zA-Z0-9_-]/g, '')
          .slice(0, 40) || 'POS-MAIN';
      const terminalName =
        parsed.searchParams.get('terminalName')?.trim().slice(0, 60) || 'Caisse Principale';

      wss.handleUpgrade(req, socket, head, (ws) => {
        const client: ConnectedClient = {
          ws,
          userId: payload.userId,
          username: payload.username,
          terminalId,
          terminalName,
          isAlive: true,
        };
        clients.add(client);

        ws.on('pong', () => {
          client.isAlive = true;
        });

        ws.on('close', () => {
          clients.delete(client);
          broadcast('terminals:updated', { terminalId });
        });

        ws.on('error', () => {
          clients.delete(client);
        });

        try {
          ws.send(
            JSON.stringify({
              event: 'connected',
              timestamp: new Date().toISOString(),
              terminalId,
            } satisfies RealtimeMessage)
          );
        } catch {
          // ignore
        }

        broadcast('terminals:updated', { terminalId, actorName: payload.username });
      });
    } catch {
      socket.destroy();
    }
  };

  httpServer.on('upgrade', handleUpgrade);

  const heartbeat = setInterval(() => {
    for (const client of clients) {
      if (!client.isAlive) {
        clients.delete(client);
        try {
          client.ws.terminate();
        } catch {
          // ignore
        }
        continue;
      }
      client.isAlive = false;
      try {
        client.ws.ping();
      } catch {
        // ignore
      }
    }
  }, 25_000);

  return {
    broadcast,
    getOnlineTerminalIds,
    getClientCount: () => clients.size,
    close: async () => {
      clearInterval(heartbeat);
      httpServer.off('upgrade', handleUpgrade);
      for (const client of clients) {
        try {
          client.ws.terminate();
        } catch {
          // ignore
        }
      }
      clients.clear();
      await new Promise<void>((resolve) => {
        wss.close(() => resolve());
      });
    },
  };
}
