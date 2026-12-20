# Push worker

Sends closed-app notifications for saved journeys. Runs every minute (Cloudflare cron), reads the journeys
people asked to be notified about from the `PUSH` KV namespace (written by `functions/api/push`), checks live
times, and wakes each phone with a Web Push. The deploy workflow creates the KV namespace and writes
`wrangler.toml` here and at the repository root; there are no secrets to set (the VAPID keys are made once
and kept in KV).
