const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { MongoClient } = require("mongodb");

const MONGO_URI = process.env.MONGO_URI || "mongodb://localhost:27017";
const DB_NAME = "voting_survey_v2";
const PORT = Number(process.env.PORT) || 3001;
const SESSION_TTL_MS = 24 * 60 * 60 * 1000;

const client = new MongoClient(MONGO_URI);
const sseClients = new Set();
let db;

// ---------------------------------------------------------------------------
// Password Hashing (Upgrade 9: crypto.scrypt)
// ---------------------------------------------------------------------------
function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString("hex");
  const hash = crypto.scryptSync(password, salt, 32).toString("hex");
  return `${salt}:${hash}`;
}

function verifyPassword(password, storedHash) {
  if (!storedHash || !storedHash.includes(":")) return false;
  const [salt, keyHex] = storedHash.split(":");
  const derived = crypto.scryptSync(password, salt, 32);
  const keyBuf = Buffer.from(keyHex, "hex");
  if (derived.length !== keyBuf.length) return false;
  return crypto.timingSafeEqual(derived, keyBuf);
}

// ---------------------------------------------------------------------------
// Helpers: HTTP, Sessions (MongoDB TTL), Audit Logs (TTL), SSE Broadcast
// ---------------------------------------------------------------------------
function sendJson(res, status, data, extraHeaders = {}) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", ...extraHeaders });
  res.end(JSON.stringify(data));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let body = "";
    req.on("data", chunk => { body += chunk; });
    req.on("end", () => {
      try {
        resolve(body ? JSON.parse(body) : {});
      } catch (err) {
        reject(err);
      }
    });
    req.on("error", reject);
  });
}

function parseSessionToken(req) {
  const cookieHeader = req.headers.cookie || "";
  const match = cookieHeader.match(/(?:^|;\s*)sid_v2=([^;]+)/);
  return match ? match[1] : null;
}

async function getSession(req) {
  const token = parseSessionToken(req);
  if (!token) return null;
  const session = await db.collection("sessions").findOne({
    _id: token,
    expiresAt: { $gt: new Date() }
  });
  return session || null;
}

async function logAudit(action, actor, details) {
  try {
    await db.collection("audit_logs").insertOne({
      action,
      actor,
      details,
      createdAt: new Date()
    });
  } catch (_) {
    // Non-blocking audit log
  }
}

function broadcastUpdate(surveyId) {
  const payload = `event: update\ndata: ${JSON.stringify({ surveyId, ts: Date.now() })}\n\n`;
  for (const res of sseClients) {
    try {
      res.write(payload);
    } catch (_) {
      sseClients.delete(res);
    }
  }
}

// Materialize single-choice results into 'results' via $merge
async function refreshResultsCollection(surveyId) {
  await db.collection("results").deleteMany({ surveyId });
  await db.collection("votes").aggregate([
    { $match: { surveyId, questionType: "single" } },
    {
      $group: {
        _id: { surveyId: "$surveyId", questionId: "$questionId", optionId: "$optionId" },
        votes: { $sum: 1 }
      }
    },
    {
      $project: {
        _id: { $concat: [{ $toString: "$_id.surveyId" }, "_", "$_id.questionId", "_", "$_id.optionId"] },
        surveyId: "$_id.surveyId",
        questionId: "$_id.questionId",
        optionId: "$_id.optionId",
        votes: 1
      }
    },
    { $merge: { into: "results", on: "_id", whenMatched: "replace", whenNotMatched: "insert" } }
  ]).toArray();
}

// Build full $facet analytics for a survey (Upgrade 4)
async function buildAnalytics(survey) {
  const surveyId = survey._id;
  const [facet] = await db.collection("votes").aggregate([
    { $match: { surveyId } },
    {
      $facet: {
        totalVotes: [{ $count: "count" }],
        uniqueVoters: [{ $group: { _id: "$voterId" } }, { $count: "count" }],
        singleResults: [
          { $match: { questionType: "single" } },
          { $group: { _id: { questionId: "$questionId", optionId: "$optionId" }, votes: { $sum: 1 } } }
        ],
        multipleResults: [
          { $match: { questionType: "multiple" } },
          { $unwind: "$optionIds" },
          { $group: { _id: { questionId: "$questionId", optionId: "$optionIds" }, votes: { $sum: 1 } } }
        ],
        multipleTotalBallots: [
          { $match: { questionType: "multiple" } },
          { $group: { _id: "$questionId", ballots: { $sum: 1 } } }
        ],
        ratingResults: [
          { $match: { questionType: "rating" } },
          {
            $group: {
              _id: "$questionId",
              count: { $sum: 1 },
              avgRating: { $avg: "$rating" },
              minRating: { $min: "$rating" },
              maxRating: { $max: "$rating" }
            }
          }
        ],
        ratingDist: [
          { $match: { questionType: "rating" } },
          { $group: { _id: { questionId: "$questionId", rating: "$rating" }, count: { $sum: 1 } } }
        ],
        votesOverTime: [
          {
            $group: {
              _id: { $dateToString: { format: "%Y-%m-%d %H:00", date: "$votedAt" } },
              votes: { $sum: 1 }
            }
          },
          { $sort: { _id: 1 } }
        ]
      }
    }
  ]).toArray();

  const totalVotes = facet.totalVotes[0] ? facet.totalVotes[0].count : 0;
  const uniqueVoters = facet.uniqueVoters[0] ? facet.uniqueVoters[0].count : 0;
  const totalRegisteredVoters = await db.collection("users").countDocuments({ role: "voter" });
  const participationRate = totalRegisteredVoters > 0
    ? Math.round((uniqueVoters / totalRegisteredVoters) * 1000) / 10
    : 0;

  const singleMap = {};
  for (const r of facet.singleResults) singleMap[`${r._id.questionId}::${r._id.optionId}`] = r.votes;
  const multiMap = {};
  for (const r of facet.multipleResults) multiMap[`${r._id.questionId}::${r._id.optionId}`] = r.votes;
  const multiBallots = {};
  for (const r of facet.multipleTotalBallots) multiBallots[r._id] = r.ballots;
  const ratingMap = {};
  for (const r of facet.ratingResults) {
    ratingMap[r._id] = {
      count: r.count,
      avg: Math.round(r.avgRating * 100) / 100,
      min: r.minRating,
      max: r.maxRating
    };
  }
  const ratingDistMap = {};
  for (const r of facet.ratingDist) ratingDistMap[`${r._id.questionId}::${r._id.rating}`] = r.count;

  const questions = survey.questions.map(q => {
    if (q.type === "rating") {
      const stats = ratingMap[q.questionId] || { count: 0, avg: 0, min: 0, max: 0 };
      const distribution = [1, 2, 3, 4, 5].map(star => ({
        star,
        count: ratingDistMap[`${q.questionId}::${star}`] || 0
      }));
      return { questionId: q.questionId, text: q.text, type: q.type, stats, distribution };
    }

    const map = q.type === "single" ? singleMap : multiMap;
    const options = (q.options || []).map(opt => ({
      optionId: opt.optionId,
      label: opt.label,
      votes: map[`${q.questionId}::${opt.optionId}`] || 0
    }));
    const totalSelections = options.reduce((s, o) => s + o.votes, 0);
    const denom = q.type === "single" ? totalSelections : (multiBallots[q.questionId] || 0);
    const enriched = options.map(o => ({
      ...o,
      percentage: denom > 0 ? Math.round((o.votes / denom) * 1000) / 10 : 0
    }));
    const sorted = [...enriched].sort((a, b) => b.votes - a.votes);
    const winner = sorted[0] && sorted[0].votes > 0 ? sorted[0].label : null;

    return {
      questionId: q.questionId,
      text: q.text,
      type: q.type,
      totalResponses: denom,
      winner,
      options: enriched
    };
  });

  return {
    surveyId,
    title: survey.title,
    status: survey.status,
    totalVotes,
    uniqueVoters,
    totalRegisteredVoters,
    participationRate,
    questions,
    votesOverTime: facet.votesOverTime.map(r => ({ bucket: r._id, votes: r.votes }))
  };
}

function validateVotePayload(question, body) {
  if (question.type === "single") {
    const validIds = new Set((question.options || []).map(o => o.optionId));
    if (!body.optionId || !validIds.has(body.optionId)) {
      return { error: "Option invalide." };
    }
    return { payload: { questionType: "single", optionId: body.optionId } };
  }
  if (question.type === "multiple") {
    const validIds = new Set((question.options || []).map(o => o.optionId));
    const ids = Array.isArray(body.optionIds) ? [...new Set(body.optionIds)].filter(id => validIds.has(id)) : [];
    if (ids.length === 0) {
      return { error: "Veuillez sélectionner au moins une option." };
    }
    return { payload: { questionType: "multiple", optionIds: ids } };
  }
  if (question.type === "rating") {
    const rating = Number(body.rating);
    if (!Number.isInteger(rating) || rating < 1 || rating > 5) {
      return { error: "Veuillez choisir une note entre 1 et 5." };
    }
    return { payload: { questionType: "rating", rating } };
  }
  return { error: "Type de question inconnu." };
}

// ---------------------------------------------------------------------------
// HTTP Router
// ---------------------------------------------------------------------------
const server = http.createServer(async (req, res) => {
  try {
    const parsedUrl = new URL(req.url, `http://localhost:${PORT}`);
    const pathname = parsedUrl.pathname;

    // Static UI
    if (req.method === "GET" && pathname === "/") {
      const html = fs.readFileSync(path.join(__dirname, "index.html"), "utf8");
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      return res.end(html);
    }

    // AUTH: Login / Logout / Me (Upgrade 9)
    if (req.method === "POST" && pathname === "/api/login") {
      const { username, password } = await readBody(req);
      const cleanUser = typeof username === "string" ? username.trim() : "";
      const user = await db.collection("users").findOne({ username: cleanUser });
      if (!user || !verifyPassword(String(password || ""), user.passwordHash)) {
        return sendJson(res, 401, { error: "Identifiant ou mot de passe incorrect." });
      }
      const token = crypto.randomBytes(24).toString("hex");
      await db.collection("sessions").insertOne({
        _id: token,
        username: user.username,
        role: user.role,
        expiresAt: new Date(Date.now() + SESSION_TTL_MS)
      });
      await logAudit("LOGIN", user.username, `Connexion (${user.role})`);
      return sendJson(
        res,
        200,
        { username: user.username, role: user.role },
        { "Set-Cookie": `sid_v2=${token}; HttpOnly; SameSite=Lax; Path=/` }
      );
    }

    if (req.method === "POST" && pathname === "/api/logout") {
      const token = parseSessionToken(req);
      if (token) await db.collection("sessions").deleteOne({ _id: token });
      return sendJson(
        res,
        200,
        { ok: true },
        { "Set-Cookie": "sid_v2=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0" }
      );
    }

    if (req.method === "GET" && pathname === "/api/me") {
      const session = await getSession(req);
      if (!session) return sendJson(res, 401, { error: "Non connecté." });
      return sendJson(res, 200, { username: session.username, role: session.role });
    }

    // All remaining endpoints require authentication
    const session = await getSession(req);
    if (!session) return sendJson(res, 401, { error: "Veuillez vous connecter." });

    // SSE Live Events for Admin (Upgrade 7)
    if (req.method === "GET" && pathname === "/api/events") {
      if (session.role !== "admin") return sendJson(res, 403, { error: "Accès refusé." });
      res.writeHead(200, {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache",
        Connection: "keep-alive"
      });
      res.write(": connected\n\n");
      sseClients.add(res);
      req.on("close", () => sseClients.delete(res));
      return;
    }

    // SURVEYS: List with $text search, status filter, pagination (Upgrades 1 & 5)
    if (req.method === "GET" && pathname === "/api/surveys") {
      const q = (parsedUrl.searchParams.get("q") || "").trim();
      const status = (parsedUrl.searchParams.get("status") || "ALL").toUpperCase();
      const page = Math.max(1, parseInt(parsedUrl.searchParams.get("page") || "1", 10) || 1);
      const limit = Math.min(20, Math.max(1, parseInt(parsedUrl.searchParams.get("limit") || "5", 10) || 5));

      const baseFilter = {};
      if (status === "OPEN" || status === "CLOSED") baseFilter.status = status;

      let filter = { ...baseFilter };
      if (q) {
        // Primary: MongoDB full-text search ($text)
        const textFilter = { ...baseFilter, $text: { $search: q } };
        const textCount = await db.collection("surveys").countDocuments(textFilter);
        if (textCount > 0) {
          filter = textFilter;
        } else {
          // Fallback regex for partial substring search
          const escaped = q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
          filter = {
            ...baseFilter,
            $or: [
              { title: { $regex: escaped, $options: "i" } },
              { "questions.text": { $regex: escaped, $options: "i" } }
            ]
          };
        }
      }

      const total = await db.collection("surveys").countDocuments(filter);
      const surveys = await db.collection("surveys")
        .find(filter)
        .sort({ createdAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .toArray();

      return sendJson(res, 200, {
        surveys,
        total,
        page,
        totalPages: Math.max(1, Math.ceil(total / limit))
      });
    }

    // SURVEYS: Create new survey (Admin only — Upgrades 1 & 3)
    if (req.method === "POST" && pathname === "/api/surveys") {
      if (session.role !== "admin") return sendJson(res, 403, { error: "Accès réservé à l'admin." });
      const { title, description, questions } = await readBody(req);
      const cleanTitle = typeof title === "string" ? title.trim() : "";
      if (cleanTitle.length < 3 || !Array.isArray(questions) || questions.length === 0) {
        return sendJson(res, 400, { error: "Titre (min 3 car.) et au moins 1 question requis." });
      }

      const formattedQuestions = [];
      for (let i = 0; i < questions.length; i++) {
        const q = questions[i];
        const qText = typeof q.text === "string" ? q.text.trim() : "";
        const qType = q.type;
        if (!qText || !["single", "multiple", "rating"].includes(qType)) {
          return sendJson(res, 400, { error: `Question ${i + 1} invalide.` });
        }
        const qObj = { questionId: `q${i + 1}`, text: qText, type: qType };
        if (qType === "rating") {
          qObj.min = 1;
          qObj.max = 5;
        } else {
          const opts = (Array.isArray(q.options) ? q.options : [])
            .map(s => String(s).trim())
            .filter(Boolean);
          if (opts.length < 2) {
            return sendJson(res, 400, { error: `Question ${i + 1} doit avoir au moins 2 options.` });
          }
          qObj.options = opts.map((label, idx) => ({
            optionId: `opt_${i + 1}_${idx + 1}`,
            label
          }));
        }
        formattedQuestions.push(qObj);
      }

      const lastSurvey = await db.collection("surveys").find().sort({ _id: -1 }).limit(1).toArray();
      const nextId = lastSurvey[0] ? lastSurvey[0]._id + 1 : 1;

      const doc = {
        _id: nextId,
        title: cleanTitle,
        description: typeof description === "string" ? description.trim() : "",
        status: "OPEN",
        createdAt: new Date(),
        questions: formattedQuestions
      };
      await db.collection("surveys").insertOne(doc);
      await logAudit("CREATE_SURVEY", session.username, `Sondage #${nextId} "${cleanTitle}" créé`);
      broadcastUpdate(nextId);
      return sendJson(res, 201, { ok: true, survey: doc, message: "Sondage créé avec succès." });
    }

    // Route matching /api/surveys/:id/...
    const surveyMatch = pathname.match(/^\/api\/surveys\/(\d+)(?:\/([a-z-]+))?$/);
    if (surveyMatch) {
      const surveyId = parseInt(surveyMatch[1], 10);
      const sub = surveyMatch[2] || "";

      // GET /api/surveys/:id
      if (req.method === "GET" && sub === "") {
        const survey = await db.collection("surveys").findOne({ _id: surveyId });
        if (!survey) return sendJson(res, 404, { error: "Sondage introuvable." });

        if (session.role === "voter") {
          const myDocs = await db.collection("votes")
            .find({ surveyId, voterId: session.username })
            .toArray();
          const myVotes = {};
          for (const v of myDocs) {
            myVotes[v.questionId] = {
              questionType: v.questionType,
              optionId: v.optionId,
              optionIds: v.optionIds,
              rating: v.rating
            };
          }
          return sendJson(res, 200, { role: "voter", survey, myVotes });
        }
        return sendJson(res, 200, { role: "admin", survey });
      }

      // GET /api/surveys/:id/analytics (Admin only — Upgrade 4)
      if (req.method === "GET" && sub === "analytics") {
        if (session.role !== "admin") return sendJson(res, 403, { error: "Accès réservé à l'admin." });
        const survey = await db.collection("surveys").findOne({ _id: surveyId });
        if (!survey) return sendJson(res, 404, { error: "Sondage introuvable." });
        const analytics = await buildAnalytics(survey);
        return sendJson(res, 200, analytics);
      }

      // GET /api/surveys/:id/export?format=csv|json (Admin only — Upgrade 8)
      if (req.method === "GET" && sub === "export") {
        if (session.role !== "admin") return sendJson(res, 403, { error: "Accès réservé à l'admin." });
        const survey = await db.collection("surveys").findOne({ _id: surveyId });
        if (!survey) return sendJson(res, 404, { error: "Sondage introuvable." });
        const analytics = await buildAnalytics(survey);
        const format = (parsedUrl.searchParams.get("format") || "json").toLowerCase();

        if (format === "csv") {
          const lines = ["surveyId,questionId,type,question,option_or_metric,votes_or_value,percentage"];
          for (const q of analytics.questions) {
            const safeQ = `"${q.text.replace(/"/g, '""')}"`;
            if (q.type === "rating") {
              lines.push(`${surveyId},${q.questionId},rating,${safeQ},"Moyenne (1-5)",${q.stats.avg},""`);
              lines.push(`${surveyId},${q.questionId},rating,${safeQ},"Min / Max","${q.stats.min} / ${q.stats.max}",""`);
              lines.push(`${surveyId},${q.questionId},rating,${safeQ},"Nombre de notes",${q.stats.count},""`);
            } else {
              for (const o of q.options) {
                const safeO = `"${o.label.replace(/"/g, '""')}"`;
                lines.push(`${surveyId},${q.questionId},${q.type},${safeQ},${safeO},${o.votes},${o.percentage}%`);
              }
            }
          }
          res.writeHead(200, {
            "Content-Type": "text/csv; charset=utf-8",
            "Content-Disposition": `attachment; filename="sondage_${surveyId}_resultats.csv"`
          });
          return res.end(lines.join("\n"));
        }

        res.writeHead(200, {
          "Content-Type": "application/json; charset=utf-8",
          "Content-Disposition": `attachment; filename="sondage_${surveyId}_resultats.json"`
        });
        return res.end(JSON.stringify(analytics, null, 2));
      }

      // PATCH /api/surveys/:id/status (Admin toggles OPEN/CLOSED — Upgrade 1)
      if (req.method === "PATCH" && sub === "status") {
        if (session.role !== "admin") return sendJson(res, 403, { error: "Accès réservé à l'admin." });
        const { status } = await readBody(req);
        if (!["OPEN", "CLOSED"].includes(status)) {
          return sendJson(res, 400, { error: "Statut invalide." });
        }
        await db.collection("surveys").updateOne({ _id: surveyId }, { $set: { status } });
        await logAudit("TOGGLE_SURVEY", session.username, `Sondage #${surveyId} -> ${status}`);
        broadcastUpdate(surveyId);
        return sendJson(res, 200, { ok: true, status });
      }

      // POST /api/surveys/:id/options ($addToSet) & DELETE ($pull) — Upgrade 1
      if (req.method === "POST" && sub === "options") {
        if (session.role !== "admin") return sendJson(res, 403, { error: "Accès réservé à l'admin." });
        const { questionId, label } = await readBody(req);
        const cleanLabel = typeof label === "string" ? label.trim() : "";
        if (!questionId || !cleanLabel) return sendJson(res, 400, { error: "questionId et libellé requis." });
        const optionId = "opt_" + crypto.randomBytes(3).toString("hex");
        await db.collection("surveys").updateOne(
          { _id: surveyId, "questions.questionId": questionId },
          { $addToSet: { "questions.$.options": { optionId, label: cleanLabel } } }
        );
        await logAudit("ADD_OPTION", session.username, `Option "${cleanLabel}" ajoutée (${surveyId}/${questionId})`);
        broadcastUpdate(surveyId);
        return sendJson(res, 201, { ok: true, optionId, label: cleanLabel });
      }

      if (req.method === "DELETE" && sub === "options") {
        if (session.role !== "admin") return sendJson(res, 403, { error: "Accès réservé à l'admin." });
        const { questionId, optionId } = await readBody(req);
        if (!questionId || !optionId) return sendJson(res, 400, { error: "questionId et optionId requis." });
        await db.collection("surveys").updateOne(
          { _id: surveyId, "questions.questionId": questionId },
          { $pull: { "questions.$.options": { optionId } } }
        );
        await logAudit("REMOVE_OPTION", session.username, `Option ${optionId} retirée (${surveyId}/${questionId})`);
        broadcastUpdate(surveyId);
        return sendJson(res, 200, { ok: true });
      }

      // DELETE /api/surveys/:id (Cascade delete — Upgrade 1)
      if (req.method === "DELETE" && sub === "") {
        if (session.role !== "admin") return sendJson(res, 403, { error: "Accès réservé à l'admin." });
        await db.collection("surveys").deleteOne({ _id: surveyId });
        await db.collection("votes").deleteMany({ surveyId });
        await db.collection("results").deleteMany({ surveyId });
        await logAudit("DELETE_SURVEY", session.username, `Sondage #${surveyId} supprimé`);
        broadcastUpdate(surveyId);
        return sendJson(res, 200, { ok: true, message: "Sondage supprimé." });
      }
    }

    // VOTES CRUD: POST (create), PUT (update), DELETE (cancel) — Upgrades 2 & 3
    if (pathname === "/api/vote" && ["POST", "PUT", "DELETE"].includes(req.method)) {
      if (session.role !== "voter") {
        return sendJson(res, 403, { error: "Seuls les voteurs peuvent voter." });
      }
      const body = await readBody(req);
      const surveyId = parseInt(body.surveyId, 10);
      const questionId = body.questionId;
      if (!surveyId || !questionId) return sendJson(res, 400, { error: "surveyId et questionId requis." });

      const survey = await db.collection("surveys").findOne({ _id: surveyId });
      if (!survey) return sendJson(res, 404, { error: "Sondage introuvable." });
      if (survey.status !== "OPEN") {
        return sendJson(res, 403, { error: "Ce sondage est clôturé." });
      }
      const question = survey.questions.find(q => q.questionId === questionId);
      if (!question) return sendJson(res, 404, { error: "Question introuvable." });

      if (req.method === "DELETE") {
        const del = await db.collection("votes").deleteOne({
          surveyId, questionId, voterId: session.username
        });
        if (del.deletedCount === 0) return sendJson(res, 404, { error: "Aucun vote à annuler." });
        await refreshResultsCollection(surveyId);
        await logAudit("VOTE_DELETED", session.username, `Vote annulé (${surveyId}/${questionId})`);
        broadcastUpdate(surveyId);
        return sendJson(res, 200, { ok: true, message: "Vote annulé." });
      }

      const checked = validateVotePayload(question, body);
      if (checked.error) return sendJson(res, 400, { error: checked.error });

      if (req.method === "POST") {
        try {
          await db.collection("votes").insertOne({
            surveyId,
            questionId,
            ...checked.payload,
            voterId: session.username,
            votedAt: new Date()
          });
        } catch (err) {
          if (err.code === 11000) {
            return sendJson(res, 409, { error: "Vous avez déjà voté pour cette question." });
          }
          throw err;
        }
        await refreshResultsCollection(surveyId);
        await logAudit("VOTE_CAST", session.username, `Vote enregistré (${surveyId}/${questionId})`);
        broadcastUpdate(surveyId);
        return sendJson(res, 201, { ok: true, message: "Vote enregistré." });
      }

      if (req.method === "PUT") {
        const upd = await db.collection("votes").updateOne(
          { surveyId, questionId, voterId: session.username },
          { $set: { ...checked.payload, votedAt: new Date() } }
        );
        if (upd.matchedCount === 0) return sendJson(res, 404, { error: "Vote introuvable." });
        await refreshResultsCollection(surveyId);
        await logAudit("VOTE_UPDATED", session.username, `Vote modifié (${surveyId}/${questionId})`);
        broadcastUpdate(surveyId);
        return sendJson(res, 200, { ok: true, message: "Vote mis à jour." });
      }
    }

    // VOTERS MANAGEMENT + ANONYMOUS PARTICIPATION TRACKER (Upgrade 10)
    if (req.method === "GET" && pathname === "/api/voters") {
      if (session.role !== "admin") return sendJson(res, 403, { error: "Accès réservé à l'admin." });
      const surveyId = parseInt(parsedUrl.searchParams.get("surveyId") || "0", 10);
      const voters = await db.collection("users")
        .find({ role: "voter" }, { projection: { _id: 0, username: 1, createdAt: 1 } })
        .sort({ username: 1 })
        .toArray();

      let votedSet = new Set();
      if (surveyId > 0) {
        const votedIds = await db.collection("votes").distinct("voterId", { surveyId });
        votedSet = new Set(votedIds);
      }

      return sendJson(res, 200, {
        voters: voters.map(v => ({
          username: v.username,
          hasVoted: votedSet.has(v.username)
        }))
      });
    }

    if (req.method === "POST" && pathname === "/api/voters") {
      if (session.role !== "admin") return sendJson(res, 403, { error: "Accès réservé à l'admin." });
      const { username, password } = await readBody(req);
      const cleanUser = typeof username === "string" ? username.trim() : "";
      const cleanPass = typeof password === "string" ? password : "";
      if (cleanUser.length < 3 || cleanPass.length < 4) {
        return sendJson(res, 400, { error: "Identifiant (min 3 car.) et mot de passe (min 4 car.) requis." });
      }
      try {
        await db.collection("users").insertOne({
          username: cleanUser,
          passwordHash: hashPassword(cleanPass),
          role: "voter",
          createdAt: new Date()
        });
      } catch (err) {
        if (err.code === 11000) return sendJson(res, 409, { error: "Cet identifiant existe déjà." });
        throw err;
      }
      await logAudit("CREATE_VOTER", session.username, `Compte voteur "${cleanUser}" créé`);
      return sendJson(res, 201, { ok: true, message: `Compte "${cleanUser}" créé.` });
    }

    const voterDelMatch = pathname.match(/^\/api\/voters\/([^/]+)$/);
    if (req.method === "DELETE" && voterDelMatch) {
      if (session.role !== "admin") return sendJson(res, 403, { error: "Accès réservé à l'admin." });
      const target = decodeURIComponent(voterDelMatch[1]);
      const del = await db.collection("users").deleteOne({ username: target, role: "voter" });
      if (del.deletedCount === 0) return sendJson(res, 404, { error: "Compte introuvable." });
      await logAudit("DELETE_VOTER", session.username, `Compte voteur "${target}" supprimé`);
      return sendJson(res, 200, { ok: true, message: `Compte "${target}" supprimé.` });
    }

    // AUDIT LOGS (Upgrade 6)
    if (req.method === "GET" && pathname === "/api/audit-logs") {
      if (session.role !== "admin") return sendJson(res, 403, { error: "Accès réservé à l'admin." });
      const logs = await db.collection("audit_logs")
        .find({}, { projection: { _id: 0 } })
        .sort({ createdAt: -1 })
        .limit(30)
        .toArray();
      return sendJson(res, 200, { logs });
    }

    sendJson(res, 404, { error: "Not found" });
  } catch (err) {
    console.error(err);
    sendJson(res, 500, { error: "Erreur serveur." });
  }
});

async function start() {
  await client.connect();
  db = client.db(DB_NAME);
  server.listen(PORT, () => {
    console.log(`Voting Platform v2 running at http://localhost:${PORT} (DB: ${DB_NAME})`);
  });
}

start().catch(err => {
  console.error("Failed to connect to MongoDB:", err.message);
  process.exit(1);
});
