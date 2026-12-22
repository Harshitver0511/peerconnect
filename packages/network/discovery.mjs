import { Bonjour } from 'bonjour-service';
import { isIP } from 'node:net';

export class LanDiscovery {
  constructor(onChange) {
    this.peers = new Map();
    this.serviceNames = new Map();
    this.bonjour = new Bonjour({}, error => onChange(error.message));
    const remember = service => {
      const id = service.txt?.id;
      if (typeof id !== 'string' || !/^[a-f0-9]{64}$/.test(id) || typeof service.name !== 'string') return;
      if (!Number.isInteger(service.port) || service.port < 1 || service.port > 65535) return;
      const addresses = [...new Set([service.referer?.address, ...(service.addresses || [])].filter(address => typeof address === 'string' && isIP(address) === 4))].slice(0, 16);
      if (!addresses.length) return;
      const displayName = typeof service.txt?.alias === 'string' ? service.txt.alias : service.name;
      this.serviceNames.set(id, service.fqdn);
      this.peers.set(id, { alias: displayName.trim().slice(0, 48) || 'PeerMesh device', fingerprint: id, addresses, port: service.port, supportsPin: service.txt?.pin === '1' });
      onChange();
    };
    this.browser = this.bonjour.find({ type: 'peermesh' }, remember);
    this.browser.on('srv-update', remember);
    this.browser.on('txt-update', remember);
    this.browser.on('down', service => {
      const id = service.txt?.id;
      if (this.serviceNames.get(id) !== service.fqdn) return;
      this.peers.delete(id);
      this.serviceNames.delete(id);
      onChange();
    });
    this.refreshTimer = setInterval(() => this.refresh(), 10000);
  }
  publish(alias, fingerprint, port) {
    this.service = this.bonjour.publish({ name: `PeerMesh-${fingerprint.slice(0, 12)}`, type: 'peermesh', port, txt: { id: fingerprint, alias, pin: '1' }, disableIPv6: true });
  }
  refresh() { this.browser.expire(); this.browser.update(); }
  stopAdvertising() { this.service?.stop(); this.service = null; }
  close() { clearInterval(this.refreshTimer); this.stopAdvertising(); this.browser.stop(); this.bonjour.destroy(); }
}
