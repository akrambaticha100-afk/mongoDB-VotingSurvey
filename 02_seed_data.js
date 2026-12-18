// ============================================================================
// 02_seed_data.js
// Seeds voting_survey_v2 with hashed users, 2 surveys (all 3 question types),
// votes across multiple timestamps, and initial audit logs
// ============================================================================

const surveyDb = db.getSiblingDB("voting_survey_v2");

surveyDb.users.deleteMany({});
surveyDb.surveys.deleteMany({});
surveyDb.votes.deleteMany({});
surveyDb.audit_logs.deleteMany({});

// scrypt hashes: admin -> "admin123", voters -> "1234"
const ADMIN_HASH = "salt_admin_v2:02bd136cab8a534230a866a7048c5fb695f50180ffcbcd863c2d911e534df27d";
const VOTER_HASH = "salt_voter_v2:d7854216c50f396a38d885a12a9b7ca8367987f2e329236eecc7b989a25ea55a";

// 1. Seed Users
surveyDb.users.insertMany([
  { username: "admin",  passwordHash: ADMIN_HASH, role: "admin", createdAt: new Date("2026-12-16T09:00:00Z") },
  { username: "etu_01", passwordHash: VOTER_HASH, role: "voter", createdAt: new Date("2026-12-16T09:05:00Z") },
  { username: "etu_02", passwordHash: VOTER_HASH, role: "voter", createdAt: new Date("2026-12-16T09:05:00Z") },
  { username: "etu_03", passwordHash: VOTER_HASH, role: "voter", createdAt: new Date("2026-12-16T09:05:00Z") },
  { username: "etu_04", passwordHash: VOTER_HASH, role: "voter", createdAt: new Date("2026-12-16T09:05:00Z") },
  { username: "etu_05", passwordHash: VOTER_HASH, role: "voter", createdAt: new Date("2026-12-16T09:05:00Z") },
  { username: "etu_10", passwordHash: VOTER_HASH, role: "voter", createdAt: new Date("2026-12-16T09:10:00Z") },
  { username: "etu_11", passwordHash: VOTER_HASH, role: "voter", createdAt: new Date("2026-12-16T09:10:00Z") }
]);

// 2. Seed Surveys (1 OPEN polymorphic survey + 1 CLOSED survey)
surveyDb.surveys.insertMany([
  {
    _id: 1,
    title: "Evaluation NoSQL & MongoDB",
    description: "Sondage complet avec choix unique, choix multiple et notation sur 5.",
    status: "OPEN",
    createdAt: new Date("2026-12-16T10:00:00Z"),
    questions: [
      {
        questionId: "q1",
        text: "Quelle base NoSQL avez-vous preferee ce semestre ?",
        type: "single",
        options: [
          { optionId: "opt_mongodb",   label: "MongoDB (Document)" },
          { optionId: "opt_cassandra", label: "Cassandra (Colonnes)" },
          { optionId: "opt_neo4j",     label: "Neo4j (Graphe)" }
        ]
      },
      {
        questionId: "q2",
        text: "Quelles notions MongoDB maitrisez-vous le mieux ? (Choix multiple)",
        type: "multiple",
        options: [
          { optionId: "opt_crud",   label: "CRUD & Operateurs" },
          { optionId: "opt_model",  label: "Imbrication vs References" },
          { optionId: "opt_agg",    label: "Pipelines d'agregation" },
          { optionId: "opt_index",  label: "Index & JSON Schema" }
        ]
      },
      {
        questionId: "q3",
        text: "Quelle note donnez-vous aux TPs MongoDB ? (1 a 5)",
        type: "rating",
        min: 1,
        max: 5
      }
    ]
  },
  {
    _id: 2,
    title: "Format des seances TP (Cloture)",
    description: "Ancien sondage archive pour tester le statut CLOSED.",
    status: "CLOSED",
    createdAt: new Date("2026-12-10T09:00:00Z"),
    questions: [
      {
        questionId: "q1",
        text: "Quel format preferez-vous pour les TPs ?",
        type: "single",
        options: [
          { optionId: "opt_presentiel", label: "Presentiel en salle" },
          { optionId: "opt_hybride",    label: "Hybride" },
          { optionId: "opt_projet",     label: "Mode mini-projet" }
        ]
      }
    ]
  }
]);

// 3. Seed Votes (across different hours for time-series analytics)
surveyDb.votes.insertMany([
  // Survey 1 - q1 (single)
  { surveyId: 1, questionId: "q1", questionType: "single", optionId: "opt_mongodb",   voterId: "etu_01", votedAt: new Date("2026-12-16T10:15:00Z") },
  { surveyId: 1, questionId: "q1", questionType: "single", optionId: "opt_neo4j",     voterId: "etu_02", votedAt: new Date("2026-12-16T10:40:00Z") },
  { surveyId: 1, questionId: "q1", questionType: "single", optionId: "opt_mongodb",   voterId: "etu_03", votedAt: new Date("2026-12-16T11:10:00Z") },
  { surveyId: 1, questionId: "q1", questionType: "single", optionId: "opt_cassandra", voterId: "etu_04", votedAt: new Date("2026-12-16T11:35:00Z") },
  { surveyId: 1, questionId: "q1", questionType: "single", optionId: "opt_mongodb",   voterId: "etu_05", votedAt: new Date("2026-12-16T12:05:00Z") },

  // Survey 1 - q2 (multiple)
  { surveyId: 1, questionId: "q2", questionType: "multiple", optionIds: ["opt_crud", "opt_agg"],            voterId: "etu_01", votedAt: new Date("2026-12-16T10:16:00Z") },
  { surveyId: 1, questionId: "q2", questionType: "multiple", optionIds: ["opt_model", "opt_agg", "opt_index"], voterId: "etu_02", votedAt: new Date("2026-12-16T10:41:00Z") },
  { surveyId: 1, questionId: "q2", questionType: "multiple", optionIds: ["opt_crud", "opt_model"],          voterId: "etu_03", votedAt: new Date("2026-12-16T11:11:00Z") },
  { surveyId: 1, questionId: "q2", questionType: "multiple", optionIds: ["opt_agg", "opt_index"],           voterId: "etu_04", votedAt: new Date("2026-12-16T11:36:00Z") },
  { surveyId: 1, questionId: "q2", questionType: "multiple", optionIds: ["opt_crud", "opt_agg", "opt_index"], voterId: "etu_05", votedAt: new Date("2026-12-16T12:06:00Z") },

  // Survey 1 - q3 (rating 1..5)
  { surveyId: 1, questionId: "q3", questionType: "rating", rating: 5, voterId: "etu_01", votedAt: new Date("2026-12-16T10:17:00Z") },
  { surveyId: 1, questionId: "q3", questionType: "rating", rating: 4, voterId: "etu_02", votedAt: new Date("2026-12-16T10:42:00Z") },
  { surveyId: 1, questionId: "q3", questionType: "rating", rating: 5, voterId: "etu_03", votedAt: new Date("2026-12-16T11:12:00Z") },
  { surveyId: 1, questionId: "q3", questionType: "rating", rating: 3, voterId: "etu_04", votedAt: new Date("2026-12-16T11:37:00Z") },
  { surveyId: 1, questionId: "q3", questionType: "rating", rating: 5, voterId: "etu_05", votedAt: new Date("2026-12-16T12:07:00Z") },

  // Survey 2 - q1 (single, closed)
  { surveyId: 2, questionId: "q1", questionType: "single", optionId: "opt_projet",     voterId: "etu_01", votedAt: new Date("2026-12-10T10:00:00Z") },
  { surveyId: 2, questionId: "q1", questionType: "single", optionId: "opt_projet",     voterId: "etu_02", votedAt: new Date("2026-12-10T10:15:00Z") },
  { surveyId: 2, questionId: "q1", questionType: "single", optionId: "opt_presentiel", voterId: "etu_03", votedAt: new Date("2026-12-10T10:30:00Z") }
]);

// 4. Initial Audit Log
surveyDb.audit_logs.insertOne({
  action: "SEED_INIT",
  actor: "system",
  details: "Base voting_survey_v2 initialisee avec 2 sondages et 18 votes.",
  createdAt: new Date()
});

print("Seeded users:", surveyDb.users.countDocuments());
print("Seeded surveys:", surveyDb.surveys.countDocuments());
print("Seeded votes:", surveyDb.votes.countDocuments());
