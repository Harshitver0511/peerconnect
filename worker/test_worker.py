import unittest
import json
import subprocess
import sys
import shutil
import uuid
from pathlib import Path
from worker import execute, validate_task


class RegistryTests(unittest.TestCase):
    def test_seeded_results(self):
        task = {'template': 'monte_carlo_pi@1', 'samples': 10000, 'seed': 42}
        self.assertEqual(execute(task)['hits'], execute(task)['hits'])
        self.assertAlmostEqual(4 * execute(task)['hits'] / task['samples'], 3.14, delta=0.08)

    def test_reject_unapproved_tasks(self):
        for task in ({'template': 'shell', 'samples': 1, 'seed': 1}, {'template': 'monte_carlo_pi@1', 'samples': True, 'seed': 0}, {'template': 'monte_carlo_pi@1', 'samples': 999999999, 'seed': 0}):
            with self.assertRaises(ValueError):
                validate_task(task)

    def test_supervised_process_runs_registered_task(self):
        path = Path(__file__).with_name('worker.py')
        task = {'template': 'monte_carlo_pi@1', 'samples': 10000, 'seed': 7}
        request = {'task': task, 'ramMiB': 512, 'cpuPercent': 25}
        with subprocess.Popen([sys.executable, str(path), 'execute'], stdin=subprocess.PIPE,
                              stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True) as process:
            process.stdin.write(json.dumps(request) + '\n')
            process.stdin.flush()
            output = json.loads(process.stdout.readline())
            self.assertEqual(process.wait(timeout=15), 0, output)
            self.assertEqual(output['hits'], execute(task)['hits'])

    def test_worker_stops_when_supervisor_pipe_closes(self):
        path = Path(__file__).with_name('worker.py')
        request = {'task': {'template': 'monte_carlo_pi@1', 'samples': 20_000_000, 'seed': 7}, 'ramMiB': 512, 'cpuPercent': 25}
        with subprocess.Popen([sys.executable, str(path), 'execute'], stdin=subprocess.PIPE,
                              stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True) as process:
            process.stdin.write(json.dumps(request) + '\n')
            process.stdin.flush()
            process.stdin.close()
            self.assertNotEqual(process.wait(timeout=5), 0)

    def test_sqlite_exclusive_lease_and_journal(self):
        path = Path(__file__).with_name('store.py')
        directory = Path(__file__).resolve().parent.parent / '.runtime' / ('test-' + uuid.uuid4().hex)
        directory.mkdir(parents=True)
        try:
            database = str(Path(directory) / 'mesh.sqlite')
            def call(operation, payload):
                return json.loads(subprocess.check_output([sys.executable, str(path), database, operation], input=json.dumps(payload), text=True, timeout=5))
            self.assertTrue(call('grant', {'sessionId': 'one', 'hostKey': 'a', 'epoch': 1, 'caps': {}}))
            self.assertFalse(call('grant', {'sessionId': 'two', 'hostKey': 'b', 'epoch': 1, 'caps': {}}))
            call('put', {'key': 'jobs', 'value': [{'id': 'job', 'state': 'active'}]})
            self.assertEqual(call('get', {'key': 'jobs'}), [{'id': 'job', 'state': 'active'}])
            call('release', {'sessionId': 'one'})
            self.assertTrue(call('grant', {'sessionId': 'two', 'hostKey': 'b', 'epoch': 1, 'caps': {}}))
        finally:
            shutil.rmtree(directory)
