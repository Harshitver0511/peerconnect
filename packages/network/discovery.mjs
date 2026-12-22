import { Bonjour } from 'bonjour-service';
import { isIP } from 'node:net';

export class LanDiscovery {
  constructor(onChange) {
    this.peers = new Map();
    this.bonjour = new Bonjour({}, error => onChange(error.message));
    this.browser = this.bonjour.find({ type: 'peermesh' }, service => {
      const id = service.txt?.id;
      if (typeof id !== 'string' || !/^[a-f0-9]{64}$/.test(id) || typeof service.name !== 'string') return;
      this.peers.set(id, { alias: service.name.slice(0, 48), fingerprint: id, addresses: (service.addresses || []).filter(address => isIP(address) === 4).slice(0, 16) });
      onChange();
    });
    this.browser.on('down', service => { this.peers.delete(service.txt?.id); onChange(); });
  }
  publish(alias, fingerprint, port) {
    this.service = this.bonjour.publish({ name: alias, type: 'peermesh', port, txt: { id: fingerprint } });
  }
  stopAdvertising() { this.service?.stop(); this.service = null; }
  close() { this.stopAdvertising(); this.browser.stop(); this.bonjour.destroy(); }
}
