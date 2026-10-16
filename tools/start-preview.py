"""Start the local preview detached on Windows; prints its PID for later shutdown."""
import subprocess
from pathlib import Path

if __name__ == '__main__':
    process = subprocess.Popen(
        ['node', 'tools/dev-server.js'], cwd=Path(__file__).resolve().parents[1],
        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
        creationflags=subprocess.DETACHED_PROCESS | subprocess.CREATE_NEW_PROCESS_GROUP,
    )
    print(f'Preview process PID: {process.pid}; verify http://127.0.0.1:4173 before use.')