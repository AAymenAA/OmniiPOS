import type http from 'node:http';
import { WebSocket, WebSocketServer } from 'ws';
import type { RealtimeEventType, RealtimeMessage } from '../src/types/omnipos.ts';
import { getLogger } from './logger.ts';
import type { DbContext } from './routes.ts';
import { verifyAuthToken } from './security.ts';

const MAX_WS_CLIENTS = 100;
const MAX_WS_BUFFERED_BYTES = 2 * 1024 * 1024;

interface ConnectedClient {
  ws: WebSocket;
  userId: number;
  username: string;
  terminalId: string;
  terminalName: string;
  isAlive: boolean;
}

export interface OnlineClientDetail {
  terminalId: string;
  terminalName: string;
  username: string;
  userId: number;
}

export interface RealtimeHub {
  broadcast: (
    event: RealtimeEventType,
    meta?: { terminalId?: string; actorName?: string; entityId?: number | string }
  ) => void;
  getOnlineTerminalIds: () => Set<string>;
  getOnlineClientsDetails: () => OnlineClientDetail[];
  disconnectTerminal: (terminalCode: string) => number;
  getClientCount: () => number;
  close: () => Promise<void>;
}

export function createRealtimeHub(httpServer: http.Server, _ctx?: DbContext): RealtimeHub {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 256 * 1024 });
  const clients = new Set<ConnectedClient>();
  let isClosing = false;

  const dropClient = (client: ConnectedClient, terminateSocket = true) => {
    clients.delete(client);
    if (terminateSocket) {
      try {
        client.ws.terminate();
      } catch {
        // ignore
      }
    }
  };

  const getOnlineTerminalIds = (): Set<string> => {
    const ids = new Set<string>();
    for (const client of clients) {
      if (client.ws.readyState === WebSocket.OPEN && client.terminalId) {
        ids.add(client.terminalId);
      }
    }
    return ids;
  };

  const getOnlineClientsDetails = (): OnlineClientDetail[] => {
    const list: OnlineClientDetail[] = [];
    for (const client of clients) {
      if (client.ws.readyState === WebSocket.OPEN) {
        list.push({
          terminalId: client.terminalId,
          terminalName: client.terminalName,
          username: client.username,
          userId: client.userId,
        });
      }
    }
    return list;
  };

  const broadcast: RealtimeHub['broadcast'] = (event, meta) => {
    if (isClosing || clients.size === 0) return;
    const payload: RealtimeMessage = {
      event,
      timestamp: new Date().toISOString(),
      terminalId: meta?.terminalId,
      actorName: meta?.actorName,
      entityId: meta?.entityId,
    };
    const encoded = JSON.stringify(payload);
    for (const client of Array.from(clients)) {
      if (client.ws.readyState !== WebSocket.OPEN) continue;
      if (client.ws.bufferedAmount > MAX_WS_BUFFERED_BYTES) {
        getLogger().warn('Realtime', 'Dropping stalled WebSocket client due to backpressure', {
          terminalId: client.terminalId,
          bufferedAmount: client.ws.bufferedAmount,
        });
        dropClient(client, true);
        continue;
      }
      try {
        client.ws.send(encoded);
      } catch {
        dropClient(client, true);
      }
    }
  };

  const disconnectTerminal = (terminalCode: string): number => {
    let closedCount = 0;
    for (const client of Array.from(clients)) {
      if (client.terminalId === terminalCode) {
        clients.delete(client);
        closedCount += 1;
        try {
          client.ws.close(4001, 'Disconnected by Company Admin');
        } catch {
          try {
            client.ws.terminate();
          } catch {
            // ignore
          }
        }
      }
    }
    if (closedCount > 0 && !isClosing) {
      broadcast('terminals:updated', { terminalId: terminalCode });
    }
    return closedCount;
  };

  const handleUpgrade = (
    req: http.IncomingMessage,
    socket: import('node:stream').Duplex,
    head: Buffer
  ) => {
    try {
      if (isClosing) {
        socket.write('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n');
        socket.destroy();
        return;
      }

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

      if (clients.size >= MAX_WS_CLIENTS) {
        getLogger().warn('Realtime', 'Max WebSocket clients reached, rejecting new connection', {
          clients: clients.size,
        });
        socket.write('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n');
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

      const completeUpgrade = () => {
        if (isClosing || socket.destroyed) {
          socket.destroy();
          return;
        }
        wss.handleUpgrade(req, socket, head, (ws) => {
          if (isClosing) {
            ws.terminate();
            return;
          }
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
            if (!isClosing) {
              broadcast('terminals:updated', { terminalId });
            }
          });

          ws.on('error', () => {
            dropClient(client, true);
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
            dropClient(client, true);
            return;
          }

          broadcast('terminals:updated', { terminalId, actorName: payload.username });
        });
      };

      if (_ctx) {
        void import('./licenseService.ts')
          .then(({ assertLicenseAllowsOperation }) =>
            assertLicenseAllowsOperation(_ctx.db, _ctx.dbPath, terminalId, _ctx.licenseOptions)
          )
          .then(() => {
            completeUpgrade();
          })
          .catch(() => {
            if (!socket.destroyed) {
              socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
              socket.destroy();
            }
          });
        return;
      }

      completeUpgrade();
    } catch {
      socket.destroy();
    }
  };

  httpServer.on('upgrade', handleUpgrade);

  const heartbeat = setInterval(() => {
    for (const client of Array.from(clients)) {
      if (!client.isAlive || client.ws.readyState !== WebSocket.OPEN) {
        dropClient(client, true);
        continue;
      }
      client.isAlive = false;
      try {
        client.ws.ping();
      } catch {
        dropClient(client, true);
      }
    }
  }, 25_000);
  heartbeat.unref?.();

  return {
    broadcast,
    getOnlineTerminalIds,
    getOnlineClientsDetails,
    disconnectTerminal,
    getClientCount: () => clients.size,
    close: async () => {
      isClosing = true;
      clearInterval(heartbeat);
      httpServer.off('upgrade', handleUpgrade);
      for (const client of Array.from(clients)) {
        dropClient(client, true);
      }
      clients.clear();
      await new Promise<void>((resolve) => {
        wss.close(() => resolve());
      });
    },
  };
}
