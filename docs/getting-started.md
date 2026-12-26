# Getting started

Two parts. The first runs Kairen on your computer with simulated agents, to
see how it works: nothing real is built and no model is paid. The second puts
it online with real agents.

## 1. Try it on your computer

You need [Node.js](https://nodejs.org) 22, Git and a Google account.

1. Get the code, with the address under this repository's **Code** button:

   ```bash
   git clone <address of this repository> kairen
   ```

   ```bash
   cd kairen && npm ci && cp .env.example .env.local
   ```

2. Create the Google sign-in, in the
   [Google Cloud console](https://console.cloud.google.com/apis/credentials):
   a project, its consent screen (*External*; add yourself as a test user),
   then **Create credentials → OAuth client ID → Web application** with this
   authorized redirect URI:

   ```text
   http://localhost:3000/api/auth/callback/google
   ```

3. In `.env.local`, fill in the first section: the client's ID and secret, your
   Google address in `KAIREN_ALLOWED_EMAILS`, and in `AUTH_SECRET` the value
   this prints:

   ```bash
   openssl rand -base64 32
   ```

4. Start Kairen, open <http://localhost:3000> and sign in:

   ```bash
   npm run dev
   ```

5. Create a project without a repository, then a mission such as "Add a
   contact page". The simulated agents specify, build and review it in about a
   minute, then it waits for you: press **Merge** on its page. Your data is in
   `.kairen/`; delete that folder to start again.

## 2. Put it online with real agents

| You need | What for | Price |
| --- | --- | --- |
| GitHub | Your projects, and the machines that run the agents | Free, with a monthly allowance of Actions minutes on private repositories |
| [Vercel](https://vercel.com) | Hosting Kairen | Hobby is enough to start (personal, non-commercial use); Pro runs the schedule often |
| [Neon](https://neon.tech) | The database | Free plan to start |
| A Claude Pro or Max plan, **or** an Anthropic API key | The agents. An OpenAI key can be added for its models, but alone it cannot run the Developer on Kairen's runner | Your plan, or by use |
| An OpenAI or Anthropic API key | Veqi, optional | By use |

Kairen can run on another host with Node.js 22 (`npm run build`, then
`npm start`), behind https. This guide uses Vercel.

### Step 1: your private copy

Your copy also runs the agents, and its Actions pages show your projects'
names and summaries of their work. It must be **private**. A fork of a public
repository cannot be, so make a copy:

1. On GitHub, create a **private** and empty repository, for example
   `kairen`.
2. In the folder of part 1:

   ```bash
   git remote rename origin upstream
   ```

   ```bash
   git remote add origin <address of your private repository>
   ```

3. Make a first commit of your own: change the title of `README.md`, for
   example. Vercel can refuse to deploy a private repository whose last commit
   comes from someone outside your account, so use an email address your GitHub
   account knows:

   ```bash
   git commit -am "My copy of Kairen"
   ```

   ```bash
   git push -u origin main
   ```

### Step 2: the database and the site

1. In Neon, create a project and copy its connection string.
2. In Vercel, **Add New → Project**, and import your private repository. Under
   **Environment Variables**, add the four of `.env.local`'s first section, and:
   - `DATABASE_URL`: Neon's connection string;
   - `CRON_SECRET`: another value from `openssl rand -base64 32`.
3. Deploy. Kairen creates its tables on the first visit.
4. In the Google OAuth client, add your site's redirect URI:

   ```text
   https://<your site>/api/auth/callback/google
   ```

5. Open the site and sign in.

### Step 3: GitHub

Create your own GitHub App, which Kairen acts through. The
[configuration guide](control-center/configuration.md#the-kairen-github-app-recommended)
lists its permissions. Install it on your private copy of Kairen **and** on
the repositories of your projects. Then, in Vercel, add:

- `KAIREN_GITHUB_APP_ID`;
- `KAIREN_GITHUB_APP_PRIVATE_KEY`: the content of the `.pem` file;
- `KAIREN_RUNNER_REPOSITORY`: your private copy, as `owner/name`.

In your private copy, **Settings → Secrets and variables → Actions**, add the
secrets `KAIREN_GITHUB_APP_ID` and `KAIREN_GITHUB_APP_PRIVATE_KEY` with the
same values: the runner uses them to push the agents' work.

Redeploy the site: Vercel gives new variables to new deployments only.

### Step 4: who pays for the agents

**With your Claude plan.** Create the token on your computer:

```bash
claude setup-token
```

Save it as the secret `CLAUDE_CODE_OAUTH_TOKEN` of your private copy, never in
Kairen. Then, in Kairen, **Settings → AI connection → Claude plan**. Kairen
checks the setup before it switches and says what is missing.

**With an API key.** Paste it in **Settings → AI connection**. The Developer
runs on GitHub, so also save an Anthropic key as the secret
`ANTHROPIC_API_KEY` of your private copy.

[AI connection](ai-connection.md) compares the two and says what to expect.

Then open the **Agents** page: no seat you want at work should still be on
*Simulation*. Seats keep what they had when a key comes from a Vercel variable;
choose their agent there.

### Step 5: Veqi

Optional. **On your Claude plan, check first that Settings → AI connection says,
under Missions, "They run on your Claude plan".** Until then, a key added here also pays for the missions.

Add an OpenAI key in **Settings → AI connection**, in Veqi's
section, then choose its model and its voice in **Veqi → Settings**. While your
missions run on your plan, this key serves only Veqi. Its voice speaks French
unless you speak English to it.

### Step 6: let missions move while you are away

Kairen moves a mission when you open its project and when a run ends. The rest,
such as a merge waiting for CI, needs a schedule. `vercel.json` calls Kairen
**once a day**, the most Vercel's Hobby plan accepts.

- **On Vercel Pro**, replace `crons` in your copy's `vercel.json`:

  ```json
  "crons": [
    { "path": "/api/cron/recommendations", "schedule": "17 4 * * *" },
    { "path": "/api/cron/advance", "schedule": "*/10 * * * *" },
    { "path": "/api/cron/merge-queue", "schedule": "*/2 * * * *" }
  ]
  ```

- **On Hobby**, have an external scheduler call Kairen, as
  [Scheduled advance](control-center/configuration.md#scheduled-advance-missions-move-while-kairen-is-closed)
  describes. The GitHub workflow it also offers uses about 1,440 Actions minutes
  a month, out of the same allowance as your agents.

### Step 7: a first mission

1. Create a project with its GitHub repository, then **Test connection** in its
   settings.
2. Ask for something small, such as a change of text. Follow it on the mission's
   page up to the pull request, and read that pull request before you let Kairen
   merge.

## Update Kairen

```bash
git fetch upstream && git merge --no-ff upstream/main && git push origin main
```

Vercel deploys the push, and Kairen updates its tables by itself.
