# DingTalk bot

Official DingTalk enterprise internal bot using Stream mode.

- AppKey / AppSecret authenticate the Stream client.
- Incoming robot topic: `/v1.0/im/bot/messages/get`.
- Private conversations use the sender's staffId.
- Group conversations use the DingTalk conversationId; only @ messages are handled.
- Replies use the inbound sessionWebhook, with a robot OpenAPI fallback.
- No public callback URL is required.
