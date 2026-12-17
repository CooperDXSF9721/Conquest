# Setting up Online Co-op with Firebase

Single player and same-device co-op (several tabs) work with no setup at all.
To play with friends over the internet, the game needs a tiny realtime server.
We use **Firebase Realtime Database** on the free *Spark* plan. It takes about 10 minutes.

## How it works

One player (the **host**) runs the actual game simulation in their browser.
Everyone else sends their orders to Firebase, the host applies them, and the host
streams the world state back about five times a second. Firebase is only a relay;
there is no server code to write or deploy.

```
 Friend's browser ──orders──▶  Firebase  ──orders──▶  Host's browser (runs the game)
 Friend's browser ◀──state───  Firebase  ◀──state───  Host's browser
```

## 1. Create a Firebase project

1. Go to <https://console.firebase.google.com> and sign in with a Google account.
2. Click **Create a project** (or **Add project**). Name it, e.g. `conquest-game`.
3. Google Analytics is not needed. You can turn it off.
4. Wait for the project to be created, then click **Continue**.

## 2. Turn on anonymous sign-in

Players don't make accounts. Each browser gets a random anonymous ID, which is what
the security rules check.

1. In the left menu open **Build → Authentication** and click **Get started**.
2. Open the **Sign-in method** tab.
3. Choose **Anonymous**, switch it **on**, and click **Save**.

## 3. Create the Realtime Database

1. In the left menu open **Build → Realtime Database** and click **Create Database**.
2. Pick the location closest to you and your friends.
3. Choose **Start in locked mode** and click **Enable**. (We'll add proper rules next.)
4. Copy the database URL shown at the top of the **Data** tab. It looks like
   `https://conquest-game-default-rtdb.firebaseio.com` (or `...firebasedatabase.app` in Europe/Asia).

## 4. Paste the security rules

1. Still in **Realtime Database**, open the **Rules** tab.
2. Delete everything there and paste the contents of [`database.rules.json`](../database.rules.json) from this repo.
3. Click **Publish**.

What the rules do:

* Only signed-in (anonymous) players can read or write.
* Only the room's host can change the room settings or publish the game state.
* Each player can only write their own lobby entry and can only send orders in their own name.
* Orders and state have size limits so nobody can flood the database.

## 5. Register the web app and copy the config

1. Click the gear icon next to **Project Overview → Project settings**.
2. Under **Your apps**, click the **Web** icon (`</>`).
3. Give it a nickname (e.g. `conquest-web`). You do **not** need Firebase Hosting. Click **Register app**.
4. Firebase shows a `firebaseConfig` object. Copy these values into
   [`js/firebase-config.js`](../js/firebase-config.js):

```js
export const firebaseConfig = {
  apiKey: 'AIza...',
  authDomain: 'conquest-game.firebaseapp.com',
  databaseURL: 'https://conquest-game-default-rtdb.firebaseio.com',
  projectId: 'conquest-game',
  appId: '1:1234567890:web:abc123',
};
```

> If the snippet Firebase shows has no `databaseURL`, add it yourself using the URL from step 3.

These values are **not secret**. Firebase web config is designed to live in public
front-end code; the security rules from step 4 are what protect your database.

## 6. Put the game online

The game is a static website, so GitHub Pages can host it for free:

1. Commit and push the updated `js/firebase-config.js`.
2. On GitHub open the repo's **Settings → Pages**.
3. Under **Build and deployment** pick **Deploy from a branch**, branch `main`, folder `/ (root)`, and **Save**.
4. After a minute your game is live at `https://<your-github-name>.github.io/Conquest/`.
5. Back in Firebase, open **Authentication → Settings → Authorized domains** and click
   **Add domain**: `<your-github-name>.github.io`. (`localhost` is already allowed for testing.)

## 7. Play

1. Open the game and click **🌐 Online Co-op → Create a room**.
2. Click **Copy invite link** and send it to your friends (or just tell them the 5-letter code).
3. Everyone picks a nation and a role:
   * **Same nation** → you share one government. The Head of State handles diplomacy and state
     powers, the General commands the military, the Minister of Economy runs the treasury and upgrades.
   * **Different nations** → each of you leads your own country, and in Co-op mode your nations
     start as permanent allies. In Versus mode you are rivals.
4. The host clicks **Start Conquest**.

If someone's browser refreshes mid-game they can rejoin with the same link; Firebase
remembers their anonymous ID so they get their seat back.

## Testing locally

ES modules don't load from `file://`, so serve the folder:

```bash
npx serve .          # or: python3 -m http.server 8080
```

Then open <http://localhost:3000> (or `:8080`). Open a second browser window (or an incognito
window, so it gets its own anonymous ID) to play against yourself.

## Free-tier limits

The Spark plan allows 100 simultaneous connections, 1 GB stored and 10 GB downloaded per month.
The host streams roughly 30 KB/s to each guest, so a 4-player game uses about 300 MB an hour
and the free 10 GB covers around 30 hours of 4-player games a month. Old rooms are small; you can delete the `rooms` node in the
**Data** tab whenever you like to tidy up.

## Troubleshooting

| Problem | Fix |
| --- | --- |
| "Online co-op is not set up yet" | `apiKey` or `databaseURL` is empty in `js/firebase-config.js`. |
| `auth/operation-not-allowed` | Anonymous sign-in isn't enabled (step 2). |
| `auth/unauthorized-domain` | Add your site's domain under Authorized domains (step 6.5). |
| `PERMISSION_DENIED` | The rules from step 4 weren't published, or the room was created by someone else. |
| "Room not found" | Check the code. Rooms live as long as the database entry exists. |
| Guests freeze / "No updates from the host" | The host closed their tab or lost connection. Their browser runs the game, so it needs to stay open. |
| Firebase SDK fails to load | Check `FIREBASE_SDK_VERSION` in `js/firebase-config.js` against <https://firebase.google.com/support/release-notes/js>. |
