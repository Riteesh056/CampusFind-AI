# CampusFind AI

A mobile-friendly campus lost-and-found web app where students report lost or found items, verify ownership through a hidden detail, and collect items via a PIN-protected Security Desk.

## How It Works

1. **Report** — Students log a **Lost** item (photo optional) or **Found** item (photo + one required hidden detail, such as a sticker or scratch). Photos are resized in the browser and saved in `localStorage` alongside 4 preloaded sample items.
2. **Match** — Category, description, location, and time are scored on the server (`POST /api/match`). When both photos are available, Gemini compares the photos (cached per pair so the same photos aren't sent twice); otherwise it falls back to **Basic match**. Matches `>= 60` show only a score and privacy-safe reasons—found photos, descriptions, and hidden details stay hidden.
3. **Verify** — The claimant describes the hidden detail (`POST /api/verify`). Gemini checks semantic meaning and rejects vague guesses. After 3 failed attempts, no code is issued and the claim is sent to the Security Desk for manual review. On success, a 6-digit claim code is generated.
4. **Security Desk** — Staff unlock the Desk page with `DESK_PIN` (`POST /api/desk/auth`), review manual-check claims (approve/reject) or look up a 6-digit code, compare both reports side by side, and click **Mark as returned**—excluding both linked reports from future matches.

## Quick Start

1. Install dependencies:
   ```bash
   npm install
   ```
2. Copy `.env.example` to `.env` and fill in your values:
   - `GEMINI_API_KEY` — Gemini API key (kept server-side in `.env`)
   - `GEMINI_MODEL` — Multimodal Gemini model ID
   - `DESK_PIN` — Staff PIN for the Security Desk
   - `PORT` — Server port (default `3000`)
3. Run the app and open `http://localhost:3000`:
   ```bash
   npm start
   ```
4. Run automated tests:
   ```bash
   npm test
   ```
