# Git Info: setup, backup and rollback

Git Info turns verified production deployments into completed tasks in My Tasks.
It is off until an administrator or Operations switches it on in **Git Info → Settings**.

It only writes to its own `git_*` collections. No existing record is changed and
there is no migration to run.

## 1. Back up the database

On the VPS, before the release that contains Git Info:

```bash
cd /opt/drawlead/deploy
docker compose --env-file .env exec -T mongo bash -c '
  mongodump --username "$MONGO_INITDB_ROOT_USERNAME" --password "$MONGO_INITDB_ROOT_PASSWORD" \
    --authenticationDatabase admin --db "$MONGO_INITDB_DATABASE" \
    --gzip --archive=/backup/before-git-info-$(date +%F).gz'
ls -lh backup/
```

Check that the file is there and isn't empty, then copy it off the server.

## 2. Create the GitHub App

GitHub → your organisation → Settings → Developer settings → GitHub Apps → New GitHub App.

| Field | Value |
|---|---|
| Homepage URL | `https://os.drawlead.com` |
| Callback URL | `https://os.drawlead.com/git-info/callback` |
| Expire user authorization tokens | On |
| Request user authorization during installation | Off |
| Webhook | Active, URL `https://os.drawlead.com/api/git-info/webhook` |
| Webhook secret | The `GITHUB_WEBHOOK_SECRET` value from step 3 |
| Repository permissions, all **read-only** | Metadata, Contents, Actions, Deployments, Pull requests |
| Subscribe to events | Workflow run, Deployment status |
| Where can this app be installed? | Any account (needed for personal and client accounts) |

Then generate a client secret, and note the client ID and the app's slug (the last
part of its public link, `github.com/apps/<slug>`).

## 3. Add the server settings

Add these to `/opt/drawlead/deploy/.env` on the VPS. Never commit them.

```bash
GITHUB_APP_CLIENT_ID=
GITHUB_APP_CLIENT_SECRET=
GITHUB_APP_SLUG=
GITHUB_WEBHOOK_SECRET=     # openssl rand -hex 32
GIT_TOKEN_ENC_KEY=         # openssl rand -base64 32 | tr '+/' '-_'
GIT_PUBLIC_URL=https://os.drawlead.com
```

Keep a safe copy of `GIT_TOKEN_ENC_KEY`. If it is lost or changed, every employee has
to connect GitHub again. Tasks that were already imported are not affected.

If you add these before the release, the deployment loads them. If you add them later,
restart the backend on its current image:

```bash
cd /opt/drawlead/deploy
export BACKEND_IMAGE=$(docker inspect -f '{{.Config.Image}}' drawlead_backend)
docker compose --env-file .env up -d --no-build --no-deps backend
```

This is a short restart of the whole OS backend, so do it at a quiet time.

## 4. Switch it on, starting small

1. As an administrator or Operations, open **Git Info → Settings** and switch on **Git Info**.
   Decide on **AI summaries** at the same time: when on, commit messages, pull request
   text and file names go to the AI provider the OS already uses.
2. Have one employee connect their account under **GitHub Accounts**, then use
   **Choose repositories on GitHub** to install the app on the repositories they need.
3. Under **Repositories**, set up one repository: its project, and the job or
   environment that proves a production deployment. Pick the deploy job, not the build.
4. Check the result in **Deployment History**, **Sync History** (including *Needs
   review*) and My Tasks before adding more people.

Every developer has to connect their own GitHub account. Work by anyone who hasn't is
listed under *Needs review* and never becomes someone else's task.

## 5. Repositories without the app (optional)

Add this to the project's own workflow, after its deploy job:

```yaml
  drawlead-os:
    needs: deploy
    permissions:
      id-token: write
    uses: drawleados-dotcom/drawleados/.github/workflows/drawlead-os-sync.yml@main
    with:
      health_url: https://client-site.example/health   # optional
```

There is no secret to copy. If this repository is private, GitHub only lets other
repositories use the workflow when Settings → Actions → General → Access allows it, and
never for repositories owned by another account. Those need the app instead.

## 6. Rollback

Use the first step that solves the problem.

1. **Switch Git Info off** in Settings. Takes effect without a deployment: syncing
   stops and imported tasks leave My Tasks. The data is kept and comes back when it is
   switched on again. Work deployed while it was off is not imported automatically;
   use **Rescan** for that.
2. **Remove the code.** Revert the merge commit on `main` and push. The normal
   deployment then puts the previous version back. The `git_*` collections can stay;
   nothing else reads them.
3. **Restore the backup** only if existing data was damaged, which Git Info should
   never cause. A restore **loses everything saved since the backup**, including
   attendance and tasks, so agree on it first:

   ```bash
   cd /opt/drawlead/deploy
   docker compose --env-file .env stop backend
   docker compose --env-file .env exec -T mongo bash -c '
     mongorestore --username "$MONGO_INITDB_ROOT_USERNAME" --password "$MONGO_INITDB_ROOT_PASSWORD" \
       --authenticationDatabase admin --drop --gzip \
       --nsInclude "$MONGO_INITDB_DATABASE.*" --archive=/backup/before-git-info-YYYY-MM-DD.gz'
   docker compose --env-file .env start backend
   ```

To cut off GitHub access completely, also suspend or delete the GitHub App.

## Tests

`backend/tests/test_git_info.py` runs against a simulated GitHub and a throwaway
database on a local MongoDB:

```bash
cd backend
GIT_INFO_TEST_MONGO=mongodb://127.0.0.1:27017 python -m pytest tests/test_git_info.py
```
