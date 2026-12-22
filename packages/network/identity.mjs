import forge from 'node-forge';
import { createHash, X509Certificate } from 'node:crypto';

export function certificateFingerprint(certificate) {
  return createHash('sha256').update(new X509Certificate(certificate).raw).digest('hex');
}

export function generateIdentity() {
  const keys = forge.pki.rsa.generateKeyPair(2048);
  const certificate = forge.pki.createCertificate();
  certificate.publicKey = keys.publicKey;
  certificate.serialNumber = '01' + forge.util.bytesToHex(forge.random.getBytesSync(15));
  certificate.validity.notBefore = new Date(Date.now() - 86400000);
  certificate.validity.notAfter = new Date(Date.now() + 10 * 365 * 86400000);
  const attributes = [{ name: 'commonName', value: 'PeerMesh Device' }];
  certificate.setSubject(attributes);
  certificate.setIssuer(attributes);
  certificate.setExtensions([{ name: 'basicConstraints', cA: false }, { name: 'keyUsage', digitalSignature: true, keyEncipherment: true }, { name: 'extKeyUsage', serverAuth: true, clientAuth: true }]);
  certificate.sign(keys.privateKey, forge.md.sha256.create());
  const key = forge.pki.privateKeyToPem(keys.privateKey);
  const cert = forge.pki.certificateToPem(certificate);
  return { key, cert, fingerprint: certificateFingerprint(cert) };
}
