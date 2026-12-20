import { initializeApp, getApps } from 'firebase/app';
import { connectAuthEmulator, getAuth, GoogleAuthProvider } from 'firebase/auth';
import firebaseConfig from '../../firebase-applet-config.json';

const app = getApps().length ? getApps()[0] : initializeApp(firebaseConfig);
export const auth = getAuth(app);
export const googleAuthProvider = new GoogleAuthProvider();

// Local browser tests set this to use the Firebase Auth emulator instead of
// Google. Production builds leave the variable unset.
const authEmulatorUrl = process.env.NEXT_PUBLIC_FIREBASE_AUTH_EMULATOR_HOST?.trim();
if (authEmulatorUrl && typeof window !== 'undefined' && !auth.emulatorConfig) {
  connectAuthEmulator(auth, authEmulatorUrl, { disableWarnings: true });
}
