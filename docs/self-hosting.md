# Self-hosting LoopFactory

How the factory is wired once it runs for real: the GitHub webhook, the panel, the public URL for
the webhook, push notifications and the database. The [README](../README.md) covers installing it
and the accounts it needs; [how the factory works](como-funciona.md) (in Portuguese) covers the flow
of a task.

## GitHub webhook

`POST /api/webhooks/github` receives the deliveries. The GitHub App delivers the `Issues` events of every repository it is installed on, with the secret from `GITHUB_WEBHOOK_SECRET`. Without the App, configure on the repository a webhook for `Issues` events, with content type `application/json` and the same secret.

- An issue that receives the `factory` label, or is opened with it, becomes a task in `intake`.
- A comment (`issue_comment`, `pull_request_review_comment`), a submitted review (`pull_request_review`), a completed check (`check_suite`, `check_run`) and an issue that is closed, reopened or loses the `factory` label are recognized and stored with the result `routed` and a code of their own. For now nothing acts on them: they create neither task nor job. The App has to subscribe to these events to receive them, and the Setup page says which ones are missing.
- Every delivery is stored in `ingress`, with the result, a code and the reason. A repeated delivery (same `X-GitHub-Delivery`) changes nothing. An issue has at most one task, even if the label is removed and added again.
- When the delivery creates a task, the `run-task` job enters the queue in the same transaction (a LoopZero job, in Postgres). The `loopzero start` worker runs it: isolated sandbox, agent and push of `factory/<n>`.
- The `X-Hub-Signature-256` signature is verified over the raw body before any write. An invalid or missing signature answers 401. Without `GITHUB_WEBHOOK_SECRET` the route answers 503.

## Panel

`http://localhost:3000`, with the token from `FACTORY_PANEL_TOKEN`. The home screen is a chat with the factory's assistant (OpenRouter with `OPENROUTER_API_KEY`, or your ChatGPT subscription, connected in the chat itself); the board and the other pages are in the Work tab. To see an interface change without touching the services, `FACTORY_JOBS=off FACTORY_WORKER_ONLY=1 PORT=3010 pnpm dev` starts a preview that takes no jobs.

The server should listen only on this machine (`HOST=127.0.0.1 pnpm start`): the panel does not go through the tunnel, which lets only the webhook and the health check out. See [how the factory works](docs/como-funciona.md#o-painel).

## Public exposure

The webhook needs a public URL. The factory uses a Cloudflare Tunnel to `factory.example.com`, created from this machine, that exposes **only** the webhook and the health check; any other path answers 404 at the Cloudflare edge.

```yaml
# ~/.cloudflared/aifactory.yml (outside the repository; the tunnel credential is in ~/.cloudflared/)
tunnel: <tunnel id>
credentials-file: /home/<user>/.cloudflared/<tunnel id>.json
ingress:
  - hostname: factory.example.com
    path: ^/api/(webhooks/github|health)$
    service: http://localhost:3000
  - service: http_status:404
```

```bash
cloudflared tunnel --config ~/.cloudflared/aifactory.yml run aifactory
```

The GitHub App webhook points at that URL (`node --env-file=.env.local scripts/github-app-webhook.mjs https://factory.example.com/api/webhooks/github` writes the URL, the content type and the secret). The GitHub API does not turn the App webhook on: the "Active" box is on the App's settings page, and GitHub asks for access confirmation (sudo) to open it. The test repository also has a webhook of its own, with the same URL and the same secret.

## Notifications on the phone (Web Push)

With the panel closed, a task waiting for an answer notifies nobody. With the keys below, the `push-attention` cron sends a Web Push, every minute, to the devices on which the owner turned notifications on (Configuration, "Notifications on this device"). Without the three variables push stays off: the routes say it is not configured and nothing is sent.

```bash
pnpm push:keys   # prints FACTORY_PUSH_PUBLIC_KEY, FACTORY_PUSH_PRIVATE_KEY and FACTORY_PANEL_ORIGIN
```

Put the three lines in the server's environment. `FACTORY_PANEL_ORIGIN` is the HTTPS origin on which the owner opens the panel; the browser only accepts push over HTTPS. On the owner's own devices, `tailscale serve` gives that HTTPS without exposing anything to the internet:

```bash
tailscale serve --bg --https=443 http://127.0.0.1:3000
# the panel opens at https://<machine>.<tailnet>.ts.net, and that is the FACTORY_PANEL_ORIGIN
```

Only the server reads the private key; it goes to no log and no response. The Cloudflare Tunnel does not change: it still lets only the webhook and the health check through, and the panel never goes through it.

## Readiness

Without `DATABASE_URL` the server starts and `/api/ready` answers 503 and the server logs "Database "main" not configured". With a `DATABASE_URL` that is not a `postgres://` URL, `@getloopscale/loopzero` refuses to start and shows the configuration error.

## Database

The Postgres pool belongs to LoopZero's `StorageManager`: `getPool()` calls `getStorageManager().usePostgres('main', ...)`. The manager closes the pool on shutdown and logs a warning, without bringing the process down, when Postgres drops an idle connection.

LoopZero reads credentials as fields and does not read `DATABASE_URL`. That is why `loopzero.config.ts` splits the URL into server and database (`src/server/db/config.ts`) and `drizzle-kit` keeps using the same variable.
