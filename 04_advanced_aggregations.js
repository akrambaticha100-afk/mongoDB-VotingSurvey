// ============================================================================
// 04_advanced_aggregations.js
// Single $facet pipeline ($count, $group, $unwind, $avg/$min/$max, $dateToString)
// + $merge into 'results' collection
// ============================================================================

const surveyDb = db.getSiblingDB("voting_survey_v2");

print("\n--- 1. SINGLE $facet ANALYTICS PIPELINE FOR SURVEY 1 ---");
const facetRes = surveyDb.votes.aggregate([
  { $match: { surveyId: 1 } },
  {
    $facet: {
      totalVotes: [{ $count: "count" }],
      uniqueVoters: [
        { $group: { _id: "$voterId" } },
        { $count: "count" }
      ],
      singleResults: [
        { $match: { questionType: "single" } },
        { $group: { _id: { questionId: "$questionId", optionId: "$optionId" }, votes: { $sum: 1 } } },
        { $sort: { "_id.questionId": 1, votes: -1 } }
      ],
      multipleResults: [
        { $match: { questionType: "multiple" } },
        { $unwind: "$optionIds" },
        { $group: { _id: { questionId: "$questionId", optionId: "$optionIds" }, votes: { $sum: 1 } } },
        { $sort: { "_id.questionId": 1, votes: -1 } }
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
        },
        {
          $project: {
            _id: 0,
            questionId: "$_id",
            count: 1,
            avgRating: { $round: ["$avgRating", 2] },
            minRating: 1,
            maxRating: 1
          }
        }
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
printjson(facetRes[0]);

print("\n--- 2. MATERIALIZE SINGLE-CHOICE RESULTS INTO 'results' VIA $merge ---");
surveyDb.results.drop();
surveyDb.votes.aggregate([
  { $match: { questionType: "single" } },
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
]);
printjson(surveyDb.results.find({}, { _id: 0 }).sort({ surveyId: 1, questionId: 1, votes: -1 }).toArray());
