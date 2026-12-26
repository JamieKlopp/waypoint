import { spawn } from 'node:child_process'

const env = {
  ...process.env,
  WAYPOINT_DEV: '1',
  WAYPOINT_PORT: process.env.WAYPOINT_PORT ?? '3001',
  WAYPOINT_API_PORT: process.env.WAYPOINT_PORT ?? '3001',
}
const server = spawn('npx', ['tsx', 'src/server/index.ts'], { stdio: 'inherit', env })
const vite = spawn('npx', ['vite', '--host', '127.0.0.1'], { stdio: 'inherit', env })

function stop() {
  server.kill('SIGTERM')
  vite.kill('SIGTERM')
}
process.on('SIGINT', stop)
process.on('SIGTERM', stop)
server.on('exit', (code) => {
  vite.kill('SIGTERM')
  if (code) process.exit(code)
})
vite.on('exit', (code) => {
  server.kill('SIGTERM')
  process.exit(code ?? 0)
})
