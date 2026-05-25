import {
  createUserWithEmailAndPassword,
  signInWithEmailAndPassword,
  signOut,
  sendPasswordResetEmail,
  updateProfile,
} from 'firebase/auth';
import { doc, setDoc, serverTimestamp, getDoc } from 'firebase/firestore';
import { auth, db } from '../firebase';
import { DEFAULT_THEME } from '../utils/themes';
import { getServerByDomain, createServer, createChannel } from './firestore.service';

export async function registerWithEmail(email, password, username) {
  // Ensure username is unique before creating the account
  const usernameRef  = doc(db, 'usernames', username.toLowerCase());
  const usernameSnap = await getDoc(usernameRef);
  if (usernameSnap.exists()) {
    throw new Error('Username is already taken. Please choose another.');
  }

  const credential = await createUserWithEmailAndPassword(auth, email, password);
  const { uid } = credential.user;

  await updateProfile(credential.user, { displayName: username });

  await setDoc(doc(db, 'users', uid), {
    uid,
    username,
    email:          email.toLowerCase(),
    pfpURL:         null,
    hoverBgURL:     null,
    bio:            '',
    points:         0,
    messageCount:   0,
    currentTheme:   DEFAULT_THEME,
    unlockedThemes: [DEFAULT_THEME, 'light-default'],
    achievements:   [],
    isOnline:       true,
    lastSeen:       serverTimestamp(),
    createdAt:      serverTimestamp(),
  });

  await setDoc(usernameRef, { uid });

  // First user to register becomes the server admin — auto-creates the server
  const domain   = window.location.hostname;
  const existing = await getServerByDomain(domain);
  if (!existing) {
    const server = await createServer({ domain, name: 'Nexus Chat', ownerId: uid });
    await createChannel({ serverId: server.serverId, name: 'general',    type: 'text'  });
    await createChannel({ serverId: server.serverId, name: 'voice-chat', type: 'voice' });
  }

  return credential.user;
}

export async function loginWithEmail(email, password) {
  const credential = await signInWithEmailAndPassword(auth, email, password);
  await setDoc(
    doc(db, 'users', credential.user.uid),
    { isOnline: true, lastSeen: serverTimestamp() },
    { merge: true },
  );
  return credential.user;
}

export async function logout() {
  if (auth.currentUser) {
    await setDoc(
      doc(db, 'users', auth.currentUser.uid),
      { isOnline: false, lastSeen: serverTimestamp() },
      { merge: true },
    );
  }
  await signOut(auth);
}

export async function resetPassword(email) {
  await sendPasswordResetEmail(auth, email);
}
