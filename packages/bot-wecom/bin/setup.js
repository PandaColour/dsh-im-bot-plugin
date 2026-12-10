#!/usr/bin/env node
const command = process.argv[2] || 'doctor'

function doctor() {
  const required = ['WECOM_CORP_ID', 'WECOM_CORP_SECRET', 'WECOM_AGENT_ID', 'WECOM_TOKEN', 'WECOM_AES_KEY']
  for (const key of required) {
    console.log(`${key}: ${process.env[key] ? 'set' : 'missing'}`)
  }
  console.log(`DSH_HOME: ${process.env.DSH_HOME || path.join(os.homedir(), '.dsh')}`)
}

if (command === 'doctor') doctor()
else if (command === 'init') {
  console.log('WeCom bot setup')
  console.log('1. Create a self-built WeCom application.')
  console.log('2. Set the callback URL to the DSH Host /wecom endpoint.')
  console.log('3. Configure corpId, corpSecret, agentId, token and encodingAESKey.')
  console.log('4. Start the DSH Host and send a test message.')
} else {
  console.error(`unknown command: ${command}`)
  process.exitCode = 1
}
