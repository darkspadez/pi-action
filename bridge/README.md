# Pi Webhook Bridge (GitLab interactive `/pi`)

GitLab cannot start a pipeline directly from a comment, so this small service
receives **Note** webhooks, validates the `/pi` trigger and the commenter's
permission, optionally posts a "working on it" note, then calls the GitLab
**pipeline trigger** API. The triggered pipeline runs the Pi component with the
note payload passed via `PI_GITLAB_EVENT`.

## 1. Create a pipeline trigger token

Project → Settings → CI/CD → Pipeline trigger tokens → **Add new token**. Save
the token value as `PI_TRIGGER_TOKEN` for the bridge.

## 2. Create a Project/Personal Access Token

`api` scope. Used by the bridge for the permission check and the placeholder
note. Save as `GITLAB_PAT`.

## 3. Run the bridge

Build from the **repository root** (the `.` build context) so the Dockerfile's
`COPY bridge/...` paths resolve:

```bash
docker build -f bridge/Dockerfile -t pi-bridge .
docker run -d -p 8080:8080 \
  -e PI_WEBHOOK_SECRET=choose-a-strong-secret \
  -e PI_TRIGGER_TOKEN=glptt-... \
  -e GITLAB_PAT=glpat-... \
  -e GITLAB_SERVER_URL=https://gitlab.example.com \
  -e PI_TRIGGER=/pi \
  pi-bridge
```

Optional environment variables (shown with their defaults):

```bash
  -e PI_MIN_ACCESS_LEVEL=30      # minimum GitLab access level allowed to trigger (30 = Developer)
  -e PI_POST_PLACEHOLDER=true    # set to "false" to skip posting the "working on it" note
  -e PORT=8080                   # listen port (match your -p mapping)
```

Health check: `GET /health` → `ok`.

## 4. Configure the project webhook

Project → Settings → Webhooks → **Add new webhook**:
- URL: `https://your-bridge-host/webhook`
- Secret token: the same value as `PI_WEBHOOK_SECRET`
- Trigger: **Comments** (Note events). Optionally **Confidential comments**.

## 5. Add the interactive job to `.gitlab-ci.yml`

```yaml
include:
  - component: $CI_SERVER_FQDN/your-group/pi-action/pi@main
    inputs:
      provider: anthropic
      model: claude-sonnet-4-5
      prompt_file: .gitlab/prompts/pi-assistant.md
```

The `pi-agent` job runs when the pipeline source is the trigger token
(interactive) **or** a merge request event (non-interactive).

## Security notes

- The bridge enforces a minimum access level (default 30 = Developer) via
  `PI_MIN_ACCESS_LEVEL`.
- The webhook secret is verified on every request (`X-Gitlab-Token`).
- The PAT must be kept secret; scope it to the single project where possible.
