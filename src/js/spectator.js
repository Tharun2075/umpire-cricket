/**
 * Spectator view — read-only live score display.
 * Loads a match by room code from the URL and shows live updates.
 */
import { db } from './firebase.js';
import {
  doc, collection, query, orderBy, onSnapshot,
} from 'firebase/firestore';

const els = {};
let matchId = null;
let unsubscribeMatch = null;
let unsubscribeOvers = null;
let unsubscribeAudit = null;

function initElements() {
  const ids = [
    'spec-match-code', 'spec-match-status',
    'spec-innings-text', 'spec-total-runs', 'spec-total-wickets',
    'spec-overs-display', 'spec-total-overs', 'spec-target-wickets',
    'spec-free-hit-badge', 'spec-current-over-balls',
    'spec-umpire-name',
    'spec-audit-toggle', 'spec-audit-panel', 'spec-audit-log-list',
  ];
  ids.forEach(id => { els[id] = document.getElementById(id); });
}

// --- Extract match ID from URL ---
function getMatchFromUrl() {
  // Expected URL: /spectator.html?room=CRX-7A9
  const params = new URLSearchParams(window.location.search);
  const roomCode = params.get('room');
  if (roomCode) {
    return `match-${roomCode.toLowerCase()}`;
  }
  return null;
}

// --- Render ---
function updateUI(match) {
  if (!match) return;

  const sb = match.scoreboard;

  els['spec-match-code'].textContent = match.roomCode || matchId.replace('match-', '').toUpperCase();
  els['spec-match-status'].textContent = match.status;
  els['spec-innings-text'].textContent = `TEAM ${match.currentInnings} INNINGS`;
  els['spec-total-runs'].textContent = sb.totalRuns;
  els['spec-total-wickets'].textContent = sb.wicketsLost;
  els['spec-overs-display'].textContent = `${sb.currentOverIndex}.${sb.currentBallInOver}`;
  els['spec-total-overs'].textContent = match.rules.totalOvers;
  els['spec-target-wickets'].textContent = match.rules.targetWickets;
  els['spec-free-hit-badge'].classList.toggle('hidden', !sb.freeHitActive);
  els['spec-umpire-name'].textContent = match.currentUmpire?.name || '—';

  // Listen to current over
  listenToCurrentOver(sb.currentOverIndex);
}

function renderCurrentOver(balls) {
  const container = els['spec-current-over-balls'];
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
  const container = els['spec-audit-log-list'];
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

// --- Listeners ---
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

function listenToAuditLog() {
  const auditRef = collection(db, 'matches', matchId, 'audit_logs');
  const q = query(auditRef, orderBy('timestamp', 'desc'));

  unsubscribeAudit = onSnapshot(q, (snap) => {
    const entries = [];
    snap.forEach(d => entries.push(d.data()));
    renderAuditLog(entries);
  });
}

// --- Init ---
function init() {
  initElements();

  matchId = getMatchFromUrl();
  if (!matchId) {
    document.body.innerHTML = '<div style="text-align:center;padding:40px;color:#8b949e;"><h2>No match specified</h2><p>Add ?room=ROOM_CODE to the URL</p></div>';
    return;
  }

  const matchRef = doc(db, 'matches', matchId);

  // Listen to match document
  unsubscribeMatch = onSnapshot(matchRef, (snap) => {
    if (snap.exists()) {
      updateUI(snap.data());
    } else {
      document.body.innerHTML = '<div style="text-align:center;padding:40px;color:#8b949e;"><h2>Match not found</h2><p>Check the room code and try again.</p></div>';
    }
  });

  listenToAuditLog();

  // Audit log toggle
  els['spec-audit-toggle'].addEventListener('click', () => {
    els['spec-audit-panel'].classList.toggle('hidden');
  });
}

init();
