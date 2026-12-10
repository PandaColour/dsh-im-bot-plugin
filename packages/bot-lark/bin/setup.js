#!/usr/bin/env node
import { spawnSync } from 'node:child_process'
import os from 'node:os'
import path from 'node:path'

const command = process.argv[2] || 'doctor'

function checkLarkCli() {
  const result = spawnSync('lark-cli', ['--version'], { encoding: 'utf8' })
  if (result.status !== 0) throw new Error('lark-cli is not available on PATH')
  return result.stdout.trim()
}

function doctor() {
  const rows = []
  try {
    rows.push(['lark-cli', checkLarkCli()])
  } catch (error) {
    rows.push(['lark-cli', `FAILED: ${error.message}`])
  }
  rows.push(['DSH_HOME', process.env.DSH_HOME || path.join(os.homedir(), '.dsh')])
  rows.push(['profile patch', 'configure profile, owners and workspace root'])
  for (const [key, value] of rows) console.log(`${key}: ${value}`)
}

if (command === 'doctor') doctor()
else if (command === 'init') {
  console.log('Lark bot setup')
  console.log('1. Create an internal Lark app and enable the bot capability.')
  console.log('2. Configure lark-cli with the app credentials.')
  console.log('3. Add the profile row shown in the bot settings page.')
  console.log('4. Start the DSH Host and send a test message.')
} else {
  console.error(`unknown command: ${command}`)
  process.exitCode = 1
}
