"""Local worker for the packaged, versioned CPU registry."""
import ctypes
import json
import os
import platform
import random
import sys
import threading
import time

try:
    import psutil
except ImportError:
    psutil = None

MAX_SAMPLES = 20_000_000


def telemetry():
    memory = psutil.virtual_memory() if psutil else None
    battery = psutil.sensors_battery() if psutil else None
    return {
        'status': 'ready', 'python': platform.python_version(),
        'machine': platform.machine(), 'os': platform.system(),
        'cpuSlots': os.cpu_count() or 1,
        'cpuPercent': psutil.cpu_percent(interval=0.1) if psutil else None,
        'ramMiB': int(memory.total / 1048576) if memory else None,
        'availableRamMiB': int(memory.available / 1048576) if memory else None,
        'pluggedIn': battery.power_plugged if battery else None,
        'batteryPercent': battery.percent if battery else None,
        'gpuEnabled': False,
        'templates': ['monte_carlo_pi@1'],
    }


def validate_task(task):
    if not isinstance(task, dict) or set(task) != {'template', 'samples', 'seed'}:
        raise ValueError('Invalid task schema')
    if task['template'] != 'monte_carlo_pi@1':
        raise ValueError('Unsupported template')
    if type(task['samples']) is not int or not 1 <= task['samples'] <= MAX_SAMPLES:
        raise ValueError('Invalid sample count')
    if type(task['seed']) is not int or not 0 <= task['seed'] <= 2**32 - 1:
        raise ValueError('Invalid seed')


def execute(task):
    validate_task(task)
    rng = random.Random(task['seed'])
    start = time.monotonic()
    hits = 0
    for _ in range(task['samples']):
        x, y = rng.random(), rng.random()
        hits += x*x + y*y <= 1.0
    return {'samples': task['samples'], 'hits': hits,
            'durationMs': max(1, round((time.monotonic() - start) * 1000))}


def apply_limits(ram_mib, cpu_percent):
    """Apply process limits before executing the registered task."""
    if platform.system() != 'Windows':
        return None
    from ctypes import wintypes

    class BasicLimits(ctypes.Structure):
        _fields_ = [('PerProcessUserTimeLimit', ctypes.c_int64),
                    ('PerJobUserTimeLimit', ctypes.c_int64), ('LimitFlags', wintypes.DWORD),
                    ('MinimumWorkingSetSize', ctypes.c_size_t), ('MaximumWorkingSetSize', ctypes.c_size_t),
                    ('ActiveProcessLimit', wintypes.DWORD), ('Affinity', ctypes.c_size_t),
                    ('PriorityClass', wintypes.DWORD), ('SchedulingClass', wintypes.DWORD)]

    class IoCounters(ctypes.Structure):
        _fields_ = [(name, ctypes.c_uint64) for name in ('ReadOperationCount', 'WriteOperationCount',
                    'OtherOperationCount', 'ReadTransferCount', 'WriteTransferCount', 'OtherTransferCount')]

    class ExtendedLimits(ctypes.Structure):
        _fields_ = [('BasicLimitInformation', BasicLimits), ('IoInfo', IoCounters),
                    ('ProcessMemoryLimit', ctypes.c_size_t), ('JobMemoryLimit', ctypes.c_size_t),
                    ('PeakProcessMemoryUsed', ctypes.c_size_t), ('PeakJobMemoryUsed', ctypes.c_size_t)]

    class CpuRate(ctypes.Structure):
        _fields_ = [('ControlFlags', wintypes.DWORD), ('CpuRate', wintypes.DWORD)]

    kernel = ctypes.WinDLL('kernel32', use_last_error=True)
    kernel.CreateJobObjectW.argtypes = [ctypes.c_void_p, wintypes.LPCWSTR]
    kernel.CreateJobObjectW.restype = wintypes.HANDLE
    kernel.SetInformationJobObject.argtypes = [wintypes.HANDLE, ctypes.c_int, ctypes.c_void_p, wintypes.DWORD]
    kernel.SetInformationJobObject.restype = wintypes.BOOL
    kernel.GetCurrentProcess.restype = wintypes.HANDLE
    kernel.AssignProcessToJobObject.argtypes = [wintypes.HANDLE, wintypes.HANDLE]
    kernel.AssignProcessToJobObject.restype = wintypes.BOOL
    kernel.CloseHandle.argtypes = [wintypes.HANDLE]
    handle = kernel.CreateJobObjectW(None, None)
    if not handle:
        raise ctypes.WinError(ctypes.get_last_error())
    limits = ExtendedLimits()
    # Active process count, process memory and kill-on-close.
    limits.BasicLimitInformation.LimitFlags = 0x8 | 0x100 | 0x2000
    limits.BasicLimitInformation.ActiveProcessLimit = 1
    limits.ProcessMemoryLimit = ram_mib * 1048576
    cpu = CpuRate(0x1 | 0x4, cpu_percent * 100)
    if not kernel.SetInformationJobObject(handle, 9, ctypes.byref(limits), ctypes.sizeof(limits)) or not kernel.SetInformationJobObject(handle, 15, ctypes.byref(cpu), ctypes.sizeof(cpu)) or not kernel.AssignProcessToJobObject(handle, kernel.GetCurrentProcess()):
        error = ctypes.get_last_error()
        kernel.CloseHandle(handle)
        raise ctypes.WinError(error)
    # Keep the non-inheritable handle alive until process exit.
    return handle


def monitor_parent():
    # The supervisor keeps stdin open for the lifetime of the task.
    # EOF means supervisor shutdown or crash and requires immediate stop.
    os.read(sys.stdin.fileno(), 1)
    os._exit(1)


def main():
    if len(sys.argv) != 2 or sys.argv[1] not in ('ping', 'execute'):
        raise ValueError('Unknown worker operation')
    if sys.argv[1] == 'ping':
        print(json.dumps(telemetry()), flush=True)
        return
    line = sys.stdin.buffer.readline(4097)
    if len(line) > 4096 or not line.endswith(b'\n'):
        raise ValueError('Oversized or incomplete task')
    request = json.loads(line)
    if not isinstance(request, dict) or set(request) != {'task', 'ramMiB', 'cpuPercent'}:
        raise ValueError('Invalid execution request')
    ram, cpu = request['ramMiB'], request['cpuPercent']
    if type(ram) is not int or not 128 <= ram <= 2048 or type(cpu) is not int or not 1 <= cpu <= 40:
        raise ValueError('Invalid resource limits')
    validate_task(request['task'])
    threading.Thread(target=monitor_parent, daemon=True).start()
    job_handle = apply_limits(ram, cpu)
    print(json.dumps(execute(request['task'])), flush=True)


if __name__ == '__main__':
    try:
        main()
    except Exception as exc:
        print(json.dumps({'error': str(exc)}), flush=True)
        sys.exit(1)
