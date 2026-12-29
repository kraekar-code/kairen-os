# Troubleshooting

## Sign-in

| What you see | What to do |
| --- | --- |
| "Signing in is not configured yet" | Set the variables the message names. Restart `npm run dev`, or redeploy, after adding them. |
| "This Google account is not authorized to access Kairen" | Add the address to `KAIREN_ALLOWED_EMAILS`. |
| "This GitHub account has no invitation to this Kairen" | A host invites the GitHub username: account menu, People. Hosts themselves are named in `KAIREN_HOSTS`. |
| GitHub says the `redirect_uri` is not associated with this application | Add the exact address, `https://<your site>/api/auth/callback/github`, to the GitHub App's callback URLs. |
| Kairen refuses a repository after you changed your GitHub username | Sign out, then sign in again: Kairen then reads the new one. |
| Google's `redirect_uri_mismatch` | Add the exact address, `https://<your site>/api/auth/callback/google`, to the OAuth client. Preview deployments have their own address. |
| Google says the app is being tested | Add the address as a test user on the consent screen, or publish the app. |

## Deployment

| What you see | What to do |
| --- | --- |
| Vercel refuses the deployment: "Hobby accounts are limited to daily cron jobs" | A schedule in `vercel.json` runs more than once a day. Remove it, or move to Pro. |
| Kairen's own deployment is "Blocked" | Vercel does not accept the last commit's author. Make a commit that changes a file, with your GitHub account's email, and push it. |
| A preview deployment of one of your projects is "Blocked" | Same cause, with the runner's commits. Set the runner repository's Actions variables `KAIREN_RUNNER_GIT_NAME` and `KAIREN_RUNNER_GIT_EMAIL` to a member of your Vercel team. |
| Your projects disappear after a while | The site has no database: set `DATABASE_URL`, then redeploy. |
| A new variable has no effect | Redeploy: a running deployment keeps the old ones. |

## Missions

| What you see | What to do |
| --- | --- |
| Missions finish, but nothing appears on GitHub | The agents are simulated: connect GitHub and a model ([Getting started](getting-started.md), part 2), then check on the **Agents** page that no seat is still on *Simulation*. |
| The runner repository "is public, and it must be private" | Use a private copy, not a fork. |
| The runner has no workflow, or a secret is missing | Push the workflows to the runner repository's `main`, and add the secret the message names. |
| A mission waits on your plan's usage limit | Once the limit resets, it goes on at the next scheduled call or when you open the project. Kairen does not switch to an API key by itself. |
| On the plan, a step does not end | Open the runner repository's **Actions** page and read the *Kairen answer* run. It must reach `KAIREN_PUBLIC_URL`: that address cannot sit behind Vercel's Deployment Protection. |
| Nothing moves while Kairen is closed | Set up a schedule ([Getting started](getting-started.md#step-6-let-missions-move-while-you-are-away), step 6). |

## AI connection and Veqi

| What you see | What to do |
| --- | --- |
| Kairen asks again for keys you entered | `AUTH_SECRET` changed, so the stored keys cannot be read. Enter them again. |
| A key entered in Kairen is not the one used | An environment variable wins over the screen. Remove it to use the screen. |
| Veqi asks for a key while missions run | Expected on the Claude plan: Veqi needs its own ([Veqi's keys](ai-connection.md#veqis-keys)). |
| The microphone does nothing | Dictation needs an OpenAI key, and the browser's permission on https or `localhost`. |

Still stuck? Open an issue with what you did and the server's log lines, without
tokens, emails or project names.
