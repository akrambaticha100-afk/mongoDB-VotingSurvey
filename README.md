# MongoDB Voting & Survey Platform (Pure NoSQL + Node.js)

A full-featured **Voting & Survey Platform** built directly on **MongoDB** (pure NoSQL schema design, JSON Schema validation, text & TTL indexes, `$facet` / `$group` / `$count` / `$unwind` / `$merge` aggregations) with a lightweight Node.js + HTML web application.

---

## Features

1. **Multi-Survey CRUD (Admin)** — Create surveys with dynamic questions/options, open/close surveys (`OPEN` / `CLOSED` — closed surveys block voting), add/remove options (`$addToSet` / `$pull`), and cascade-delete surveys (`surveys` + `votes` + `results`).
2. **Edit & Cancel Votes (Voter CRUD)** — Voters can cast (`POST`), modify (`PUT` + `$set`), or cancel (`DELETE`) their votes while a survey is `OPEN`.
3. **Polymorphic Question Types** — Supports **Single Choice**, **Multiple Choice** (`optionIds[]` + `$unwind`), and **1–5 Star Rating** (`$avg`, `$min`, `$max`) in the same `surveys` collection.
4. **Advanced Analytics Dashboard (`$facet`)** — Single `$facet` aggregation pipeline computing total votes (`$count`), unique voters, participation rate, option winners, rating distribution, and hourly activity (`$dateToString`).
5. **Full-Text Search, Filters & Pagination** — MongoDB `$text` index (`idx_surveys_text`), status filter (`ALL` / `OPEN` / `CLOSED`), and `skip`/`limit` pagination.
6. **Audit Logs with TTL Index** — Tracks key events in `audit_logs` with automatic 7-day expiration (`expireAfterSeconds: 604800`).
7. **Live Auto-Updating Results** — Admin dashboard updates in real time without page refresh via Server-Sent Events (`/api/events`).
8. **Export Results (CSV & JSON)** — One-click download of aggregated survey results.
9. **Security & Persistent Sessions** — Passwords hashed with salted `crypto.scrypt`; sessions stored in MongoDB `sessions` collection with automatic TTL expiration (`expireAfterSeconds: 0`).
10. **Voter Management & Anonymous Participation Tracker** — Admin can create/delete voter accounts and view participation status (*Voted / Pending*) without revealing ballot choices.

---

## Prerequisites

- **Node.js** (v18+ recommended)
- **Docker Desktop** *(easiest way to run MongoDB locally)* — or any local MongoDB instance / MongoDB Atlas URI
- *(Optional)* **MongoDB Compass** to inspect collections, validation rules, indexes, and results visually

---

## Quick Start (Step-by-Step)

### 1. Clone the repository
```bash
git clone https://github.com/akrambaticha100-afk/mongoDB-VotingSurvey.git
cd mongoDB-VotingSurvey
```

### 2. Start MongoDB with Docker
```bash
docker run -d --name emsi-mongo -p 27017:27017 mongo:latest
```
*(If the container already exists: `docker start emsi-mongo`)*

### 3. Initialize the database (`voting_survey_v2`)

**On Windows (PowerShell):**
```powershell
foreach ($f in @("01_schema_and_indexes.js","02_seed_data.js","03_crud_and_indexes_demo.js","04_advanced_aggregations.js")) {
  docker cp $f "emsi-mongo:/tmp/$f"
  docker exec emsi-mongo mongosh --quiet --file "/tmp/$f"
}
```

**On macOS / Linux (Bash):**
```bash
for f in 01_schema_and_indexes.js 02_seed_data.js 03_crud_and_indexes_demo.js 04_advanced_aggregations.js; do
  docker cp "$f" "emsi-mongo:/tmp/$f"
  docker exec emsi-mongo mongosh --quiet --file "/tmp/$f"
done
```

### 4. Install dependencies and start the web app
```bash
cd app
npm install
npm start
```

Open **http://localhost:3001** in your browser.

> **Using MongoDB Atlas or a custom port?** Set `MONGO_URI` (and optionally `PORT`) before `npm start`:
> - PowerShell: `$env:MONGO_URI="mongodb+srv://user:pass@cluster.mongodb.net/"; npm start`
> - Bash: `MONGO_URI="mongodb+srv://user:pass@cluster.mongodb.net/" npm start`

---

## Demo Accounts

| Role | Username | Password | Permissions |
| :--- | :--- | :--- | :--- |
| **Admin** | `admin` | `admin123` | Create/manage surveys, view live `$facet` analytics, export CSV/JSON, manage voters, view audit logs |
| **Voter** | `etu_10` *(or `etu_01`–`etu_05`, `etu_11`)* | `1234` | View surveys, cast/edit/cancel votes (results hidden) |

---

## Project Structure

```text
├── 01_schema_and_indexes.js      # Collections, $jsonSchema validators, $text, unique & TTL indexes
├── 02_seed_data.js               # Seed users (scrypt hashes), 2 surveys, 18 votes, audit log
├── 03_crud_and_indexes_demo.js   # CRUD, $text search, $addToSet/$pull, negative tests, explain()
├── 04_advanced_aggregations.js   # Single $facet analytics pipeline + $merge into 'results'
└── app/
    ├── package.json              # Node.js app config (only 1 dependency: mongodb)
    ├── server.js                 # REST API, scrypt auth, MongoDB TTL sessions, SSE live updates
    └── index.html                # Role-based UI (Admin dashboard & Voter ballot)
```

---

## Inspect in MongoDB Compass

1. Connect to `mongodb://localhost:27017`
2. Open database **`voting_survey_v2`** to inspect all 6 collections:
   - `surveys` — embedded polymorphic questions & `$text` index
   - `votes` — individual votes, unique anti-double-vote index (`uniq_voter_per_question`)
   - `results` — materialized aggregation results (`$merge`)
   - `users` — hashed accounts & unique `username` index
   - `sessions` — persistent sessions with TTL auto-expiration
   - `audit_logs` — activity logs with 7-day TTL auto-expiration
