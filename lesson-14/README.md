# Lesson 14: A2A Push Notifications

Streaming (Lesson 9) keeps a connection open. For a task that takes hours, the client instead gives the agent a **webhook URL** and walks away; the agent POSTs every update there. Built with the A2A JS SDK (`@a2a-js/sdk` 1.3.0) and Express.

```bash
cd a2a-push-demo
npm install
npm run check
npm run agent      # terminal 1: the Report Agent on port 4202
npm run demo       # terminal 2: the client + its webhook on port 4201
```

## Files

- `src/report-agent.ts`: a slow agent with `capabilities.pushNotifications: true`, an `InMemoryPushNotificationStore` and a `DefaultPushNotificationSender`
- `src/push-client.ts`: a webhook that rejects requests without the secret token, a request with `returnImmediately: true` and a `taskPushNotificationConfig`, a forged notification, and a final `getTask`
- `src/helpers.ts`: message helpers from Lesson 6

## What the demo shows

The call returns in about 100 ms with `TASK_STATE_SUBMITTED` while the task keeps running; the webhook then receives 7 pushes (task, 4 working updates, the artifact, completed). A forged "completed" POST without the token gets HTTP 401. The client confirms the result with one `getTask`.

## Read from the SDK's default sender (1.3.0)

- The token is sent in `X-A2A-Notification-Token` (or an `Authorization` header if you set `authentication`).
- Each push has a 5 second timeout. There are **no retries**: a failed push is only logged.
- The URL is **not validated**. A client could point your agent at an internal address (SSRF). In production, allowlist webhook URLs and use HTTPS.
- Pushes are stored and sent only when the Agent Card says `pushNotifications: true`. The server fills in `taskId`.

Not tested: a webhook that is down, slow or behind a firewall, or delivery order across failures.

## Exercise

Set `pushNotifications: false` in the Agent Card, restart the agent and run the demo again. What does the client print, and why? Then make the client read the card first and fall back to polling with `getTask`.
