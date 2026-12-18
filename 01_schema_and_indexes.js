// ============================================================================
// 01_schema_and_indexes.js
// Database: voting_survey_v2
// Collections: surveys, votes, users, sessions (TTL), audit_logs (TTL), results
// ============================================================================

const surveyDb = db.getSiblingDB("voting_survey_v2");
surveyDb.dropDatabase();

// 1. SURVEYS (Polymorphic questions: single | multiple | rating)
surveyDb.createCollection("surveys", {
  validator: {
    $jsonSchema: {
      bsonType: "object",
      required: ["_id", "title", "status", "createdAt", "questions"],
      properties: {
        _id: { bsonType: "int" },
        title: { bsonType: "string", minLength: 3 },
        description: { bsonType: "string" },
        status: { enum: ["OPEN", "CLOSED"] },
        createdAt: { bsonType: "date" },
        questions: {
          bsonType: "array",
          minItems: 1,
          items: {
            bsonType: "object",
            required: ["questionId", "text", "type"],
            properties: {
              questionId: { bsonType: "string" },
              text: { bsonType: "string" },
              type: { enum: ["single", "multiple", "rating"] },
              min: { bsonType: "int" },
              max: { bsonType: "int" },
              options: {
                bsonType: "array",
                items: {
                  bsonType: "object",
                  required: ["optionId", "label"],
                  properties: {
                    optionId: { bsonType: "string" },
                    label: { bsonType: "string" }
                  }
                }
              }
            }
          }
        }
      }
    }
  }
});

// Text index for full-text search ($text) + status/date compound index
surveyDb.surveys.createIndex(
  { title: "text", "questions.text": "text" },
  { name: "idx_surveys_text" }
);
surveyDb.surveys.createIndex(
  { status: 1, createdAt: -1 },
  { name: "idx_surveys_status_date" }
);

// 2. VOTES (Polymorphic payload: optionId | optionIds[] | rating)
surveyDb.createCollection("votes", {
  validator: {
    $jsonSchema: {
      bsonType: "object",
      required: ["surveyId", "questionId", "questionType", "voterId", "votedAt"],
      properties: {
        surveyId: { bsonType: "int" },
        questionId: { bsonType: "string" },
        questionType: { enum: ["single", "multiple", "rating"] },
        optionId: { bsonType: "string" },
        optionIds: {
          bsonType: "array",
          minItems: 1,
          items: { bsonType: "string" }
        },
        rating: { bsonType: "int", minimum: 1, maximum: 5 },
        voterId: { bsonType: "string" },
        votedAt: { bsonType: "date" }
      }
    }
  }
});

// Unique anti-double-vote index + analytics compound index
surveyDb.votes.createIndex(
  { surveyId: 1, questionId: 1, voterId: 1 },
  { unique: true, name: "uniq_voter_per_question" }
);
surveyDb.votes.createIndex(
  { surveyId: 1, questionId: 1, optionId: 1 },
  { name: "idx_survey_question_option" }
);
surveyDb.votes.createIndex(
  { surveyId: 1, votedAt: -1 },
  { name: "idx_survey_votedAt" }
);

// 3. USERS (scrypt hashed passwords + roles)
surveyDb.createCollection("users", {
  validator: {
    $jsonSchema: {
      bsonType: "object",
      required: ["username", "passwordHash", "role", "createdAt"],
      properties: {
        username: { bsonType: "string", minLength: 3 },
        passwordHash: { bsonType: "string", minLength: 10 },
        role: { enum: ["admin", "voter"] },
        createdAt: { bsonType: "date" }
      }
    }
  }
});
surveyDb.users.createIndex({ username: 1 }, { unique: true, name: "uniq_username" });

// 4. SESSIONS (Persistent MongoDB sessions with TTL auto-expiration)
surveyDb.createCollection("sessions");
surveyDb.sessions.createIndex(
  { expiresAt: 1 },
  { expireAfterSeconds: 0, name: "ttl_sessions_expiresAt" }
);

// 5. AUDIT LOGS (Auto-expiring logs via TTL index: 7 days = 604800s)
surveyDb.createCollection("audit_logs");
surveyDb.audit_logs.createIndex(
  { createdAt: 1 },
  { expireAfterSeconds: 604800, name: "ttl_audit_logs_7days" }
);

print("v2 schema, validators, text index, unique indexes, and TTL indexes created.");
