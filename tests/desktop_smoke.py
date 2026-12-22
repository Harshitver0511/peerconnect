"""Exercise the real Electron renderer, preload IPC and persistent identity."""
import json
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import subprocess
import sys
import uuid

ROOT = Path(__file__).resolve().parent.parent


def run(profile):
    report = ROOT / '.peermesh-dev' / profile / 'smoke-report.json'
    report.unlink(missing_ok=True)
    subprocess.run([sys.executable, 'scripts/launch.py', f'--profile={profile}', '--smoke'], cwd=ROOT, check=True, timeout=45)
    result = json.loads(report.read_text(encoding='utf-8'))
    assert result['sandbox'] and result['contextIsolation'] and not result['nodeIntegration'], result
    assert result['renderer']['require'] == 'undefined' and result['renderer']['process'] == 'undefined', result
    assert result['renderer']['roleSwitch'] and result['renderer']['aliasEdit'], result
    assert result['renderer']['pinFlow'] and result['renderer']['nearbyList'], result
    assert result['worker'] == 'ready', result
    return result


if __name__ == '__main__':
    first = 'smoke-' + uuid.uuid4().hex[:8]
    second = 'smoke-' + uuid.uuid4().hex[:8]
    with ThreadPoolExecutor(max_workers=2) as pool:
        first_run = pool.submit(run, first)
        second_run = pool.submit(run, second)
        a, c = first_run.result(), second_run.result()
    b = run(first)
    assert a['fingerprint'] == b['fingerprint'], 'Device identity changed on restart'
    assert a['fingerprint'] != c['fingerprint'], 'Independent profiles reused identity'
    print('Desktop renderer, restricted IPC, worker, role switching, PIN display/regeneration, nearby list, alias editing and persistent identities passed.')
    print(f'PIN screenshot: .peermesh-dev/{first}/smoke-pin.png')
