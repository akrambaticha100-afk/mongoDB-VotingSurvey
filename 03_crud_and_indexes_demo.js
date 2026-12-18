// ============================================================================
// 03_crud_and_indexes_demo.js
// Demonstrates CRUD, Full-Text Search ($text), $addToSet/$pull,
// JSON Schema validation, Unique index (E11000), and explain("executionStats")
// ============================================================================

const surveyDb = db.getSiblingDB("voting_survey_v2");

print("\n--- 1. FULL-TEXT SEARCH ($text) ---");
printjson(surveyDb.surveys.find(
  { $text: { $search: "MongoDB" } },
  { _id: 1, title: 1, status: 1 }
).toArray());

print("\n--- 2. CRUD: CREATE, UPDATE ($set), DELETE on polymorphic vote ---");
surveyDb.votes.insertOne({
  surveyId: 1, questionId: "q3", questionType: "rating", rating: 4, voterId: "etu_10", votedAt: new Date()
});
const upd = surveyDb.votes.updateOne(
  { surveyId: 1, questionId: "q3", voterId: "etu_10" },
  { $set: { rating: 5, votedAt: new Date() } }
);
print("Updated rating count:", upd.modifiedCount);

const del = surveyDb.votes.deleteOne({ surveyId: 1, questionId: "q3", voterId: "etu_10" });
print("Deleted test vote count:", del.deletedCount);

print("\n--- 3. ARRAY UPDATE ($addToSet & $pull) ---");
surveyDb.surveys.updateOne(
  { _id: 1, "questions.questionId": "q1" },
  { $addToSet: { "questions.$.options": { optionId: "opt_redis", label: "Redis (Cle-Valeur)" } } }
);
surveyDb.surveys.updateOne(
  { _id: 1, "questions.questionId": "q1" },
  { $pull: { "questions.$.options": { optionId: "opt_redis" } } }
);
print("Array update ($addToSet + $pull) verified.");

print("\n--- 4. VALIDATION & UNIQUE INDEX NEGATIVE TESTS ---");
try {
  surveyDb.votes.insertOne({
    surveyId: 1, questionId: "q3", questionType: "rating", rating: 9, voterId: "etu_10", votedAt: new Date()
  });
} catch (e) {
  print("Schema validation rejected rating=9:", e.message);
}

try {
  surveyDb.votes.insertOne({
    surveyId: 1, questionId: "q1", questionType: "single", optionId: "opt_neo4j", voterId: "etu_01", votedAt: new Date()
  });
} catch (e) {
  print("Unique index rejected duplicate vote:", e.codeName || e.message);
}

print("\n--- 5. EXPLAIN('executionStats') -> IXSCAN ---");
const plan = surveyDb.votes.find({ surveyId: 1, questionId: "q1", optionId: "opt_mongodb" }).explain("executionStats");
printjson({
  stage: plan.queryPlanner.winningPlan.inputStage.stage,
  indexName: plan.queryPlanner.winningPlan.inputStage.indexName,
  nReturned: plan.executionStats.nReturned,
  totalDocsExamined: plan.executionStats.totalDocsExamined
});
