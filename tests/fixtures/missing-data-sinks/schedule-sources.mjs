// Fixed synthetic source identities. Never copy live deploy files into a green oracle.
import fs from 'node:fs'
import path from 'node:path'
export function writeScheduleFixture(root, handler = '() => onRetry()') {
  const files = {
    'deploy/install-cron-systemd.sh': 'TIMERS=(\njcv-confirm-daily-report\n)\n',
    'deploy/systemd/jcv-confirm-daily-report.timer': '[Timer]\nOnCalendar=*-*-* 20:00:00\n',
    'deploy/systemd/jcv-confirm-daily-report.service': '[Service]\nExecStart=/bin/true\n',
    'src/components/common/AccuracyGateBlock.jsx': `export function AccuracyGateBlock({onRetry}){return <button onClick={${handler}}/>}`,
  }
  for (const [file, source] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
    fs.writeFileSync(path.join(root, file), source)
  }
}
