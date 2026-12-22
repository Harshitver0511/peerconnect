"""Launch the Windows development desktop with the selected local profile."""
import os
from pathlib import Path
import subprocess
import sys
import zipfile

ROOT = Path(__file__).resolve().parent.parent
DEFAULT = ROOT / '.runtime' / 'electron' / 'electron.exe'
INSTALLED = ROOT / 'node_modules' / 'electron' / 'dist' / 'electron.exe'


def main():
    override = os.environ.get('PEERMESH_ELECTRON')
    binary = Path(override) if override else INSTALLED
    if not override and not binary.exists() and (ROOT / 'node_modules' / 'electron' / 'package.json').exists():
        # The Electron package downloads its pinned runtime on first use.
        result = subprocess.run(['node', '-p', "require('electron')"], cwd=ROOT, check=True, capture_output=True, text=True)
        binary = Path(result.stdout.strip().splitlines()[-1])
    if not override and not binary.exists():
        binary = DEFAULT
    if not binary.exists() and binary == DEFAULT:
        cache = Path(os.environ.get('LOCALAPPDATA', '')) / 'electron' / 'Cache'
        archive = next(cache.rglob('electron-v34.5.8-win32-x64.zip'), None)
        if archive:
            binary.parent.mkdir(parents=True, exist_ok=True)
            with zipfile.ZipFile(archive) as zipped:
                zipped.extractall(binary.parent)
    if not binary.is_file():
        sys.exit('Run npm ci, set PEERMESH_ELECTRON, or extract Electron into .runtime/electron.')
    return subprocess.call([str(binary), str(ROOT), *sys.argv[1:]], cwd=ROOT)


if __name__ == '__main__':
    sys.exit(main())
