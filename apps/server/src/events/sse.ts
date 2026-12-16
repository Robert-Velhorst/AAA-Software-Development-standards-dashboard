import type { FastifyReply } from 'fastify';

export class SseHub {
  private readonly clients = new Set<FastifyReply>();
  private readonly maxClients: number;
  private heartbeatTimer: NodeJS.Timeout | null = null;

  public constructor(maxClients = 50) {
    this.maxClients = maxClients;
  }

  public get clientCount(): number {
    return this.clients.size;
  }

  public startHeartbeat(intervalMs = 20_000): void {
    if (this.heartbeatTimer) return;
    this.heartbeatTimer = setInterval(() => {
      for (const reply of this.clients) {
        try {
          reply.raw.write(': heartbeat\n\n');
        } catch {
          this.clients.delete(reply);
        }
      }
    }, intervalMs);
    this.heartbeatTimer.unref();
  }

  public stop(): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    for (const reply of this.clients) {
      try {
        reply.raw.end();
      } catch {
        // Ignore already-closed sockets
      }
    }
    this.clients.clear();
  }

  public addClient(reply: FastifyReply): boolean {
    if (this.clients.size >= this.maxClients) {
      return false;
    }
    this.clients.add(reply);
    reply.raw.on('close', () => {
      this.clients.delete(reply);
    });
    return true;
  }

  public broadcast(eventName: string, payload: Record<string, unknown>): void {
    const serialized = `event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`;
    for (const reply of this.clients) {
      try {
        reply.raw.write(serialized);
      } catch {
        this.clients.delete(reply);
      }
    }
  }
}
