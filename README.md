# Family Bank (read-only, Plaid)

Shows each person's own Arvest account balance and transactions. Parents can switch between family members. Nothing here can move money.

## Setup (on a computer with Node 20.6+)

1. `npm install`
2. `npm run init` creates `.env`. Open it and paste your Plaid **client ID** and **Production secret** after the = signs.
3. `npm run link` then open http://localhost:8080 and connect Arvest. **Do this once only**; each link uses one of your 10 free Plaid connections, and removing one does not free the slot. The access token is saved into `.env` automatically.
4. `npm run accounts` lists every account with its id. Note which id belongs to whom.
5. Add people (you'll be asked for a passcode, 6+ characters):
   - `npm run adduser -- dad parent ACCOUNT_ID`
   - `npm run adduser -- emma child ACCOUNT_ID`
   - `npm run adduser -- sam child ACCOUNT_ID`
6. `npm start`, then open http://localhost:3000

## Safety
- `.env` holds your bank access. Never share it, commit it, or paste it anywhere.
- Children only ever receive their own account's data. Parents can view anyone's.
- Balances are cached 5 minutes and nothing bank-related is stored in the phone's cache.
- 5 wrong passcodes locks that name for 15 minutes.
- If Arvest does not provide transactions to Plaid, the app still shows balances and says transactions are unavailable.

## Putting it on phones
Host it over HTTPS (set `NODE_ENV=production`), then on each phone open the address:
- Android (Chrome): menu > Add to Home screen / Install app.
- iPhone (Safari): Share > Add to Home Screen.
On a host with no saved disk (Render free), set these as host secrets instead of `.env`:
`PLAID_CLIENT_ID`, `PLAID_SECRET`, `PLAID_ENV`, `PLAID_ACCESS_TOKEN`, `SESSION_SECRET`, and `USERS_JSON` (the contents of `data/users.json` on one line).
