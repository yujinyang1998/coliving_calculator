const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const cli = 'C:\\Program Files (x86)\\Tencent\\微信web开发者工具\\cli.bat';
const project = path.resolve(__dirname, '../apps/client/dist/build/mp-weixin');
console.log({ node: process.version, cliExists: fs.existsSync(cli), projectExists: fs.existsSync(project) });
if (process.argv.includes('--launch')) {
  const output = path.resolve(__dirname, '../.private/verification/wechat-launch.log');
  fs.mkdirSync(path.dirname(output), { recursive: true });
  const fd = fs.openSync(output, 'w');
  const command = `""${cli}" auto --project "${project}" --auto-port 9420 --trust-project"`;
  const child = spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', command], {
    windowsVerbatimArguments: true, stdio: ['ignore', fd, fd], detached: true,
  });
  child.on('error', error => console.error({ code: error.code, message: error.message }));
  child.unref();
  fs.closeSync(fd);
  console.log({ pid: child.pid, output });
} else {
  try {
    const child = spawn(cli, ['--help'], { stdio: 'pipe' });
    child.on('error', error => console.error({ code: error.code, message: error.message }));
    child.stdout.on('data', data => process.stdout.write(data));
    child.stderr.on('data', data => process.stderr.write(data));
  } catch (error) {
    console.error({ code: error.code, message: error.message });
    process.exitCode = 1;
  }
}