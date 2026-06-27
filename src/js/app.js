import { db, functions } from './firebase.js';
import {
  doc, getDoc, setDoc, updateDoc, collection, addDoc,
  onSnapshot, query, orderBy, serverTimestamp,
} from 'firebase/firestore';
import { httpsCallable } from 'firebase/functions';
import { getDeviceId } from './device.js';

const deviceId = getDeviceId();

// --- Cloud Functions ---
const createMatchFn = httpsCallable(functions, 'createMatch');
const verifyPinFn = httpsCallable(functions, 'verifyPin');
const approveHandoffFn = httpsCallable(functions, 'approveHandoff');
const blockDeviceFn = httpsCallable(functions, 'blockDevice');
const unblockDeviceFn = httpsCallable(functions, 'unblockDevice');

// --- Match State ---
let matchId = null;
let matchRef = null;
let unsubscribeMatch = null;
let unsubscribeOvers = null;
let unsubscribeAudit = null;
let isUmpire = false;

// --- DOM References ---
const els = {};

function initElements() {
  const ids = [
    'match-header', 'match-code', 'umpire-status', 'match-status',
    'setup-screen', 'pin-screen', 'scoring-screen',
    'room-code-input', 'umpire-pin-input', 'umpire-name-input',
    'create-match-btn', 'join-code-input', 'join-match-btn',
    'unlock-pin-input', 'unlock-btn',
    'innings-text', 'total-runs', 'total-wickets',
    'overs-display', 'total-overs', 'target-wickets',
    'free-hit-badge', 'current-over-balls',
    'umpire-controls', 'handoff-request-area',
    'undo-btn', 'wicket-btn', 'wide-btn', 'height-nb-btn', 'leg-nb-btn',
    'request-umpire-btn',
    'settings-toggle', 'settings-panel',
    'edit-overs', 'apply-overs-btn', 'edit-wickets', 'apply-wickets-btn',
    'handoff-management', 'pending-requests', 'blocked-devices-list',
    'start-second-innings-btn', 'undo-innings-btn', 'suspend-match-btn',
    'audit-toggle', 'audit-panel', 'audit-log-list',
    'wicket-modal', 'cancel-wicket-btn',
    'confirm-modal', 'confirm-title', 'confirm-message', 'confirm-yes-btn', 'confirm-no-btn',
  ];
  ids.forEach(id => { els[id] = document.getElementById(id); });
}

// --- Screen Navigation ---
function showScreen(screenId) {
  document.querySelectorAll('.screen').forEach(s => s.classList.remove('active'));
  document.getElementById(screenId).classList.add('active');
}

// --- Create Match ---
async function handleCreateMatch() {
  const roomCode = els['room-code-input'].value.trim().toUpperCase();
  const pin = els['umpire-pin-input'].value.trim();
  const name = els['umpire-name-input'].value.trim() || 'Umpire';

  if (!roomCode || !pin) return alert('Room code and PIN are required');
  if (pin.length !== 4 || !/^\d{4}$/.test(pin)) return alert('PIN must be 4 digits');

  try {
    const result = await createMatchFn({ roomCode, umpirePin: pin, rules: {} });
    matchId = result.data.matchId;

    // Save match to local storage for reconnection
    localStorage.setItem('umpire_current_match', matchId);
    localStorage.setItem('umpire_name', name);

    await joinMatch(matchId);

    // Auto-unlock for creator
    await handleUnlock(pin);
  } catch (err) {
    console.error('Create match error:', err);
    alert(err.message || 'Failed to create match');
  }
}

// --- Join Match ---
async function handleJoinMatch() {
  const roomCode = els['join-code-input'].value.trim().toUpperCase();
  if (!roomCode) return alert('Room code is required');

  const id = `match-${roomCode.toLowerCase()}`;
  const matchDoc = await getDoc(doc(db, 'matches', id));

  if (!matchDoc.exists()) return alert('Match not found. Check the room code.');

  await joinMatch(id);

  const match = matchDoc.data();
  if (match.currentUmpire?.deviceId === deviceId) {
    isUmpire = true;
  }

  updateUI(match);
}

async function joinMatch(id) {
  matchId = id;
  matchRef = doc(db, 'matches', id);

  // Listen to match document
  unsubscribeMatch = onSnapshot(matchRef, (snap) => {
    if (snap.exists()) {
      updateUI(snap.data());
    }
  });

  // Listen to current over deliveries
  listenToCurrentOver(0);

  // Listen to audit log
  listenToAuditLog();

  showScreen('scoring-screen');
}

// --- Unlock Umpire ---
async function handleUnlock(pin) {
  const unlockPin = pin || els['unlock-pin-input'].value.trim();
  const name = localStorage.getItem('umpire_name') || 'Umpire';

  if (!unlockPin || unlockPin.length !== 4) return alert('Enter a valid 4-digit PIN');

  try {
    await verifyPinFn({
      matchId,
      pin: unlockPin,
      deviceId,
      umpireName: name,
    });
    isUmpire = true;
    els['unlock-pin-input'].value = '';
    updateUI(null); // Will be called by snapshot
  } catch (err) {
    console.error('Unlock error:', err);
    alert(err.message || 'Invalid PIN');
  }
}

// --- Request Umpire Access ---
async function handleRequestUmpire() {
  const name = localStorage.getItem('umpire_name') || prompt('Enter your name:');
  if (!name) return;

  localStorage.setItem('umpire_name', name);

  try {
    await addDoc(collection(db, 'matches', matchId, 'handoff_requests'), {
      requesterName: name,
      requesterDeviceId: deviceId,
      status: 'PENDING',
      requestedAt: serverTimestamp(),
      resolvedAt: null,
      resolvedBy: null,
    });
    alert('Request sent! Wait for the current umpire to approve.');
  } catch (err) {
    console.error('Handoff request error:', err);
    alert('Failed to send request');
  }
}

// --- Score a Delivery ---
async function scoreDelivery(type, runs = 0, wicket = false, wicketRuns = 0) {
  if (!isUmpire) return;

  const matchSnap = await getDoc(matchRef);
  const match = matchSnap.data();
  const sb = match.scoreboard;

  const deliveryData = {
    deliveryNumber: sb.currentBallInOver + 1,
    type,
    runs: type === 'NORMAL' ? runs : (type === 'WICKET' ? wicketRuns : 0),
    wicket,
    wicketRuns,
    freeHitTriggered: type === 'LEG_NO_BALL',
    timestamp: serverTimestamp(),
    scoredBy: { name: localStorage.getItem('umpire_name') || 'Umpire', deviceId },
  };

  // Write delivery to current over subcollection
  const overRef = collection(db, 'matches', matchId, 'overs', `${sb.currentOverIndex}`, 'deliveries');
  await addDoc(overRef, deliveryData);

  // Update match scoreboard
  const updates = {};
  const isInvalidDelivery = ['WIDE', 'HEIGHT_NO_BALL', 'LEG_NO_BALL'].includes(type);

  if (!isInvalidDelivery) {
    updates['scoreboard.currentBallInOver'] = sb.currentBallInOver + 1;
  }

  if (type === 'NORMAL' || type === 'WICKET') {
    updates['scoreboard.totalRuns'] = sb.totalRuns + (type === 'WICKET' ? wicketRuns : runs);
  }

  if (wicket || type === 'WICKET') {
    updates['scoreboard.wicketsLost'] = sb.wicketsLost + 1;
  }

  // Free hit logic
  if (type === 'LEG_NO_BALL') {
    updates['scoreboard.freeHitActive'] = true;
  } else if (!isInvalidDelivery) {
    updates['scoreboard.freeHitActive'] = false;
  }

  // Check over completion (only valid deliveries count)
  if (!isInvalidDelivery && (sb.currentBallInOver + 1) >= 6) {
    // Complete current over, create over document
    const overDocRef = doc(db, 'matches', matchId, 'overs', `${sb.currentOverIndex}`);
    await setDoc(overDocRef, {
      overNumber: sb.currentOverIndex,
      isCompleted: true,
      completedAt: serverTimestamp(),
    }, { merge: true });

    updates['scoreboard.currentOverIndex'] = sb.currentOverIndex + 1;
    updates['scoreboard.currentBallInOver'] = 0;
  }

  await updateDoc(matchRef, updates);
}

// --- Undo Last Delivery ---
async function handleUndo() {
  if (!isUmpire) return;

  // TODO: Implement undo logic — remove last delivery, revert scoreboard
  // This requires reading the last delivery, computing the reverse delta,
  // and writing an audit log entry
  console.log('Undo not yet implemented');
}

// --- Listen to Current Over ---
function listenToCurrentOver(overIndex) {
  if (unsubscribeOvers) unsubscribeOvers();

  const deliveriesRef = collection(db, 'matches', matchId, 'overs', `${overIndex}`, 'deliveries');
  const q = query(deliveriesRef, orderBy('deliveryNumber'));

  unsubscribeOvers = onSnapshot(q, (snap) => {
    const balls = [];
    snap.forEach(d => balls.push(d.data()));
    renderCurrentOver(balls);
  });
}

// --- Listen to Audit Log ---
function listenToAuditLog() {
  if (unsubscribeAudit) unsubscribeAudit();

  const auditRef = collection(db, 'matches', matchId, 'audit_logs');
  const q = query(auditRef, orderBy('timestamp', 'desc'));

  unsubscribeAudit = onSnapshot(q, (snap) => {
    const entries = [];
    snap.forEach(d => entries.push(d.data()));
    renderAuditLog(entries);
  });
}

// --- Render Functions ---
function updateUI(match) {
  if (!match) return;

  const sb = match.scoreboard;
  isUmpire = match.currentUmpire?.deviceId === deviceId;

  // Header
  const roomCode = match.roomCode || matchId.replace('match-', '').toUpperCase();
  els['match-code'].textContent = roomCode;
  els['umpire-status'].textContent = isUmpire ? 'UNLOCKED' : 'LOCKED';
  els['umpire-status'].className = `umpire-status ${isUmpire ? 'unlocked' : 'locked'}`;
  els['match-status'].textContent = match.status;

  // Scoreboard
  els['innings-text'].textContent = `TEAM ${match.currentInnings} INNINGS`;
  els['total-runs'].textContent = sb.totalRuns;
  els['total-wickets'].textContent = sb.wicketsLost;
  els['overs-display'].textContent = `${sb.currentOverIndex}.${sb.currentBallInOver}`;
  els['total-overs'].textContent = match.rules.totalOvers;
  els['target-wickets'].textContent = match.rules.targetWickets;

  // Free hit
  els['free-hit-badge'].classList.toggle('hidden', !sb.freeHitActive);

  // Show umpire controls or handoff request
  els['umpire-controls'].classList.toggle('hidden', !isUmpire);
  els['handoff-request-area'].classList.toggle('hidden', isUmpire);
  els['undo-btn'].disabled = true; // TODO: enable when there's something to undo

  // Settings (only for umpire)
  els['handoff-management']?.classList.toggle('hidden', !isUmpire);
  if (isUmpire) {
    els['edit-overs'].value = match.rules.totalOvers;
    els['edit-wickets'].value = match.rules.targetWickets;
  }

  // Listen to current over if over index changed
  listenToCurrentOver(sb.currentOverIndex);
}

function renderCurrentOver(balls) {
  const container = els['current-over-balls'];
  container.innerHTML = '';

  balls.forEach(ball => {
    const chip = document.createElement('span');
    chip.className = 'ball-chip';

    switch (ball.type) {
      case 'WIDE':
        chip.classList.add('wide');
        chip.textContent = 'Wd';
        break;
      case 'HEIGHT_NO_BALL':
        chip.classList.add('no-ball');
        chip.textContent = 'H-Nb';
        break;
      case 'LEG_NO_BALL':
        chip.classList.add('no-ball');
        chip.textContent = 'L-Nb';
        break;
      case 'WICKET':
        chip.classList.add('wicket');
        chip.textContent = 'W';
        break;
      default:
        chip.classList.add('runs');
        chip.textContent = ball.runs;
    }

    container.appendChild(chip);
  });
}

function renderAuditLog(entries) {
  const container = els['audit-log-list'];
  container.innerHTML = '';

  entries.forEach(entry => {
    const div = document.createElement('div');
    div.className = 'audit-entry';

    const time = entry.timestamp?.toDate
      ? entry.timestamp.toDate().toLocaleTimeString()
      : '';

    div.innerHTML = `
      <span class="audit-time">${time}</span>
      <span class="audit-device">${entry.deviceId || ''}</span>
      <div class="audit-desc">${entry.description || entry.actionType}</div>
    `;
    container.appendChild(div);
  });
}

// --- Event Listeners ---
function bindEvents() {
  // Setup
  els['create-match-btn'].addEventListener('click', handleCreateMatch);
  els['join-match-btn'].addEventListener('click', handleJoinMatch);

  // PIN unlock
  els['unlock-btn'].addEventListener('click', () => handleUnlock());

  // Scoring buttons
  document.querySelectorAll('.btn-run[data-runs]').forEach(btn => {
    btn.addEventListener('click', () => {
      scoreDelivery('NORMAL', parseInt(btn.dataset.runs));
    });
  });

  els['wicket-btn'].addEventListener('click', () => {
    els['wicket-modal'].classList.remove('hidden');
  });

  els['cancel-wicket-btn'].addEventListener('click', () => {
    els['wicket-modal'].classList.add('hidden');
  });

  document.querySelectorAll('[data-wicket-runs]').forEach(btn => {
    btn.addEventListener('click', () => {
      const runs = parseInt(btn.dataset.wicketRuns);
      scoreDelivery('WICKET', 0, true, runs);
      els['wicket-modal'].classList.add('hidden');
    });
  });

  els['wide-btn'].addEventListener('click', () => scoreDelivery('WIDE'));
  els['height-nb-btn'].addEventListener('click', () => scoreDelivery('HEIGHT_NO_BALL'));
  els['leg-nb-btn'].addEventListener('click', () => scoreDelivery('LEG_NO_BALL'));

  // Undo
  els['undo-btn'].addEventListener('click', handleUndo);

  // Handoff request
  els['request-umpire-btn'].addEventListener('click', handleRequestUmpire);

  // Settings toggle
  els['settings-toggle'].addEventListener('click', () => {
    els['settings-panel'].classList.toggle('hidden');
  });

  // Audit toggle
  els['audit-toggle'].addEventListener('click', () => {
    els['audit-panel'].classList.toggle('hidden');
  });

  // Apply settings
  els['apply-overs-btn'].addEventListener('click', async () => {
    if (!isUmpire) return;
    const val = parseInt(els['edit-overs'].value);
    if (val > 0) {
      await updateDoc(matchRef, { 'rules.totalOvers': val });
    }
  });

  els['apply-wickets-btn'].addEventListener('click', async () => {
    if (!isUmpire) return;
    const val = parseInt(els['edit-wickets'].value);
    if (val > 0) {
      await updateDoc(matchRef, { 'rules.targetWickets': val });
    }
  });
}

// --- Auto-reconnect ---
function tryReconnect() {
  const savedMatch = localStorage.getItem('umpire_current_match');
  if (savedMatch) {
    matchId = savedMatch;
    joinMatch(savedMatch);
    return true;
  }
  return false;
}

// --- Init ---
function init() {
  initElements();
  bindEvents();

  // Try to reconnect to a previous match
  if (!tryReconnect()) {
    showScreen('setup-screen');
  }
}

init();
