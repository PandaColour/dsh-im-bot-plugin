# QQ bot

Official QQ bot integration using the QQ Open Platform WebSocket gateway.

- `C2C_MESSAGE_CREATE` → private conversation.
- `GROUP_AT_MESSAGE_CREATE` → group conversation.
- `GROUP_MESSAGE_CREATE` is accepted only for `privateGroups`.
- Replies to incoming messages carry `msg_id` for passive replies.
- Access tokens are refreshed before expiry.
- No public callback URL is required.
