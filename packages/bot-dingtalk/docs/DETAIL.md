# DingTalk bot

Official DingTalk enterprise internal bot using Stream mode.

- AppKey / AppSecret authenticate the Stream client.
- Incoming robot topic: `/v1.0/im/bot/messages/get`.
- Private conversations use the sender's staffId.
- Group conversations use the DingTalk conversationId; `groupReplyOn` chooses between
  `mention` (default, only messages that @ the bot) and `all` (every delivered message).
  Groups in `privateGroups` never require an @. DingTalk only delivers non-@ group messages
  when the robot has permission to receive all group messages.
- Replies use the inbound sessionWebhook, with a robot OpenAPI fallback.
- No public callback URL is required.
