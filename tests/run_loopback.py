"""Run the real loopback coordinator test through a Python subprocess supervisor.

Useful in restricted development tools whose Node processes cannot spawn.
The test bridge runs only within an isolated test directory and is never
loaded by the desktop application.
"""
from concurrent.futures import ThreadPoolExecutor
import json
from pathlib import Path
import os
import shutil
import subprocess
import sys
import time
import uuid

ROOT = Path(__file__).resolve().parent.parent
WORKER = ROOT / 'worker'


def respond(request_path):
    base = request_path.with_suffix('')
    request = json.loads(request_path.read_text(encoding='utf-8'))
    request_path.unlink()
    operation, payload = request['operation'], request['payload']
    try:
        if operation == 'store':
            database = (ROOT / payload['path']).resolve()
            if not database.is_relative_to(ROOT / '.runtime'):
                raise ValueError('Test database is outside the runtime directory')
            output = subprocess.check_output([sys.executable, str(WORKER / 'store.py'), str(database), payload['action']], text=True, input=json.dumps(payload['data']), timeout=6)
        elif operation == 'probe':
            output = subprocess.check_output([sys.executable, str(WORKER / 'worker.py'), 'ping'], text=True, timeout=6)
        elif operation == 'execute':
            timeout = payload.pop('timeout') / 1000
            with subprocess.Popen([sys.executable, str(WORKER / 'worker.py'), 'execute'], stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True) as child:
                child.stdin.write(json.dumps(payload) + '\n')
                child.stdin.flush()
                deadline = time.monotonic() + timeout
                while child.poll() is None:
                    if base.with_suffix('.cancel').exists() or time.monotonic() > deadline:
                        child.kill()
                        child.wait()
                        raise RuntimeError('Task stopped')
                    time.sleep(0.01)
                output = child.stdout.read()
                if child.returncode != 0:
                    raise RuntimeError(json.loads(output).get('error', 'Worker failed'))
        else:
            raise ValueError('Unknown test operation')
        result = {'ok': True, 'value': json.loads(output)}
    except Exception as error:
        result = {'ok': False, 'error': str(error)}
    temporary = base.with_suffix('.response-tmp')
    temporary.write_text(json.dumps(result), encoding='utf-8')
    temporary.replace(base.with_suffix('.response'))


def main():
    directory = ROOT / '.runtime' / ('bridge-' + uuid.uuid4().hex)
    directory.mkdir(parents=True)
    env = dict(os.environ, PEERMESH_TEST_BRIDGE=str(directory))
    seen = set()
    try:
        with ThreadPoolExecutor(max_workers=8) as pool, subprocess.Popen(['node', '--test', '--test-isolation=none', 'tests/integration.test.mjs'], cwd=ROOT, env=env) as runner:
            deadline = time.monotonic() + 120
            while runner.poll() is None:
                if time.monotonic() >= deadline:
                    runner.kill()
                    raise TimeoutError('Integration test timed out')
                for request in directory.glob('*.request'):
                    if request.name not in seen:
                        seen.add(request.name)
                        pool.submit(respond, request)
                time.sleep(0.01)
            return runner.returncode
    finally:
        shutil.rmtree(directory)


if __name__ == '__main__':
    sys.exit(main())
