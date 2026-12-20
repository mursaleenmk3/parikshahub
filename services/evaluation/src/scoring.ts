import { z } from "zod";

// The examination supports four possible answer options.
const optionSchema = z.enum(["A", "B", "C", "D"]);

/**
 * Validate all 150 answer-key entries.
 * Multiple correct options are supported.
 * Non-dropped questions must have at least one correct option.
 */
export const questionsSchema = z.array(
  z.object({
    correctOptions: z.array(optionSchema).max(4),
    dropped: z.boolean().default(false),
  }).refine(
    (question) =>
      question.dropped ||
      question.correctOptions.length > 0,
    "Correct answer required"
  )
).length(150);

// A null response represents an unanswered question.
// Exactly 150 responses are required for each answer sheet.
const answersSchema = z.array(
  optionSchema.nullable()
).length(150);

/**
 * Calculates raw marks and question-level scoring details.
 *
 * Marks are represented as integer quarter-points:
 * Correct: +4       (+1 mark)
 * Incorrect: -1    (-0.25 marks)
 * Blank: 0         (0 marks)
 * Dropped: +4      (+1 mark)
 *
 * Integer arithmetic avoids floating-point accumulation
 * during scoring.
 */
export function calculateScore(
  answerData: unknown,
  keyData: unknown
) {
  // Reject malformed answer sheets and answer keys before
  // calculating any marks.
  const answers = answersSchema.parse(answerData);
  const questions = questionsSchema.parse(keyData);

  let rawQuarterPoints = 0;

  let correctCount = 0;
  let wrongCount = 0;
  let blankCount = 0;
  let droppedCount = 0;

  const details = questions.map((question, index) => {
    const answer = answers[index];

    let quarterPoints = 0;
    let outcome: string;

    // A dropped question awards full marks regardless
    // of whether the candidate attempted it.
    if (question.dropped) {
      quarterPoints = 4;
      outcome = "DROPPED";
      droppedCount++;
    } else if (answer === null) {
      outcome = "BLANK";
      blankCount++;
    } else if (
      question.correctOptions.includes(answer)
    ) {
      // Any accepted correct option receives full marks.
      quarterPoints = 4;
      outcome = "CORRECT";
      correctCount++;
    } else {
      // Incorrect responses receive negative marking.
      quarterPoints = -1;
      outcome = "WRONG";
      wrongCount++;
    }

    rawQuarterPoints += quarterPoints;

    // Preserve per-question scoring evidence so changes
    // between answer-key revisions can be explained.
    return {
      questionNumber: index + 1,
      selectedAnswer: answer,
      correctOptions: question.correctOptions,
      outcome,
      quarterPoints,
    };
  });

  return {
    rawQuarterPoints,
    correctCount,
    wrongCount,
    blankCount,
    droppedCount,
    details,
  };
}