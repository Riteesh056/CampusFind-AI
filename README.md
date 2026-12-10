# CampusFind AI

A mobile-friendly campus lost-and-found web app with AI-assisted photo matching, secret-detail ownership verification, and a PIN-protected Security Desk handoff workflow.

## Setup

1. Install dependencies:
   ```powershell
   npm install
   ```
2. Copy `.env.example` to `.env` and set your values:
   - `GEMINI_API_KEY`: Google Gemini API key (server-side only)
   - `GEMINI_MODEL`: Multimodal Gemini model (e.g. `gemini-3.5-flash-lite`)
   - `DESK_PIN`: Staff PIN checked on the server for the Security Desk page
   - `PORT`: Server port (default `3000`)
3. Start the server:
   ```powershell
   npm start
   ```
4. Open `http://localhost:3000`.

## Running Tests

```powershell
npm test
```

## Features & Privacy Rules

- **Home & Forms**: Report lost (optional photo) or found items (required photo + hidden detail). Photos are resized client-side before saving to `localStorage`. Includes 4 sample found items and a reset button.
- **Matching (`/api/match`)**: Category, description, location, and time are scored in deterministic server code. Gemini is used only to compare lost and found photos when both photos exist, with photo pair results cached by hash. Missing photos or API failures fall back to `Basic match`. Found photos, descriptions, and hidden details are never shown on the Matches view.
- **Verification (`/api/verify`)**: Uses Gemini to semantically compare the claimant's answer against the hidden detail (vague answers fail). API errors retry once then ask the user to try again later without counting an attempt. After 3 failed attempts, the claim enters manual review at the Security Desk.
- **Security Desk (`/api/desk/auth`)**: Protected by `DESK_PIN` on the server with rate limiting. Staff can review manual-check claims (approve/reject), look up 6-digit claim codes, compare both reports side by side, and mark both linked reports as returned (excluding both from future matches).
