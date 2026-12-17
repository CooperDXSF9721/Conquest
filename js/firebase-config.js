// ---------------------------------------------------------------------------
// Firebase settings for Online Co-op.
//
// 1. Follow docs/FIREBASE_SETUP.md to create a free Firebase project.
// 2. Paste the config object Firebase gives you below.
// 3. Commit and push. Online Co-op lights up on the main menu.
//
// These values are not secrets: Firebase web config is meant to be public.
// Access is controlled by the database rules in database.rules.json.
// ---------------------------------------------------------------------------

export const firebaseConfig = {
  apiKey: '',
  authDomain: '',
  databaseURL: '', // e.g. https://your-project-default-rtdb.firebaseio.com
  projectId: '',
  appId: '',
};

// Version of the Firebase JS SDK loaded from Google's CDN (www.gstatic.com).
export const FIREBASE_SDK_VERSION = '13.5.1';

export const isFirebaseConfigured = () => Boolean(firebaseConfig.apiKey && firebaseConfig.databaseURL);
