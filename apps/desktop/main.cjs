const { app, BrowserWindow, ipcMain, safeStorage, clipboard, dialog, Tray, Menu, nativeImage } = require('electron');
const { hostname } = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const root = path.resolve(__dirname, '../..');
const profileArg = process.argv.find(value => value.startsWith('--profile='));
const profile = profileArg?.slice(10) || 'default';
if (!/^[a-zA-Z0-9_-]{1,40}$/.test(profile)) throw new Error('Invalid development profile');
if (!app.isPackaged) app.setPath('userData', path.join(root, '.peermesh-dev', profile));
fs.mkdirSync(app.getPath('userData'), { recursive: true });
const smoke = process.argv.includes('--smoke');
const identitySmoke = process.argv.includes('--identity-smoke');
let controller, window, tray, trayState, quitting = false;

function updateTray(state) {
  if (!state.share) {
    tray?.destroy(); tray = null; trayState = null;
    return;
  }
  if (!tray) {
    tray = new Tray(nativeImage.createFromPath(path.join(__dirname, 'icon.png')).resize({ width: 24, height: 24 }));
    tray.on('click', () => window?.show());
  }
  const label = state.share.host ? `${state.share.state} with ${state.share.host}` : state.share.state;
  if (trayState === label) return;
  trayState = label;
  tray.setToolTip(`PeerMesh — ${label}`);
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: `PeerMesh: ${label}`, enabled: false },
    { label: 'Open PeerMesh', click: () => window?.show() },
    { label: 'Stop sharing', click: () => controller.stopSharing().catch(error => controller.report(error.message)) },
  ]));
}

function loadIdentity(generateIdentity, certificateFingerprint) {
  if (!safeStorage.isEncryptionAvailable()) throw new Error('OS credential encryption is unavailable');
  const filename = path.join(app.getPath('userData'), 'identity.enc');
  if (fs.existsSync(filename)) {
    const identity = JSON.parse(safeStorage.decryptString(fs.readFileSync(filename)));
    if (certificateFingerprint(identity.cert) !== identity.fingerprint) throw new Error('Stored device identity failed verification');
    return identity;
  }
  const identity = generateIdentity();
  const temporary = filename + '.new';
  fs.writeFileSync(temporary, safeStorage.encryptString(JSON.stringify(identity)), { mode: 0o600 });
  fs.renameSync(temporary, filename);
  return identity;
}

async function initialize() {
  const [{ generateIdentity, certificateFingerprint }, { MeshController }] = await Promise.all([
    import(pathToFileURL(path.join(root, 'packages/network/identity.mjs')).href),
    import(pathToFileURL(path.join(root, 'packages/core/controller.mjs')).href),
  ]);
  const identity = loadIdentity(generateIdentity, certificateFingerprint);
  if (identitySmoke) { console.log(JSON.stringify({ fingerprint: identity.fingerprint, encrypted: true })); app.exit(0); return; }
  controller = new MeshController({
    directory: app.getPath('userData'), identity, deviceAlias: hostname().slice(0, 48), discovery: !smoke,
    ...(smoke ? { listenAddress: '127.0.0.1', dialAddresses: () => ['127.0.0.1'] } : {}),
  });
  const commands = {
    snapshot: () => controller.snapshot(),
    role: value => controller.setRole(value),
    alias: value => controller.setAlias(value),
    caps: value => controller.setCaps(value),
    startSharing: value => {
      if (value !== undefined) controller.setCaps(value);
      return controller.startSharing();
    },
    newInvitation: () => controller.newInvitation(),
    newPin: () => controller.newInvitation(),
    stopSharing: () => controller.stopSharing(),
    pair: value => {
      if (typeof value?.id !== 'string' || typeof value?.approved !== 'boolean') throw new Error('Invalid pairing decision');
      return controller.approvePairing(value.id, value.approved);
    },
    pause: value => {
      if (typeof value !== 'boolean') throw new Error('Invalid pause state');
      return controller.pauseSharing(value);
    },
    connect: value => controller.connect(value),
    connectPin: value => controller.connectPin(value),
    refreshDiscovery: () => controller.refreshDiscovery(),
    disconnect: value => controller.disconnect(value),
    disconnectAll: () => controller.disconnectAll(),
    revoke: value => {
      if (typeof value !== 'string' || !/^[a-f0-9]{64}$/.test(value)) throw new Error('Invalid peer identity');
      return controller.revokePeer(value);
    },
    previewJob: value => {
      if (typeof value?.local !== 'boolean') throw new Error('Invalid job submission');
      return controller.previewJob(value.params, value.local);
    },
    confirmJob: value => controller.confirmJob(value),
    dismissPlan: () => controller.dismissPlan(),
    clearError: () => { controller.error = null; controller.changed(); },
    cancelJob: value => controller.cancelJob(value),
    copyInvitation: () => {
      const invitation = controller.snapshot().share?.invitation;
      if (!invitation) throw new Error('No active invitation');
      clipboard.writeText(invitation);
    },
    copyPin: () => {
      const pin = controller.snapshot().share?.pin;
      if (!pin) throw new Error('No active pairing PIN');
      clipboard.writeText(pin);
    },
    exportResult: async value => {
      const job = controller.snapshot().jobs.find(job => job.id === value && job.state === 'completed');
      if (!job) throw new Error('Completed job not found');
      const selected = await dialog.showSaveDialog(window, { defaultPath: `peermesh-${job.id.slice(0, 8)}.json`, filters: [{ name: 'JSON result', extensions: ['json'] }] });
      if (!selected.canceled) fs.writeFileSync(selected.filePath, JSON.stringify({ template: job.template, params: job.params, result: job.result }, null, 2));
    },
  };
  ipcMain.handle('mesh:command', async (event, command, input) => {
    if (event.sender !== window?.webContents || event.senderFrame !== window.webContents.mainFrame) throw new Error('Unauthorized IPC sender');
    if (typeof command !== 'string' || !Object.hasOwn(commands, command)) throw new Error('Unknown command');
    try { await commands[command](input); return { ok: true, state: controller.snapshot() }; }
    catch (error) { return { ok: false, error: error.message, state: controller.snapshot() }; }
  });
  window = new BrowserWindow({
    width: 1240, height: 850, minWidth: 850, minHeight: 620, show: !smoke,
    backgroundColor: '#10151a', title: 'PeerMesh', autoHideMenuBar: true, icon: path.join(__dirname, 'icon.png'),
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false, webSecurity: true, backgroundThrottling: !smoke, offscreen: smoke },
  });
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', event => event.preventDefault());
  window.webContents.session.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
  window.webContents.session.setPermissionCheckHandler(() => false);
  controller.on('change', state => {
    if (window && !window.isDestroyed()) window.webContents.send('mesh:state', state);
    updateTray(state);
  });
  await window.loadFile(path.join(root, 'dist/desktop/index.html'));
  if (smoke) {
    const originalCaps = controller.settings;
    const renderer = await window.webContents.executeJavaScript(`(async () => {
      const bridge = window.peerMesh;
      if (typeof bridge !== 'object') throw new Error('Preload bridge unavailable');
      const call = async (command, value) => {
        const response = await bridge.command(command, value);
        if (!response.ok) throw new Error(response.error);
        return response.state;
      };
      const waitForText = async text => {
        for (let attempt = 0; attempt < 60; attempt++) {
          if (document.body.textContent.includes(text)) return true;
          await new Promise(resolve => setTimeout(resolve, 50));
        }
        throw new Error('Renderer did not show ' + text);
      };
      const initial = await call('snapshot');
      await call('role', 'host');
      await waitForText('Cluster overview');
      await waitForText('Nearby computers');
      const edited = await call('alias', 'Desktop smoke test');
      await call('alias', initial.alias);
      await call('role', 'share');
      await waitForText('Share resources');
      const sharing = await call('startSharing', { ...initial.caps, pluggedOnly: false });
      if (!/^[0-9]{4}$/.test(sharing.share?.pin)) throw new Error('Provider did not generate a four-digit PIN');
      await waitForText('Pairing PIN');
      await waitForText(sharing.share.pin);
      const regenerated = await call('newPin');
      if (!/^[0-9]{4}$/.test(regenerated.share?.pin) || regenerated.share.pin === sharing.share.pin) throw new Error('PIN regeneration failed');
      await waitForText(regenerated.share.pin);
      return {
        bridge: typeof bridge,
        require: typeof require,
        process: typeof window.process,
        worker: initial.worker?.status,
        roleSwitch: true,
        aliasEdit: edited.alias === 'Desktop smoke test',
        pinFlow: document.querySelector('.pin-display')?.textContent === regenerated.share.pin,
        nearbyList: true,
      };
    })()`);
    await new Promise(resolve => setTimeout(resolve, 250));
    const pinScreenshot = await window.webContents.capturePage();
    fs.writeFileSync(path.join(app.getPath('userData'), 'smoke-pin.png'), pinScreenshot.toPNG());
    const cleanup = await window.webContents.executeJavaScript(`(async () => {
      const stopped = await window.peerMesh.command('stopSharing');
      const caps = await window.peerMesh.command('caps', ${JSON.stringify(originalCaps)});
      const host = await window.peerMesh.command('role', 'host');
      return stopped.ok && stopped.state.share === null && caps.ok && host.ok && host.state.role === 'host';
    })()`);
    renderer.pinFlow = renderer.pinFlow && cleanup;
    const preferences = window.webContents.getLastWebPreferences();
    const result = {
      renderer, sandbox: preferences.sandbox, contextIsolation: preferences.contextIsolation,
      nodeIntegration: preferences.nodeIntegration, fingerprint: identity.fingerprint,
      worker: controller.worker?.status || 'unavailable',
    };
    fs.writeFileSync(path.join(app.getPath('userData'), 'smoke-report.json'), JSON.stringify(result, null, 2));
    console.log(JSON.stringify(result));
    if (renderer.bridge !== 'object' || renderer.require !== 'undefined' || renderer.process !== 'undefined' || !renderer.roleSwitch || !renderer.aliasEdit || !renderer.pinFlow || !renderer.nearbyList || !result.sandbox || !result.contextIsolation || result.nodeIntegration || result.worker !== 'ready') process.exitCode = 1;
    if (!process.exitCode) {
      await new Promise(resolve => setTimeout(resolve, 250));
      const screenshot = await window.webContents.capturePage();
      fs.writeFileSync(path.join(app.getPath('userData'), 'smoke.png'), screenshot.toPNG());
    }
    app.quit();
  }
}

if (!app.requestSingleInstanceLock()) app.exit(0);
else app.whenReady().then(initialize).catch(error => {
  console.error(error.message);
  if (!smoke && !identitySmoke) dialog.showErrorBox('PeerMesh could not start', error.message);
  app.exit(1);
});
app.on('window-all-closed', () => app.quit());
app.on('before-quit', event => {
  if (quitting || !controller) return;
  event.preventDefault(); quitting = true;
  controller.close().catch(error => console.error(error.message)).finally(() => { tray?.destroy(); app.exit(process.exitCode || 0); });
});
