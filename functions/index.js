import { defineSecret } from 'firebase-functions/params';
import { onCall, HttpsError } from 'firebase-functions/v2/https';
import admin from 'firebase-admin';

admin.initializeApp();
const db = admin.firestore();

// Simple hash function for 4-digit PIN (not security-critical, just obfuscation)
// The real security is that this hash lives server-side, not in the client
async function hashPin(pin) {
  const encoder = new TextEncoder();
  const data = encoder.encode(pin + 'umpire-salt-2026');
  const hashBuffer = await crypto.subtle.digest('SHA-256', data);
  const hashArray = Array.from(new Uint8Array(hashBuffer));
  return hashArray.map(b => b.toString(16).padStart(2, '0')).join('');
}

/**
 * Create a new match with a server-side PIN.
 * Called by the match creator when starting a new game.
 */
export const createMatch = onCall(async (request) => {
  const { roomCode, umpirePin, rules } = request.data;

  if (!roomCode || !umpirePin) {
    throw new HttpsError('invalid-argument', 'Room code and PIN are required');
  }

  if (umpirePin.length !== 4 || !/^\d{4}$/.test(umpirePin)) {
    throw new HttpsError('invalid-argument', 'PIN must be exactly 4 digits');
  }

  const pinHash = await hashPin(umpirePin);
  const matchId = `match-${roomCode.toLowerCase()}`;

  const matchDoc = {
    matchId,
    roomCode,
    umpirePinHash: pinHash,
    currentInnings: 1,
    status: 'LIVE',
    currentUmpire: null,
    blockedDevices: [],
    rules: rules || {
      targetWickets: 6,
      totalOvers: 8,
      wideRebowl: true,
      wideRuns: 0,
      legNoBallFreeHit: true,
    },
    scoreboard: {
      totalRuns: 0,
      wicketsLost: 0,
      currentOverIndex: 0,
      currentBallInOver: 0,
      freeHitActive: false,
    },
    createdAt: admin.firestore.FieldValue.serverTimestamp(),
    statusHistory: ['LIVE'],
  };

  await db.collection('matches').doc(matchId).set(matchDoc);

  return { matchId, roomCode };
});

/**
 * Verify PIN and grant umpire access.
 * Called when the first umpire enters the PIN to unlock scoring.
 */
export const verifyPin = onCall(async (request) => {
  const { matchId, pin, deviceId, umpireName } = request.data;

  if (!matchId || !pin || !deviceId) {
    throw new HttpsError('invalid-argument', 'matchId, pin, and deviceId are required');
  }

  const matchRef = db.collection('matches').doc(matchId);
  const matchDoc = await matchRef.get();

  if (!matchDoc.exists) {
    throw new HttpsError('not-found', 'Match not found');
  }

  const match = matchDoc.data();

  // Check if device is blocked
  const blocked = match.blockedDevices?.find(d => d.deviceId === deviceId);
  if (blocked) {
    throw new HttpsError('permission-denied', 'This device is blocked from umpiring this match');
  }

  // Verify PIN
  const pinHash = await hashPin(pin);
  if (pinHash !== match.umpirePinHash) {
    throw new HttpsError('permission-denied', 'Invalid PIN');
  }

  // Grant umpire access
  await matchRef.update({
    currentUmpire: {
      name: umpireName || 'Umpire',
      deviceId,
      since: admin.firestore.FieldValue.serverTimestamp(),
    },
  });

  // Log the event
  await matchRef.collection('audit_logs').add({
    timestamp: admin.firestore.FieldValue.serverTimestamp(),
    deviceId,
    umpireName: umpireName || 'Umpire',
    actionType: 'UMPIRE_UNLOCK',
    description: `${umpireName || 'Umpire'} (${deviceId}) unlocked umpire access via PIN.`,
  });

  return { success: true, matchId };
});

/**
 * Approve a handoff request — transfer umpire control to a new device.
 * Must be called by the current umpire.
 */
export const approveHandoff = onCall(async (request) => {
  const { matchId, requestId, currentUmpireDeviceId } = request.data;

  const matchRef = db.collection('matches').doc(matchId);
  const matchDoc = await matchRef.get();
  const match = matchDoc.data();

  // Verify caller is the current umpire
  if (match.currentUmpire?.deviceId !== currentUmpireDeviceId) {
    throw new HttpsError('permission-denied', 'Only the current umpire can approve handoffs');
  }

  // Get the request
  const requestRef = matchRef.collection('handoff_requests').doc(requestId);
  const requestDoc = await requestRef.get();

  if (!requestDoc.exists) {
    throw new HttpsError('not-found', 'Handoff request not found');
  }

  const handoffReq = requestDoc.data();
  if (handoffReq.status !== 'PENDING') {
    throw new HttpsError('failed-precondition', 'Request is no longer pending');
  }

  // Perform the handoff
  const outgoingUmpire = match.currentUmpire;
  const incomingUmpire = {
    name: handoffReq.requesterName,
    deviceId: handoffReq.requesterDeviceId,
    since: admin.firestore.FieldValue.serverTimestamp(),
  };

  await matchRef.update({
    currentUmpire: incomingUmpire,
  });

  // Update the request status
  await requestRef.update({
    status: 'APPROVED',
    resolvedAt: admin.firestore.FieldValue.serverTimestamp(),
    resolvedBy: currentUmpireDeviceId,
  });

  // Log the handoff event with full match state
  const scoreboard = match.scoreboard;
  await matchRef.collection('audit_logs').add({
    timestamp: admin.firestore.FieldValue.serverTimestamp(),
    deviceId: currentUmpireDeviceId,
    umpireName: outgoingUmpire.name,
    actionType: 'UMPIRE_HANDOVER',
    outgoingUmpire: {
      name: outgoingUmpire.name,
      deviceId: outgoingUmpire.deviceId,
    },
    incomingUmpire: {
      name: incomingUmpire.name,
      deviceId: incomingUmpire.deviceId,
    },
    matchStateAtHandoff: {
      innings: match.currentInnings,
      score: `${scoreboard.totalRuns}/${scoreboard.wicketsLost}`,
      overs: `${scoreboard.currentOverIndex}.${scoreboard.currentBallInOver}`,
    },
    description: `${outgoingUmpire.name} handed over umpire control to ${incomingUmpire.name} at ${scoreboard.totalRuns}/${scoreboard.wicketsLost} in ${scoreboard.currentOverIndex}.${scoreboard.currentBallInOver} overs.`,
  });

  return { success: true };
});

/**
 * Block a device from requesting umpire access.
 * Must be called by the current umpire.
 */
export const blockDevice = onCall(async (request) => {
  const { matchId, targetDeviceId, currentUmpireDeviceId } = request.data;

  const matchRef = db.collection('matches').doc(matchId);
  const matchDoc = await matchRef.get();
  const match = matchDoc.data();

  if (match.currentUmpire?.deviceId !== currentUmpireDeviceId) {
    throw new HttpsError('permission-denied', 'Only the current umpire can block devices');
  }

  await matchRef.update({
    blockedDevices: admin.firestore.FieldValue.arrayUnion({
      deviceId: targetDeviceId,
      blockedAt: admin.firestore.FieldValue.serverTimestamp(),
      blockedBy: currentUmpireDeviceId,
    }),
  });

  return { success: true };
});

/**
 * Unblock a previously blocked device.
 * Must be called by the current umpire.
 */
export const unblockDevice = onCall(async (request) => {
  const { matchId, targetDeviceId, currentUmpireDeviceId } = request.data;

  const matchRef = db.collection('matches').doc(matchId);
  const matchDoc = await matchRef.get();
  const match = matchDoc.data();

  if (match.currentUmpire?.deviceId !== currentUmpireDeviceId) {
    throw new HttpsError('permission-denied', 'Only the current umpire can unblock devices');
  }

  const filtered = (match.blockedDevices || []).filter(d => d.deviceId !== targetDeviceId);
  await matchRef.update({ blockedDevices: filtered });

  return { success: true };
});
