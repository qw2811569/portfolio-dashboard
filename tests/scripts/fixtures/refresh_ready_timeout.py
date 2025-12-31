"""Run the real helper, starting its short wait only after the fixture is ready."""
import os
from pathlib import Path
import runpy
import subprocess
import sys
import time


class ReadyProcess(subprocess.Popen):
    def wait(self, timeout=None):
        phase = ('check:raw-number-ratchet' if os.environ['REFRESH_TEST_MODE'] == 'check-timeout'
                 else 'update:raw-number-ratchet')
        if (timeout == 1 and self.args[:5] ==
                ['npm', 'run', '--ignore-scripts', '-s', 'update:raw-number-ratchet'] and
                phase != self.args[4]):
            return super().wait(timeout=30)
        if timeout == 1 and self.args[:5] == ['npm', 'run', '--ignore-scripts', '-s', phase]:
            root = Path(os.environ['REFRESH_TEST_ORIGINAL_ROOT'])
            (root / '.group').write_text(str(self.pid))
            deadline = time.monotonic() + 30
            while not (root / '.ready').exists():
                if self.poll() is not None:
                    raise RuntimeError('candidate exited before the hang fixture was ready')
                if time.monotonic() >= deadline:
                    raise RuntimeError('hang fixture readiness timed out before the command deadline')
                time.sleep(.01)
        return super().wait(timeout=timeout)


subprocess.Popen = ReadyProcess
sys.argv = sys.argv[1:]
runpy.run_path(sys.argv[0], run_name='__main__')
