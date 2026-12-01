# JAY Social Media Robot

A web + Windows desktop dashboard for connecting Facebook through official Meta OAuth, managing authorized Pages, and scheduling Page posts.

## Supported scope
- Official Facebook Login / OAuth (no Facebook password collection).\n- Separate Facebook browser window: Electron uses a persistent isolated browser session for direct login on facebook.com; the web app opens Facebook in a new tab.
- Lists Pages the signed-in person is allowed to manage.
- Schedules text posts to those Pages and publishes them from the server.
- Displays queue status and errors.
- Windows desktop wrapper (Electron) opens the deployed web app.
- Friend requests and arbitrary personal-profile follows are **not automated**. Meta does not expose a supported general-purpose API for those actions. Use Facebook's own interface for them.

## Requirements
- Node.js 20 or newer
- A Meta developer account and Meta app
- A public HTTPS URL for production
- A persistent Render disk and an always-on Render service for reliable minute-by-minute scheduling

## Local setup
1. Copy `.env.example` to `.env`.
2. Set `SESSION_SECRET` to a long random secret.
3. Set `TOKEN_ENCRYPTION_KEY` to exactly 64 hexadecimal characters (32 random bytes). Example generation with Node:
   `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`
4. Create a Meta app at https://developers.facebook.com/ and configure Facebook Login.
5. Add `http://localhost:10000/auth/facebook/callback` as a Valid OAuth Redirect URI.
6. Add your Meta App ID and App Secret to `.env`.
7. Run:
   ```bash
   npm install
   npm start
   ```
8. Open http://localhost:10000 and choose Connect Facebook.

## Meta app configuration
- Add the Facebook Login product.
- Set the Valid OAuth Redirect URI to exactly `${BASE_URL}/auth/facebook/callback`.
- Request only the permissions needed: `public_profile`, `pages_show_list`, `pages_manage_posts`, `pages_read_engagement`.
- The app may need to be switched to Live and permissions may require Meta App Review / Business Verification before people outside app roles can use it.
- The person authorizing must have the appropriate Page task/access (including ability to create content).
- Meta may change permission, review, token lifetime, API version, or eligibility requirements. Check current Meta documentation before launch.

## Render deployment
1. Push this project to a private GitHub repository.
2. In Render choose **New > Blueprint** and select the repository, or create a Node Web Service manually.
3. Use `npm install` as Build Command and `npm start` as Start Command.
4. Attach a persistent disk mounted at `/opt/render/project/src/data`.
5. Set `DATA_DIR=/opt/render/project/src/data`.
6. Set `NODE_ENV=production`.
7. Set `BASE_URL` to your final HTTPS Render URL, e.g. `https://jay-social-media-robot.onrender.com`.
8. Set `META_APP_ID`, `META_APP_SECRET`, `SESSION_SECRET`, and `TOKEN_ENCRYPTION_KEY` as secret environment variables. Generate the last two independently; encryption key must be 64 hex characters.
9. Add `${BASE_URL}/auth/facebook/callback` to Meta's Valid OAuth Redirect URIs.
10. Deploy and open `/health` to verify the service.

**Scheduling reliability:** Do not use a sleeping/free instance for time-critical scheduled publishing. The scheduler runs inside the web process once per minute, so use an always-on instance. A persistent disk preserves the SQLite database across deploys/restarts. Back up the disk and protect access to Render environment variables.

## Windows desktop build
The Electron app is a desktop shell around the hosted web app, with a separate persistent Facebook browser window. Log in directly on facebook.com in that window; JAY does not read your password or automate clicks.
1. Set `JAY_APP_URL` to your deployed HTTPS URL (PowerShell):
   `$env:JAY_APP_URL="https://YOUR-RENDER-URL"`
2. Run `npm install`.
3. Run `npm run desktop` to test.
4. Run `npm run desktop:build` to produce a Windows installer under `dist/`.

The desktop shell uses the same hosted account and data; it does not run a separate scheduler. The Facebook browser window keeps its own persistent Electron session (persist:jay-facebook), separate from the Meta OAuth connection.

## Security notes
- Never commit `.env`, access tokens, or database files.
- Use HTTPS in production.
- Use a unique strong `SESSION_SECRET` and a random 32-byte `TOKEN_ENCRYPTION_KEY`.
- Do not share your Meta App Secret or tokens.
- Disconnecting removes stored Facebook connections and Page tokens from the local database.
- Review Meta's current platform terms and app review requirements before production use.

## API endpoints
- `GET /health`
- `GET /api/status`
- `GET /auth/facebook`
- `GET /auth/facebook/callback`
- `POST /api/disconnect`
- `GET /api/posts`
- `POST /api/posts` with `{ "pageId": "...", "message": "...", "scheduledAt": 1760000000000 }`
- `DELETE /api/posts/:id`
- `GET /api/pages/:id/insights`

## Known first-release limits
- Text posts only; image/video uploads are not included in this first release.
- Insights are subject to Meta permission/metric availability.
- Target Finder opens Facebook people-search results using country and keyword terms; results and filtering are controlled by Facebook.
- Profile URLs can be saved to a persistent review queue. The user opens each real profile and manually performs any permitted friend/follow action.
- The tracker statuses are user-confirmed notes only; JAY does not verify these actions against Facebook or claim they were sent.
- Personal-profile friend-request and arbitrary-follow automation is intentionally not implemented.
- Meta can reject requests when app review, Page permissions, Page tasks, or token validity are insufficient.


## Personal profile review tracker (v1.1)

The Friend Tools section is a manual review and record-keeping workflow. It can open Facebook's own people search, accept and normalize supported Facebook profile URLs, reject common non-profile links, detect duplicate profile entries, filter the saved queue, and keep a timestamped status history. Statuses such as “Friend request sent” and “Following” require an explicit user confirmation after the user completes that action on Facebook.

JAY does not scrape Facebook users, send personal-profile friend requests, or automatically follow personal profiles. Meta does not provide a general-purpose supported API for those personal-profile actions. The Page publishing scheduler remains separate and uses authorized Page permissions.
