from worker import execute
import json
import statistics

if __name__ == '__main__':
    runs = [execute({'template': 'monte_carlo_pi@1', 'samples': 1_000_000, 'seed': 42}) for _ in range(5)]
    print(json.dumps({'scenario': 'local serial', 'runs': runs, 'medianMs': statistics.median(r['durationMs'] for r in runs)}, indent=2))
