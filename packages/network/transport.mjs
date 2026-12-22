import tls from 'node:tls';
import { EventEmitter } from 'node:events';
import { createHash } from 'node:crypto';
import { MAX_FRAME, messageSchema } from '../protocol/contracts.mjs';

export class PeerChannel extends EventEmitter {
  constructor(socket) {
    super();
    this.socket = socket;
    const cert = socket.getPeerCertificate();
    if (!cert?.raw) throw new Error('Remote device did not present a certificate');
    this.fingerprint = createHash('sha256').update(cert.raw).digest('hex');
    this.buffer = Buffer.alloc(0);
    this.received = 0;
    this.sent = 0;
    socket.on('data', data => this.receive(data));
    socket.on('close', () => this.emit('closed'));
    socket.on('error', error => this.emit('fault', error));
    socket.setTimeout(125000, () => this.close());
  }
  receive(data) {
    this.buffer = Buffer.concat([this.buffer, data]);
    let newline;
    while ((newline = this.buffer.indexOf(10)) >= 0) {
      if (newline > MAX_FRAME) { this.close(); return; }
      const frame = this.buffer.subarray(0, newline);
      this.buffer = this.buffer.subarray(newline + 1);
      try {
        const parsed = messageSchema.parse(JSON.parse(frame.toString('utf8')));
        if (parsed.seq !== this.received + 1) throw new Error('Invalid sequence');
        this.received = parsed.seq;
        this.emit('message', parsed);
      } catch (error) { this.emit('fault', error); this.close(); return; }
    }
    if (this.buffer.length > MAX_FRAME) this.close();
  }
  send(message) {
    if (this.socket.destroyed) return false;
    const frame = JSON.stringify(messageSchema.parse({ ...message, v: 1, seq: ++this.sent })) + '\n';
    if (Buffer.byteLength(frame) > MAX_FRAME || this.socket.writableLength > MAX_FRAME * 4) { this.close(); return false; }
    this.socket.write(frame);
    return true;
  }
  close() { this.socket.destroy(); }
}

export class DirectTransport {
  constructor(identity) { this.identity = identity; }
  async listen(onChannel, port = 0, address = '0.0.0.0') {
    const server = tls.createServer({ key: this.identity.key, cert: this.identity.cert, minVersion: 'TLSv1.3', requestCert: true, rejectUnauthorized: false, handshakeTimeout: 5000 }, socket => {
      try { onChannel(new PeerChannel(socket)); } catch { socket.destroy(); }
    });
    server.maxConnections = 8;
    server.on('tlsClientError', () => {});
    await new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, address, resolve); });
    server.on('error', () => {});
    return server;
  }
  async dial(invitation) {
    let lastError;
    for (const host of invitation.addresses) {
      try {
        return await new Promise((resolve, reject) => {
          const socket = tls.connect({ host, port: invitation.port, key: this.identity.key, cert: this.identity.cert, minVersion: 'TLSv1.3', rejectUnauthorized: false });
          const timer = setTimeout(() => { socket.destroy(); reject(new Error('Connection timed out')); }, 4000);
          socket.once('error', error => { clearTimeout(timer); reject(error); });
          socket.once('secureConnect', () => {
            clearTimeout(timer);
            try {
              const channel = new PeerChannel(socket);
              if (channel.fingerprint !== invitation.fingerprint) throw new Error('Device fingerprint does not match invitation');
              resolve(channel);
            } catch (error) { socket.destroy(); reject(error); }
          });
        });
      } catch (error) { lastError = error; }
    }
    throw new Error(lastError?.message || 'No reachable invitation address');
  }
}
