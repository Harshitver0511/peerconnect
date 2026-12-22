import { createHmac, randomInt, randomUUID, timingSafeEqual } from 'node:crypto';
import { client, ready, server } from '@serenity-kit/opaque';

await ready;

const identifiers = fingerprint => ({ client: 'PeerMesh LAN PIN v1', server: fingerprint });

export function createPairingPin(providerFingerprint, previousPin = null) {
  let pin;
  do { pin = String(randomInt(10000)).padStart(4, '0'); } while (pin === previousPin);
  const serverSetup = server.createSetup();
  const userIdentifier = randomUUID();
  const registration = client.startRegistration({ password: pin });
  const response = server.createRegistrationResponse({
    serverSetup, userIdentifier, registrationRequest: registration.registrationRequest,
  });
  const record = client.finishRegistration({
    password: pin,
    clientRegistrationState: registration.clientRegistrationState,
    registrationResponse: response.registrationResponse,
    identifiers: identifiers(providerFingerprint),
  });
  return { pin, serverSetup, userIdentifier, registrationRecord: record.registrationRecord };
}

export function beginPinLogin(pin) {
  return { ...client.startLogin({ password: pin }), pin };
}

export function challengePin(registration, request, providerFingerprint) {
  return server.startLogin({
    serverSetup: registration.serverSetup,
    userIdentifier: registration.userIdentifier,
    registrationRecord: registration.registrationRecord,
    startLoginRequest: request,
    identifiers: identifiers(providerFingerprint),
  });
}

// Bind the PAKE session to this TLS connection, so a relay cannot forward a
// successful PIN proof onto a different connection or device identity.
function channelProof(sessionKey, socket, hostFingerprint, providerFingerprint) {
  const key = Buffer.from(sessionKey, 'base64url');
  const binding = socket.exportKeyingMaterial(32, 'EXPORTER-PeerMesh-PIN-v1', Buffer.alloc(0));
  return createHmac('sha256', key)
    .update(binding)
    .update(hostFingerprint, 'ascii')
    .update(providerFingerprint, 'ascii')
    .digest('hex');
}

export function finishPinLogin(login, response, socket, hostFingerprint, providerFingerprint) {
  const result = client.finishLogin({
    password: login.pin,
    clientLoginState: login.clientLoginState,
    loginResponse: response,
    identifiers: identifiers(providerFingerprint),
  });
  if (!result) throw new Error('Incorrect PIN or pairing code changed');
  return {
    request: result.finishLoginRequest,
    proof: channelProof(result.sessionKey, socket, hostFingerprint, providerFingerprint),
  };
}

export function verifyPinLogin(serverLoginState, request, proof, socket, hostFingerprint, providerFingerprint) {
  const { sessionKey } = server.finishLogin({
    serverLoginState,
    finishLoginRequest: request,
    identifiers: identifiers(providerFingerprint),
  });
  const expected = channelProof(sessionKey, socket, hostFingerprint, providerFingerprint);
  return timingSafeEqual(Buffer.from(expected, 'hex'), Buffer.from(proof, 'hex'));
}
