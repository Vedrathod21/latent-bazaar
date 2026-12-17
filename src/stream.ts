import net from 'node:net';

export const PROTOCOL_TRANSFER = '/latentbazaar/transfer/1.0.0';
export const PROTOCOL_COMPUTE = '/latentbazaar/compute/1.0.0';
export const MAX_FRAME_SIZE = 16 << 20; // 16 MiB

export function encodeFrame(payload: Buffer): Buffer {
  if (payload.length > MAX_FRAME_SIZE) {
    throw new Error(`frame too large: ${payload.length}`);
  }
  const hdr = Buffer.alloc(4);
  hdr.writeUInt32BE(payload.length, 0);
  return Buffer.concat([hdr, payload]);
}

export class StreamHub {
  private blobs = new Map<string, Buffer>();
  private server: net.Server | null = null;
  private boundAddr = '127.0.0.1:0';

  put(cid: string, data: Buffer): void {
    this.blobs.set(cid, data);
  }

  get(cid: string): Buffer | undefined {
    return this.blobs.get(cid);
  }

  addr(): string {
    return this.boundAddr;
  }

  setAddr(addr: string): void {
    this.boundAddr = addr;
  }

  listen(host = '127.0.0.1', port = 0): Promise<string> {
    return new Promise((resolve) => {
      const srv = net.createServer((socket) => {
        let buf = Buffer.alloc(0);
        socket.setTimeout(30_000);
        socket.on('data', (chunk) => {
          const chunkBuf = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
          buf = Buffer.concat([buf, chunkBuf]);
          if (buf.length < 4) return;
          const len = buf.readUInt32BE(0);
          if (len > MAX_FRAME_SIZE) {
            socket.destroy();
            return;
          }
          if (buf.length < 4 + len) return;
          const req = buf.subarray(4, 4 + len).toString('utf8');
          const cid = req.startsWith('GET ') ? req.slice(4) : '';
          const data = this.blobs.get(cid);
          socket.end(encodeFrame(data ?? Buffer.alloc(0)));
        });
      });
      srv.on('error', () => {
        resolve(this.boundAddr);
      });
      srv.listen(port, host, () => {
        const address = srv.address();
        if (address && typeof address !== 'string') {
          this.boundAddr = `${address.address}:${address.port}`;
        }
        this.server = srv;
        resolve(this.boundAddr);
      });
    });
  }

  close(): void {
    this.server?.close();
  }
}

export function fetchStream(addr: string, cid: string): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const lastColon = addr.lastIndexOf(':');
    const host = lastColon > 0 ? addr.slice(0, lastColon) : '127.0.0.1';
    const port = lastColon > 0 ? Number(addr.slice(lastColon + 1)) : 0;
    const socket = net.createConnection({ host, port, timeout: 5000 }, () => {
      socket.write(encodeFrame(Buffer.from(`GET ${cid}`, 'utf8')));
    });
    let buf = Buffer.alloc(0);
    socket.on('data', (chunk) => {
      const chunkBuf = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
      buf = Buffer.concat([buf, chunkBuf]);
      if (buf.length >= 4) {
        const len = buf.readUInt32BE(0);
        if (len > MAX_FRAME_SIZE) {
          socket.destroy();
          reject(new Error(`frame too large: ${len}`));
          return;
        }
        if (buf.length >= 4 + len) {
          const payload = buf.subarray(4, 4 + len);
          socket.end();
          resolve(payload);
        }
      }
    });
    socket.on('error', reject);
    socket.on('timeout', () => {
      socket.destroy();
      reject(new Error('stream fetch timeout'));
    });
  });
}
