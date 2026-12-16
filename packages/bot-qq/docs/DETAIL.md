# QQ bot

Official QQ bot integration using the QQ Open Platform WebSocket gateway.

- `C2C_MESSAGE_CREATE` → private conversation.
- `GROUP_AT_MESSAGE_CREATE` → group conversation.
- `GROUP_MESSAGE_CREATE` (group messages without an @) is accepted for `privateGroups`,
  or for all groups when `groupReplyOn` is `all` (default `mention`). The bot must have
  permission to receive these group messages for QQ to deliver them.
- Replies to incoming messages carry `msg_id` for passive replies.
- Access tokens are refreshed before expiry.
- No public callback URL is required.
