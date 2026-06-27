# Umpire — Casual Cricket Scorer

A lightweight, zero-friction cricket scoring app for casual matches. No login, no signup — just create a room and start scoring.

## Features

- **Zero-login** — create a match with a room code and 4-digit PIN
- **Server-side PIN** — PIN stored in Cloud Functions, never exposed to client
- **Peer-to-peer umpire handoff** — request/approve/block system with full audit trail
- **Custom rules** — dynamic overs, wides, no-balls, free hits, complex dismissals
- **Live spectator view** — read-only URL synced in real-time
- **Audit log** — every change logged with timestamp + device ID, visible to everyone
- **Mobile-first** — massive tactile targets, designed for on-field use

## Tech Stack

- **Frontend:** Vanilla HTML/CSS/JS + Vite (dev server + bundler)
- **Database:** Firebase Cloud Firestore (real-time sync)
- **Functions:** Firebase Cloud Functions (server-side PIN, handoff logic)
- **Hosting:** Firebase Hosting (free CDN)

## Project Structure

```
umpire-cricket/
├── src/
│   ├── index.html          # Main scorer view (umpire)
│   ├── spectator.html      # Read-only spectator view
│   ├── css/styles.css      # All styles
│   └── js/
│       ├── firebase.js     # Firebase init
│       ├── app.js          # Main scoring app
│       ├── spectator.js    # Spectator app
│       └── device.js       # Device fingerprint
├── functions/
│   └── index.js            # Cloud Functions (PIN, handoff, block)
├── .env                    # Firebase config (gitignored)
├── .env.example            # Config template
├── firebase.json           # Firebase project config
├── firestore.rules         # Security rules
└── vite.config.js          # Vite config
```

## Setup

### Prerequisites

- Node.js 18+
- Firebase project with Firestore + Hosting enabled

### Local Development

```bash
# 1. Install dependencies
npm install

# 2. Copy .env.example to .env and fill in your Firebase config
cp .env.example .env

# 3. Start dev server
npm run dev
```

### Firebase Setup

```bash
# Install Firebase CLI
npm install -g firebase-tools

# Login to Firebase
firebase login

# Initialize Firebase (if not already done)
firebase init firestore
firebase init hosting
firebase init functions

# Deploy everything
npm run deploy
```

### Cloud Functions (Server-side PIN)

```bash
# Download service account key from Firebase Console:
# Project Settings → Service Accounts → Generate New Private Key
# Save as service-account-key.json (already gitignored)

# Deploy functions
cd functions
npm install
cd ..
npm run deploy:functions
```

## URLs

- **Scorer view:** `https://umpire-cricket.web.app/`
- **Spectator view:** `https://umpire-cricket.web.app/spectator.html?room=ROOM_CODE`

## Security Model

- **PIN:** Stored server-side via Cloud Functions (SHA-256 hashed). Never in Firestore doc.
- **Device fingerprint:** Browser-generated ID stored in localStorage. Used for audit logging, not as a security boundary.
- **Audit log:** Append-only. Everyone can read. No one can modify or delete past entries.
- **Firestore rules:** Spectators get read-only access. Only current umpire can write scoring data.

## Environment Variables

| Variable | Description | Sensitive? |
|---|---|---|
| `VITE_FIREBASE_API_KEY` | Firebase API key | No (public client config) |
| `VITE_FIREBASE_AUTH_DOMAIN` | Firebase auth domain | No |
| `VITE_FIREBASE_PROJECT_ID` | Firebase project ID | No |
| `GOOGLE_APPLICATION_CREDENTIALS` | Path to service account JSON | **YES** (never commit) |

## License

ISC
