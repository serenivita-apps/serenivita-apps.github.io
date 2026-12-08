// Accès Firebase (Auth + Firestore) du tableau de bord.
// Toutes les lectures et écritures passent par ce fichier : les règles Firestore
// existantes de Serenivita s'appliquent telles quelles (compte « aidant »).
import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import {
  getAuth, onAuthStateChanged, signInWithEmailAndPassword, signInWithPopup,
  GoogleAuthProvider, signOut as fbSignOut, sendPasswordResetEmail
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import {
  getFirestore, doc, getDoc, collection, query, where, getDocs, onSnapshot,
  writeBatch, arrayUnion, Timestamp
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { firebaseConfig } from "./config.js";

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getFirestore(app);

const toDate = (v) => (v && typeof v.toDate === "function" ? v.toDate() : v instanceof Date ? v : null);

function clean(data) {
  const out = { ...data };
  for (const k of Object.keys(out)) {
    const d = toDate(out[k]);
    if (d) out[k] = d;
  }
  return out;
}

export const isConfigured = !String(firebaseConfig.apiKey).includes("A_REMPLACER");

export function onAuth(cb) {
  return onAuthStateChanged(auth, (u) => cb(u ? { uid: u.uid, email: u.email || "" } : null));
}
export const signInEmail = (email, password) => signInWithEmailAndPassword(auth, email, password);
export const signInGoogle = () => signInWithPopup(auth, new GoogleAuthProvider());
export const resetPassword = (email) => sendPasswordResetEmail(auth, email);
export const signOut = () => fbSignOut(auth);

export async function getUser(uid) {
  const snap = await getDoc(doc(db, "users", uid));
  return snap.exists() ? { id: snap.id, ...clean(snap.data()) } : null;
}

export async function getMeds(ownerId) {
  const snap = await getDocs(query(collection(db, "medications"), where("ownerId", "==", ownerId)));
  return snap.docs.map((d) => ({ id: d.id, ...clean(d.data()) }));
}

/** Écoute en direct les prises d'un médicament depuis une date. Retourne la fonction d'arrêt. */
export function watchLogs(medId, since, cb, onError) {
  const q = query(
    collection(db, "medications", medId, "logs"),
    where("timestamp", ">=", Timestamp.fromDate(since))
  );
  return onSnapshot(q, (snap) => cb(snap.docs.map((d) => ({ id: d.id, ...clean(d.data()) }))), onError);
}

export async function getLogs(medId, from, to) {
  const q = query(
    collection(db, "medications", medId, "logs"),
    where("timestamp", ">=", Timestamp.fromDate(from)),
    where("timestamp", "<", Timestamp.fromDate(to))
  );
  const snap = await getDocs(q);
  return snap.docs.map((d) => ({ id: d.id, ...clean(d.data()) }));
}

export async function getInviteCode(code) {
  const snap = await getDoc(doc(db, "inviteCodes", code));
  return snap.exists() ? clean(snap.data()) : null;
}

/** Même écriture que l'appli Android (CaregiverLinkScreen) : liaison dans les deux sens. */
export async function linkPatient(caregiverUid, patientUid, code) {
  const batch = writeBatch(db);
  batch.update(doc(db, "users", caregiverUid), {
    linkedUsers: arrayUnion(patientUid),
    lastLinkedPatientUid: patientUid,
    lastLinkInviteCode: code
  });
  batch.update(doc(db, "users", patientUid), {
    linkedUsers: arrayUnion(caregiverUid),
    lastLinkedCaregiverUid: caregiverUid,
    lastLinkInviteCode: code
  });
  await batch.commit();
}
